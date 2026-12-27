/** API の処理。METHODS に足したら、ここにも足さないと型エラーになる。 */
import { PROVIDERS, type PushEvent } from '#contracts/dto';
import type { MethodName, ParamsOf, ResultOf } from '#contracts/methods';
import { AppError } from '#contracts/errors';
import { ulid } from '#core/ulid';
import type { AiConnections } from './ai-connections.ts';
import type { GitTrust } from './git-trust.ts';
import type { Checkpoints } from './checkpoints.ts';
import type { EventBus } from './event-bus.ts';
import type { Models } from './models.ts';
import type { Orchestrator } from './orchestrator.ts';
import type { SkinCatalog } from './skin-catalog.ts';
import type { Skills } from './skills.ts';
import { has, requireWritableFolder } from './paths.ts';
import { PRESETS } from './presets.ts';
import { linkClaudeMd, readRules, saveRules } from './rules.ts';
import type { Store } from './store.ts';
import type { TerminalOwner, Terminals } from './terminals.ts';
import type { Today } from './today.ts';
import type { Compare } from './compare.ts';
import type { Telemetry } from './telemetry.ts';
import type { Updates } from './updates.ts';
import type { Account } from './account.ts';
import type { ServiceClient } from './service-client.ts';
import type { AiGrants } from './ai-grants.ts';
import type { ServiceLinks } from './service-links.ts';
import type { OperatorSkills } from './operator-skills.ts';
import type { SkillOffers } from './skill-offers.ts';
import type { Support } from './support.ts';
import type { WorkTools } from './work-tools.ts';
import type { Workspace } from './workspace.ts';
import type { WeeklyReviews } from './weekly.ts';
import type { Usage } from './usage.ts';
import type { SkillMaker } from './skill-maker.ts';
import type { FirstRuns } from './first-runs.ts';
import type { PreviewFiles } from './preview.ts';
import type { Panels } from './panels.ts';
import type { WorkSets } from './work-sets.ts';
import type { Reflections } from './reflections.ts';

/** 1つの接続に見せる窓口 */
export interface Connection extends TerminalOwner {
  push(event: PushEvent): void;
  /** 前の購読をやめて置き換える */
  setSubscription(unsubscribe: () => void): void;
}

export type Handlers = {
  [M in MethodName]: (params: ParamsOf<M>, connection: Connection) => ResultOf<M> | Promise<ResultOf<M>>;
};

