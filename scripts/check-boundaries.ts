/** 共通の入口を通らない書き方を見つけて止める。決まりを足すときは RULES に1行足す。 */
import { globSync, readFileSync } from 'node:fs';

interface Rule {
  why: string;
  pattern: RegExp;
  in: RegExp;
  except?: RegExp;
}

const UI = /^(apps\/ui|packages\/ui-kit)\//;
const CODE = /^(apps|packages)\//;

const RULES: Rule[] = [
  { why: 'SQLite は database.ts だけが使う', pattern: /['"]node:sqlite['"]/, in: CODE, except: /^apps\/runtime\/src\/database\.ts$/ },
  { why: '子プロセスは process-manager.ts だけが作る', pattern: /['"](node:)?child_process['"]/, in: CODE, except: /^apps\/runtime\/src\/process-manager\.ts$/ },
  { why: 'ターミナルは terminals.ts だけが作る', pattern: /['"]node-pty['"]/, in: CODE, except: /^apps\/runtime\/src\/terminals\.ts$/ },
  { why: 'xterm は terminal-view.ts だけが使う', pattern: /['"]@xterm\//, in: CODE, except: /^apps\/ui\/src\/parts\/terminal-view\.ts$/ },
  { why: '画面は Node.js と Electron を使わない', pattern: /from ['"](node:|electron['"]|ws['"]|#runtime|#providers)/, in: UI },
  { why: '共通の型と部品は Node.js に依存しない', pattern: /from ['"](node:|electron['"])/, in: /^packages\/(core|contracts)\// },
  { why: 'UI の基本クラスはアプリの中身を知らない', pattern: /from ['"](#contracts|#runtime|.*apps\/)/, in: /^packages\/ui-kit\// },
  { why: 'Runtime は Electron に依存しない', pattern: /from ['"]electron['"]/, in: /^(apps\/runtime|packages)\// },
  { why: 'HTML を文字列から作らない', pattern: /\.(inner|outer)HTML\b|insertAdjacentHTML|document\.write|setHTMLUnsafe|DOMParser|\beval\(|new Function\(/, in: CODE },
  { why: '外へは http.ts だけがつなぐ（サービスは outbound.ts・access.ts・account-token.ts・plan-check.ts・sodateai-stats.ts）', pattern: /\bfetch\(|XMLHttpRequest|EventSource/, in: CODE, except: /^apps\/(runtime\/src\/http|cloud\/src\/(outbound|access|account-token|plan-check|sodateai-stats|worker))\.ts$/ },
  { why: 'サービスは Node.js と Electron に依存しない（Workers で動かす）', pattern: /from ['"](node:|electron['"]|ws['"]|#runtime|#providers)/, in: /^apps\/cloud\// },
  { why: 'ログは Logger を通す', pattern: /\bconsole\./, in: CODE, except: /^apps\/runtime\/src\/main\.ts$/ },
  { why: '色はスキンの変数を使う', pattern: /#[0-9a-f]{6}\b|\brgba?\(/i, in: UI },
];

const problems: string[] = [];
const messages = JSON.parse(readFileSync('resources/messages/ja.json', 'utf8')) as Record<string, string>;

for (const file of globSync('{apps,packages}/**/*.ts').map((f) => f.replaceAll('\\', '/'))) {
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    for (const rule of RULES) {
      if (rule.in.test(file) && !rule.except?.test(file) && rule.pattern.test(line)) problems.push(`${file}:${i + 1} ${rule.why}`);
    }
    for (const [, id] of line.matchAll(/\bt\('([\w.-]+)'/g)) if (!(id! in messages)) problems.push(`${file}:${i + 1} 文言がありません: ${id}`);
  });
}

// 画面に出さない言葉
for (const [id, text] of Object.entries(messages)) {
  if (/トークン|スコープ|OAuth/i.test(text)) problems.push(`ja.json ${id} 専門用語が入っています`);
}

if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exit(1);
}
