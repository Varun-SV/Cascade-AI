import type { ApprovalRequest } from '../../types.js';

type Decision = { approved: boolean; always: boolean };
export interface ApprovalCard {
  key: number;
  request: ApprovalRequest;
  decide(decision: Decision): boolean;
}

/** The terminal shows one question at a time. Each rendered card answers
 * exactly its own request, even if a worker withdraws it before Ink repaints. */
export class ApprovalQueue {
  private cards: Array<ApprovalCard & { withdraw(): void }> = [];
  private next = 0;
  constructor(private show: (card: ApprovalCard | null) => void) {}

  ask(request: ApprovalRequest, resolve: (answer: Decision) => void, signal?: AbortSignal): void {
    const denied = { approved: false, always: false };
    if (signal?.aborted) { resolve(denied); return; }
    const finish = (decision: Decision): void => {
      const at = this.cards.indexOf(card);
      if (at < 0) return;
      signal?.removeEventListener('abort', card.withdraw);
      this.cards.splice(at, 1);
      if (at === 0) this.show(this.cards[0] ?? null);
      resolve(decision);
    };
    const card = {
      key: ++this.next, request,
      withdraw: () => finish(denied),
      decide: (decision: Decision) => {
        if (this.cards[0] !== card) return false;
        finish(decision);
        return true;
      },
    };
    this.cards.push(card);
    signal?.addEventListener('abort', card.withdraw, { once: true });
    if (this.cards.length === 1) this.show(card);
  }

  clear(): void {
    for (const card of [...this.cards]) card.withdraw();
  }
}
