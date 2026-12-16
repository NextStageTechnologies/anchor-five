// Continuity fixes: rest-timer merge, import tombstones, history units, normalize zeros.
module.exports = function (t, AF, assert, sess, all5) {

  t('normalize keeps a working weight or increment of 0 (does not treat 0 as missing)', () => {
    const s = AF.defaultState();
    s.lifts.bench.weight = 0;
    s.lifts.bench.inc = 0;
    const back = AF.normalize(JSON.parse(JSON.stringify(s)));
    assert.equal(back.lifts.bench.weight, 0);
    assert.equal(back.lifts.bench.inc, 0);
  });

  t('new sessions are tagged with the current unit', () => {
    const lb = AF.newSession(AF.defaultState('lb'));
    const kg = AF.newSession(AF.defaultState('kg'));
    assert.equal(lb.units, 'lb');
    assert.equal(kg.units, 'kg');
  });

  t('convertUnits stamps untagged history and leaves stored weights unchanged', () => {
    const s = AF.defaultState();
    s.lifts.squat.weight = 225;
    AF.applySession(s, sess(s, all5));
    const logged = s.history[0].lifts.find(e => e.lift === 'squat').weight;
    assert.equal(logged, 225);
    assert.equal(s.history[0].units, 'lb'); // tagged at session create
    AF.convertUnits(s, 'kg');
    assert.equal(s.units, 'kg');
    assert.equal(s.history[0].units, 'lb');
    assert.equal(s.history[0].lifts.find(e => e.lift === 'squat').weight, 225);
    assert.equal(s.lifts.squat.weight, 105); // 230 lb -> 104.3 kg, rounded to 2.5 = 105
    assert.equal(AF.convertWeight(225, 'lb', 'kg'), 102.5);
    assert.equal(AF.convertWeight(225, 'lb', 'lb'), 225);
    assert.equal(AF.convertWeight(102.5, 'kg', 'lb'), 225);
    // untagged older entry is stamped with the unit we are leaving
    const old = AF.defaultState();
    old.lifts.squat.weight = 185;
    const x = sess(old, all5);
    delete x.units;
    AF.applySession(old, x);
    assert.equal(AF.sessionUnits(old.history[0]), null);
    AF.convertUnits(old, 'kg');
    assert.equal(old.history[0].units, 'lb');
    assert.equal(old.history[0].lifts.find(e => e.lift === 'squat').weight, 185);
  });

  t('switching units and back does not rewrite stored history numbers', () => {
    const s = AF.defaultState();
    s.lifts.squat.weight = 225;
    AF.applySession(s, sess(s, all5));
    AF.convertUnits(s, 'kg');
    AF.convertUnits(s, 'lb');
    assert.equal(s.history[0].lifts.find(e => e.lift === 'squat').weight, 225);
    assert.equal(s.history[0].units, 'lb');
    assert.equal(s.units, 'lb');
  });

  t('in-progress session weights follow a unit switch; log entries do not', () => {
    const s = AF.defaultState();
    s.lifts.bench.weight = 100;
    s.current = AF.newSession(s);
    s.current.lifts[1].weight = 100; // bench
    AF.convertUnits(s, 'kg');
    assert.equal(s.current.units, 'kg');
    assert.equal(s.current.lifts[1].weight, 45); // 100 lb -> 45 kg
  });

  t('importTombstones marks replaced local sessions so merge cannot resurrect them', () => {
    const local = AF.defaultState();
    const a = AF.newSession(local);
    a.id = 'local-only';
    a.lifts.forEach(e => { e.sets = all5(e); });
    AF.applySession(local, a);
    local.deletedIds = ['already-gone'];

    const backup = AF.defaultState();
    const b = AF.newSession(backup);
    b.id = 'from-backup';
    b.lifts.forEach(e => { e.sets = all5(e); });
    AF.applySession(backup, b);

    const imported = AF.normalize(JSON.parse(JSON.stringify(backup)));
    imported.deletedIds = AF.importTombstones(local, imported);
    assert.ok(imported.deletedIds.indexOf('local-only') >= 0);
    assert.ok(imported.deletedIds.indexOf('already-gone') >= 0);
    assert.ok(imported.deletedIds.indexOf('from-backup') < 0);

    const merged = AF.mergeStates(imported, local);
    const ids = merged.state.history.map(h => h.id).sort();
    assert.deepEqual(ids, ['from-backup']);
  });

  t('import of a previously deleted session un-tombstones it', () => {
    const local = AF.defaultState();
    local.deletedIds = ['from-backup'];
    const backup = AF.defaultState();
    backup.history = [{ id: 'from-backup', date: '2026-01-01T00:00:00Z', units: 'lb', workout: 'A', lifts: [], accessories: [] }];
    const imported = AF.normalize(JSON.parse(JSON.stringify(backup)));
    imported.deletedIds = AF.importTombstones(local, imported);
    assert.ok(imported.deletedIds.indexOf('from-backup') < 0);
    const merged = AF.mergeStates(imported, local);
    assert.equal(merged.state.history.length, 1);
    assert.equal(merged.state.history[0].id, 'from-backup');
  });

  t('sync merge keeps a local rest timer (device-local, like the sauna timer)', () => {
    const local = AF.defaultState();
    local.restActive = { end: 1700000000000, total: 90, label: 'Good set — rest', fired: false };
    local.current = { id: 'live', date: '2026-11-27T00:00:00Z', units: 'lb', workout: 'A', lifts: [], accessories: [] };
    const remote = AF.defaultState();
    remote.lastModified = Date.now();
    remote.lifts.squat.weight = 135;
    const r = AF.mergeStates(local, remote);
    assert.equal(r.state.restActive.end, 1700000000000);
    assert.equal(r.state.current.id, 'live');
    assert.equal(r.state.lifts.squat.weight, 135); // newer remote settings
  });

  /* ---- optional / standalone recovery timer ---- */
  const at = (y, m, d, h, mi) => new Date(y, m, d, h, mi, 0).toISOString();

  t('latestSessionToday picks the newest session from the same local day, else null', () => {
    const s = AF.defaultState();
    assert.equal(AF.latestSessionToday(s, new Date(2026, 11, 2, 15, 0).getTime()), null);
    s.history = [
      { id: 'y', date: at(2026, 11, 1, 9, 0), finished: at(2026, 11, 1, 10, 0), workout: 'A', lifts: [], accessories: [] },
      { id: 'a', date: at(2026, 11, 2, 8, 0), finished: at(2026, 11, 2, 8, 50), workout: 'A', lifts: [], accessories: [] },
      { id: 'b', date: at(2026, 11, 2, 13, 0), finished: at(2026, 11, 2, 13, 40), workout: 'C', lifts: [], accessories: [] }
    ];
    const now = new Date(2026, 11, 2, 15, 0).getTime();
    assert.equal(AF.latestSessionToday(s, now).id, 'b');
    // next morning: nothing from "today", so recovery would log on its own
    assert.equal(AF.latestSessionToday(s, new Date(2026, 11, 3, 7, 0).getTime()), null);
    // a workout started before midnight but finished after counts for the day it finished
    s.history.push({ id: 'late', date: at(2026, 11, 2, 23, 40), finished: at(2026, 11, 3, 0, 20), workout: 'B', lifts: [], accessories: [] });
    assert.equal(AF.latestSessionToday(s, new Date(2026, 11, 3, 7, 0).getTime()).id, 'late');
  });

  t('finishing a workout does not create or start a recovery timer', () => {
    const s = AF.defaultState();
    AF.applySession(s, sess(s, all5));
    assert.ok(!s.recoveryActive);
    assert.equal((s.recoveryLog || []).length, 0);
  });

  t('recovery countdown survives a close/reopen: remaining comes from the wall clock', () => {
    const s = AF.defaultState();
    const t0 = 1800000000000;
    s.recoveryActive = { type: 'sauna', afterSession: null, cd: AF.cdNew(900), alerted: false };
    AF.cdStart(s.recoveryActive.cd, t0);
    const reopened = AF.normalize(JSON.parse(JSON.stringify(s)));          // stored, app killed, reopened
    const cd = reopened.recoveryActive.cd;
    assert.equal(AF.cdRunning(cd), true);
    assert.equal(AF.cdRemaining(cd, t0 + 20 * 60 * 1000), 0);             // 20 min later: finished
    assert.equal(AF.cdRemaining(cd, t0 + 5 * 60 * 1000), 600000);         // 5 min later: 10 min left
  });

  t('time logged for a recovery never exceeds the planned length, even if the app stayed closed', () => {
    const cd = AF.cdNew(900); AF.cdStart(cd, 1000);
    assert.equal(AF.cdActualSec(cd, 1000 + 3 * 3600 * 1000), 900);
    assert.equal(AF.cdActualSec(cd, 1000 + 60 * 1000), 60);
  });

  t('recovery with no workout logs on its own; with a workout it records afterSession', () => {
    const s = AF.defaultState();
    AF.logRecovery(s, { type: 'hottub', plannedSec: 720, actualSec: 720, afterSession: null });
    assert.equal(s.recoveryLog[0].afterSession, null);
    AF.logRecovery(s, { type: 'sauna', plannedSec: 900, actualSec: 900, afterSession: 'abc' });
    assert.equal(s.recoveryLog[1].afterSession, 'abc');
  });

  /* ---- mid-workout swap + barbell row ---- */
  t('swap options: rows offer dumbbell, barbell and cable; other lifts get sensible variants', () => {
    assert.deepEqual(AF.swapOptions('dbrow'), ['dbrow', 'row', 'cablerow']);
    assert.deepEqual(AF.swapOptions('row'), ['dbrow', 'row', 'cablerow']);
    assert.deepEqual(AF.swapOptions('bench'), ['bench', 'dbbench']);
    assert.deepEqual(AF.swapOptions('squat'), ['squat', 'fsquat']);
    assert.deepEqual(AF.swapOptions('ohp'), ['ohp', 'dbpress']);
    assert.deepEqual(AF.swapOptions('deadlift'), ['deadlift', 'rdl']);
  });

  t('exercise library lists Barbell Row and Dumbbell Row under free weights', () => {
    const names = AF.exercisesFor('free').map(e => e.name);
    assert.ok(names.includes('Barbell Row')); assert.ok(names.includes('Dumbbell Row'));
  });

  t('swap with nothing logged replaces the exercise in place, at the variant\'s own weight', () => {
    const s = AF.defaultState(); s.lifts.dbrow.weight = 40; s.lifts.row.weight = 135;
    const c = AF.newSession(s);
    const i = c.lifts.findIndex(e => e.lift === 'dbrow');
    AF.swapLift(s, c, i, 'row');
    assert.equal(c.lifts.length, 3);
    assert.equal(c.lifts[i].lift, 'row'); assert.equal(c.lifts[i].weight, 135);
    assert.equal(c.lifts[i].sets.length, 5);
    AF.swapLift(s, c, i, 'dbrow');
    assert.equal(c.lifts[i].lift, 'dbrow'); assert.equal(c.lifts[i].weight, 40);
  });

  t('swap after logged sets keeps them with the original and gives the rest to the new exercise', () => {
    const s = AF.defaultState(); s.lifts.row.weight = 135; s.lifts.dbrow.weight = 40;
    const c = AF.newSession(s);
    const i = c.lifts.findIndex(e => e.lift === 'dbrow');
    AF.swapLift(s, c, i, 'row');            // start on barbell row
    c.lifts[i].sets[0] = 5; c.lifts[i].sets[1] = 5;
    const j = AF.swapLift(s, c, i, 'dbrow'); // switch to dumbbell row
    assert.equal(j, i + 1);
    const orig = c.lifts[i], neu = c.lifts[j];
    assert.equal(orig.lift, 'row'); assert.equal(orig.partial, true);
    assert.deepEqual(orig.sets, [5, 5, null, null, null]);
    assert.equal(neu.lift, 'dbrow'); assert.equal(neu.weight, 40); assert.equal(neu.sets.length, 3);
    assert.equal(neu.swappedFrom, 'row');
  });

  t('progression is tracked separately per variant; a swapped-out partial is judged on the sets done with it', () => {
    const s = AF.defaultState(); s.lifts.row.weight = 135; s.lifts.dbrow.weight = 40;
    const c = AF.newSession(s);
    c.lifts.forEach(e => { if (e.lift !== 'dbrow') e.sets = all5(e); });
    const i = c.lifts.findIndex(e => e.lift === 'dbrow');
    AF.swapLift(s, c, i, 'row');
    c.lifts[i].sets[0] = 5; c.lifts[i].sets[1] = 5;
    const j = AF.swapLift(s, c, i, 'dbrow');
    c.lifts[j].sets = [5, 5, 5];
    c.lifts[i].sets = c.lifts[i].sets.filter(x => x !== null); // what finishWorkout does for partials
    AF.applySession(s, c);
    assert.equal(s.lifts.row.weight, 140);   // barbell row: its 2 sets were good -> +5
    assert.equal(s.lifts.dbrow.weight, 45);  // dumbbell row: its 3 sets were good -> +5 per dumbbell
    assert.equal(s.nextWorkout, 'B');
  });

  t('a missed set before the swap counts as a miss for the original only', () => {
    const s = AF.defaultState(); s.lifts.row.weight = 135; s.lifts.dbrow.weight = 40;
    const c = AF.newSession(s);
    c.lifts.forEach(e => { if (e.lift !== 'dbrow') e.sets = all5(e); });
    const i = c.lifts.findIndex(e => e.lift === 'dbrow');
    AF.swapLift(s, c, i, 'row');
    c.lifts[i].sets[0] = 3;
    const j = AF.swapLift(s, c, i, 'dbrow');
    c.lifts[j].sets = [5, 5, 5, 5];
    c.lifts[i].sets = c.lifts[i].sets.filter(x => x !== null);
    AF.applySession(s, c);
    assert.equal(s.lifts.row.weight, 135); assert.equal(s.lifts.row.fails, 1);
    assert.equal(s.lifts.dbrow.weight, 45); assert.equal(s.lifts.dbrow.fails, 0);
  });

  t('swap survives save/reload (normalize keeps partial entries and the replacement)', () => {
    const s = AF.defaultState();
    const c = AF.newSession(s);
    const i = c.lifts.findIndex(e => e.lift === 'dbrow');
    c.lifts[i].sets[0] = 5;
    AF.swapLift(s, c, i, 'row');
    s.current = c;
    const back = AF.normalize(JSON.parse(JSON.stringify(s)));
    assert.equal(back.current.lifts[i].lift, 'dbrow'); assert.equal(back.current.lifts[i].partial, true);
    assert.equal(back.current.lifts[i + 1].lift, 'row');
  });

  t('Setup row choice: Workout A can start with Barbell Row or Cable Row; default stays Dumbbell Row', () => {
    const s = AF.defaultState();
    assert.equal(AF.newSession(s).lifts[2].lift, 'dbrow');
    s.rowChoice = 'row'; s.lifts.row.weight = 115;
    const a = AF.newSession(s);
    assert.equal(a.lifts[2].lift, 'row'); assert.equal(a.lifts[2].weight, 115);
    s.rowChoice = 'cablerow';
    assert.equal(AF.newSession(s).lifts[2].lift, 'cablerow');
    s.nextWorkout = 'B'; assert.deepEqual(AF.newSession(s).lifts.map(e => e.lift), ['squat', 'ohp', 'deadlift']);
    const bad = AF.normalize({ units: 'lb', lifts: {}, history: [], rowChoice: 'nonsense' });
    assert.equal(bad.rowChoice, 'dbrow');
  });

  t('existing v2 saved data loads unchanged and gains the variant weights', () => {
    const v2 = AF.defaultState();
    v2.lifts.squat.weight = 185; v2.lifts.dbrow.weight = 35;
    AF.applySession(v2, sess(v2, all5));
    delete v2.lifts.row; AF.VARIANT_LIFTS.forEach(k => delete v2.lifts[k]); delete v2.rowChoice;
    const back = AF.normalize(JSON.parse(JSON.stringify(v2)));
    assert.equal(back.lifts.squat.weight, 190); assert.equal(back.lifts.dbrow.weight, 40);
    assert.equal(back.history.length, 1); assert.equal(back.nextWorkout, 'B');
    assert.equal(back.lifts.row.weight, 65); assert.equal(back.rowChoice, 'dbrow');
  });

  t('cable row progresses on its own and unit switching keeps it on dumbbell-style steps', () => {
    const s = AF.defaultState(); s.rowChoice = 'cablerow'; s.lifts.cablerow.weight = 50;
    AF.applySession(s, sess(s, all5));
    assert.equal(s.lifts.cablerow.weight, 55);
    AF.convertUnits(s, 'kg');
    assert.equal(s.lifts.cablerow.weight, 25);
    assert.deepEqual(AF.warmups(50, AF.defaultState(), 'cablerow'), [{ weight: 25, reps: 8 }]);
  });
};
