import { test, expect } from '@playwright/test';

// The logo beside the status line, by the styles that go live. With only the planner at work the lower two
// arcs used to stay at 22 % brightness: it looked broken.
const ARCS = '<svg class="cascade-mark-lit" viewBox="0 0 24 24"><path data-on="1"/><path data-on="0"/><path data-on="0"/></svg>';

for (const how of ['as usual', 'with less motion, set in the system', 'with less motion, set in the app'] as const) {
  test(`all three arcs of the logo light up, one after the other, ${how}`, async ({ page }) => {
    if (how.endsWith('system')) await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const arcs = await page.evaluate(async ({ svg, app }) => {
      if (app) document.documentElement.dataset.reduceMotion = '1';
      const box = document.createElement('div');
      box.innerHTML = svg;
      document.body.append(box);
      const paths = [...box.querySelectorAll('path')];
      const seen = paths.map(() => [] as number[]);
      for (const start = performance.now(); performance.now() - start < 2_200;) {
        paths.forEach((p, i) => seen[i]!.push(Number(getComputedStyle(p).opacity)));
        await new Promise(requestAnimationFrame);
      }
      return paths.map((p, i) => {
        const { animationDelay, animationIterationCount, filter } = getComputedStyle(p);
        return { delay: animationDelay, count: animationIterationCount, glows: filter !== 'none', from: Math.min(...seen[i]!), to: Math.max(...seen[i]!) };
      });
    }, { svg: ARCS, app: how.endsWith('app') });
    expect(arcs.map((a) => a.delay)).toEqual(['0s', '0.18s', '0.36s']);
    for (const arc of arcs) {
      expect(arc.count).toBe('infinite');
      expect(arc.from).toBeLessThan(0.55);
      expect(arc.to).toBeGreaterThan(0.95);
    }
    // Which level is at work can still be told.
    expect(arcs.map((a) => a.glows)).toEqual([true, false, false]);
  });
}
