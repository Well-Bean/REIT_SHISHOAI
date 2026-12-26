/** 会話の状態の判定（CD-008）。許す遷移をここだけで決める。 */
import type { ThreadStatus } from '#contracts/dto';
import { AppError } from '#contracts/errors';

const NEXT: Record<ThreadStatus, readonly ThreadStatus[]> = {
  idle: ['running'],
  running: ['awaiting_approval', 'completed', 'failed', 'stopped'],
  awaiting_approval: ['running', 'failed', 'stopped'],
  completed: ['running'],
  failed: ['running'],
  stopped: ['running'],
};

export const isActive = (status: ThreadStatus): boolean => status === 'running' || status === 'awaiting_approval';

export function assertTransition(from: ThreadStatus, to: ThreadStatus): void {
  if (!NEXT[from].includes(to)) throw new AppError('ERR-008');
}
