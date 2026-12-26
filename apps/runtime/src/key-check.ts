/** API キーが使えるかを、提供元に1回だけ確かめる。キーを送る先は CliSpec の keyCheck にある提供元だけ。 */
import { request } from './http.ts';

export type CheckKey = (request: { url: string; headers: Record<string, string> }) => Promise<'ok' | 'refused' | 'no_permission'>;

export const checkKey: CheckKey = async ({ url, headers }) => {
  const response = await request(url, headers);
  await response.body?.cancel();
  if (response.ok) return 'ok';
  if (response.status === 401) return 'refused';
  if (response.status === 403) return 'no_permission';
  throw new Error(`key check failed: ${response.status}`);
};
