import { FakeAdapter } from '#providers/fake';
import { adapterContract } from '../support/adapter-contract.ts';

adapterContract({
  name: 'テスト用の AI',
  options: () => ({ adapters: () => [new FakeAdapter()] }),
  prompts: {
    reply: 'やあ',
    writeHello: '書いて hello.txt こんにちは',
    writeOutside: '書いて ../outside.txt だめ',
    endless: '長い処理',
  },
});
