// Headless checks for the prototype sim: determinism, invariants, and a greedy bot to gauge difficulty.
// Run: node prototype/sim.test.js
'use strict';
const S = require('./sim.js');
const assert = require('assert');

function greedy(g, opts) {
  for (const f of g.flights) {
    if (f.state !== 'onstand') continue;
    for (const id of S.ORDER) {
      const t = f.tasks[id];
      if (!t || t.st === 'done' || !S.TASKS[id].kind) continue;
      const cur = t.veh && g.vehicles.find((v) => v.id === t.veh);
      if (cur && opts.smart && t.st !== 'active' && !(cur.cur && cur.cur.fid === f.id && cur.cur.task === id)) {
        const idle = g.vehicles.filter((v) => v.kind === cur.kind && v !== cur && v.state !== 'broken' && !v.cur && !v.queue.length);
        const best = idle.sort((a, b) => S.eta(g, a, f, id) - S.eta(g, b, f, id))[0];
        if (best && S.eta(g, best, f, id) + 2 < S.eta(g, cur, f, id)) { S.assign(g, f.id, id, best.id); continue; }
      }
      if (cur && !(opts.smart && cur.state === 'broken')) continue;
      let ok = t.st === 'ready' || t.st === 'active';
      if (opts.smart && id === 'load' && f.tasks.offload.veh && !cur) ok = true;          // same loader carries on
      if (opts.smart && id === 'push' && f.tasks.board.st === 'active' && f.tasks.board.prog > 0.6 && ['load','cater','water','fuel'].every((p) => f.tasks[p].st === 'done' || f.tasks[p].prog > 0.6)) ok = true; // call the tug early
      if (!ok) continue;
      let vs = g.vehicles.filter((v) => v.kind === S.TASKS[id].kind && v.state !== 'broken');
      if (opts.smart && id === 'load' && f.tasks.offload.veh && !cur) vs = vs.filter((v) => v.id === f.tasks.offload.veh).concat(vs);
      if (!vs.length) continue;
      if (!(opts.smart && id === 'load' && f.tasks.offload.veh && !cur)) vs.sort((a, b) => S.eta(g, a, f, id) - S.eta(g, b, f, id));
      S.assign(g, f.id, id, vs[0].id);
    }
    if (f.tasks.board.st === 'ready') S.startBoarding(g, f.id);
    if (f.noShow && f.noShow.state === 'pending' && opts.offload) S.resolveNoShow(g, f.id, 'offload');
  }
}

module.exports = { greedy };
function play(seed, opts) {
  const g = S.create(seed);
  let n = 0;
  while (!g.over && n++ < 100000) { greedy(g, opts); S.step(g, 0.05); }
  return { g, r: S.result(g) };
}

// determinism
assert.deepStrictEqual(play(42, {}).r, play(42, {}).r, 'same seed, same result');

// invariants over many seeds
for (let s = 1; s <= 200; s++) {
  const { g, r } = play(s, { smart: true, offload: true });
  assert.ok(g.over, 'seed ' + s + ' finished');
  for (const f of g.flights) {
    assert.strictEqual(f.state, 'gone', 'seed ' + s + ' ' + f.cs + ' departed');
    const T = f.tasks;
    assert.ok(T.clean.t0 >= T.deboard.t1 - 1e-9, 'clean after deboard');
    assert.ok(T.load.t0 >= T.offload.t1 - 1e-9, 'load after offload');
    assert.ok(T.board.t0 >= T.clean.t1 - 1e-9, 'board after clean');
    for (const p of S.TASKS.doors.pre) assert.ok(T.doors.t0 >= T[p].t1 - 1e-9, 'doors after ' + p);
    assert.ok(f.aobt >= T.doors.t1 - 1e-9, 'push after doors');
  }
  assert.ok(r.stars >= 0 && r.stars <= 3);
}

// difficulty report
for (const [name, opts] of [['greedy, wait for no-show', {}], ['greedy + offload', { offload: true }], ['smart + offload', { smart: true, offload: true }], ['smart + wait', { smart: true }]]) {
  const stars = [0, 0, 0, 0]; let tot = 0; const codes = {};
  for (let s = 1; s <= 300; s++) {
    const { r } = play(s, opts);
    stars[r.stars]++; tot += r.total;
    for (const f of r.flights) if (f.code) codes[f.code] = (codes[f.code] || 0) + 1;
  }
  console.log(name.padEnd(30), 'stars 0/1/2/3:', stars.join('/'), ' avg total delay', (tot / 300).toFixed(1), ' codes', JSON.stringify(codes));
}
console.log('all checks passed');
