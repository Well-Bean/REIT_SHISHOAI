/**
 * 運営からの設定（/operator.json、API-UPD-05）。起動時と1時間ごとに取り直す。取れないときは、前に取れた値のまま。
 * - サインイン方式を止める（中止基準1、AT-004）。初めは止めない
 * - Phase 1b を開けるサービス（D-53）と、Phase 2 を開けるか（D-56）。初めは閉じたまま。
 *   殻と Runtime が次の起動で読めるよう、変わったら onOpenGates で残す
 */
import type { ServiceId } from '#contracts/desktop-link';
import type { ProviderId } from '#contracts/dto';
import type { FieldIssue } from '#contracts/schema';
import { operatorConfig } from '#contracts/service';
import { readText, request } from './http.ts';
import type { OpenGates } from './open-services.ts';

const MAX_LENGTH = 16 * 1024;

export class OperatorConfig {
  readonly #url: string | null;
  readonly #onOpenGates: (gates: OpenGates) => void;
  #disabledSignin: readonly ProviderId[];
  #gates: OpenGates;

  constructor(
    url: string | null,
    initial: { disabledSignin?: readonly ProviderId[]; gates?: OpenGates; onOpenGates?: (gates: OpenGates) => void } = {},
  ) {
    this.#url = url;
    this.#disabledSignin = initial.disabledSignin ?? [];
    this.#gates = { services: [...(initial.gates?.services ?? [])].sort(), phase2: initial.gates?.phase2 ?? false };
    this.#onOpenGates = initial.onOpenGates ?? (() => {});
  }

  get disabledSignin(): readonly ProviderId[] {
    return this.#disabledSignin;
  }

  /** 運営が開けたサービス（次の起動から効く） */
  get openServices(): readonly ServiceId[] {
    return this.#gates.services;
  }

  /** 運営が Phase 2 を開けたか（次の起動から効く、D-56） */
  get openPhase2(): boolean {
    return this.#gates.phase2;
  }

  /** サインイン方式の停止が変わったら true（開けたものは次の起動から効くので、変わっても残すだけ） */
  async refresh(signal: AbortSignal): Promise<boolean> {
    if (!this.#url) return false;
    try {
      const response = await request(this.#url, {}, signal);
      const text = await readText(response, MAX_LENGTH);
      if (!text) return false;
      const issues: FieldIssue[] = [];
      const config = operatorConfig.parse(JSON.parse(text), '', issues);
      if (issues.length > 0) return false;
      const next: OpenGates = { services: [...new Set(config.openServices ?? [])].sort(), phase2: config.openPhase2 === true };
      if (next.services.join() !== this.#gates.services.join() || next.phase2 !== this.#gates.phase2) {
        this.#gates = next;
        this.#onOpenGates({ services: [...next.services], phase2: next.phase2 });
      }
      const signin = [...new Set(config.disabledSignin)].sort();
      if (signin.join() === [...this.#disabledSignin].sort().join()) return false;
      this.#disabledSignin = signin;
      return true;
    } catch {
      return false;
    }
  }
}