export function createHandlers(deps: {
  store: Store;
  bus: EventBus;
  orchestrator: Orchestrator;
  connections: AiConnections;
  models: Models;
  workspace: Workspace;
  checkpoints: Checkpoints;
  tools: WorkTools;
  terminals: Terminals;
  skills: Skills;
  skins: SkinCatalog;
  today: Today;
  compare: Compare;
  telemetry: Telemetry;
  updates: Updates;
  support: Support;
  gitTrust: GitTrust;
  account: Account;
  services: ServiceClient;
  links: ServiceLinks;
  grants: AiGrants;
  offers: SkillOffers;
  operator: OperatorSkills;
  weekly: WeeklyReviews;
  usage: Usage;
  maker: SkillMaker;
  workSets: WorkSets;
  reflections: Reflections;
  firstRuns: FirstRuns;
  panels: Panels;
  previews: PreviewFiles;
  /** 消した中身を、記録のファイルからも片づける。all は「会話を全部消す」のとき。失敗しても、消したことは変わらない */
  scrub: (all: boolean) => void;
  /** 運営が Phase 2 を開けているか（D-56）。閉じていれば Phase 2 の API は ERR-005 */
  phase2: boolean;
}): Handlers {
  const { store, bus, orchestrator, connections, models, workspace, checkpoints, tools, terminals, skills, skins, today, compare, telemetry, updates, support, gitTrust, account, services, links, grants, offers, operator, weekly, usage, maker, workSets, reflections, firstRuns, panels, previews, scrub, phase2 } = deps;
  const folderOf = (projectId: string) => store.getProject(projectId).folderPath;
  const phase2Only = () => {
    if (!phase2) throw new AppError('ERR-005');
  };

  const handlers: Handlers = {
    'events.subscribe': ({ threadIds = [], lastSeq = 0 }, connection) => {
      const wanted = new Set(threadIds);
      // 読み直しと購読の間に処理を挟まない（同期）ので、抜けも重なりも起きない
      for (const id of wanted) {
        for (let after = lastSeq; ; ) {
          const events = store.listEvents(id, after, 500);
          for (const data of events) connection.push({ type: 'threadEvent', data });
          if (events.length < 500) break;
          after = events.at(-1)!.seq;
        }
      }
      for (const data of store.listPendingApprovals()) connection.push({ type: 'approval', data });
      connection.setSubscription(
        bus.subscribe((event) => {
          if (event.type !== 'threadEvent' || wanted.has(event.data.threadId)) connection.push(event);
        }),
      );
      return { subscriptionId: ulid() };
    },
    'ai.status': () => ({ items: connections.list() }),
    'ai.doctor': async () => ({ items: await connections.doctor() }),
    'ai.install': ({ provider }) => {
      connections.install(provider);
      return { accepted: true };
    },
    'ai.signIn': ({ provider }) => {
      connections.signIn(provider);
      return { accepted: true };
    },
    'ai.setApiKey': async ({ provider, apiKey }) => ({ connection: await connections.setApiKey(provider, apiKey) }),
    'ai.setMethod': ({ provider, authMethod }) => ({ connection: connections.setMethod(provider, authMethod) }),
    'folder.inspect': ({ path }) => {
      const folder = requireWritableFolder(path);
      const used = store.findProjectByFolder(folder);
      return {
        inspection: {
          writable: true,
          git: has(folder, '.git'),
          agentsMd: has(folder, 'AGENTS.md'),
          claudeMd: has(folder, 'CLAUDE.md'),
          usedBy: used ? { id: used.id, name: used.name } : null,
        },
      };
    },
    // 運営のプリセットの下に、SODATEAI の道具の組から入れたひな形（D-63②）
    'presets.list': () => ({ items: [...PRESETS, ...store.listServicePresets().map(({ catalogName: _c, release: _r, ...p }) => p)] }),
    'firstRun.get': () => ({ run: firstRuns.get() }),
    'firstRun.save': (params) => ({ run: firstRuns.save(params) }),
    'firstRun.start': (params) => firstRuns.start(params),
    'firstRun.result': async () => ({ result: await firstRuns.result() }),
    'firstRun.finish': ({ version }) => ({ run: firstRuns.finish(version) }),
    'firstRun.skip': ({ version }) => ({ run: firstRuns.skip(version) }),
    'firstRun.restart': ({ version }) => ({ run: firstRuns.restart(version) }),
    'file.text': ({ threadId, path }) => ({ text: tools.readText(threadId, path) }),
    'folder.open': ({ threadId }) => {
      tools.openFolder(threadId);
      return { ok: true };
    },
    'file.preview': ({ threadId, path }) => {
      tools.preview(threadId, path);
      return { ok: true };
    },
    'project.create': (params) => {
      const project = workspace.createProject(params);
      // 「既存のフォルダで始める」を選んだ人には、初回の案内を続けて出さない（D-69⑥）
      firstRuns.leave();
      return { project };
    },
    'project.update': (params) => ({ project: workspace.updateProject(params) }),
    'project.delete': async (params) => {
      await firstRuns.settled();
      const mine = firstRuns.uses({ projectId: params.projectId });
      await workspace.deleteProject(params);
      if (mine) firstRuns.forget();
      previews.clear();
      scrub(false);
      return { ok: true };
    },
    'rules.read': ({ projectId }) => readRules(folderOf(projectId)),
    'rules.save': ({ projectId, body, etag }) => ({ etag: saveRules(folderOf(projectId), body, etag) }),
    'rules.linkClaudeMd': ({ projectId }) => {
      linkClaudeMd(folderOf(projectId));
      return { ok: true };
    },
    'models.refresh': async ({ provider }) => {
      await connections.refreshModels(provider);
      return models.list(provider);
    },
    'models.list': ({ provider }) => {
      // 待たせず、裏で取り直す。終わると 'models' で知らせる
      if (models.isOld(provider)) void connections.refreshModels(provider);
      return models.list(provider);
    },
    'settings.get': () => ({ settings: store.getSettings() }),
    'settings.update': ({ version, ...patch }) => {
      const settings = store.updateSettings(version, patch);
      orchestrator.startWaiting();
      return { settings };
    },
    'usage.init': ({ entry }) => {
      store.initUsage(entry);
      return { settings: store.getSettings() };
    },
    'usage.set': ({ version, modes }) => {
      store.setUsage(version, modes);
      return { settings: store.getSettings() };
    },
    'compare.start': async (params) => {
      gitTrust.require(folderOf(params.projectId));
      return { compare: await compare.start(params) };
    },
    'compare.get': async ({ compareId }) => ({ compare: await compare.get(compareId) }),
    'compare.adopt': async (params) => ({ compare: await compare.adopt(params) }),
    'compare.revert': async (params) => ({ compare: await compare.revert(params) }),
    'compare.merge': (params) => compare.merge(params),
    'compare.summarize': async (params) => ({ summary: await compare.summarize(params) }),
    'today.get': async ({ services: chosen }) => {
      const plan = await today.get(chosen ?? []);
      // 先週のふりかえりは奥に1枚（2.4.14）。Phase 2 を開けていなければ出さない（D-56）
      const card = phase2 ? weekly.card() : null;
      return card ? { ...plan, cards: [...plan.cards, card] } : plan;
    },
    'skills.draft': async (params) => {
      phase2Only();
      return { draft: await maker.draft(params) };
    },
    'skills.keepDraft': ({ text }) => {
      phase2Only();
      return { draft: maker.keep(text) };
    },
    'skills.getDraft': () => {
      phase2Only();
      return { kept: maker.kept() };
    },
    'skills.discardDraft': () => {
      // 消すことは閉じていてもできる
      maker.discard();
      return { ok: true as const };
    },
    'skills.tryDraft': async (params) => {
      phase2Only();
      return { answer: await maker.tryDraft(params) };
    },
    'skills.saveDraft': (params) => {
      phase2Only();
      return { items: maker.save(params) };
    },
    'usage.estimate': ({ threadId }) => {
      phase2Only();
      return { estimate: usage.estimate(store.getThread(threadId)) };
    },
    'usage.setLimit': ({ provider, limitUsd }) => {
      phase2Only();
      usage.setLimit(provider, limitUsd ?? null);
      return { ok: true };
    },
    'review.get': (params) => {
      phase2Only();
      const review = weekly.get(params);
      // KPI-15 の分母：SODATEAI を開けていて、ログインして、本人が開いたとき
      if (params.open && services.canSend('sodateai') && services.cached('sodateai')?.started === true && account.status().status === 'logged_in') telemetry.reviewOpened();
      return { review };
    },
    'review.summarize': async (params) => {
      phase2Only();
      return { summary: await weekly.summarize(params) };
    },
    'reflection.get': () => {
      phase2Only();
      return { prompt: reflections.current() };
    },
    'reflection.answer': async (params) => {
      phase2Only();
      await reflections.answer(params);
      return { ok: true as const };
    },
    'reflection.skip': ({ month }) => {
      phase2Only();
      reflections.skip(month);
      return { ok: true as const };
    },
    'consent.status': async () => {
      phase2Only();
      const links = await account.linkStatus();
      return { loggedIn: links !== null, links: links ?? [], manageUrl: account.linksPage };
    },
    'consent.history': ({ limit }) => {
      phase2Only();
      return { items: store.listSentRecords(limit ?? 50) };
    },
    'workset.list': async () => {
      phase2Only();
      return workSets.list();
    },
    'workset.save': async (params) => {
      phase2Only();
      return { workSet: await workSets.save(params) };
    },
    'workset.open': async ({ workSetId }) => {
      phase2Only();
      return workSets.open(workSetId);
    },
    'workset.delete': ({ workSetId, version }) => {
      // 消すことは閉じていてもできる（開け閉めでデータは消えないので、消す手段は残す）
      workSets.delete(workSetId, version);
      return { ok: true as const };
    },
    'review.markOwn': (params) => {
      phase2Only();
      return { review: weekly.markOwn(params) };
    },
    'review.sendToGrow': async (params) => {
      phase2Only();
      const sentAt = await weekly.sendToGrow(params);
      telemetry.reviewSent();
      return { sentAt };
    },
    'today.record': (params) => {
      const result = today.record(params);
      if (params.selectedKind) telemetry.todayPicked();
      return result;
    },
    'support.diagnostics': () => ({ items: support.diagnostics() }),
    'support.send': async ({ body, email, diagnostics }) => {
      await support.send(body, email, diagnostics);
      return { ok: true };
    },
    'data.summary': () => {
      const summary = store.dataSummary();
      const waiting = panels.drafts().reduce((sum, d) => sum + d.text.length, 0);
      return { ...summary, threads: { ...summary.threads, bytes: summary.threads.bytes + waiting } };
    },
    'data.delete': async ({ target, weekStart }) => {
      if (target === 'threads') {
        await firstRuns.settled();
        await workspace.deleteAllThreads();
        // 会話が1つも無くても、新しい会話の欄の書きかけが残っていることがある（D-70①）
        store.deleteDrafts();
        panels.forgetDrafts();
        // 書いた目的と依頼も会話の中身なので、一緒に消す（D-69⑥）
        firstRuns.forget();
        previews.clear();
        scrub(true);
      }
      else if (target === 'today') store.deleteTodayLogs();
      // 閉じていても消せる（開け閉めでデータは消えないので、消す手段は残す）
      else if (target === 'reviews') weekly.delete(weekStart);
      else if (target === 'worksets') store.deleteAllWorkSets();
      else {
        store.resetSettings();
        orchestrator.startWaiting();
      }
      return { ok: true };
    },
    'account.login': async ({ source }) => {
      const { url, done } = await account.begin(source);
      void done;
      return { url };
    },
    'account.logout': async () => {
      await account.logout();
      // 本体の接続も取り消す（別の人がログインしたときに前の人の接続を使わない）
      await links.clear();
      services.forget();
      offers.clear();
      return { ok: true };
    },
    'account.status': () => account.status(),
    'account.grantAi': ({ services: chosen, providers }) => {
      // 指定が無ければ、つながっている AI すべて（どちらも無ければ両方。置き場は2つの AI で同じ）
      const usable = connections.list().filter((c) => c.usable).map((c) => c.provider);
      return grants.begin(chosen, providers ?? (usable.length > 0 ? usable : PROVIDERS));
    },
    'account.revokeAi': async ({ service }) => {
      await grants.revoke(service);
      return { ok: true };
    },
    'account.grants': () => grants.state(),
    'service.status': async ({ service }) => ({ status: await services.status(service) }),
    'service.cached': ({ service }) => ({ status: services.cached(service) }),
    'service.link': ({ service }) => links.begin(service),
    'service.links': () => links.state(),
    'app.checkUpdate': () => updates.check(),
    'app.dismissUpdate': ({ version }) => {
      updates.dismiss(version);
      return { ok: true };
    },
    'telemetry.setConsent': async ({ consent }) => {
      await telemetry.setConsent(consent);
      return { settings: store.getSettings() };
    },
    'telemetry.requestDelete': async () => {
      await telemetry.requestDelete();
      return { ok: true };
    },
    'skins.list': () => skins.list(),
    'skin.set': ({ version, skinId }) => ({ settings: skins.select(version, skinId) }),
    'skins.seen': () => {
      skins.seen();
      return { ok: true };
    },
    'project.list': ({ limit = 50, cursor }) => store.listProjects(limit, cursor),
    'panel.get': ({ service }) => ({ panel: panels.get(service) }),
    'panel.set': ({ service, ...change }) => ({ panel: panels.set(service, change) }),
    'panel.start': async ({ service, topic }) => ({ thread: await panels.start(service, topic) }),
    'panel.leave': ({ service }) => ({ panel: panels.leave(service) }),
    'panel.keepDraft': ({ service, text }) => {
      panels.keepDraft(service, text);
      return { ok: true };
    },
    'panel.draftSaved': ({ service }) => {
      panels.draftSaved(service);
      return { ok: true };
    },
    'panel.screen': ({ service, sight }) => {
      panels.screen(service, sight);
      return { ok: true };
    },
    'panel.talk': ({ service, talk }) => {
      const ask = panels.talk(service, talk);
      if (ask) orchestrator.send(ask.threadId, ask.text, { auto: true });
      return { started: ask !== null };
    },
    'thread.create': async (params) => {
      // 作業ツリーを分けるには Git が要る。信頼していないと、分けずに作られてしまう
      if (params.worktree) gitTrust.require(folderOf(params.projectId));
      return { thread: await workspace.createThread(params) };
    },
    'thread.setModel': (params) => ({ thread: workspace.setModel(params) }),
    'thread.handoff': (params) => {
      const thread = workspace.handoff(params);
      firstRuns.handedOff(params.threadId, thread.id);
      return { thread };
    },
    'thread.inspect': ({ threadId }) => workspace.inspectThread(threadId),
    'thread.delete': async ({ threadId, removeWorktree = false }) => {
      await firstRuns.settled();
      const mine = firstRuns.uses({ threadId });
      await workspace.deleteThread(threadId, removeWorktree);
      if (mine) firstRuns.forget();
      previews.clear();
      scrub(false);
      return { ok: true };
    },
    'thread.send': ({ threadId, text }) => {
      const turnNo = orchestrator.send(threadId, text);
      telemetry.chatSent();
      return { turnNo };
    },
    'thread.reuse': ({ threadId }) => workspace.reuse(threadId),
    'thread.setClosed': ({ threadId, closed }) => ({ thread: workspace.setClosed(threadId, closed) }),
    'draft.list': () => ({ items: store.listDrafts(), panels: panels.drafts() }),
    'draft.save': ({ projectId, threadId, text }) => {
      store.getProject(projectId);
      if (threadId && store.getThread(threadId).projectId !== projectId) throw new AppError('ERR-006');
      store.saveDraft({ projectId, threadId: threadId ?? null, text });
      return { ok: true };
    },
    'thread.stop': async ({ threadId }) => {
      await orchestrator.stop(threadId);
      return { ok: true };
    },
    'thread.open': ({ threadId, afterSeq = 0, limit = 200 }) => {
      const before = store.getThread(threadId);
      const thread = before.unread ? store.patchThread(threadId, { unread: false }) : before;
      if (before.unread) bus.publish({ type: 'thread', data: thread });
      return { thread, events: store.listEvents(threadId, afterSeq, limit) };
    },
    'changes.get': async ({ threadId, turnNo }) => ({ files: await checkpoints.changes(threadId, turnNo), turns: checkpoints.turns(threadId) }),
    'changes.revert': async ({ threadId, turnNo }) => ({ files: await tools.revert(threadId, turnNo) }),
    'file.openInEditor': ({ threadId, path }) => {
      tools.openFile(threadId, path);
      return { ok: true };
    },
    'git.trust': ({ projectId, threadId, fingerprint }) => {
      // 画面に出したときと中身が変わっていたら覚えない。次の操作で、もう一度聞く。
      // 聞いたのが作業ツリーを分けた会話なら、その場所で確かめ直す（もとのフォルダとは鍵が違うことがある）
      const thread = threadId ? store.getThread(threadId) : null;
      if (!(thread?.projectId === projectId && gitTrust.trust(thread.workPath, fingerprint))) gitTrust.trust(folderOf(projectId), fingerprint);
      return { ok: true };
    },
    'git.status': async ({ threadId }) => ({ status: await tools.gitStatus(threadId) }),
    'git.branch': async ({ threadId, name, create = false }) => {
      await tools.switchBranch(threadId, name, create);
      return { ok: true };
    },
    'git.suggestMessage': async ({ threadId }) => ({ message: await tools.suggestMessage(threadId) }),
    'git.commit': async ({ threadId, message }) => ({ commit: await tools.commit(threadId, message) }),
    'git.push': async ({ threadId, remote, branch }) => {
      await tools.push(threadId, remote, branch);
      return { ok: true };
    },
    'thread.setPane': (params) => ({ thread: workspace.setPane(params) }),
    'terminal.open': ({ threadId, size }, connection) => ({ terminalId: terminals.open(threadId, size, connection) }),
    'terminal.close': async ({ terminalId }, connection) => {
      await terminals.close(terminalId, connection);
      return { ok: true };
    },
    'terminal.write': ({ terminalId, data }, connection) => {
      terminals.write(terminalId, data, connection);
      return { ok: true };
    },
    'terminal.resize': ({ terminalId, size }, connection) => {
      terminals.resize(terminalId, size, connection);
      return { ok: true };
    },
    'terminal.ack': ({ terminalId, received }, connection) => {
      terminals.ack(terminalId, received, connection);
      return { ok: true };
    },
    'skills.list': () => ({ items: skills.list() }),
    'skills.inspect': ({ path }) => ({ preview: skills.inspect(path) }),
    'skills.install': ({ path, items, providers }) => ({ items: skills.install({ path, items, providers }) }),
    'skills.remove': ({ name, providers }) => ({ items: skills.remove(name, providers) }),
    'skills.offers': ({ refresh }) => (refresh ? offers.check() : offers.state()),
    'skills.receive': ({ id }) => offers.receive(id),
    'operator.state': () => operator.state(),
    'operator.createKey': ({ password, backupPath }) => ({ state: operator.createKey(password, backupPath) }),
    'operator.restoreKey': ({ password, backupPath }) => ({ state: operator.restoreKey(password, backupPath) }),
    'operator.setAccess': ({ clientId, clientSecret }) => ({ state: operator.setAccess(clientId, clientSecret) }),
    'operator.setNames': ({ names }) => ({ state: operator.setNames(names) }),
    'operator.publish': ({ name, audience, release, toolSetPackage }) => operator.publish(name, audience, release, toolSetPackage),
    'approval.respond': ({ approvalId, decision, rememberInThread = false }) => {
      orchestrator.respond(approvalId, decision, rememberInThread);
      return { ok: true };
    },
  };
  return handlers;
}
