/**
 * AI のほうから話しかけるときの、きっかけの文（FR-62、D-76②④、API-PNL-04）。
 * 会話には本人の文として出さない。右の画面の番号と段階だけから作り、本人の書いた文は入れない（SR-15）。
 */
import type { PanelTalk } from '#contracts/dto';
import { lookOf, placeOf, type PanelLook, type PanelPlace, type PanelSight } from '#contracts/panel-sight';

const ASK = '聞くときは ask_choices を1度だけ使う。';
const FACTS = '本人が言っていない事実は足さない。';

/** 画面を開いた・質問が変わったとき */
const LOOK: Record<PanelLook, string> = {
  'SC-04': `本人がホームを開いた。今日は何を楽にしたいかを ask_choices で聞く。find_materials の making に作りかけがあれば、その続きも答えに入れる。`,
  'SC-05.answer': `右に新しい質問が出た。read_screen でいまの質問を読み、何を答えればよいかを1文で話しかける。右に候補が出ていれば、それを選べばよいと言う。まだ右には書かない。問いも出さない。`,
  'SC-06': `本人が、使ったことを記録する画面を開いた。「迷ったら、一緒に思い出しましょう」と1文だけ話しかける。右には書かない。問いも出さない。`,
  'SC-08': `本人が成長の画面を開いた。知りたいことを ask_choices で聞く。答えは「次にすること」「できたこと」「使ったことの記録」。`,
  'SC-14.ideas': `本人が工房を開いた。右に出ている案が合わなければ一緒に選べると、1文だけ話しかける。右には書かない。問いも出さない。`,
};

/** 「迷ったら、AI と一緒に…」を押したとき */
const HELP: Partial<Record<PanelPlace, string>> = {
  'SC-05.answer': `本人が、いまの質問で迷っている。read_screen で質問を読み、もっと答えやすい聞き方にして聞く。${ASK}答えが届いたら、いまの質問の答えだけを右に書く。`,
  'SC-06': `本人が、使ったことを思い出したい。まず「だれに渡しましたか？」、次に「渡して、どうなりましたか？」のように、1度に1つずつ聞く。${ASK}2つとも答えが届いたら、usage_report の下書きに scene と reaction を書く。${FACTS}`,
  'SC-08': `本人が、成長の画面で次に何をすればよいか迷っている。次にすることを1つだけ、理由を1文付けて伝える。`,
  'SC-14': `本人が、工房で何を作るか迷っている。最近、時間がかかった仕事を聞く。${ASK}答えが届いたら、find_materials で材料を探し、合う案を1つだけ alchemy の下書きに書く。作りかけがあれば、それを直す。`,
};

const cue = (what: string) => `本人が、右の画面で「${what}」を押した。read_screen と read_draft で読み、いまの項目だけを直して右に書く。${FACTS}返事は1文。`;
const CUES: Record<Exclude<PanelTalk, 'look' | 'help'>, string> = {
  another: `${cue('別の案にする')}前と違う内容にする。何が違うか分からなければ、書かずに1つ聞く。${ASK}`,
  tidy: `本人が、いまの項目を自分の言葉で書いた。read_draft で読み、意味を変えずに、読みやすい文に整えて右に書く。${FACTS}言葉づかいは本人のものを残す。もう読みやすければ、何も書かない。返事は「整えました」のような1文だけ。`,
  short: `${cue('短く')}大事なことを残して、半分くらいの長さにする。`,
  easy: `${cue('やさしく')}はじめて読む人にも分かる言葉にする。`,
  example: `${cue('例を足す')}例は、本人の答えや材料にあるものだけを使う。無ければ、書かずに1つ聞く。${ASK}`,
};

/** 話しかけることが無ければ null */
export function talkText(talk: PanelTalk, sight: PanelSight | null): string | null {
  if (talk === 'look') {
    const look = sight && lookOf(sight);
    return look && LOOK[look];
  }
  if (talk !== 'help') return CUES[talk];
  const place = sight && placeOf(sight);
  return (place && (HELP[place] ?? HELP[place.split('.')[0] as PanelPlace])) ?? `本人が、右の画面で迷っている。read_screen でいまの画面を読み、次にすることを1つだけ伝える。${ASK}`;
}
