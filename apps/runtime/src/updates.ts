/**
 * 新しい版の案内（FR-1、F-UPD-01、D-19）。自動では入れ替えず、知らせるだけ。
 * 開く先（ダウンロードページ）は Electron が決めた公式の場所だけで、配った情報に書かれた場所は使わない。
 */
import type { UpdateInfo } from '#contracts/dto';
import type { FieldIssue } from '#contracts/schema';
import { compareVersions, releaseInfo } from '#contracts/service';
import { readText, request } from './http.ts';
import type { Store } from './store.ts';

const MAX_LENGTH = 16 * 1024;

export class Updates {
  readonly #store: Store;
  readonly #siteUrl: string | null;
  readonly #version: string;
  /** 「あとで」を押した版。この起動の間だけ覚え、次の起動でまた出す（SC-15 EV-08、AT-001） */
  #dismissed: string | null = null;

  constructor(deps: { store: Store; siteUrl: string | null; version: string }) {
    this.#store = deps.store;
    this.#siteUrl = deps.siteUrl;
    this.#version = deps.version;
  }

  /** API-UPD-01。つながらない・壊れた情報なら null（起動を止めない） */
  async check(signal?: AbortSignal): Promise<{ current: string; update: UpdateInfo | null }> {
    const current = this.#version;
    if (!this.#siteUrl) return { current, update: null };
    const channel = this.#store.getSettings().updateChannel;
    try {
      const response = await request(`${this.#siteUrl}/releases/${channel}/latest.json`, {}, signal);
      const text = await readText(response, MAX_LENGTH);
      if (!text) return { current, update: null };
      const issues: FieldIssue[] = [];
      const info = releaseInfo.parse(JSON.parse(text), '', issues);
      if (issues.length > 0 || compareVersions(info.version, current) <= 0) return { current, update: null };
      const critical = info.minSupported !== undefined && compareVersions(current, info.minSupported) < 0;
      if (!critical && this.#dismissed === info.version) return { current, update: null };
      return { current, update: { version: info.version, notes: info.notes, critical, channel } };
    } catch {
      return { current, update: null };
    }
  }

  /** API-UPD-02。「あとで」：この版は次の起動まで出さない */
  dismiss(version: string): void {
    this.#dismissed = version;
  }
}
