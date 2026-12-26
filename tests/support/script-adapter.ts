/** 依頼の文ごとに、決めた処理を作業フォルダで行う AI。コマンドで変えたファイルのように、変更を知らせない。 */
import type { ProviderId } from '#contracts/dto';
import { ProviderAdapter, type TurnContext } from '#providers/adapter';

export class ScriptAdapter extends ProviderAdapter {
  readonly provider: ProviderId = 'codex';
  readonly label: string = '台本の AI';
  readonly texts: string[] = [];
  readonly #script: Record<string, (folder: string, ctx: TurnContext) => unknown>;
  constructor(script: Record<string, (folder: string, ctx: TurnContext) => unknown>) {
    super();
    this.#script = script;
  }
  async runTurn(ctx: TurnContext): Promise<void> {
    this.texts.push(ctx.text);
    const key = Object.keys(this.#script).find((k) => ctx.text.endsWith(k));
    if (key) await this.#script[key]!(ctx.workPath, ctx);
  }
}
