import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { CHANNEL, type ShishoaiBridge } from './bridge.ts';
import { draftChangeOf, isRequestId, topicOf } from './workspace-bridge.ts';
import { SERVICE_IDS, type ServiceId } from '#contracts/desktop-link';
import { sightOf } from '#contracts/panel-sight';

const bridge: ShishoaiBridge = {
  connection: () => ipcRenderer.invoke(CHANNEL.connection),
  pickFolder: () => ipcRenderer.invoke(CHANNEL.pickFolder),
  pickFiles: () => ipcRenderer.invoke(CHANNEL.pickFiles),
  copyText: (text) => ipcRenderer.invoke(CHANNEL.copyText, text),
  openGuide: (provider, page) => ipcRenderer.invoke(CHANNEL.openGuide, { provider, page }),
  pickSkillFile: () => ipcRenderer.invoke(CHANNEL.pickSkillFile),
  pickKeyBackup: (mode) => ipcRenderer.invoke(CHANNEL.pickKeyBackup, mode),
  openDownloadPage: (channel) => ipcRenderer.invoke(CHANNEL.openDownloadPage, channel),
  pathOf: (file) => webUtils.getPathForFile(file),
  openAccountPage: (url) => ipcRenderer.invoke(CHANNEL.openAccountPage, url),
  notify: (title, body) => ipcRenderer.invoke(CHANNEL.notify, { title, body }),
  watching: () => ipcRenderer.invoke(CHANNEL.watching),
  showService: (service, bounds) => ipcRenderer.invoke(CHANNEL.showService, { service, bounds }),
  hideService: () => ipcRenderer.invoke(CHANNEL.hideService),
  snapService: (next) => ipcRenderer.invoke(CHANNEL.snapService, next),
  openServiceUrl: (url, background) => ipcRenderer.invoke(CHANNEL.openServiceUrl, { url, background: background === true }),
  openServicePage: (service, page) => ipcRenderer.invoke(CHANNEL.openServicePage, { service, page }),
  retryService: (service) => ipcRenderer.invoke(CHANNEL.retryService, service),
  onServiceFailed: (listener) => {
    const receive = (_event: unknown, service: unknown, failed: unknown) => {
      const id = SERVICE_IDS.find((known) => known === service);
      if (id && typeof failed === 'boolean') listener(id, failed);
    };
    ipcRenderer.on(CHANNEL.serviceFailed, receive);
    return () => void ipcRenderer.removeListener(CHANNEL.serviceFailed, receive);
  },
  onServiceOpen: (listener) => {
    // 殻からの知らせは、サービスの名前だけを渡す（event は渡さない）
    const receive = (_event: unknown, service: unknown) => {
      if (typeof service === 'string') listener(service as Parameters<typeof listener>[0]);
    };
    ipcRenderer.on(CHANNEL.serviceOpen, receive);
    return () => void ipcRenderer.removeListener(CHANNEL.serviceOpen, receive);
  },
  tellService: (service, news) => ipcRenderer.invoke(CHANNEL.tellService, { service, news }),
  onWorkspaceKey: (listener) => {
    const receive = (_event: unknown, workspace: unknown) => {
      const known = (['shishoai', ...SERVICE_IDS] as const).find((id) => id === workspace);
      if (known) listener(known);
    };
    ipcRenderer.on(CHANNEL.workspaceKey, receive);
    return () => void ipcRenderer.removeListener(CHANNEL.workspaceKey, receive);
  },
  onWorkspaceRequest: (listener) => {
    // 決めた形の知らせだけを、写して渡す（event は渡さない）
    const receive = (_event: unknown, request: unknown) => {
      const r = (request ?? {}) as Record<string, unknown>;
      const service = SERVICE_IDS.find((id) => id === r['service']) as ServiceId | undefined;
      if (!service) return;
      if (r['kind'] === 'ai' && isRequestId(r['requestId'])) listener({ kind: 'ai', service, requestId: r['requestId'] });
      else if (r['kind'] === 'aiLink') listener({ kind: 'aiLink', service });
      else if (r['kind'] === 'draftSaved') {
        const change = draftChangeOf(r);
        if (change) listener({ kind: 'draftSaved', service, ...change });
      } else if (r['kind'] === 'aiPanel') {
        const topic = topicOf(r['topic']);
        if (topic) listener({ kind: 'aiPanel', service, topic });
      } else if (r['kind'] === 'screen') {
        const sight = sightOf(r['sight']);
        if (sight) listener({ kind: 'screen', service, sight });
      }
    };
    ipcRenderer.on(CHANNEL.workspaceRequest, receive);
    return () => void ipcRenderer.removeListener(CHANNEL.workspaceRequest, receive);
  },
  onLeaving: (keep) => {
    const receive = () => void keep().catch(() => {}).then(() => ipcRenderer.invoke(CHANNEL.left));
    ipcRenderer.on(CHANNEL.leaving, receive);
    return () => void ipcRenderer.removeListener(CHANNEL.leaving, receive);
  },
};
contextBridge.exposeInMainWorld('shishoai', bridge);
