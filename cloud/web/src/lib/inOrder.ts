/**
 * For something that is read again and again, where the answers may come in another order than they were asked
 * for: an older one never takes the place of a newer one.
 */
export class InOrder {
  private asked = 0;
  private shown = 0;

  /** Call it as the question goes out. What it gives says, when the answer is there, whether that is still to be shown. */
  ask(): () => boolean {
    const mine = ++this.asked;
    return () => {
      if (mine <= this.shown) return false;
      this.shown = mine;
      return true;
    };
  }

  /** Something was changed here: whatever is on its way tells of how it was before. */
  outdate(): void { this.shown = this.asked; }
}
