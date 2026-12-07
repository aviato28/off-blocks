// Headless checks for prototype v2. Run: node prototype/v2/sim.test.js
'use strict';
const S = require('./sim.js');
const assert = require('assert');

function play(seed, policy, mutate) {
  const g = S.create(seed);
  if (mutate) mutate(g);
  let n = 0;
  while (!g.over && n++ < 20000) {
    if (g.pending) {
      const opts = S.decisionOptions(g);
      let pick = opts[0];
      if (policy === 'best') {
        const score = (o) => o.out.reduce((a, x) => a + x.total, 0) / o.out.length;
        pick = opts.slice().sort((a, b) => score(a) - score(b))[0];
      }
      S.decide(g, pick.id);
      continue;
    }
    S.step(g, 0.1);
  }
  return g;
}

// 1. Determinism.
assert.deepStrictEqual(S.result(play(7, 'first')), S.result(play(7, 'first')));

// 2. With no hidden disruptions, the projection made at the start is exactly what happens.
for (let s = 1; s <= 40; s++) {
  const calm = (g) => {
    g.scn.fault.at = 999; g.scn.tech.fired = true; g.scn.fuel.fired = true; g.scn.noshow.fired = true;
    g.scn.storm.t0 = g.scn.storm.fc0; g.scn.storm.len = g.scn.storm.fcLen;
  };
  const g0 = S.create(s); calm(g0);
  const p = S.summary(S.project(g0));
  const real = S.summary(play(s, 'first', calm));
  assert.deepStrictEqual(p.flights.map((f) => f.aobt && +f.aobt.toFixed(1)), real.flights.map((f) => f.aobt && +f.aobt.toFixed(1)), 'seed ' + s + ' projection matches reality');
}

// 3. Every shift finishes, sequencing holds.
for (let s = 1; s <= 150; s++) {
  const g = play(s, 'best');
  for (const f of g.flights) {
    assert.strictEqual(f.state, 'gone', 'seed ' + s + ' ' + f.cs + ' departed');
    const T = f.tasks;
    assert.ok(T.clean.t0 >= T.deboard.t1 - 1e-9 && T.load.t0 >= T.offload.t1 - 1e-9 && T.board.t0 >= T.clean.t1 - 1e-9);
    assert.ok(f.aobt >= T.doors.t1 - 1e-9 && f.aobt >= f.tsat - S.CDM_TOL - 1e-9, 'push inside the TSAT window');
  }
}

// 4. Difficulty: default plan, no replanning, no TOBT updates.
for (const pol of ['first', 'best']) {
  const stars = [0, 0, 0, 0]; let tot = 0, slots = 0;
  for (let s = 1; s <= 200; s++) { const r = S.result(play(s, pol)); stars[r.stars]++; tot += r.total; slots += r.slots; }
  console.log(('default plan, ' + pol + ' decisions').padEnd(34), 'stars 0/1/2/3', stars.join('/'), ' avg delay', (tot / 200).toFixed(1), ' slots lost', slots);
}
console.log('all checks passed');
