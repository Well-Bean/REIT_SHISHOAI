/**
 * 試験の部品：SHISHOAI 本体とサービスの接続（D-58②）を作る。偽の認証サービスは本体の接続をすぐ許可する（autoApproveLinks）。
 */
import type { ServiceId, ServiceRegistry } from '#contracts/desktop-link';
import { Logger } from '#core/logger';
import type { Account } from '#runtime/account';
import { MemorySecretStore, type SecretStore } from '#runtime/secret-store';
import { ServiceLinks } from '#runtime/service-links';
import type { RpcClient } from '../../apps/ui/src/rpc-client.ts';

export function makeLinks(account: Account, registry: ServiceRegistry, options: { secrets?: SecretStore; log?: Logger; now?: () => number } = {}): ServiceLinks {
  return new ServiceLinks({
    account,
    registry,
    secrets: options.secrets ?? new MemorySecretStore(),
    deviceName: () => 'test-pc',
    log: options.log ?? new Logger(() => {}),
    publish: () => {},
    ...(options.now && { now: options.now }),
  });
}

/** つなぐ（本人がブラウザで「つなぐ」を押した）まで待つ */
export async function link(links: ServiceLinks, ...ids: ServiceId[]): Promise<void> {
  for (const id of ids) {
    await links.begin(id);
    for (let i = 0; i < 200 && !links.linked(id); i++) await new Promise((r) => setTimeout(r, 10));
    if (!links.linked(id)) throw new Error(`${id} とつなげませんでした`);
  }
}

/** RPC で SHISHOAI 本体とサービスをつなぎ、つながるまで待つ（偽の認証サービスはすぐ許可する） */
export async function linkByRpc(client: RpcClient, ...ids: ServiceId[]): Promise<void> {
  for (const service of ids) await client.call('service.link', { service });
  for (let i = 0; i < 200; i++) {
    const { linked } = await client.call('service.links', {});
    if (ids.every((id) => linked.includes(id))) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('つなげませんでした');
}
