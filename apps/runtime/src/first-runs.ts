/**
 * 目的から始まる初回体験（FR-59、D-69）の記録と、始める用意。
 * 作業がどうなったかは会話が正で、ここには写しを持たない（いまの段は firstRunStage が決める）。
 * フォルダ・プロジェクト・会話を作るのは start だけで、本人が「この内容で始める」を押すまで何も作らない。
 */
import { constants, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';
import type { FileChange, Project, Thread } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import { FIRST_RUN_LIMITS, FIRST_RUN_RULES, MATERIALS_FOLDER, themeOf, type FirstRun, type FirstRunResult } from '#contracts/first-run';
import { PROJECT_NAME_MAX, type ParamsOf } from '#contracts/methods';
import type { AiConnections } from './ai-connections.ts';
import type { Checkpoints } from './checkpoints.ts';
import { has, requireWritableFolder } from './paths.ts';
import { isGuardedPath } from './permission.ts';
import type { FirstRunRow, Store } from './store.ts';
import { isActive } from './thread-machine.ts';
import type { Workspace } from './workspace.ts';

/** 既定の場所：ドキュメントの中のこのフォルダ（D-69③） */
const HOME_FOLDER = 'SHISHOAI';
const NAME_MAX = 24;
/** 同じ名前のフォルダがあるときに試す番号の上限 */
const SAME_NAME_MAX = 200;
/** Windows でフォルダの名前に使えない名前 */
const RESERVED = /^(con|prn|aux|nul|conin\$?|conout\$?|clock\$?|(com|lpt)[\d¹²³])$/i;
/** 鍵や設定のファイル。まちがえて選んでも AI に渡さない（SR-6） */
const PRIVATE_FILE = /^\.|^id_(rsa|dsa|ecdsa|ed25519)|^(credentials|service-account|wallet\.dat)|\.env(\.|$)|\.(pem|key|p8|pfx|p12|jks|keystore|ppk|kdbx?|keychain-db)$/i;
/** AI への決まりとして読まれる名前。資料に混ざった文を、指示として読ませない */
const RULE_FILE = /^(agents|claude)(\.[^.]+)*\.md$/i;
const EMPTY = { goal: '', request: '', draft: null, reply: '', materials: [] as string[], parentPath: null };
const FRESH = { ...EMPTY, kind: null, projectId: null, threadId: null };

/** 目的の文から、どの OS でも使えるフォルダの名前を作る。作れなければ fallback */
export function folderName(goal: string, fallback: string): string {
  const line = (goal.trim().split('\n')[0] ?? '').normalize('NFC').replace(/[\\/:*?"<>|~$%,;\p{C}]/gu, ' ').replace(/\s+/g, ' ');
  const name = [...line].slice(0, NAME_MAX).join('').replace(/^[.\s]+|[.\s]+$/g, '');
  return !name || RESERVED.test(name.split('.')[0]!.trim()) ? fallback : name;
}

/** まだ無い名前にする。あれば「（2）」から番号を付ける */
function freshName(parent: string, name: string, extension = ''): string {
  for (let n = 1; n <= SAME_NAME_MAX; n++) {
    const candidate = `${name}${n === 1 ? '' : `（${n}）`}${extension}`;
    if (!has(parent, candidate)) return candidate;
  }
  throw new AppError('ERR-117');
}

const unreadable = (reason: string) => new AppError('ERR-126', { params: { 理由: reason } });

export class FirstRuns {
  readonly #deps: { store: Store; workspace: Workspace; connections: AiConnections; checkpoints: Checkpoints; documents: string };
  /** 用意の途中。2回押しても同じ結果を返す */
  #starting: Promise<{ run: FirstRun; project: Project; thread: Thread }> | null = null;

  constructor(deps: { store: Store; workspace: Workspace; connections: AiConnections; checkpoints: Checkpoints; documents: string }) {
    this.#deps = deps;
  }

  get(): FirstRun {
    return this.#view(this.#deps.store.getFirstRun());
  }

  save({ version, kind, goal, request, reply, materials, parent, step }: ParamsOf<'firstRun.save'>): FirstRun {
    const before = this.#open();
    if (this.#starting) throw new AppError('ERR-008');
    if (materials) this.#checkMaterials(materials);
    // 始めたあと（会話を消した・送れなかった）でも、依頼は書き直せる。段は会話から決まるので動かさない
    const next = step && before.step !== 'started' ? step : before.step;
    if (next === 'request' && !(kind ?? before.kind)) throw new AppError('ERR-008');
    return this.#view(
      this.#deps.store.saveFirstRun(
        {
          step: next,
          ...(kind !== undefined && { kind }),
          ...(goal !== undefined && { goal }),
          ...(request !== undefined && { request }),
          // 依頼の確認へ進むとき、どの目的から作った依頼かを覚える
          ...(step === 'request' && request !== undefined && { draft: { kind: (kind ?? before.kind)!, goal: goal ?? before.goal } }),
          ...(reply !== undefined && { reply }),
          ...(materials !== undefined && { materials }),
          ...(parent !== undefined && { parentPath: parent === '' ? null : requireWritableFolder(parent) }),
        },
        version,
      ),
    );
  }

  /** 新しいフォルダ・プロジェクト・会話を用意する。前に用意したものが残っていれば、それを返す（2つ作らない） */
  start({ version, request }: ParamsOf<'firstRun.start'>): Promise<{ run: FirstRun; project: Project; thread: Thread }> {
    this.#starting ??= this.#prepare(version, request).finally(() => (this.#starting = null));
    return this.#starting;
  }

  async #prepare(version: number, request: string): Promise<{ run: FirstRun; project: Project; thread: Thread }> {
    const { store, workspace, connections } = this.#deps;
    const before = this.#open();
    const known = before.threadId ? store.getThread(before.threadId) : before.projectId ? this.#unsent(before.projectId) : null;
    // もう用意してある（2度目の押し・送る前に閉じた）。版が古くても同じものを返す
    if (known && (this.#asked(known.id) || connections.choose(known.provider) === known.provider)) {
      return { run: this.#view(isActive(known.status) ? before : store.saveFirstRun({ request, threadId: known.id })), project: store.getProject(known.projectId), thread: known };
    }
    if (!known && before.version !== version) throw new AppError('ERR-007');
    if (!before.kind) throw new AppError('ERR-008');
    const theme = themeOf(before.kind);
    // 使える AI が無ければ、フォルダを作る前に止める
    const provider = connections.choose('claude_code');
    // 用意まで済んでいれば、資料はもう写してある（元のファイルを動かしていても続けられる）
    if (!before.projectId) this.#checkMaterials(before.materials);

    let projectId = before.projectId;
    if (!projectId) {
      const folder = this.#makeFolder(before);
      try {
        await this.#copyMaterials(folder, before.materials);
        // プロジェクトと記録は一緒に確定する。どちらかだけが残って、次に2つ目を作らない
        projectId = store.transaction(() => {
          const project = workspace.createProject(
            { presetId: theme.presetId, folderPath: folder, name: [...basename(folder)].slice(0, PROJECT_NAME_MAX).join('') },
            { provider, rules: FIRST_RUN_RULES },
          );
          store.saveFirstRun({ step: 'started', projectId: project.id, request });
          return project.id;
        });
      } catch (error) {
        // いま作ったばかりの空だったフォルダだけを片づける
        rmSync(folder, { recursive: true, force: true });
        throw error;
      }
    }
    // 初めての人の作業は1つの場所にまとめる（作業ツリーを分けない）
    const thread = await workspace.createThread({ projectId, provider, worktree: false });
    const run = store.saveFirstRun({ step: 'started', threadId: thread.id, request });
    return { run: this.#view(run), project: store.getProject(projectId), thread };
  }

  /** まだ1度も頼んでいない会話（用意の途中で閉じたとき、2つ目を作らずに使う） */
  #unsent(projectId: string): Thread | null {
    return this.#deps.store.listThreads(projectId).find((t) => !this.#asked(t.id)) ?? null;
  }
  #asked(threadId: string): boolean {
    return this.#deps.store.allEvents(threadId).some((e) => e.kind === 'user_message');
  }

  /** 用意の途中なら終わるのを待つ（途中で消して、あとから書いた文が戻るのを防ぐ） */
  async settled(): Promise<void> {
    await this.#starting?.catch(() => {});
  }

  async result(): Promise<FirstRunResult> {
    const { store, checkpoints } = this.#deps;
    const { threadId } = store.getFirstRun();
    const line = threadId ? store.threadLine(threadId) : [];
    const all = new Map<string, FileChange>();
    // 古い会話の変更は、その会話を始める前といまとを比べたもの。同じファイルは古いほうが全体を表す
    for (const thread of line) for (const file of await checkpoints.changes(thread.id)) if (!all.has(file.path)) all.set(file.path, file);
    let latest: string[] = [];
    // 新しい依頼からさかのぼって、最後に変わった順にする
    const order = new Set<string>();
    for (const thread of line.toReversed()) {
      for (const [i, turn] of checkpoints.turns(thread.id).toReversed().entries()) {
        const paths = (await checkpoints.changes(thread.id, turn)).map((f) => f.path);
        if (i === 0 && thread.id === threadId) latest = paths;
        for (const path of paths) order.add(path);
        if ([...all.keys()].every((path) => order.has(path))) break;
      }
    }
    const recent = [...order];
    const rank = (path: string) => (order.has(path) ? recent.indexOf(path) : recent.length);
    const guarded = (path: string) => path.startsWith(`${MATERIALS_FOLDER}/`) || isGuardedPath(path);
    const files = [...all.values()].sort((a, b) => rank(a.path) - rank(b.path));
    return {
      files: files.filter((f) => f.change !== 'delete' && !guarded(f.path)),
      latest,
      guarded: files.filter((f) => guarded(f.path)).map((f) => f.path),
      finishable: line.some((t) => this.#completed(t.id)),
    };
  }
  #completed(threadId: string): boolean {
    return this.#deps.store.allEvents(threadId).some((e) => e.kind === 'status' && e.payload.status === 'completed');
  }

  /** 成果を本人が確かめて「この内容で使う」。AI の作業が1度も終わっていなければ受けない（D-69⑤） */
  finish(version: number): FirstRun {
    const { store } = this.#deps;
    const run = this.#open();
    const thread = run.threadId ? store.getThread(run.threadId) : null;
    const made = thread && !isActive(thread.status) && store.threadLine(thread.id).some((t) => this.#completed(t.id));
    if (!made) throw new AppError('ERR-008');
    const finished = store.saveFirstRun({ ...EMPTY, step: 'done' }, version);
    // 「この内容で使う」は、本人が仕事を終わりにしたこと（D-70⑥）
    this.#deps.workspace.setClosed(thread.id, true);
    return this.#view(finished);
  }

  skip(version: number): FirstRun {
    if (this.#starting) throw new AppError('ERR-008');
    // 始める前なら、書いた内容は残す（「あとで」続けられる）。始めたあとは会話が残るので、こちらの写しは消す
    const { step } = this.#open();
    return this.#view(this.#deps.store.saveFirstRun({ ...(step === 'started' && FRESH), step: 'skipped' }, version));
  }

  restart(version: number): FirstRun {
    const { store } = this.#deps;
    const run = store.getFirstRun();
    if (run.step === 'skipped' && run.goal) return this.#view(store.saveFirstRun({ step: 'purpose' }, version));
    if (run.step !== 'done' && run.step !== 'skipped') throw new AppError('ERR-008');
    return this.#view(store.saveFirstRun({ ...FRESH, step: 'purpose' }, version));
  }

  /**
   * ふつうの作り方でプロジェクトを作った。始める前の案内はここで終える（書いた文は、画面が新しい会話の入力欄に移す）。
   * もう始めている案内と、「あとで」で残した文には触らない
   */
  leave(): void {
    const { step } = this.#deps.store.getFirstRun();
    if (!this.#starting && (step === 'purpose' || step === 'request')) this.#deps.store.saveFirstRun({ ...FRESH, step: 'skipped' });
  }

  /** この会話・プロジェクトで進めている案内か（消す前に確かめる） */
  uses({ threadId, projectId }: { threadId?: string; projectId?: string }): boolean {
    const run = this.#deps.store.getFirstRun();
    return (threadId !== undefined && run.threadId === threadId) || (projectId !== undefined && run.projectId === projectId);
  }
  /** 会話を消した。書いた目的と依頼も会話の中身なので一緒に消し、途中の案内は最初に戻す（D-69⑥） */
  forget(): void {
    const { step } = this.#deps.store.getFirstRun();
    this.#deps.store.saveFirstRun({ ...FRESH, step: step === 'done' || step === 'skipped' ? step : 'purpose' });
  }
  /** 別の AI で続けた。案内も新しい会話について行く */
  handedOff(from: string, to: string): void {
    const { step, threadId } = this.#deps.store.getFirstRun();
    if (step === 'started' && threadId === from) this.#deps.store.saveFirstRun({ threadId: to });
  }

  /** 終わった・飛ばしたものは変えられない */
  #open(): FirstRunRow {
    const run = this.#deps.store.getFirstRun();
    if (run.step === 'done' || run.step === 'skipped') throw new AppError('ERR-008');
    return run;
  }

  #view({ parentPath, ...row }: FirstRunRow): FirstRun {
    const run = { ...row, continued: row.threadId !== null && this.#deps.store.threadLine(row.threadId).length > 1 };
    const waiting = run.kind !== null && run.projectId === null && run.step !== 'done' && run.step !== 'skipped';
    if (!waiting) return { ...run, place: null };
    const parent = this.#parent(parentPath);
    return { ...run, place: { path: join(parent, freshName(parent, this.#nameOf(run))), chosen: parentPath !== null } };
  }
  #parent(chosen: string | null): string {
    return chosen ?? join(this.#deps.documents, HOME_FOLDER);
  }
  #nameOf({ kind, goal }: Pick<FirstRun, 'kind' | 'goal'>): string {
    const theme = themeOf(kind!);
    return theme.sample ? theme.folder : folderName(goal, theme.folder);
  }

  /** まだ無い名前で作る。既にあるフォルダは使わない・中身に触らない */
  #makeFolder(run: FirstRunRow): string {
    const parent = this.#parent(run.parentPath);
    try {
      // 親は、既定の場所のときだけ作る（選んだ場所が無くなっていたら ERR-117）
      if (!run.parentPath) mkdirSync(parent, { recursive: true });
      const folder = join(requireWritableFolder(parent), freshName(parent, this.#nameOf(run)));
      mkdirSync(folder);
      return folder;
    } catch {
      throw new AppError('ERR-117');
    }
  }

  #checkMaterials(files: readonly string[]): void {
    let total = 0;
    for (const file of files) {
      const stat = isAbsolute(file) ? lstatSync(file, { throwIfNoEntry: false }) : undefined;
      if (!stat?.isFile()) throw unreadable('資料のファイルが見つかりません');
      if (PRIVATE_FILE.test(basename(file)) || RULE_FILE.test(basename(file))) throw unreadable('鍵や設定のファイルは資料にできません');
      total += stat.size;
    }
    if (total > FIRST_RUN_LIMITS.materialBytes) throw unreadable('資料は合わせて100MBまでです');
  }
  /** 大きいファイルでも、ほかの会話を止めない */
  async #copyMaterials(folder: string, files: readonly string[]): Promise<void> {
    if (files.length === 0) return;
    const target = join(folder, MATERIALS_FOLDER);
    try {
      mkdirSync(target);
      for (const file of files) {
        const extension = extname(file);
        await copyFile(file, join(target, freshName(target, basename(file, extension), extension)), constants.COPYFILE_EXCL);
      }
    } catch {
      throw unreadable('資料を写せませんでした');
    }
  }
}
