/** Cloudflare Workers に置く入口。中身は app.ts にあり、ここは Workers の形に合わせるだけ。 */
import { handle, scheduled, type Env } from './app.ts';

const deps = { fetch: (input: string | URL | Request, init?: RequestInit) => fetch(input, init), now: () => Date.now() };

export default {
  fetch: (request: Request, env: Env) => handle(request, env, deps),
  scheduled: (_event: unknown, env: Env) => scheduled(env, deps),
};
