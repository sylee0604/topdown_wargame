// Measures draw calls, triangles, CPU update/render time and fps in a busy firefight.
import { chromium } from 'playwright';
const url = process.argv[2] ?? 'http://127.0.0.1:5188';
const quality = process.argv[3];
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 });
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto(url);
await p.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 5);
const H = (fn, ...a) => p.evaluate(([fn, a]) => window.__THREE_GAME_TEST_HOOKS__[fn](...a), [fn, a]);
if (quality) await H('setQuality', quality);
const results = {};
for (const m of [2, 3]) {
  await H('setState', `mission-${m}`);
  await H('godMode', true);
  await H('teleport', m === 2 ? 34 : 50, 0);
  await p.mouse.move(900, 360);
  await p.mouse.down();
  await p.waitForTimeout(2500);
  const r = await p.evaluate(() => new Promise((res) => { let n = 0; const s = performance.now(); const f = () => { n++; if (performance.now() - s < 4000) requestAnimationFrame(f); else res(n / 4); }; requestAnimationFrame(f); }));
  await p.mouse.up();
  const d = await p.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__);
  results[`mission${m}`] = { fps: r, calls: d.renderer.calls, tris: d.renderer.triangles, updateMs: +d.perf.update.toFixed(2), renderMs: +d.perf.render.toFixed(2), canvas: `${d.canvas.width}x${d.canvas.height}`, bullets: d.bullets, alert: d.enemiesAlert };
  await p.screenshot({ path: `artifacts/shots/bench-m${m}${quality ? '-' + quality : ''}.png` });
}
console.log(JSON.stringify(results, null, 1));
console.log('errors', JSON.stringify(errs));
await b.close();
