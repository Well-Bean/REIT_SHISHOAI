/** 画面の文言。文は resources/messages に置き、コードには番号だけを書く。 */
let table: Readonly<Record<string, string>> = {};

export function setMessages(messages: Readonly<Record<string, string>>): void {
  table = messages;
}

/** その番号の文言があるか。裏側から届く目印（理由など）は、知らない値のこともある */
export function hasText(id: string): boolean {
  return table[id] !== undefined;
}

export function t(id: string, params: Readonly<Record<string, string | number>> = {}): string {
  const text = table[id];
  if (text === undefined) throw new Error(`文言がありません: ${id}`);
  return text.replace(/\{([^}]+)\}/g, (_, name: string) => String(params[name] ?? ''));
}
