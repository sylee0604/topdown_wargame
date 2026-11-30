// Barricade rule check: a barricade always stops bullets, except for a shooter pressed
// against it (within 1.3 m), who fires over it. Crouching must NOT change the result.
// Start barricade: x 6.75..7.25, z -3.7..-1.3.
import { chromium } from 'playwright';
const url = process.argv[2] ?? 'http://127.0.0.1:5188';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto(url);
await p.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 5);
const H = (fn, ...a) => p.evaluate(([fn, a]) => window.__THREE_GAME_TEST_HOOKS__[fn](...a), [fn, a]);
await H('setState', 'mission-1');
await H('setPausedForScreenshot', true);
const cases = [
  ['player in open (x3) -> enemy behind barricade (x7.9)', 3, 7.9, 'player', 0],
  ['player pressed to barricade (x6.3) -> enemy beyond (x9.5)', 6.3, 9.5, 'player', 1],
  ['enemy pressed to barricade (x7.9) -> player in open (x3)', 3, 7.9, 'enemy', 1],
  ['enemy away from barricade (x9.5) -> player behind it (x6.3)', 6.3, 9.5, 'enemy', 0],
  ['enemy away (x9.5) -> player in open (x3)', 3, 9.5, 'enemy', 0],
];
let ok = true;
for (const [name, px, ex, shooter, expect] of cases) {
  const res = [];
  for (const crouched of [false, true]) {
    for (let run = 0; run < 2; run += 1) {
      const r = await H('coverProbe', px, ex, shooter, crouched, 20);
      res.push(r.hits);
      if (r.hits !== (expect ? 20 : 0)) ok = false;
    }
  }
  console.log(`${name}: hits ${res.join(',')} /20 each (stand,stand,crouch,crouch) expect ${expect ? 'all' : 'none'}`);
}
console.log(ok ? 'BARRICADE RULE: consistent' : 'BARRICADE RULE: FAILED', 'errors', JSON.stringify(errs));
await b.close();
