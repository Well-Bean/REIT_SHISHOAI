/**
 * テスト用の AI。ネットも利用枠も使わない。配布物では使わない（main.ts が開発時だけ渡す）。
 *   「書いて <ファイル名> <中身>」 … 許可を得てファイルを書く
 *   「実行 <コマンド>」          … 許可を求めるだけで、コマンドは実行しない
 *   「組み合わせて <名前>」     … 横の窓の道具で、右の画面に下書きを作る（FR-62）
 *   AI のほうから話しかける依頼 … ask_choices を使う指示があれば、答えを選ぶ問いを1つ出す（D-76）
 *   「長い処理」                 … 止めるまで続く
 *   「落ちて」                   … 途中で失敗する
 *   Skills の下書きの依頼        … 任せたいことから SKILL.md の見本を返す（FR-58）
 * 終わった依頼ごとに、使用量 0.25 ドルを返す（FR-34）
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { FileDiff, ProviderId } from '#contracts/dto';
import { ulid } from '#core/ulid';
import { ProviderAdapter, type TurnContext } from './adapter.ts';
import type { ModelInfo } from './cli.ts';
import type { JsonObject } from './host-tools.ts';

export class FakeAdapter extends ProviderAdapter {
  readonly provider: ProviderId;
  readonly label: string;

  constructor(provider: ProviderId = 'codex', label = 'テスト用の AI') {
    super();
    this.provider = provider;
    this.label = label;
  }
  /** 本物の置き場に触らないように、AI ごとに別の場所を使う */
  override skillsFolder(home: string): string {
    return join(home, `.fake-${this.provider}`, 'skills');
  }
  override async listModels(): Promise<ModelInfo[]> {
    return ['model-a', 'model-b'].map((id, i) => ({ id, label: id, description: '', isDefault: i === 0, efforts: ['low', 'medium', 'high'] }));
  }

  async runTurn(ctx: TurnContext): Promise<void> {
    await this.#run(ctx);
    // 使用量の目安（FR-34）。1回 0.25 ドルとして返す
    ctx.reportUsage?.({ inputTokens: ctx.text.length, cachedInputTokens: 0, outputTokens: 100, costUsd: 0.25 });
  }

  async #run(ctx: TurnContext): Promise<void> {
    ctx.setSession(ctx.sessionId ?? `fake-${ulid()}`);
    // 横の窓が前に添える決まりの1行（FR-62）は、頼まれた文ではない
    const text = ctx.text.replace(/^（[^\n]*）\n+/, '');
    const write = /^書いて\s+(\S+)\s+([\s\S]+)$/.exec(text);
    const command = /^実行\s+([\s\S]+)$/.exec(text);
    if (text.startsWith('コミットのメッセージ')) return this.#say(ctx, 'テスト用のメッセージ');
    if (text === '落ちて') throw new Error('fake crash');
    const draft = /^Claude Code と Codex の両方で使える Skill[\s\S]*?任せたいこと：(.*)\n使う場面：(.*)\n/.exec(text);
    if (draft) return this.#say(ctx, ['```markdown', '---', 'name: my-helper', `description: ${draft[1]}。${draft[2]}に使う。`, '---', '', '# 手順', '', `1. ${draft[1]}`, '```'].join('\n'));
    const mix = /組み合わせて\s+(\S+)$/.exec(text);
    if (mix && ctx.tools) return this.#mix(ctx, mix[1]!);
    if (ctx.tools && /ask_choices/.test(text)) {
      this.#say(ctx, '一緒に考えましょう。');
      await ctx.tools.tools.find((x) => x.name === 'ask_choices')!.call({ question: 'だれに見せますか？', choices: ['はじめての人', 'いつもの人'] });
      return;
    }
    if (ctx.tools && /問いも出さない。$/.test(text)) return this.#say(ctx, '迷ったら、一緒に考えましょう。');
    if (text === '話し方は？') return this.#say(ctx, ctx.style ? 'ししょーの話し方です' : 'ふつうの話し方です');
    if (text.endsWith('長い処理')) {
      for (;;) {
        this.#say(ctx, '続けています。');
        await delay(50, undefined, { signal: ctx.signal });
      }
    }
    if (write) await this.#write(ctx, write[1]!, write[2]!);
    else if (command) {
      const answer = await ctx.requestApproval({ kind: 'command', detail: { cwd: ctx.workPath, command: command[1]! } });
      this.#say(ctx, answer === 'approve' ? '許可されました（テスト用なので実行はしません）。' : '実行しませんでした。');
    } else await this.#stream(ctx, `「${text}」を受け取りました。これはテスト用の返事です。`);
  }

  async #write(ctx: TurnContext, path: string, content: string): Promise<void> {
    const target = resolve(ctx.workPath, path);
    const before = await readFile(target, 'utf8').catch(() => null);
    const file: FileDiff = {
      path,
      change: before === null ? 'create' : 'update',
      lines: [
        ...(before === null ? [] : before.split('\n').map((l) => `-${l}`)),
        ...content.split('\n').map((l) => `+${l}`),
      ],
    };
    await this.#stream(ctx, `${path} を変えます。`);
    const answer = await ctx.requestApproval({ kind: 'file_change', detail: { cwd: ctx.workPath, files: [file] } });
    ctx.signal.throwIfAborted();
    if (answer !== 'approve') return this.#say(ctx, '変更しませんでした。');
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, { signal: ctx.signal });
    ctx.emit({ kind: 'diff', payload: { files: [file] } });
    this.#say(ctx, '変更しました。');
  }

  async #mix(ctx: TurnContext, name: string): Promise<void> {
    const use = (tool: string, args: JsonObject) => ctx.tools!.tools.find((x) => x.name === tool)!.call(args);
    const read = (text: string) => JSON.parse(text.slice(text.indexOf('{'))) as { draftId: string; version: number; materials?: { type: string; id: string }[] };
    const found = await use('find_materials', {});
    const started = found.failed ? found : await use('start_draft', { kind: 'alchemy' });
    if (started.failed) return this.#say(ctx, `${name}を作る相談はできます。`);
    const { draftId, version } = read(started.text);
    const materials = (read(found.text).materials ?? []).slice(0, 2).map(({ type, id }) => ({ type, id }));
    const edited = await use('edit_draft', { draftId, version, fields: { name, materials, purpose: 'asset', outputKind: 'skill', task: '次の講座の予習を1回分つくる' } });
    this.#say(ctx, edited.failed ? '右の画面には書けませんでした。' : `「${name}」の案を右の画面に書きました。直したいところはありますか？`);
  }

  #say(ctx: TurnContext, delta: string): void {
    ctx.emit({ kind: 'assistant_message', payload: { itemId: ulid(), delta } });
  }

  async #stream(ctx: TurnContext, text: string): Promise<void> {
    const itemId = ulid();
    for (const part of text.match(/[\s\S]{1,8}/gu) ?? []) {
      ctx.emit({ kind: 'assistant_message', payload: { itemId, delta: part } });
      await delay(5, undefined, { signal: ctx.signal });
    }
  }
}
