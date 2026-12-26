/** 後始末をまとめる共通部品。登録と逆の順に、1度だけ実行する。 */
export class Disposer {
  #tasks: Array<() => void> = [];
  add(task: () => void): void {
    this.#tasks.push(task);
  }
  dispose(): void {
    const tasks = this.#tasks.reverse();
    this.#tasks = [];
    for (const task of tasks) task();
  }
}
