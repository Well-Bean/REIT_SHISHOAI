/**
 * 作業空間の画面（サービスの Web）の preload（FR-33、SODATEAI 要件 v2.18 D86 (1)）。
 * 殻は、橋渡しを使うと定義したサービスの画面にだけこれを渡す。渡すのは window.shishoaiWorkspace の決まった操作だけ。
 * 依頼の ID の形はここでも確かめ、殻（main.ts）でも確かめる。
 */
import { contextBridge, ipcRenderer } from 'electron';
import { SERVICE_IDS, type ServiceId } from '#contracts/desktop-link';
import { sightOf } from '#contracts/panel-sight';
import { draftChangeOf, isRequestId, newsOf, topicOf, WORKSPACE_ARG, WORKSPACE_BRIDGE_VERSION, WORKSPACE_CHANNEL, type DraftChange, type ShishoaiWorkspace, type ShowScreen } from './workspace-bridge.ts';

const named = process.argv.find((arg) => arg.startsWith(WORKSPACE_ARG))?.slice(WORKSPACE_ARG.length);
const service = (SERVICE_IDS as readonly string[]).find((id) => id === named) as ServiceId | undefined;

/** 殻が断ったとき（作業空間が隠れている・窓が見られていない・形が違う）は false にする。理由は画面に渡さない */
const ask = (channel: string, arg?: unknown): Promise<boolean> => ipcRenderer.invoke(channel, arg).then((ok: unknown) => ok === true, () => false);

/** 殻からの知らせの受け口。聞き始める前に届いた最後の1つは取っておく（画面を読み込んでいる途中に AI が書いたとき） */
class News<T> {
  readonly #listeners = new Set<(news: T) => void>();
  #kept: T | null = null;
  send(news: T): void {
    if (this.#listeners.size === 0) this.#kept = news;
    for (const listener of this.#listeners) listener(news);
  }
  listen(listener: (news: T) => void): () => void {
    this.#listeners.add(listener);
    if (this.#kept) listener(this.#kept);
    this.#kept = null;
    return () => void this.#listeners.delete(listener);
  }
}

if (service) {
  const shows = new News<ShowScreen>();
  const changes = new News<DraftChange>();
  ipcRenderer.on(WORKSPACE_CHANNEL.news, (_event, raw: unknown) => {
    const news = newsOf(raw);
    if (news?.kind === 'show') shows.send({ screen: news.screen, id: news.id });
    else if (news) changes.send({ draftId: news.draftId, version: news.version });
  });
  const workspace: ShishoaiWorkspace = Object.freeze({
    version: WORKSPACE_BRIDGE_VERSION,
    service,
    requestAi: async (requestId: string) => isRequestId(requestId) && ask(WORKSPACE_CHANNEL.requestAi, requestId),
    openAiLink: () => ask(WORKSPACE_CHANNEL.openAiLink),
    onShow: (listener: (show: ShowScreen) => void) => shows.listen(listener),
    onDraftChanged: (listener: (change: DraftChange) => void) => changes.listen(listener),
    draftSaved: async (draftId: string, version: number) => {
      const change = draftChangeOf({ draftId, version });
      return change !== null && ask(WORKSPACE_CHANNEL.draftSaved, change);
    },
    openAiPanel: async (topic?: unknown) => {
      const known = topicOf(topic);
      return known !== null && ask(WORKSPACE_CHANNEL.openAiPanel, known);
    },
    tellScreen: async (raw: unknown) => {
      const sight = sightOf(raw);
      return sight !== null && ask(WORKSPACE_CHANNEL.screen, sight);
    },
  });
  contextBridge.exposeInMainWorld('shishoaiWorkspace', workspace);
}
