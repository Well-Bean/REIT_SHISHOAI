/**
 * サービスが返すページ（ダウンロードページ・LP に差し込むダウンロードの部分・運営ダッシュボード）。スクリプトは使わない。
 * 差し込む値はすべて escape を通す。
 */
import { hasToolSets, type ServiceId } from '#contracts/desktop-link';
import type { ReleaseInfo } from '#contracts/service';
import { FUNNEL_STAGES, type ChannelFunnel, type FunnelStage, type SodateaiFunnel } from './sodateai-stats.ts';

export interface Kpi {
  id: string;
  label: string;
  numerator: number;
  denominator: number;
  target: number;
  /** 分母が5未満なら出さない（DBP-16） */
  value: number | null;
  /** 数字の出どころや、出せない理由（Phase 2 の KPI） */
  note?: string;
}
/** サービス別の人数（FR-23）。unset＝通行証が未設定、unreadable＝読めなかった、none＝読む口がまだ無い */
export interface ServiceFunnel {
  service: string;
  state: 'ok' | 'unset' | 'unreadable' | 'none';
  months: { month: string; channels: SodateaiFunnel['channels'] }[];
}
export interface DownloadRow {
  period: string;
  os: string;
  version: string;
  count: number | null;
}

const MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (c) => MAP[c]!);
}

