import { chromium } from 'playwright';
const url = process.argv[2] ?? 'http://127.0.0.1:5188';
const out = 'artifacts/shots';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
await page.goto(url);
await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 5);
await page.waitForTimeout(800);
await page.screenshot({ path: `${out}/01-menu.png` });
const diag = () => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__);
const hooks = (fn, ...a) => page.evaluate(([fn, a]) => window.__THREE_GAME_TEST_HOOKS__[fn](...a), [fn, a]);

// start mission 1 with real keyboard
await page.keyboard.press('Enter');
await page.waitForTimeout(500);
let d = await diag();
console.log('after Enter state=', d.state, 'mission', d.mission, 'enemies', d.enemiesAlive);
await page.mouse.move(900, 360);
await page.waitForTimeout(300);
await page.screenshot({ path: `${out}/02-start.png` });

// real input: move right, crouch, fire, reload, grenade
const x0 = (await diag()).player.position.x;
await page.keyboard.down('KeyD'); await page.waitForTimeout(900); await page.keyboard.up('KeyD');
d = await diag();
console.log('moved x', x0.toFixed(2), '->', d.player.position.x.toFixed(2));
await page.mouse.click(900, 360); await page.waitForTimeout(250); await page.mouse.click(900, 380);
d = await diag(); console.log('shots', d.shots, 'clip', d.ammo.clip);
await page.keyboard.press('KeyR'); await page.waitForTimeout(1800);
d = await diag(); console.log('after reload clip', d.ammo.clip, 'reserve', d.ammo.reserve);
await page.mouse.click(1000, 300, { button: 'right' });
await page.waitForTimeout(700);
await page.screenshot({ path: `${out}/03-grenade-air.png` });
await page.waitForTimeout(1500);
await page.screenshot({ path: `${out}/04-explosion.png` });

// combat bot (god mode so the run reaches the end), real mouse + keys
await hooks('godMode', true);
let lastShot = 0; let t0 = Date.now(); let shotTaken = false;
let teleported = false;
while (Date.now() - t0 < 140000) {
  if (!teleported && Date.now() - t0 > 40000) { teleported = true; const dd = await diag(); console.log('combat phase: x', dd.player.position.x.toFixed(1), 'kills', dd.score, 'allies', dd.alliesAlive, 'hp', dd.hp); await hooks('teleport', dd.extractionX - 12, 0); }
  d = await diag();
  if (d.state !== 'play') break;
  const near = await hooks('nearestEnemy');
  if (near && near.d < 16 && !teleported) {
    const s = await hooks('worldToScreen', near.x, near.z);
    await page.keyboard.up('KeyD');
    await page.mouse.move(s.x, s.y);
    await page.mouse.down(); await page.waitForTimeout(90); await page.mouse.up();
    if (!shotTaken && Date.now() - t0 > 4000) { await page.screenshot({ path: `${out}/05-firefight.png` }); shotTaken = true; }
    if (d.ammo.clip === 0 && d.ammo.reserve === 0) await page.keyboard.press('Digit2');
    // if stuck shooting at something behind a wall for too long, push on
    if (Date.now() - lastShot > 6000) { lastShot = Date.now(); await page.keyboard.down('KeyD'); await page.waitForTimeout(600); await page.keyboard.up('KeyD'); }
  } else {
    lastShot = Date.now();
    const s = await hooks('worldToScreen', d.player.position.x + 8, d.player.position.z);
    await page.mouse.move(s.x, s.y);
    const z = d.player.position.z;
    await page.keyboard.down('KeyD');
    if (Math.abs(z) > 1.5) { const k = z > 0 ? 'KeyW' : 'KeyS'; await page.keyboard.down(k); await page.waitForTimeout(150); await page.keyboard.up(k); }
    await page.waitForTimeout(150);
    // unstick: wiggle vertically if not progressing
    const d2 = await diag();
    if (d2.player.position.x - d.player.position.x < 0.05) { await page.keyboard.down('KeyW'); await page.waitForTimeout(500); await page.keyboard.up('KeyW'); }
  }
}
await page.keyboard.up('KeyD');
d = await diag();
console.log('bot end state', d.state, 'x', d.player.position.x.toFixed(1), '/', d.extractionX, 'kills', d.score, 'shots', d.shots, 'hits', d.hits, 'enemiesAlive', d.enemiesAlive, 'allies', d.alliesAlive, 'time', d.elapsed.toFixed(1));
await page.waitForTimeout(500);
await page.screenshot({ path: `${out}/06-result.png` });

// death flow + retry with R
await hooks('godMode', false);
await hooks('setState', 'dead');
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/07-dead.png` });
await page.keyboard.press('KeyR'); await page.waitForTimeout(300);
d = await diag(); console.log('after R state', d.state, 'hp', d.hp);

// other missions visuals
for (const m of [2, 3]) {
  await hooks('setState', `mission-${m}`);
  await hooks('teleport', m === 2 ? 30 : 45, 0);
  await page.mouse.move(1000, 360);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}/08-mission${m}.png` });
  d = await diag(); console.log(`mission ${m} enemies`, d.enemiesAlive, 'calls', d.renderer.calls, 'tris', d.renderer.triangles);
}
// fps sample
const fps = await page.evaluate(() => new Promise((r) => { let n = 0; const s = performance.now(); const f = () => { n++; if (performance.now() - s < 2000) requestAnimationFrame(f); else r(n / 2); }; requestAnimationFrame(f); }));
console.log('fps (swiftshader, CPU)', fps);
console.log('errors', JSON.stringify(errors));
await browser.close();
