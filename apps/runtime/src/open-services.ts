/**
 * 運営が開けたもの（D-53・D-56）の写し。AI Runtime が /operator.json を取り直して書き、殻と Runtime が起動のときに読む。
 * - openServices：Phase 1b を開けたサービス（D-53）
 * - openPhase2：Phase 2 を開けたか（D-56）。開けても、使うサービスが閉じている機能は出さない
 * 起動の途中で開け閉めすると画面と戻り先の登録がずれるので、変わったら次の起動から効かせる。
 * 置き場はアプリのデータの場所（shishoai.db の隣）。壊れている・無いときは、どれも閉じたまま。
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SERVICE_IDS, type ServiceId } from '#contracts/desktop-link';

export const OPEN_SERVICES_FILE = 'open-services.json';
const MAX_LENGTH = 1024;

/** 運営が開けたもの。どれも閉じているのが初めの値 */
export interface OpenGates {
  services: ServiceId[];
  phase2: boolean;
}

export const CLOSED: Readonly<OpenGates> = Object.freeze({ services: [], phase2: false });

export function readOpenGates(dir: string): OpenGates {
  try {
    const text = readFileSync(join(dir, OPEN_SERVICES_FILE), 'utf8');
    if (text.length > MAX_LENGTH) return { ...CLOSED, services: [] };
    const value = JSON.parse(text) as { openServices?: unknown; openPhase2?: unknown } | null;
    const list = value?.openServices;
    return {
      services: Array.isArray(list) ? SERVICE_IDS.filter((id) => list.includes(id)) : [],
      // true だけを開けたとみなす（文字や数は閉じたまま）
      phase2: value?.openPhase2 === true,
    };
  } catch {
    return { services: [], phase2: false };
  }
}

export function readOpenServices(dir: string): ServiceId[] {
  return readOpenGates(dir).services;
}

export function readOpenPhase2(dir: string): boolean {
  return readOpenGates(dir).phase2;
}

export function writeOpenGates(dir: string, gates: OpenGates): void {
  const file = join(dir, OPEN_SERVICES_FILE);
  const temp = `${file}.tmp`;
  writeFileSync(temp, JSON.stringify({ openServices: SERVICE_IDS.filter((id) => gates.services.includes(id)), openPhase2: gates.phase2 }));
  renameSync(temp, file);
}

/** 開けるサービスだけを書き直す（Phase 2 の値は写しのまま残す） */
export function writeOpenServices(dir: string, services: readonly ServiceId[]): void {
  writeOpenGates(dir, { services: [...services], phase2: readOpenPhase2(dir) });
}