const STYLE = `
  body { margin: 0; font: 15px/1.7 system-ui, sans-serif; color: #f4f1ff; background: #0b0620; }
  main { max-width: 860px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { font-size: 26px; margin: 0 0 4px; } h2 { font-size: 18px; margin: 32px 0 8px; }
  a { color: #ffd38a; } .muted { color: #b9b2d6; font-size: 13px; }
  .card { border: 1px solid #3a2f66; border-radius: 12px; padding: 16px 20px; margin: 12px 0; background: #15102e; }
  .button { display: inline-block; padding: 10px 20px; border-radius: 999px; background: #ffd38a; color: #1a1030; text-decoration: none; font-weight: 600; }
  code { word-break: break-all; font-size: 12px; color: #d8d2f0; }
  table { border-collapse: collapse; width: 100%; } th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #3a2f66; }
  ol { padding-left: 20px; }
`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escape(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

const TARGETS = [
  { target: 'mac-arm64', os: 'mac', arch: 'arm64', label: 'Mac（Apple シリコン：M1 以降）' },
  { target: 'mac-x64', os: 'mac', arch: 'x64', label: 'Mac（Intel）' },
  { target: 'windows-x64', os: 'windows', arch: 'x64', label: 'Windows 10・11（64ビット）' },
] as const;

/**
 * 専用モードの入口の印を付けた、保存するファイルの名前（FR-40、D-70④）。中身とハッシュは変わらない。
 * 印を読めるのは Windows のインストーラだけなので、ほかのファイルには付けない
 */
export function markedName(name: string, from: ServiceId | null): string {
  return from && /^SHISHOAI-Setup-[\w.-]+\.exe$/.test(name) ? name.replace(/\.exe$/, `-${from}.exe`) : name;
}

/** ダウンロードの部分の中身（ページと LP で同じ。SR-7：SHA-512 を載せる。D-19：署名なしの開き方を示す） */
function downloadBody(info: ReleaseInfo | null, channel: 'stable' | 'beta', heading: 'h1' | 'h2', from: ServiceId | null): string {
  const sub = heading === 'h1' ? 'h2' : 'h3';
  if (!info) return `<${heading}>SHISHOAI</${heading}><p>いまは配布の準備中です。少し時間をおいて開き直してください。</p>`;
  const query = channel === 'beta' ? '&amp;channel=beta' : '';
  const files = TARGETS.flatMap(({ target, os, arch, label }) => {
    const file = info.files?.[target];
    if (!file) return [];
    return [
      `<div class="card"><p><b>${escape(label)}</b></p><p><a class="button" href="/download/${os}?arch=${arch}${query}${os === 'windows' && from ? `&amp;from=${from}` : ''}">${escape(markedName(file.name, from))} をダウンロード</a></p>` +
        `<p class="muted">SHA-512（ファイルが途中で変わっていないかを確かめる値）</p><code>${escape(file.sha512)}</code></div>`,
    ];
  });
  // 置いていない OS の開き方は出さない（D-64：Mac 版は Windows 版のあとに出す）
  const has = (os: 'mac' | 'windows') => TARGETS.some((t) => t.os === os && info.files?.[t.target]);
  const openMac = `<${sub}>初めて開くとき（Mac）</${sub}>
     <p>SHISHOAI はコード署名をしていないため、最初の1回だけ Mac に止められます。</p>
     <ol><li>ダウンロードした dmg を開き、SHISHOAI を「アプリケーション」に入れます。</li>
     <li>SHISHOAI を開くと「開けません」と出るので、「完了」を押します。</li>
     <li>「システム設定」→「プライバシーとセキュリティ」を開き、下のほうの SHISHOAI の欄で「このまま開く」を押します。</li>
     <li>もう一度出る確認で「このまま開く」を押すと起動します。2回目からはそのまま開きます。</li></ol>`;
  const openWindows = `<${sub}>初めて開くとき（Windows）</${sub}>
     <ol><li>ダウンロードしたファイルを開くと「Windows によって PC が保護されました」と出ることがあります。</li>
     <li>「詳細情報」を押し、発行元が「不明な発行元」、ファイル名が上と同じであることを確かめて「実行」を押します。</li></ol>`;
  const check = [
    ...(has('mac') ? ['Mac はターミナルで <code>shasum -a 512 ファイル名</code>'] : []),
    ...(has('windows') ? ['Windows は PowerShell で <code>Get-FileHash ファイル名 -Algorithm SHA512</code>'] : []),
  ].join('、');
  return `<${heading}>SHISHOAI ${escape(info.version)}</${heading}>
     <p class="muted">${channel === 'beta' ? '先行版（新しい機能を早く試す系統）' : '安定版'}。あなたが契約している AI を、ふだんの仕事で使うためのアプリです。無料で使えます。</p>
     ${info.notes.length > 0 ? `<${sub}>変わったこと</${sub}><ul>${info.notes.map((n) => `<li>${escape(n)}</li>`).join('')}</ul>` : ''}
     <${sub}>ダウンロード</${sub}>${files.join('') || '<p>この系統の配布はまだありません。</p>'}
     ${has('windows') && !has('mac') ? '<p>Mac 版は準備中です。できあがったら、このページに出します。</p>' : ''}
     <p class="muted">同じ SHA-512 の値を、GitHub の Release のページにも載せています。ダウンロードしたファイルの値を、GitHub の側の値とも照らすと、片方が書き換えられていても気づけます。</p>
     <p class="muted">Windows 10 は、Microsoft のサポートが終わっています（2025年10月）。SHISHOAI は 22H2 で動きますが、安全のため Windows 11 で使うことをおすすめします。</p>
     ${has('mac') ? openMac : ''}
     ${has('windows') ? openWindows : ''}
     ${check ? `<${sub}>入れる前に確かめたいとき</${sub}>
     <p>${check} を実行し、上の値と同じか確かめてください。同じ値は、GitHub の SHISHOAI のリリースのページ（SHA512SUMS.txt）にも載せています。2か所の値が同じであることも確かめると、より確かです。</p>` : ''}
     <p class="muted">SHISHOAI は自動では入れ替わりません。新しい版があるときは、起動したときにお知らせします。</p>`;
}

/** ダウンロードページ（LP が無いとき・/download。API-UPD-06） */
export function downloadPage(info: ReleaseInfo | null, channel: 'stable' | 'beta', from: ServiceId | null = null): string {
  return page('SHISHOAI のダウンロード', downloadBody(info, channel, 'h1', from));
}

/**
 * LP に差し込むダウンロードの部分（D-59②）。見た目は LP の CSS 変数（--brand・--brand-deep など）に合わせ、無ければ AURORA の色にする。
 * 名前は .shishoai-dl の下だけに効かせ、LP の CSS を壊さない。
 */
const SECTION_STYLE = `
  .shishoai-dl { box-sizing: border-box; max-width: 860px; margin: 0 auto; padding: 48px 20px; font-size: 15px; line-height: 1.7; text-align: left; scroll-margin-top: 24px; }
  .shishoai-dl * { box-sizing: border-box; }
  .shishoai-dl h2 { font-size: 26px; margin: 0 0 8px; } .shishoai-dl h3 { font-size: 18px; margin: 28px 0 8px; }
  .shishoai-dl .muted { opacity: 0.75; font-size: 13px; }
  .shishoai-dl .card { border: 1px solid rgba(127, 240, 255, 0.25); border-radius: 16px; padding: 16px 20px; margin: 12px 0; background: rgba(255, 255, 255, 0.04); }
  .shishoai-dl .button { display: inline-block; max-width: 100%; padding: 12px 24px; border-radius: 999px; color: #fff; font-weight: 700; text-decoration: none; overflow-wrap: anywhere;
    background: linear-gradient(90deg, var(--brand-deep, #4a2fd6), var(--brand, #6D4CFF)); }
  .shishoai-dl code { word-break: break-all; font-size: 12px; }
  .shishoai-dl ol, .shishoai-dl ul { padding-left: 20px; }
`;
export function downloadSection(info: ReleaseInfo | null, channel: 'stable' | 'beta', from: ServiceId | null = null): string {
  return `<section id="download" class="shishoai-dl" aria-label="ダウンロード"><style>${SECTION_STYLE}</style>${downloadBody(info, channel, 'h2', from)}</section>`;
}

function percent(value: number | null): string {
  return value === null ? '—（5件未満）' : `${Math.round(value * 100)}%`;
}

/** 運営が配る Skills の1行（管理画面 SC-A2） */
export interface SkillRow {
  id: string;
  name: string;
  release: string;
  audience: 'all' | 'sodateai' | 'tsugimo';
  size: number;
  status: 'active' | 'stopped' | 'replaced';
  /** 道具の組の印（D-55） */
  tool_set_package: string | null;
  updated_at: number;
  updated_by: string;
}
const AUDIENCE_LABEL: Record<SkillRow['audience'], string> = { all: 'ログインした全員', sodateai: 'SODATEAI の有料契約', tsugimo: 'TSUGIMO の有料契約' };
const STATUS_LABEL: Record<SkillRow['status'], string> = { active: '配っている', stopped: '止めた', replaced: '新しい版に替わった' };

/**
 * 運営が配る Skills（SC-A1 の EV-04〜06、D-54⑥）。配る相手を変える・止める・配り直すだけ。
 * 中身を載せるのは運営の PC の SHISHOAI（署名はそこでだけ行う）なので、ここに載せる口は無い。
 */
export function skillsAdminPage(data: { email: string; rows: SkillRow[]; keyReady: boolean }): string {
  const day = (ms: number) => new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ');
  // 道具の組の印のある行は、道具の組を持つサービスにしか向けられない（D-55）
  const options = (current: SkillRow['audience'], toolSet: boolean) =>
    (Object.keys(AUDIENCE_LABEL) as SkillRow['audience'][])
      .filter((a) => !toolSet || hasToolSets(a))
      .map((a) => `<option value="${a}"${a === current ? ' selected' : ''}>${escape(AUDIENCE_LABEL[a])}</option>`).join('');
  const rows = data.rows
    .map((r) => {
      const audience =
        r.status === 'replaced'
          ? escape(AUDIENCE_LABEL[r.audience])
          : `<form method="post" action="/admin/skills/${escape(r.id)}"><input type="hidden" name="action" value="audience"><select name="audience" aria-label="${escape(r.name)} の配る相手">${options(r.audience, Boolean(r.tool_set_package))}</select> <button>変える</button></form>`;
      const action = r.status === 'active' ? ['stop', '止める'] : ['resume', 'この版を配る'];
      return (
        `<tr><td><b>${escape(r.name)}</b><br><span class="muted">${escape(r.release)}・${escape(Math.ceil(r.size / 1024))}KB</span>${r.tool_set_package ? `<br><span class="muted">道具の組：${escape(r.tool_set_package)}</span>` : ''}</td><td>${audience}</td>` +
        `<td>${escape(STATUS_LABEL[r.status])}<br><span class="muted">${escape(day(r.updated_at))}・${escape(r.updated_by)}</span></td>` +
        `<td><form method="post" action="/admin/skills/${escape(r.id)}"><input type="hidden" name="action" value="${action[0]}"><button>${escape(action[1])}</button></form></td></tr>`
      );
    })
    .join('');
  return page(
    'SHISHOAI 運営が配る Skills',
    `<h1>運営が配る Skills</h1><p class="muted">${escape(data.email)}・<a href="/admin">ダッシュボードへ</a></p>
     ${data.keyReady ? '' : '<div class="card"><p><b>署名の公開鍵がまだ置かれていません。</b>置くまでは Skills を受け取りません（docs/production.md）。</p></div>'}
     <p>新しい Skills と、中身を変えた版は、運営の PC の SHISHOAI の「運営として配る」から載せます。ここでは配る相手を変える・止める・前の版に戻すことだけができます。</p>
     ${rows ? `<table><thead><tr><th>Skills</th><th>配る相手</th><th>状態</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : '<p>まだ何も載せていません。</p>'}`,
  );
}

/** 運営ダッシュボード（FR-22・32）。会話・業務データは持たないので出せない */
/** 運営ダッシュボードで選べる期間と、ダウンロードを数える単位 */
export const ADMIN_RANGES = ['7d', '30d', '90d'] as const;
export const ADMIN_UNITS = ['day', 'week', 'month'] as const;
export type AdminRange = (typeof ADMIN_RANGES)[number];
export type AdminUnit = (typeof ADMIN_UNITS)[number];
const RANGE_LABEL: Record<AdminRange, string> = { '7d': '7日', '30d': '30日', '90d': '90日' };
const UNIT_LABEL: Record<AdminUnit, string> = { day: '日', week: '週', month: '月' };

/** 今の選択は太字、ほかはリンクにする */
function picker<T extends string>(label: string, values: readonly T[], names: Record<T, string>, current: T, href: (value: T) => string): string {
  const items = values.map((v) => (v === current ? `<b aria-current="true">${escape(names[v])}</b>` : `<a href="${escape(href(v))}">${escape(names[v])}</a>`));
  return `<p><span class="muted">${escape(label)}：</span>${items.join(' ・ ')}</p>`;
}

const STAGE_LABEL: Record<FunnelStage, string> = { registered: '登録', trialStarted: '体験開始', trialCompleted: '体験完了', paid: '有料へ移行' };
const CHANNEL_LABEL: Record<string, string> = { shishoai: 'SHISHOAI から', web: 'Web から' };
const FUNNEL_STATE: Record<Exclude<ServiceFunnel['state'], 'ok'>, string> = {
  unset: '数字を読む通行証が未設定です',
  unreadable: '数字を読めませんでした。時間をおいて開き直してください',
  none: 'まだ読めません（人数を返す口が、このサービスにまだありません）',
};
function funnelCard({ service, state, months }: ServiceFunnel): string {
  const cells = (row: ChannelFunnel) => FUNNEL_STAGES.map((stage) => `<td>${escape(row[stage] ?? '5人未満')}</td>`).join('');
  const note = (month: string, text: string) => `<tr><td>${escape(month)}</td><td colspan="5">${escape(text)}</td></tr>`;
  const rows = months
    .map(({ month, channels }) =>
      channels === null
        ? note(month, '読めませんでした')
        : channels === 'none'
          ? note(month, 'まだ集計がありません')
          : channels.map((row) => `<tr><td>${escape(month)}</td><td>${escape(CHANNEL_LABEL[row.channel] ?? row.channel)}</td>${cells(row)}</tr>`).join(''),
    )
    .join('');
  const table = `<table><thead><tr><th>月</th><th>どこから来たか</th>${FUNNEL_STAGES.map((stage) => `<th>${STAGE_LABEL[stage]}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>`;
  return `<div class="card"><p><b>${escape(service)}</b></p>${state === 'ok' ? table : `<p>${escape(FUNNEL_STATE[state])}</p>`}</div>`;
}

export function adminPage(data: { email: string; from: string; to: string; range: AdminRange; unit: AdminUnit; kpis: Kpi[]; services: ServiceFunnel[]; downloads: DownloadRow[] }): string {
  const kpis = data.kpis
    .map(
      (k) =>
        `<div class="card"><p><b>${escape(k.id)}</b> ${escape(k.label)}</p><p style="font-size:28px;margin:0">${escape(percent(k.value))} <span class="muted">目標 ${escape(Math.round(k.target * 100))}%</span></p>` +
        `<p class="muted">${escape(k.numerator)} / ${escape(k.denominator)}</p>` +
        (k.note ? `<p class="muted">${escape(k.note)}</p>` : '') +
        `</div>`,
    )
    .join('');
  const rows = data.downloads.map((r) => `<tr><td>${escape(r.period)}</td><td>${escape(r.os)}</td><td>${escape(r.version)}</td><td>${escape(r.count ?? '5未満')}</td></tr>`).join('');
  return page(
    'SHISHOAI 運営ダッシュボード',
    `<h1>SHISHOAI 運営ダッシュボード</h1><p class="muted">${escape(data.from)}〜${escape(data.to)}（日本時間）・${escape(data.email)}・<a href="/admin/skills">運営が配る Skills</a></p>
     ${picker('期間', ADMIN_RANGES, RANGE_LABEL, data.range, (range) => `/admin?range=${range}&unit=${data.unit}`)}
     <h2>普段使いの指標（計測に同意した端末だけ）</h2>${kpis}
     <h2>サービス別の人数</h2>
     <p class="muted">サービスが数えた、月ごとの人数です。5人未満は数を出しません。同じ人がいくつもの欄に入るので、サービスどうしやダウンロードの数と足しても、実際の人数にはなりません。</p>
     ${data.services.map(funnelCard).join('')}
     <h2>ダウンロード</h2>
     ${picker('単位', ADMIN_UNITS, UNIT_LABEL, data.unit, (unit) => `/admin?range=${data.range}&unit=${unit}`)}
     ${rows ? `<table><thead><tr><th>${escape(UNIT_LABEL[data.unit])}</th><th>OS</th><th>版</th><th>件数</th></tr></thead><tbody>${rows}</tbody></table>` : '<p>この期間のダウンロードはありません。</p>'}`,
  );
}
