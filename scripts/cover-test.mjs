// Verifies the cover rule is deterministic: crouched+not firing behind sandbags = never hit,
// firing (exposed) or standing = always hit.
import { chromium } from 'playwright';
const url = process.argv[2] ?? 'http://127.0.0.1:5188';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto(url);
await p.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 5);
const H = (fn, ...a) => p.evaluate(([fn, a]) => window.__THREE_GAME_TEST_HOOKS__[fn](...a), [fn, a]);
await H('setState', 'mission-1');
await H('godMode', true);
await H('setPausedForScreenshot', true);
let ok = true;
for (const [crouched, exposed, expect] of [[true, false, 0], [true, true, 1], [false, false, 1]]) {
  for (let run = 0; run < 3; run += 1) {
    const r = await H('coverProbe', crouched, exposed, 20);
    const want = expect ? r.shots : 0;
    const pass = r.hits === want;
    ok &&= pass;
    console.log(`crouched=${crouched} exposed=${exposed} -> hits ${r.hits}/${r.shots} protected=${r.protectedFlag} ${pass ? 'OK' : 'FAIL'}`);
  }
}
console.log(ok ? 'COVER RULE: deterministic' : 'COVER RULE: FAILED', 'errors', JSON.stringify(errs));
await b.close();
