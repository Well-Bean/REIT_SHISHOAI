import { setMessages } from '#ui-kit/messages';
import { applySkin, type SkinColors } from '#ui-kit/skin';
import type { ShishoaiBridge } from '../../desktop/src/bridge.ts';
import { AppError } from '#contracts/errors';
import messages from '../../../resources/messages/ja.json' with { type: 'json' };
import aurora from '../../../resources/skins/aurora.json' with { type: 'json' };
import { AppShell } from './app-shell.ts';
import { AppStore } from './app-store.ts';
import { followSkin } from './appearance.ts';
import { RpcClient } from './rpc-client.ts';

const bridge = (window as unknown as { shishoai: ShishoaiBridge }).shishoai;

setMessages(messages);
applySkin(aurora as SkinColors);

const store = new AppStore();
store.watchAttention({ notify: (title, body) => bridge.notify(title, body), watching: () => bridge.watching() });
store.useAccountPage((url) => bridge.openAccountPage(url));
const rpc = new RpcClient({
  connect: async () => {
    const info = await bridge.connection();
    if (!info) throw new AppError('ERR-013');
    store.setLaunch({ phase1b: info.phase1b, services: info.services, origins: info.origins, phase2: info.phase2, entry: info.entry });
    return { socket: new WebSocket(`ws://127.0.0.1:${info.port}`), secret: info.secret };
  },
  onEvent: (event) => store.receive(event),
  onState: (state) => store.setConnection(state),
});
store.attach(rpc);
followSkin(store);

const shell = new AppShell();
shell.model = {
  store,
  pickFolder: () => bridge.pickFolder(),
  pickFiles: () => bridge.pickFiles(),
  copyText: (text) => bridge.copyText(text),
  openGuide: (provider, page) => bridge.openGuide(provider, page),
  openDownloadPage: (channel) => bridge.openDownloadPage(channel),
  pickSkillFile: () => bridge.pickSkillFile(),
  pickKeyBackup: (mode) => bridge.pickKeyBackup(mode),
  pathOf: (file) => bridge.pathOf(file),
  inspect: async (path) => (await rpc.call('folder.inspect', { path })).inspection,
  showService: (service, area) => bridge.showService(service, area),
  hideService: () => bridge.hideService(),
  snapService: (next) => bridge.snapService(next),
  onWorkspaceKey: (listener) => bridge.onWorkspaceKey(listener),
  openServiceUrl: (url, background) => bridge.openServiceUrl(url, background),
  openServicePage: (service, page) => bridge.openServicePage(service, page),
  retryService: (service) => bridge.retryService(service),
  onServiceFailed: (listener) => bridge.onServiceFailed(listener),
  onServiceOpen: (listener) => bridge.onServiceOpen(listener),
  onWorkspaceRequest: (listener) => bridge.onWorkspaceRequest(listener),
  onLeaving: (keep) => bridge.onLeaving(keep),
  tellService: (service, news) => bridge.tellService(service, news),
};
document.body.append(shell);

await rpc.connect().catch(() => store.setConnection('lost'));
