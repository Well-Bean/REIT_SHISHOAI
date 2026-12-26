/** 同梱のスキン（FR-42・43、2.4.11）。足す・取り下げるはアプリの更新で、この一覧を変えるだけ。 */
import type { Settings, SkinOption } from '#contracts/dto';
import { AppError } from '#contracts/errors';
import type { Logger } from '#core/logger';
import { checkSkin, type Skin } from '#ui-kit/skin';
import aurora from '../../../resources/skins/aurora.json' with { type: 'json' };
import sunrise from '../../../resources/skins/sunrise.json' with { type: 'json' };
import type { Store } from './store.ts';

export const BUNDLED_SKINS: readonly unknown[] = [aurora, sunrise];
export const DEFAULT_SKIN = 'aurora';

export class SkinCatalog {
  readonly #store: Store;
  readonly #skins: Skin[];

  constructor(deps: { store: Store; log: Logger; skins?: readonly unknown[] }) {
    this.#store = deps.store;
    // 点検を通らないものは出さない（配布前の点検の、念のための二重の守り）
    this.#skins = (deps.skins ?? BUNDLED_SKINS).filter((skin): skin is Skin => {
      const problems = checkSkin(skin);
      if (problems.length > 0) deps.log.error('skin.rejected', { problems: problems.length });
      return problems.length === 0;
    });
    if (!this.#find(DEFAULT_SKIN)) throw new Error('the default skin is missing');
  }

  /** 起動のたびに、取り下げたスキンを選んでいた人を既定に戻す */
  reconcile(): void {
    const settings = this.#store.getSettings();
    if (this.#find(settings.skinId)) return;
    this.#store.transaction(() => {
      this.#store.updateSettings(settings.version, { skinId: DEFAULT_SKIN });
      this.#store.saveSkinMarks({ withdrawn: settings.skinId });
    });
  }

  list(): { items: SkinOption[]; withdrawn: string | null } {
    const { seen, withdrawn } = this.#store.getSkinMarks();
    return {
      items: this.#skins.map((skin) => ({ ...skin, isNew: !seen.includes(skin.id) })),
      // 取り下げたスキンはもう一覧に無いので、名前は id から作る（名前は id の大文字にそろえている）
      withdrawn: withdrawn === null ? null : withdrawn.toUpperCase(),
    };
  }

  select(version: number, skinId: string): Settings {
    if (!this.#find(skinId)) throw new AppError('ERR-006');
    return this.#store.updateSettings(version, { skinId });
  }

  seen(): void {
    const { seen } = this.#store.getSkinMarks();
    this.#store.saveSkinMarks({ seen: [...new Set([...seen, ...this.#skins.map((s) => s.id)])], withdrawn: null });
  }

  #find(id: string): Skin | undefined {
    return this.#skins.find((s) => s.id === id);
  }
}
