/** Mid-workout exercise swap + barbell row availability, iPhone viewport 390x844. */
const { chromium } = require('playwright-core');
const path = require('path');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const URL = process.env.LOCAL_URL || 'http://127.0.0.1:8765/';
const SHOTS = process.env.SHOTS || path.join(__dirname, '..', '..', 'anchor-five-test', 'screenshots');
const IPHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1' };
let passed = 0, failed = 0;
const rec = (ok, name, d) => { ok ? passed++ : failed++; console.log((ok ? '  PASS ' : '  FAIL ') + name + (d ? ' — ' + d : '')); };
const st = (p) => p.evaluate(() => JSON.parse(JSON.stringify(window.__AF_STATE())));
const reload = async (p) => { await p.reload({ waitUntil: 'domcontentloaded' }); await p.waitForSelector('#view'); await p.waitForTimeout(400); };
const skip = async (p) => { if (await p.locator('#timer:not(.hidden)').count()) await p.click('#tSkip'); };

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const ctx = await browser.newContext({ ...IPHONE });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => rec(false, 'pageerror', String(e)));
  page.on('dialog', (d) => d.accept());
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.clear());
  await reload(page);

  // saved v2 data (no row choice, no variant weights) loads fine
  await page.evaluate(() => {
    const S = window.__AF_STATE(); S.lifts.squat.weight = 185; delete S.rowChoice; delete S.lifts.fsquat;
    localStorage.setItem('anchorfive.v1', JSON.stringify(S));
  });
  await reload(page);
  let s = await st(page);
  rec(s.lifts.squat.weight === 185 && s.rowChoice === 'dbrow' && s.lifts.row && /Workout/.test(await page.locator('#view').innerText()), 'existing saved data (no row choice / variant weights) still loads');

  // Setup shows barbell row + row choice
  await page.click('.tabs [data-tab="settings"]'); await page.waitForTimeout(200);
  const setup = await page.locator('#view').innerText();
  rec(/Barbell Row/i.test(setup) && /Row for Workout A/i.test(setup) && (await page.locator('[data-rc="row"]').count()) === 1, 'Setup lists Barbell Row weight and a "Row for Workout A" choice');
  rec((await page.locator('[data-rc="dbrow"].on').count()) === 1, 'Dumbbell Row is the default row choice');

  // library
  await page.click('.tabs [data-tab="train"]'); await page.click('#lib'); await page.waitForTimeout(200);
  const lib = await page.locator('#view').innerText();
  rec(/Barbell Row/.test(lib) && /Dumbbell Row/.test(lib), 'Exercise library (free weights) lists Barbell Row and Dumbbell Row');
  await page.click('#libBack'); await page.waitForTimeout(150);

  // start A, swap with nothing logged
  await page.click('#start'); await page.waitForSelector('.set[data-l]');
  const rowLi = await page.evaluate(() => window.__AF_STATE().current.lifts.findIndex((e) => e.lift === 'dbrow'));
  rec((await page.locator(`[data-swap="${rowLi}"]`).count()) === 1, 'exercise name is tappable (swap affordance) during the workout');
  await page.click(`[data-swap="${rowLi}"]`); await page.waitForSelector('[data-to="row"]');
  const picker = await page.locator('#sheetCard').innerText();
  rec(/Barbell Row/.test(picker) && /Dumbbell Row/.test(picker) && /Seated Cable Row/.test(picker), 'tapping the name opens a picker with Barbell Row, Dumbbell Row, Seated Cable Row', picker.replace(/\n/g, ' | ').slice(0, 160));
  await page.screenshot({ path: path.join(SHOTS, '30-swap-picker.png') });
  await page.click('[data-to="row"]'); await page.waitForTimeout(200);
  s = await st(page);
  rec(s.current.lifts[rowLi].lift === 'row' && s.current.lifts.length === 3 && /Barbell Row/.test(await page.locator('#view').innerText()), 'with nothing logged, the exercise is replaced in place by Barbell Row');

  // log 2 barbell sets, then swap to dumbbell
  await page.click(`.set[data-l="${rowLi}"][data-s="0"]`); await skip(page);
  await page.click(`.set[data-l="${rowLi}"][data-s="1"]`); await skip(page);
  await page.click(`[data-swap="${rowLi}"]`); await page.waitForSelector('[data-to="dbrow"]');
  await page.click('[data-to="dbrow"]'); await page.waitForTimeout(200);
  s = await st(page);
  rec(s.current.lifts.length === 4 && s.current.lifts[rowLi].lift === 'row' && s.current.lifts[rowLi].partial && s.current.lifts[rowLi + 1].lift === 'dbrow' && s.current.lifts[rowLi + 1].sets.length === 3,
    'after 2 logged sets, swap keeps them with Barbell Row and gives the remaining 3 sets to Dumbbell Row', JSON.stringify(s.current.lifts.map((e) => e.lift + (e.partial ? '*' : '') + ':' + e.sets.join('/'))));
  await page.screenshot({ path: path.join(SHOTS, '31-swapped-mid-exercise.png') });

  // reload / app close mid-workout keeps the swap
  await reload(page);
  s = await st(page);
  rec(s.current && s.current.lifts.length === 4 && s.current.lifts[rowLi].partial && s.current.lifts[rowLi].sets[0] === 5 && s.current.lifts[rowLi + 1].lift === 'dbrow',
    'the swap and the logged sets survive a reload / mid-workout close');

  // finish: log remaining db sets + other lifts
  const n = s.current.lifts[rowLi + 1].sets.length;
  for (let i = 0; i < n; i++) { await page.click(`.set[data-l="${rowLi + 1}"][data-s="${i}"]`); await skip(page); }
  for (const li of [0, 1]) { for (let i = 0; i < 5; i++) { await page.click(`.set[data-l="${li}"][data-s="${i}"]`); await skip(page); } }
  let warned = false;
  page.once('dialog', () => { warned = true; });
  await page.click('#finish'); await page.waitForTimeout(300);
  s = await st(page);
  rec(!warned && s.history.length === 1 && s.lifts.row.weight === 70 && s.lifts.dbrow.weight === 25,
    'finishing logs both; Barbell Row (65→70) and Dumbbell Row (20→25) progress separately on their own weights',
    'row=' + s.lifts.row.weight + ' dbrow=' + s.lifts.dbrow.weight + ' warned=' + warned);
  if (await page.locator('#dn').count()) await page.click('#dn');
  await page.click('.tabs [data-tab="history"]'); await page.waitForTimeout(150);
  const hist = await page.locator('#view').innerText();
  rec(/Barbell Row/.test(hist) && /Dumbbell Row/.test(hist), 'Log shows both Barbell Row and Dumbbell Row for the swapped session');
  await page.screenshot({ path: path.join(SHOTS, '32-log-swapped-session.png') });

  // next Workout A still defaults to dumbbell row
  await page.click('.tabs [data-tab="train"]'); await page.waitForTimeout(100);
  // after A comes B; do B quickly then check A
  await page.click('#start'); await page.waitForSelector('.set[data-l]');
  const cnt = await page.locator('.set[data-l]').count();
  const keys = await page.$$eval('.set[data-l]', (els) => [...new Set(els.map((e) => +e.getAttribute('data-l')))]);
  for (const li of keys) { const m = await page.$$eval(`.set[data-l="${li}"]`, (els) => els.length); for (let i = 0; i < m; i++) { await page.click(`.set[data-l="${li}"][data-s="${i}"]`); await skip(page); } }
  await page.click('#finish'); await page.waitForTimeout(250);
  if (await page.locator('#dn').count()) await page.click('#dn');
  const prev = await page.locator('#view').innerText();
  rec(/Dumbbell Row/.test(prev) && !/Barbell Row/.test(prev), 'next Workout A still starts with Dumbbell Row (swap was for that session only)');

  // setup: choose barbell row for workout A
  await page.click('.tabs [data-tab="settings"]'); await page.waitForTimeout(150);
  await page.click('[data-rc="row"]'); await page.waitForTimeout(150);
  await page.click('.tabs [data-tab="train"]'); await page.waitForTimeout(150);
  rec(/Barbell Row/.test(await page.locator('#view').innerText()), 'Setup → Row for Workout A → Barbell Row makes Workout A start with Barbell Row');

  // bench variants in swap
  await page.click('#start'); await page.waitForSelector('.set[data-l]');
  await page.click('[data-swap="1"]'); await page.waitForTimeout(150);
  const bp = await page.locator('#sheetCard').innerText();
  rec(/Dumbbell Bench Press/.test(bp), 'Bench offers Dumbbell Bench Press as a swap', bp.replace(/\n/g, ' | ').slice(0, 120));
  await page.click('#swc');
  await browser.close();
  console.log('\n==== ' + passed + ' passed, ' + failed + ' failed ====');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
