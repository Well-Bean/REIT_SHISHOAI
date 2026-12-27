/** 画面と Electron の殻の間の約束。preload が渡すのはこれだけ。 */
import type { ServiceId } from '#contracts/desktop-link';
import type { Entry, ProviderId, UsageMode } from '#contracts/dto';
import type { WorkspaceNews, WorkspaceRequest } from './workspace-bridge.ts';

/** AI Runtime の宛先 */
export interface RuntimeEndpoint {
  port: number;
  secret: string;
}
export interface ConnectionInfo extends RuntimeEndpoint {
  /** SODATEAI・TSUGIMO の作業空間を出すか（Phase 1b。開いているサービスが1つでもあれば true、D-53） */
  phase1b: boolean;
  /** 開いているサービス（D-53）。0.1.0 は運営が開けるまで空 */
  services: ServiceId[];
  /** 開いているサービスの、作業空間で開いてよいオリジン（会話のリンク、D-70③） */
  origins: Partial<Record<ServiceId, string>>;
  /** Phase 2 を出すか（D-56）。0.1.x は運営が開けるまで false */
  phase2: boolean;
  /** 入口の印（ダウンロードページから、OQ-24）。分からなければ unknown */
  entry: Entry;
}
export interface ShishoaiBridge {
  /** Runtime の用意ができるまで待つ。起動できなければ null */
  connection(): Promise<ConnectionInfo | null>;
  /** フォルダを選ぶ OS の画面を出す。やめたら null */
  pickFolder(): Promise<string | null>;
  /** AI に渡す資料を選ぶ OS の画面を出す（いくつでも）。やめたら空 */
  pickFiles(): Promise<string[]>;
  /** 文をクリップボードに入れる（本人が「写す」を押したとき）。長すぎれば false。クリップボードを読む口は持たない */
  copyText(text: string): Promise<boolean>;
  /** Skills の zip を選ぶ OS の画面を出す。やめたら null */
  pickSkillFile(): Promise<string | null>;
  /**
   * 運営の署名の鍵の控え（D-54）を書き出す場所（save）・読む場所（open）を選ぶ OS の画面を出す。やめたら null。
   * 書き出すときは同じ名前のファイルを選べない（上書きしない）
   */
  pickKeyBackup(mode: 'save' | 'open'): Promise<string | null>;
  /** 画面に落とされたファイルの、PC の中の場所 */
  pathOf(file: File): string;
  /** AI の公式の入れ方・更新のしかたを、既定のブラウザで開く */
  openGuide(provider: ProviderId, page?: GuidePage): Promise<void>;
  /** 公式のダウンロードページを既定のブラウザで開く（場所は殻が決める） */
  openDownloadPage(channel: 'stable' | 'beta'): Promise<void>;
  /**
   * RE:IT アカウントのログインの画面を既定のブラウザで開く（API-SVC-01）。場所は Runtime の account.login が返したもの。
   * 殻は、認証サービスのオリジンの https（試験のときは決めた宛先）でなければ開かない。開けなければ false
   */
  openAccountPage(url: string): Promise<boolean>;
  /** OS の通知を出す（F-APV-04）。押すと窓を前に出す。出せなければ false */
  notify(title: string, body: string): Promise<boolean>;
  /** 本人がこの窓を見ているか。サービスの画面を触っているときも true */
  watching(): Promise<boolean>;
  /**
   * 作業空間の場所に、そのサービスの Web 画面を出す（FR-14、D-51⑤）。場所は窓の中の CSS ピクセルの整数。
   * 画面は殻が決めたサービスのオリジンだけを開く。出せなければ false（Phase 1b の前は常に false）
   */
  showService(service: ServiceId, bounds: { x: number; y: number; width: number; height: number }): Promise<boolean>;
  /** 作業空間から離れたら隠す（中身は残す） */
  hideService(): Promise<void>;
  /**
   * いま出しているサービスの画面の写し（JPEG）。作業空間を切り替える演出の面に貼るだけに使い、保存しない。出していなければ null。
   * next は次に出すサービスで、殻が先に読み込みを始める
   */
  snapService(next: ServiceId | null): Promise<Uint8Array | null>;
  /** サービスの画面の中で、作業空間へ移るキー（⌘／Ctrl＋1〜3）が押されたとき。戻り値で聞くのをやめる */
  onWorkspaceKey(listener: (workspace: UsageMode) => void): () => void;
  /**
   * サービスのリンク（今日・会話のリンク）をその作業空間で開く。許したオリジンの URL でなければ false（約束6）。
   * background なら読み込むだけで作業空間を前に出さない（作業セットの関連の画面、FR-27）
   */
  openServiceUrl(url: string, background?: boolean): Promise<boolean>;
  /**
   * サービスの決まった画面を開く。場所は殻がサービスの定義から決める（画面は名前だけを渡す）。開けなければ false
   * - checkout：契約の画面を既定のブラウザで（FR-20）
   * - results：体験で作ったものの画面を作業空間で（FR-19）
   * - home：サービスの最初の画面を作業空間で（体験を続ける、D-69⑧。契約の画面は開かない）
   * - login：作業空間でそのまま画面のログインを始める（計画 C。道の無いサービスは false）
   */
  openServicePage(service: ServiceId, page: ServicePage): Promise<boolean>;
  /** 読み込めなかったサービスの画面を、同じ場所でもう一度読み込む（SC-05 EV-06）。読み終わるか、また失敗したら戻る */
  retryService(service: ServiceId): Promise<void>;
  /** サービスの画面を読み込めなかった（true）・読み込めた（false）とき。読み込めない間、殻はその画面を隠す。戻り値で聞くのをやめる */
  onServiceFailed(listener: (service: ServiceId, failed: boolean) => void): () => void;
  /** 殻がサービスの作業空間を前に出したいとき（もう一方のサービスへのリンク、ログインから戻ったとき）。戻り値で聞くのをやめる */
  onServiceOpen(listener: (service: ServiceId) => void): () => void;
  /**
   * 作業空間の画面が橋渡し（FR-33）で頼んできたとき。PC の AI に依頼を渡す（kind ai）か、AI とつなぐ画面を開く（kind aiLink）。
   * どのサービスからかは殻が確かめてある。戻り値で聞くのをやめる
   */
  onWorkspaceRequest(listener: (request: WorkspaceRequest) => void): () => void;
  /** 横の窓の AI がしたこと（開く画面・書いた下書きの版）を、サービスの画面に知らせる（FR-62）。渡せなければ false */
  tellService(service: ServiceId, news: WorkspaceNews): Promise<boolean>;
  /** 窓を閉じる・アプリを終える前に、書きかけを残させる。殻は keep が終わるのを少しだけ待ってから閉じる。戻り値で聞くのをやめる */
  onLeaving(keep: () => Promise<void>): () => void;
}
/** AI の公式のページ：入れ方・料金と申し込み */
export type GuidePage = 'install' | 'plans';
/** サービスの決まった画面の名前 */
export type ServicePage = 'checkout' | 'results' | 'login' | 'home';
/** 通知の文の長さの上限（題名・本文） */
export const NOTICE_MAX = { title: 64, body: 300 } as const;
/** 1回に写せる文の長さ */
export const COPY_MAX = 200_000;
export const CHANNEL = {
  connection: 'shishoai:connection',
  pickFolder: 'shishoai:pick-folder',
  pickFiles: 'shishoai:pick-files',
  copyText: 'shishoai:copy-text',
  openGuide: 'shishoai:open-guide',
  pickSkillFile: 'shishoai:pick-skill-file',
  pickKeyBackup: 'shishoai:pick-key-backup',
  openDownloadPage: 'shishoai:open-download-page',
  notify: 'shishoai:notify',
  watching: 'shishoai:watching',
  openAccountPage: 'shishoai:open-account-page',
  showService: 'shishoai:show-service',
  hideService: 'shishoai:hide-service',
  snapService: 'shishoai:snap-service',
  workspaceKey: 'shishoai:workspace-key',
  openServiceUrl: 'shishoai:open-service-url',
  openServicePage: 'shishoai:open-service-page',
  serviceOpen: 'shishoai:service-open',
  retryService: 'shishoai:retry-service',
  serviceFailed: 'shishoai:service-failed',
  workspaceRequest: 'shishoai:workspace-request',
  tellService: 'shishoai:tell-service',
  leaving: 'shishoai:leaving',
  left: 'shishoai:left',
} as const;
