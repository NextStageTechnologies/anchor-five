/**
 * Optional / standalone recovery timer, iPhone viewport 390x844, with a mocked iOS bridge so the native
 * notification messages (afNotify schedule/cancel) can be checked.
 * Run: NODE_PATH=<dir with playwright-core> node tests/e2e.recovery.pw.js   (server on :8765, Chrome installed)
 */
const { chromium } = require('playwright-core');
const path = require('path');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const URL = process.env.LOCAL_URL || 'http://127.0.0.1:8765/';
const SHOTS = process.env.SHOTS || path.join(__dirname, '..', '..', 'anchor-five-test', 'screenshots');
const IPHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1' };
let passed = 0, failed = 0;
const rec = (ok, name, d) => { ok ? passed++ : failed++; console.log((ok ? '  PASS ' : '  FAIL ') + name + (d ? ' — ' + d : '')); };
const MOCK = `
  window.__msgs = [];
  var mk = function (n) { return { postMessage: function (m) { window.__msgs.push([n, m]); } }; };
  window.webkit = { messageHandlers: { restDone: mk('restDone'), afNotify: mk('afNotify'), afSync: mk('afSync'), afExport: mk('afExport') } };
`;
async function open(browser, native) {
  const ctx = await browser.newContext({ ...IPHONE });
  if (native) await ctx.addInitScript(MOCK);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => rec(false, 'pageerror', String(e)));
  page.on('dialog', (d) => d.accept());
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#view');
  return { ctx, page };
}
const reload = async (p) => { await p.reload({ waitUntil: 'domcontentloaded' }); await p.waitForSelector('#view'); await p.waitForTimeout(450); };
const st = (p) => p.evaluate(() => JSON.parse(JSON.stringify(window.__AF_STATE())));
const msgs = (p, id) => p.evaluate((id) => window.__msgs.filter((m) => m[0] === 'afNotify' && m[1].id === id).map((m) => m[1]), id);
const patchState = (p, fn) => p.evaluate((src) => { const S = JSON.parse(localStorage.getItem('anchorfive.v1')); (new Function('S', src))(S); localStorage.setItem('anchorfive.v1', JSON.stringify(S)); }, fn);
async function logAllAndFinish(p) {
  await p.click('#start'); await p.waitForSelector('.set[data-l]');
  const lifts = await p.$$eval('.set[data-l]', (els) => [...new Set(els.map((e) => e.getAttribute('data-l')))]);
  for (const li of lifts) {
    const n = await p.$$eval(`.set[data-l="${li}"]`, (els) => els.length);
    for (let i = 0; i < n; i++) { await p.click(`.set[data-l="${li}"][data-s="${i}"]`); if (await p.locator('#timer:not(.hidden)').count()) await p.click('#tSkip'); }
  }
  await p.click('#finish'); await p.waitForTimeout(250);
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });

  // ===== A. finish -> no forced recovery; reopen later; start from home =====
  console.log('\n== A: workout, close app, start recovery later ==');
  let { ctx, page } = await open(browser, true);
  await logAllAndFinish(page);
  const sheet = await page.locator('#sheetCard').innerText();
  let s = await st(page);
  rec(/Logged/.test(sheet) && (await page.locator('#dn').count()) === 1 && (await page.locator('#rgo').count()) === 0 && !s.recoveryActive && (s.recoveryLog || []).length === 0,
    'finishing a workout logs it with a plain Done button and does NOT start or force recovery', sheet.replace(/\n/g, ' | ').slice(0, 170));
  rec((await msgs(page, 'recovery')).length === 0, 'no recovery notification scheduled by finishing');
  await page.screenshot({ path: path.join(SHOTS, '20-finish-no-forced-recovery.png') });
  await page.click('#dn'); await page.waitForTimeout(150);
  let card = await page.locator('.recov-card').innerText();
  rec(/Start recovery/.test(card) && /Workout A/.test(card), 'home shows an optional “Start recovery” card tied to today’s workout', card.replace(/\n/g, ' | '));
  const cardTop = await page.locator('.recov-card').boundingBox();
  rec(cardTop.y >= 0 && cardTop.y < 200, 'after Done, home is scrolled to the top and the recovery card is on screen', 'y=' + Math.round(cardTop.y));
  await page.screenshot({ path: path.join(SHOTS, '21-home-start-recovery-card.png') });

  // "close the app" and reopen 20 min later
  await patchState(page, "S.history.forEach(function(h){h.finished=new Date(Date.now()-20*60000).toISOString();});");
  await reload(page);
  s = await st(page);
  rec(!s.recoveryActive && (await page.locator('#recov').count()) === 1, 'after closing and reopening, no recovery is forced and the Start recovery button is on home');
  await page.click('#recov'); await page.waitForSelector('#rGo');
  const ctxTxt = await page.locator('.recov-ctx').innerText();
  s = await st(page);
  rec(/Logs with Workout A/.test(ctxTxt) && s.recoveryActive.afterSession === s.history[0].id, 'recovery screen says it will log with today’s Workout A', ctxTxt);
  rec((await msgs(page, 'recovery')).length === 0, 'opening the screen does not schedule anything yet');
  await page.click('#rGo'); await page.waitForTimeout(250);
  const sched = await msgs(page, 'recovery');
  rec(sched.length === 1 && sched[0].action === 'schedule' && sched[0].seconds >= 898 && sched[0].seconds <= 900,
    'Start schedules the native backup notification for ~15 min (starting later still schedules it)', JSON.stringify(sched));
  await page.screenshot({ path: path.join(SHOTS, '22-recovery-started-later.png') });

  // ===== Cancel button not hidden by the tab bar =====
  const geo = await page.evaluate(() => {
    const b = document.querySelector('#rSkip').getBoundingClientRect(), t = document.querySelector('.tabs').getBoundingClientRect();
    window.scrollTo(0, document.body.scrollHeight);
    const b2 = document.querySelector('#rSkip').getBoundingClientRect();
    const hit = document.elementFromPoint(b2.left + b2.width / 2, b2.top + b2.height / 2);
    return { bottom: b.bottom, tabTop: t.top, txt: document.querySelector('#rSkip').textContent, hitsButton: !!hit && hit.id === 'rSkip' };
  });
  rec(geo.bottom < geo.tabTop - 4 && /Cancel without logging/.test(geo.txt) && geo.hitsButton, '“Cancel without logging” is visible above the tab bar without scrolling, and tappable', JSON.stringify(geo));
  await page.evaluate(() => window.scrollTo(0, 0));

  // ===== B. running recovery survives reload/close =====
  console.log('\n== B: running recovery survives close/reopen ==');
  await patchState(page, "var R=S.recoveryActive; R.cd.startedAt=Date.now()-10*60000;");   // 10 min into a 15 min sauna
  await reload(page);
  s = await st(page);
  const t1 = await page.locator('#rTime').innerText().catch(() => '');
  rec(s.recoveryActive && AF_running(s) && /^[45]:\d\d$/.test(t1), 'reopened mid-sauna: still running, ~5 min left computed from the clock', 'rTime=' + t1);
  function AF_running(x) { return x.recoveryActive.cd.startedAt != null; }
  const resched = await msgs(page, 'recovery');
  rec(resched.length >= 1 && resched[resched.length - 1].action === 'schedule' && resched[resched.length - 1].seconds > 280 && resched[resched.length - 1].seconds <= 300,
    'reopening re-arms the native notification for the true remaining time', JSON.stringify(resched));
  await page.screenshot({ path: path.join(SHOTS, '23-recovery-resumed-after-reopen.png') });
  // back to home: banner, no extra card
  await page.click('#rBack'); await page.waitForTimeout(150);
  rec((await page.locator('#recovBanner').count()) === 1 && (await page.locator('.recov-card').count()) === 0, 'home shows the running-timer banner instead of a second start card');

  // ===== C. app closed past the end =====
  console.log('\n== C: closed past the end ==');
  await patchState(page, "S.recoveryActive.cd.startedAt=Date.now()-3*3600*1000;");        // 3 hours ago
  await reload(page);
  s = await st(page);
  const doneSheet = await page.locator('#sheetCard').innerText().catch(() => '');
  rec(!s.recoveryActive && s.recoveryLog.length === 1 && s.recoveryLog[0].actualSec === 900 && s.recoveryLog[0].afterSession === s.history[0].id && /Sauna done/.test(doneSheet),
    'reopening after the end logs the session once, capped at 15 min, attached to the workout', JSON.stringify(s.recoveryLog[0]) + ' | ' + doneSheet.slice(0, 60).replace(/\n/g, ' '));
  const cancels = (await msgs(page, 'recovery')).filter((m) => m.action === 'cancel');
  rec(cancels.length >= 1, 'late reopen cancels the stale native notification');
  await page.click('#rOk');

  // ===== D. Cancel without logging, and attach toggle =====
  console.log('\n== D: cancel + attach toggle ==');
  await page.click('#recov'); await page.waitForSelector('#rGo');
  await page.click('#rAttach'); await page.waitForTimeout(100);
  s = await st(page);
  rec(s.recoveryActive.afterSession === null && /Logs on its own/.test(await page.locator('.recov-ctx').innerText()), 'can choose to log on its own instead of attaching');
  await page.click('#rAttach'); await page.waitForTimeout(100);
  s = await st(page);
  rec(s.recoveryActive.afterSession === s.history[0].id, 'and switch back to attaching');
  await page.click('#rGo'); await page.waitForTimeout(150);
  const before = (await st(page)).recoveryLog.length;
  await page.click('#rSkip'); await page.waitForTimeout(250);
  s = await st(page);
  const cx = await msgs(page, 'recovery');
  rec(!s.recoveryActive && s.recoveryLog.length === before && cx[cx.length - 1].action === 'cancel', 'Cancel without logging stops the timer, logs nothing, and cancels the native notification');

  // ===== E. opened but never started is not kept =====
  await page.click('#recov'); await page.waitForSelector('#rGo');
  await reload(page);
  s = await st(page);
  rec(!s.recoveryActive && (await page.locator('#recov').count()) === 1, 'a recovery screen opened but never started is dropped on reopen (home is not hijacked)');
  await ctx.close();

  // ===== F. recovery with no workout at all =====
  console.log('\n== F: no workout ==');
  ({ ctx, page } = await open(browser, true));
  card = await page.locator('.recov-card').innerText();
  rec(/No workout needed/.test(card), 'fresh install: Start recovery is available with no workout', card.replace(/\n/g, ' | '));
  await page.click('#recov'); await page.waitForSelector('#rGo');
  rec(/No workout today/.test(await page.locator('.recov-ctx').innerText()), 'recovery screen says it logs on its own');
  await page.click('[data-rt="hottub"]'); await page.click('#rGo'); await page.waitForTimeout(200);
  s = await st(page);
  rec(s.recoveryActive.type === 'hottub' && s.recoveryActive.afterSession === null && s.recoveryActive.cd.duration === 720000, 'hot tub timer starts at 12 min with no session attached');
  await reload(page);
  s = await st(page);
  rec(s.recoveryActive && s.recoveryActive.cd.startedAt != null && /^(11|12):\d\d$/.test(await page.locator('#rTime').innerText()), 'it survives a reload');
  await page.click('#rEnd'); await page.waitForTimeout(250);
  s = await st(page);
  rec(s.recoveryLog.length === 1 && s.recoveryLog[0].afterSession === null && s.history.length === 0, 'Finish now & log records a standalone recovery (no workout)');
  await page.click('#rOk'); await page.waitForTimeout(100);
  await page.click('.tabs [data-tab="history"]'); await page.waitForTimeout(150);
  rec(/Hot Tub/.test(await page.locator('#view').innerText()) && /1 recovery/i.test(await page.locator('#view').innerText()), 'it shows in the Log as “1 recovery”');
  await ctx.close();

  // ===== G. yesterday's workout is not "today's" =====
  console.log('\n== G: date rollover ==');
  ({ ctx, page } = await open(browser, false));
  await logAllAndFinish(page); await page.click('#dn');
  await patchState(page, "var y=new Date(Date.now()-24*3600*1000).toISOString(); S.history.forEach(function(h){h.date=y;h.finished=y;});");
  await reload(page);
  card = await page.locator('.recov-card').innerText();
  rec(/No workout needed/.test(card) && !/Workout A/.test(card), 'next day: recovery is offered on its own, not tied to yesterday’s session', card.replace(/\n/g, ' | '));
  await ctx.close();

  await browser.close();
  console.log('\n==== ' + passed + ' passed, ' + failed + ' failed ====');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
