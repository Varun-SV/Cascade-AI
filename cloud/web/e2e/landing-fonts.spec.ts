import { expect, test } from '@playwright/test';

// The descent's labels are painted on a canvas, which takes the fonts there are at that moment. They
// come after the scene here, as on a first visit.
test('the front page paints its labels in its own fonts, also when those come late', async ({ page }) => {
  await page.addInitScript(() => {
    const painted: Array<[string, boolean]> = [];
    (window as unknown as { painted: typeof painted }).painted = painted;
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (this: CanvasRenderingContext2D, text: string, ...at: [number, number]) {
      painted.push([text, document.fonts.check(this.font)]);
      return fillText.call(this, text, ...at);
    };
  });
  await page.route('**/*.woff2', async (route) => { await new Promise((r) => setTimeout(r, 1000)); await route.continue(); });
  await page.goto('/');
  // One label in the serif, one in the mono font: each was painted, and last of all with its font there.
  for (const label of ['Research', 'search']) {
    await expect.poll(() => page.evaluate((l) => (window as unknown as { painted: Array<[string, boolean]> }).painted.filter(([t]) => t === l).at(-1)?.[1], label), { message: label, timeout: 15_000 }).toBe(true);
  }
});
