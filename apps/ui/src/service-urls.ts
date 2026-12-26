/** 会話の文から、作業空間で開けるサービスのリンクだけを取り出す（FR-16、D-70③）。開いてよいかは、殻がもう一度確かめる。 */
import type { ServiceId } from '#contracts/desktop-link';

export interface ServiceLink {
  service: ServiceId;
  name: string;
  /** 決めたオリジン。前方一致では比べない（似せた名前を通さない） */
  origin: string;
}
export interface FoundLink {
  service: ServiceId;
  name: string;
  url: string;
}

/** 文の中の URL らしい所。日本語の文や括弧が続いても、そこで切る */
const URLS = /https?:\/\/[\w\-.~:/?#[\]@!$&*+,;=%]+/g;
/** 1つの返事に出すボタンの数（並べすぎない） */
const MAX = 3;

export function serviceUrls(text: string, services: readonly ServiceLink[]): FoundLink[] {
  const found = new Map<string, FoundLink>();
  if (services.length === 0) return [];
  for (const [raw] of text.matchAll(URLS)) {
    // 文の終わりの点や、Markdown の閉じ括弧を URL に入れない
    const url = parse(raw.replace(/[\].,;:!?*]+$/, ''));
    const at = url && !url.username && !url.password ? services.find((s) => s.origin === url.origin) : undefined;
    if (url && at) found.set(url.href, { service: at.service, name: at.name, url: url.href });
    if (found.size === MAX) break;
  }
  return [...found.values()];
}
function parse(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}
