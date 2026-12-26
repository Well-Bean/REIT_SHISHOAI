/** 人が会話の画面から行う操作：元に戻す・ファイルを開く・Git。AI からは呼べない。 */
import { readFileSync, statSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import type { GitStatus } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { TEXT_FILE } from '#contracts/first-run';
import { COMMIT_MESSAGE_MAX } from '#contracts/methods';
import type { ProviderRegistry } from '#providers/adapter';
import type { AiConnections } from './ai-connections.ts';
import type { Checkpoints } from './checkpoints.ts';
import type { GitWork } from './git-work.ts';
import type { Journal } from './journal.ts';
import type { Orchestrator } from './orchestrator.ts';
import { isInside } from './paths.ts';
import type { PreviewFiles } from './preview.ts';
import type { Store } from './store.ts';

export type OpenFile = (file: string, asText: boolean) => void;

/** 画面の中で見せる文章のファイルと、その大きさの上限 */
const TEXT_BYTES = 200_000;

/** 既定のアプリで開いても、プログラムとして動かないもの */
const DOCUMENTS = /^\.(txt|md|markdown|csv|tsv|json|yaml|yml|xml|log|pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|png|jpe?g|gif|webp|bmp|heic|mp3|wav|m4a|mp4|mov)$/i;

const SUGGEST = 'コミットのメッセージを1つだけ、日本語で書いてください。1行目は50文字までで何をしたか、必要なら空行の後に理由を短く。ファイルは読まず、次の変更だけを見て、メッセージの本文だけを返してください。';
const SUGGEST_MS = 60_000;

export interface WorkToolsDeps {
  store: Store;
  journal: Journal;
  orchestrator: Orchestrator;
  checkpoints: Checkpoints;
  openFile: OpenFile;
  openFolder: (folder: string) => void;
  previews: PreviewFiles;
  git: GitWork;
  providers: ProviderRegistry;
  connections: AiConnections;
  /** 信頼の確かめ。Git の側の止まり方に頼らず、AI を動かす前にじかに確かめる（SEC-032 の 6） */
  gitTrust?: { require(folder: string): void };
}

export class WorkTools {
  readonly #deps: WorkToolsDeps;
  constructor(deps: WorkToolsDeps) {
    this.#deps = deps;
  }

  openFile(threadId: string, path: string): void {
    const file = this.#fileOf(threadId, path);
    this.#deps.openFile(file, !DOCUMENTS.test(extname(file)));
  }
  /** AI が作った Web ページを見る。ファイルそのものはプログラムとして動きうるので開かず、動きと通信を止めた写しを開く（D-69⑤、SR-6） */
  preview(threadId: string, path: string): void {
    this.#deps.openFile(this.#deps.previews.make(this.#fileOf(threadId, path)), false);
  }
  /** 成果の文章を、画面で見せて写せるように読む */
  readText(threadId: string, path: string): string {
    const file = this.#fileOf(threadId, path);
    const cannot = (reason: string) => new AppError('ERR-126', { params: { 理由: reason } });
    if (!TEXT_FILE.test(path)) throw cannot('文章のファイルではありません');
    if (statSync(file).size > TEXT_BYTES) throw cannot('長すぎます');
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file));
    } catch {
      throw cannot('文字の形が UTF-8 ではありません');
    }
  }
  openFolder(threadId: string): void {
    const { workPath } = this.#deps.store.getThread(threadId);
    if (!statSync(workPath, { throwIfNoEntry: false })?.isDirectory()) throw new AppError('ERR-117');
    this.#deps.openFolder(workPath);
  }
  #fileOf(threadId: string, path: string): string {
    const { workPath } = this.#deps.store.getThread(threadId);
    if (!isInside(workPath, path)) throw new AppError('ERR-005');
    const file = resolve(workPath, path);
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new AppError('ERR-126', { params: { 理由: 'ファイルがありません' } });
    return file;
  }

  revert(threadId: string, turnNo: number): Promise<number> {
    return this.#quiet(threadId, async () => {
      const files = await this.#deps.checkpoints.revert(threadId, turnNo);
      if (files > 0) this.#deps.journal.append(threadId, { kind: 'git_op', payload: { op: 'revert', turnNo, files } });
      return files;
    });
  }

  gitStatus(threadId: string): Promise<GitStatus | null> {
    return this.#deps.git.status(...this.#place(threadId));
  }
  switchBranch(threadId: string, branch: string, create: boolean): Promise<void> {
    return this.#quiet(threadId, async () => {
      await this.#deps.git.switchBranch(this.#place(threadId)[0], branch, create);
      this.#deps.journal.append(threadId, { kind: 'git_op', payload: { op: 'branch', branch, create } });
    });
  }
  commit(threadId: string, message: string): Promise<string> {
    return this.#quiet(threadId, async () => {
      const [folder, ignored] = this.#place(threadId);
      const { commit, files } = await this.#deps.git.commit(folder, message, ignored);
      this.#deps.journal.append(threadId, { kind: 'git_op', payload: { op: 'commit', commit, files } });
      return commit;
    });
  }
  async push(threadId: string, remote: string, branch: string): Promise<void> {
    const status = await this.gitStatus(threadId);
    // 確かめた画面を出した後で、送り先やブランチが変わっていたら送らない
    if (status?.remote?.name !== remote || status.branch !== branch) throw new AppError('ERR-007');
    await this.#deps.git.push(this.#place(threadId)[0], remote, branch);
    this.#deps.journal.append(threadId, { kind: 'git_op', payload: { op: 'push', remote, branch } });
  }

  /** 会話には足さず、ファイルも変えさせない。 */
  async suggestMessage(threadId: string): Promise<string> {
    const { store, git, providers, connections } = this.#deps;
    const { workPath, provider, model } = store.getThread(threadId);
    const [folder, ignorePatterns] = this.#place(threadId);
    this.#deps.gitTrust?.require(folder);
    const replies = new Map<string, string>();
    await providers.get(provider)!.runTurn({
      threadId,
      workPath,
      text: `${SUGGEST}\n\n<変更>\n${await git.describe(folder, ignorePatterns)}\n</変更>`,
      model,
      effort: null,
      ignorePatterns,
      launch: connections.launch(provider),
      permissionMode: 'read_only',
      sessionId: null,
      signal: AbortSignal.timeout(SUGGEST_MS),
      setSession: () => {},
      emit: (e) => void (e.kind === 'assistant_message' && replies.set(e.payload.itemId, (replies.get(e.payload.itemId) ?? '') + e.payload.delta)),
      requestApproval: async () => 'deny',
    });
    const last = [...replies.values()].at(-1) ?? '';
    return last.replace(/^```.*$/gm, '').trim().slice(0, COMMIT_MESSAGE_MAX);
  }

  #place(threadId: string): [folder: string, ignorePatterns: string[]] {
    const { workPath, projectId } = this.#deps.store.getThread(threadId);
    return [workPath, this.#deps.store.getProject(projectId).ignorePatterns];
  }
  /** 同じフォルダで AI が動いている間は断り、終わるまで次の依頼を受けない。 */
  async #quiet<T>(threadId: string, work: () => Promise<T>): Promise<T> {
    const { store, orchestrator } = this.#deps;
    const release = orchestrator.hold(store.listThreadIdsAt(store.getThread(threadId).workPath));
    try {
      return await work();
    } finally {
      release();
    }
  }
}
