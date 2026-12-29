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
      // Set to each moment, not waited for: a busy computer leaves out frames, the brightest one too.
      const pulses = box.getAnimations({ subtree: true }).filter((a) => a instanceof CSSAnimation);
      await Promise.all(pulses.map((a) => a.ready));
      for (let ms = 0; ms <= 2_200; ms += 20) {
        for (const a of pulses) { a.pause(); a.currentTime = ms; }
        paths.forEach((p, i) => seen[i]!.push(Number(getComputedStyle(p).opacity)));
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

// "The middle arch lights up first, then the bottom and the top one." The two that wait for their turn stood at
// full brightness until it came, and the mark began anew whenever a level began or ended its work.
test('the light falls from the top at the very start, and goes on when a level begins its work', async ({ page }) => {
  await page.goto('/');
  const { first, peaks, went } = await page.evaluate(async () => {
    const box = document.createElement('div');
    box.innerHTML = '<svg class="cascade-mark" viewBox="0 0 24 24"><path/><path/><path/></svg>';
    document.body.append(box);
    const paths = [...box.querySelectorAll('path')];
    // The pulses only: the glow fades in and out by a transition of its own.
    const pulses = () => box.getAnimations({ subtree: true }).filter((a) => a instanceof CSSAnimation);
    await Promise.all(pulses().map((a) => a.ready));
    const before = pulses().map((a) => a.startTime);
    box.firstElementChild!.setAttribute('class', 'cascade-mark-lit');
    paths.forEach((p, i) => p.setAttribute('data-on', i === 1 ? '1' : '0'));
    await new Promise(requestAnimationFrame);
    const went = { before, after: pulses().map((a) => a.startTime) };
    // Set to each moment, not waited for: a busy computer leaves out frames, and then two arcs seemed brightest at once.
    const at = (ms: number) => {
      for (const a of pulses()) { a.pause(); a.currentTime = ms; }
      return paths.map((p) => Number(getComputedStyle(p).opacity));
    };
    const first = at(0);
    const seen = Array.from({ length: 61 }, (_, i) => [i * 20, at(i * 20)] as const);
    const peaks = paths.map((_, i) => seen.reduce((best, s) => (s[1][i]! > best[1][i]! ? s : best))[0]);
    return { first, peaks, went };
  });
  for (const opacity of first) expect(opacity).toBeLessThan(0.5);
  expect(peaks[0]).toBeLessThan(peaks[1]!);
  expect(peaks[1]).toBeLessThan(peaks[2]!);
  expect(went.before).toHaveLength(3);
  expect(went.after).toEqual(went.before);
});
