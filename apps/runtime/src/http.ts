/** 外へつなぐ唯一の入口。転送先には従わず、時間を区切る。 */
export function request(url: string, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<Response> {
  return fetch(url, { headers, redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]) });
}

/**
 * 応答の本文を、上限まで読む。上限を超えたら読むのをやめて null（大きな応答でメモリを使い切らない）。
 * 失敗の応答（200 番台以外）も null。ただし anyStatus なら失敗の応答の本文も読む（OAuth の error を見るとき）。
 */
export async function readText(response: Response, maxBytes: number, anyStatus = false): Promise<string | null> {
  return (await readBytes(response, maxBytes, anyStatus))?.toString('utf8') ?? null;
}

/** readText と同じ決まりで、本文をそのままのバイト列で読む（配る Skills の zip） */
export async function readBytes(response: Response, maxBytes: number, anyStatus = false): Promise<Buffer | null> {
  if ((!response.ok && !anyStatus) || !response.body) return null;
  if (Number(response.headers.get('content-length') ?? 0) > maxBytes) {
    await response.body.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks);
}

/** フォームの形で送る（RE:IT アカウントの OAuth の端点へ。RFC 6749 4.1.3・6、RFC 7009） */
export function postForm(url: string, form: Record<string, string | readonly string[]>, signal?: AbortSignal): Promise<Response> {
  // 同じ名前を繰り返す項目（RFC 8707 の resource など）は配列で渡す
  const body = new URLSearchParams();
  for (const [name, value] of Object.entries(form)) for (const one of typeof value === 'string' ? [value] : value) body.append(name, one);
  return fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: body.toString(),
    signal: AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]),
  });
}

/** JSON を送る（SHISHOAI サービスへ）。本文に入れてよいものは contracts/service.ts の形で決まっている */
export function send(url: string, method: 'POST' | 'DELETE', body?: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(url, {
    method,
    redirect: 'error',
    ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    signal: AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]),
  });
}

/** JSON を POST する（鍵などの見出しを付ける）。8秒で打ち切る */
export function postJson(url: string, body: unknown, headers: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]),
  });
}

/** 運営が配る Skills を置き場に載せる（API-SKL-08、D-54）。大きいので時間を長めに取る。通行証は headers で渡す */
export function upload(url: string, body: unknown, headers: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { ...headers, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([AbortSignal.timeout(120_000), ...(signal ? [signal] : [])]),
  });
}

/** 鍵などの見出しを付けて、サービスの API を呼ぶ（FR-62）。本文があれば JSON で送る。8秒で打ち切る */
export function callJson(url: string, method: 'GET' | 'POST' | 'PATCH', body: unknown, headers: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  return fetch(url, {
    method,
    redirect: 'error',
    headers: { ...headers, accept: 'application/json', ...(body !== undefined && { 'content-type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal: AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]),
  });
}
