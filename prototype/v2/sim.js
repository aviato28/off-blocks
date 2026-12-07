// Off Blocks — prototype v2 simulation. Plan-then-survive.
// Pure logic, plain-data state (cloneable), deterministic per seed. Time: game minutes from 18:40 IST.
(function (root) {
  'use strict';

  function makeRng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const ROAD_Y = 72, TAXI_Y = 100, NOSE_Y = 16, TERM_Y = 9;
  const SPEED = 70, WALK = 45;
  const STANDS = { '20': 40, '21': 95, '22': 150 };
  const CREW_ROOM = { x: 120, y: 4 };
  const CDM_TOL = 5;        // TSAT window ±5
  const SLOT_PENALTY = 8;   // back of the queue after a lost slot

  const TYPES = {
    A320: { len: 37.6, span: 35.8, dur: { deboard: 7, offload: 8, fuel: 9, clean: 6, cater: 6, water: 5, load: 9, board: 10 } },
    A321: { len: 44.5, span: 35.8, dur: { deboard: 9, offload: 10, fuel: 11, clean: 8, cater: 7, water: 5, load: 11, board: 13 } }
  };
  const KINDS = {
    BL: { name: 'Belt loader', setup: 1 }, HD: { name: 'Hydrant dispenser', setup: 1.5 },
    CT: { name: 'Catering truck', setup: 1.5 }, CL: { name: 'Cleaning team', setup: 0, walk: true },
    WL: { name: 'Water/lav truck', setup: 1 }, TG: { name: 'Pushback tug', setup: 1 }
  };
  const TASKS = {
    deboard: { label: 'Deboarding', short: 'DEBRD', kind: null, pre: [], auto: true, code: '15' },
    offload: { label: 'Bags offload', short: 'OFFLD', kind: 'BL', pre: [], code: '32' },
    fuel:    { label: 'Refuelling', short: 'FUEL', kind: 'HD', pre: [], code: '36' },
    topup:   { label: 'Extra fuel', short: '+FUEL', kind: 'HD', pre: ['fuel'], code: '36', dur: 3 },
    clean:   { label: 'Cabin cleaning', short: 'CLEAN', kind: 'CL', pre: ['deboard'], code: '35' },
    cater:   { label: 'Catering', short: 'CATER', kind: 'CT', pre: ['deboard'], code: '37' },
    water:   { label: 'Water & lav', short: 'W/L', kind: 'WL', pre: ['deboard'], code: '34' },
    load:    { label: 'Bags load', short: 'LOAD', kind: 'BL', pre: ['offload'], code: '32' },
    offbag:  { label: 'Offload no-show bag', short: 'BAG', kind: 'BL', pre: ['load'], code: '15', dur: 3 },
    tech:    { label: 'Tech log item', short: 'TECH', kind: null, pre: [], auto: true, code: '41' },
    board:   { label: 'Boarding', short: 'BOARD', kind: null, pre: ['clean'], auto: true, code: '15' },
    doors:   { label: 'Load sheet & doors', short: 'DOORS', kind: null, pre: ['board', 'load', 'cater', 'water', 'fuel'], auto: true, code: '31', dur: 2 },
    push:    { label: 'Pushback', short: 'PUSH', kind: 'TG', pre: ['doors'], code: '39', dur: 3 }
  };
  const ORDER = ['deboard', 'offload', 'fuel', 'topup', 'clean', 'cater', 'water', 'load', 'offbag', 'tech', 'board', 'doors', 'push'];
  const CODE_TEXT = {
    '15': 'Boarding / missing passenger', '31': 'Load sheet late', '32': 'Loading / unloading', '34': 'Servicing equipment',
    '35': 'Aircraft cleaning', '36': 'Fuelling', '37': 'Catering', '39': 'Pushback equipment', '41': 'Aircraft defect',
    '77': 'Ramp ops impaired by weather', '89': 'ATC slot (A-CDM)', '93': 'Late inbound aircraft'
  };
  const SCHEDULE = [
    { id: 'F1', cs: '6E 6417', dest: 'GOI', from: 'DEL', type: 'A320', stand: '21', sta: 0, std: 38 },
    { id: 'F2', cs: '6E 2134', dest: 'CCU', from: 'BOM', type: 'A321', stand: '22', sta: 6, std: 49 },
    { id: 'F3', cs: '6E 587', dest: 'HYD', from: 'MAA', type: 'A320', stand: '20', sta: 15, std: 55 }
  ];
  const FLEET = [['BL', 3], ['HD', 1], ['CT', 1], ['CL', 2], ['WL', 1], ['TG', 1]];

  // No-show profiles: the clues are what a gate agent would actually see. p = chance they make it.
  const NOSHOW = [
    { p: 0.12, show: [4, 8], clues: (r) => ['Checked in ' + clock(r - 62) + ', 1 bag', 'Through security ' + clock(r - 41), 'No boarding-pass scan since', 'Paged twice, no response'] },
    { p: 0.55, show: [2, 6], clues: (r) => ['Checked in ' + clock(r - 48) + ', 1 bag', 'Through security ' + clock(r - 30), 'Lounge entry scanned ' + clock(r - 9), 'Paged once, no response yet'] },
    { p: 0.92, show: [2, 4], clues: (r) => ['Checked in ' + clock(r - 35) + ', 1 bag', 'Through security ' + clock(r - 16), 'Card payment at the café by gate 14, ' + clock(r - 3), 'Answered the page: "on my way"'] },
    { p: 1.0, show: [5, 7], clues: (r) => ['Through-checked from 6E 233 (ex BOM), which blocked in late at ' + clock(r - 6), 'Bag already transferred into your hold', 'Transfer desk escorting: "about 6 minutes"'] }
  ];
  const TECH = [
    { hist: 'No previous entries on this item', p: 0.8 },
    { hist: 'Same fault 1 of last 5 sectors, reset worked', p: 0.6 },
    { hist: 'Same fault 2 of last 5 sectors, reset worked once', p: 0.35 },
    { hist: 'Same fault 3 of last 4 sectors, deferred under MEL yesterday', p: 0.12 }
  ];

  function clock(t) {
    const m = Math.floor(18 * 60 + 40 + t + 1e-6);
    return String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(((m % 60) + 60) % 60).padStart(2, '0');
  }

  function servicePoint(f, task) {
    const sx = STANDS[f.stand], L = TYPES[f.type].len, n = NOSE_Y;
    switch (task) {
      case 'offload': case 'load': case 'offbag': return { x: sx + 5, y: n + 9, ax: sx + 5 };
      case 'fuel': case 'topup': return { x: sx + 12, y: n + 0.47 * L, ax: sx + 12 };
      case 'clean': return { x: sx - 4, y: n + 5, ax: sx - 4 };
      case 'cater': return { x: sx + 4, y: n + L - 4, ax: sx + 4 };
      case 'water': return { x: sx + 3, y: n + L - 8, ax: sx + 22 };
      case 'push': return { x: sx, y: n + 2, ax: sx - 22 };
    }
  }
  function routeFor(v, to) {
    const p = [{ x: v.x, y: v.y }];
    if (KINDS[v.kind].walk) p.push({ x: v.x, y: TERM_Y }, { x: to.x, y: TERM_Y }, { x: to.x, y: to.y });
    else p.push({ x: v.x, y: ROAD_Y }, { x: to.ax, y: ROAD_Y }, { x: to.ax, y: to.y }, { x: to.x, y: to.y });
    return p.filter((q, i) => i === 0 || q.x !== p[i - 1].x || q.y !== p[i - 1].y);
  }

  const flight = (g, id) => g.flights.find((f) => f.id === id);
  const veh = (g, id) => g.vehicles.find((v) => v.id === id);
  const dur = (g, f, task) => (task === 'tech' ? f.techDur : TASKS[task].dur || TYPES[f.type].dur[task]);
  function log(g, msg, kind) { if (!g.proj) g.events.push({ t: g.t, msg, kind: kind || 'info' }); }
  function newTask() { return { st: 'locked', prog: 0, veh: null, t0: null, t1: null }; }

  function create(seed) {
    const r = makeRng(seed), ri = (a, b) => a + Math.floor(r() * (b - a + 1));
    const g = { seed, t: 0, proj: false, over: false, flights: [], vehicles: [], events: [], pending: null, scn: {} };
    for (const s of SCHEDULE) {
      const f = Object.assign({}, s, { eta: s.sta + ri(-2, 2), tobt: s.std, atcq: ri(0, 3), penalty: 0, state: 'inbound', pos: 1,
        aibt: null, aobt: null, readyT: null, slotLost: false, tasks: {}, techDur: 0, hookT: null });
      f.tsat = f.tobt + f.atcq;
      for (const id of ORDER) if (!['topup', 'offbag', 'tech'].includes(id)) f.tasks[id] = newTask();
      g.flights.push(f);
    }
    const late = g.flights[ri(1, 2)];
    late.eta += ri(4, 8); late.lateInbound = true;
    for (const [k, n] of FLEET) for (let i = 1; i <= n; i++) {
      const slot = g.vehicles.filter((v) => !KINDS[v.kind].walk).length;
      const home = KINDS[k].walk ? { x: CREW_ROOM.x + i * 6, y: CREW_ROOM.y } : { x: 202 + (slot % 2) * 11, y: 61 + Math.floor(slot / 2) * 4.2 };
      g.vehicles.push({ id: k + '-' + i, kind: k, x: home.x, y: home.y, dir: 0, state: 'idle', path: null, queue: [], cur: null, brokenUntil: 0, waitT: 0, jobs: [] });
    }
    // Scenario: every hidden truth is drawn now, so a projection never consumes randomness.
    const fs = g.flights.map((f) => f.id);
    const pick = () => fs[ri(0, 2)];
    g.scn.storm = { fc0: ri(16, 28), fcLen: 5 };
    g.scn.storm.t0 = g.scn.storm.fc0 + ri(-3, 3); g.scn.storm.len = ri(3, 7); g.scn.storm.started = false;
    g.scn.fault = { at: ri(7, 18), lo: 4, hi: 14, truth: 4 + Math.round(r() * 10), fired: false };
    const prof = ri(0, 3), ns = NOSHOW[prof];
    g.scn.noshow = { fid: pick(), prof, shows: r() < ns.p, after: ns.show[0] + r() * (ns.show[1] - ns.show[0]), fired: false };
    let tf = pick(); while (tf === g.scn.noshow.fid) tf = pick();
    const tp = ri(0, 3);
    g.scn.tech = { fid: tf, prof: tp, works: r() < TECH[tp].p, fired: false };
    let ff = pick(); while (ff === tf) ff = pick();
    g.scn.fuel = { fid: ff, kg: ri(6, 12) * 100, fired: false };
    defaultPlan(g);
    log(g, late.cs + ' inbound is late, ACARS ETA ' + clock(late.eta) + '.', 'warn');
    return g;
  }

  // A plausible but naive starting plan: one loader per stand, everything else first come first served.
  function defaultPlan(g) {
    const need = (f, task) => f.eta + ({ offload: 1, fuel: 1, clean: 9, cater: 9, water: 9, load: 10, push: f.std - f.eta - 6 })[task];
    const jobs = [];
    for (const f of g.flights) for (const task of ['offload', 'fuel', 'clean', 'cater', 'water', 'load', 'push']) jobs.push({ f, task, k: need(f, task) });
    jobs.sort((a, b) => a.k - b.k);
    const bl = { '20': 'BL-1', '21': 'BL-2', '22': 'BL-3' };
    let cl = 0;
    for (const j of jobs) {
      const kind = TASKS[j.task].kind;
      let vid = kind + '-1';
      if (kind === 'BL') vid = bl[j.f.stand];
      if (kind === 'CL') vid = 'CL-' + ((cl++ % 2) + 1);
      assign(g, j.f.id, j.task, vid);
    }
  }

  // ---------- planning API ----------
  function assign(g, fid, task, vid, index) {
    const f = flight(g, fid), v = veh(g, vid), t = f && f.tasks[task];
    if (!f || !v || !t || t.st === 'done' || t.st === 'active' || TASKS[task].kind !== v.kind) return false;
    if (t.veh) {
      const o = veh(g, t.veh);
      if (o.cur && o.cur.fid === fid && o.cur.task === task) {
        if (o.state === 'work' || o.state === 'hooked') return false;
        o.cur = null; if (o.state !== 'broken') { o.state = 'idle'; o.path = null; }
        o.jobs = o.jobs.filter((j) => !(j.fid === fid && j.task === task));
      }
      o.queue = o.queue.filter((q) => !(q.fid === fid && q.task === task));
    }
    t.veh = vid;
    const item = { fid, task };
    if (index == null || index > v.queue.length) v.queue.push(item); else v.queue.splice(Math.max(0, index), 0, item);
    return true;
  }
  function movable(g, fid, task) {
    const t = flight(g, fid).tasks[task];
    if (!t || t.st === 'done' || t.st === 'active') return false;
    const v = t.veh && veh(g, t.veh);
    return !(v && v.cur && v.cur.fid === fid && v.cur.task === task && (v.state === 'work' || v.state === 'hooked' || v.state === 'setup'));
  }
  function setTobt(g, fid, tobt) {
    const f = flight(g, fid);
    if (!f || f.aobt != null || (f.tasks.doors && f.tasks.doors.st === 'done')) return false;
    f.tobt = Math.max(Math.round(g.t) + 5, Math.round(tobt));
    f.tsat = f.tobt + f.atcq + f.penalty;
    log(g, f.cs + ' TOBT ' + clock(f.tobt) + ', TSAT ' + clock(f.tsat) + '.', 'info');
    return true;
  }

  // ---------- decisions ----------
  function decide(g, choice) {
    const p = g.pending; if (!p) return false;
    const f = flight(g, p.fid);
    if (p.type === 'fault') {
      if (choice.startsWith('swap:')) {
        const to = choice.slice(5), v = veh(g, p.vid), tv = veh(g, to);
        if (tv.cur && (tv.state === 'travel' || tv.state === 'wait')) { // not started yet: it can take the urgent work first
          tv.jobs = tv.jobs.filter((x) => !(x.fid === tv.cur.fid && x.task === tv.cur.task && x.t1 == null));
          tv.queue.unshift(tv.cur); tv.cur = null; tv.state = 'idle'; tv.path = null;
        }
        const jobs = (v.cur ? [v.cur] : []).concat(v.queue);
        for (const j of jobs.slice().reverse()) {
          const t = flight(g, j.fid).tasks[j.task];
          if (t.st === 'active') t.st = 'ready';
          if (v.cur && v.cur === j) { v.cur = null; v.jobs = v.jobs.filter((x) => !(x.fid === j.fid && x.task === j.task && x.t1 == null)); }
          v.queue = v.queue.filter((q) => q !== j);
          t.veh = null; assign(g, j.fid, j.task, to, 0);
        }
        log(g, p.vid + ' work moved to ' + to + '.', 'info');
      }
    } else if (p.type === 'noshow') {
      if (choice === 'wait') { g.scn.noshow.waitUntil = g.t + 3; log(g, f.cs + ': holding 3 min for the passenger.', 'info'); }
      else {
        f.tasks.offbag = newTask(); g.scn.noshow.offloading = true;
        assign(g, f.id, 'offbag', choice.slice(4), 0);
        log(g, f.cs + ': offloading the bag with ' + choice.slice(4) + '.', 'warn');
      }
    } else if (p.type === 'fuel') {
      f.tasks.topup = newTask();
      assign(g, f.id, 'topup', 'HD-1', choice === 'next' ? 0 : undefined);
    } else if (p.type === 'tech') {
      const w = g.proj ? !!g.forceTech : g.scn.tech.works; // projections never peek at the hidden outcome
      f.tasks.tech = newTask();
      if (choice === 'reset') { f.techDur = w ? 3 : 3 + 16; g.scn.tech.reset = true; }
      else f.techDur = 16;
    }
    g.pending = null;
    return true;
  }

  function preMet(f, task) {
    if (f.state !== 'onstand') return false;
    let pre = TASKS[task].pre.slice();
    if (task === 'doors') for (const x of ['topup', 'offbag', 'tech']) if (f.tasks[x]) pre.push(x);
    if (task === 'board' && f.noshowHold) return false;
    return pre.every((p) => f.tasks[p] && f.tasks[p].st === 'done');
  }
  function storm(g) {
    const s = g.scn.storm;
    if (g.proj && !s.started) return g.t >= s.fc0 && g.t < s.fc0 + s.fcLen;
    if (g.proj && s.started && !s.ended) return g.t < s.t0 + Math.max(s.fcLen, g.realT - s.t0 + 1);
    return g.t >= s.t0 && g.t < s.t0 + s.len;
  }

  // ---------- simulation step ----------
  function moveAlong(v, dist) {
    while (dist > 0 && v.path && v.path.length > 1) {
      const a = v.path[0], b = v.path[1], dx = b.x - a.x, dy = b.y - a.y, seg = Math.abs(dx) + Math.abs(dy);
      if (seg <= dist) { v.path.shift(); dist -= seg; v.x = b.x; v.y = b.y; }
      else { const k = dist / seg; v.x = a.x + dx * k; v.y = a.y + dy * k; v.path[0] = { x: v.x, y: v.y }; dist = 0; }
      if (dx || dy) v.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 0 : Math.PI) : (dy > 0 ? Math.PI / 2 : -Math.PI / 2);
    }
    return !v.path || v.path.length <= 1;
  }
  function jobRec(v, j) { return v.jobs.find((x) => x.fid === j.fid && x.task === j.task && x.t1 == null); }

  function stepVehicle(g, v, dt) {
    if (v.state === 'broken') {
      const until = g.proj && g.scn.fault.fired && !g.scn.fault.fixed ? g.scn.fault.firedAt + (g.scn.fault.lo + g.scn.fault.hi) / 2 : v.brokenUntil;
      if (g.t < until) return;
      v.state = v.cur ? 'travel' : 'idle'; g.scn.fault.fixed = !g.proj || g.scn.fault.fixed;
      log(g, v.id + ' is serviceable again.', 'good');
      if (v.cur) v.path = routeFor(v, servicePoint(flight(g, v.cur.fid), v.cur.task));
    }
    if (storm(g)) return;
    if (!v.cur && v.queue.length) {
      v.cur = v.queue.shift();
      v.path = routeFor(v, servicePoint(flight(g, v.cur.fid), v.cur.task));
      v.state = 'travel';
      v.jobs.push({ fid: v.cur.fid, task: v.cur.task, tv: g.t, arr: null, t0: null, t1: null });
    }
    const spd = (KINDS[v.kind].walk ? WALK : SPEED) * dt;
    if (v.state === 'travel' || v.state === 'return') {
      if (moveAlong(v, spd)) {
        v.path = null;
        if (v.state === 'return') { v.state = 'idle'; return; }
        v.state = 'wait'; v.waitT = 0; jobRec(v, v.cur).arr = g.t;
      }
      return;
    }
    if (v.state === 'idle') return;
    const f = flight(g, v.cur.fid), t = f.tasks[v.cur.task];
    if (v.state === 'wait') {
      const hookEarly = v.cur.task === 'push' && f.state === 'onstand' && (f.tasks.board.st === 'active' || f.tasks.board.st === 'done');
      if (f.state === 'onstand' && (t.st === 'ready' || t.st === 'active' || hookEarly)) { v.state = 'setup'; v.waitT = 0; }
      return;
    }
    if (v.state === 'setup') {
      v.waitT += dt;
      if (v.waitT >= KINDS[v.kind].setup) {
        const rec = jobRec(v, v.cur);
        if (rec.t0 == null) rec.t0 = g.t;
        if (v.cur.task === 'push') { v.state = 'hooked'; f.hookT = g.t; return; }
        v.state = 'work';
        if (t.st !== 'active') { t.st = 'active'; if (t.t0 == null) t.t0 = g.t; }
      }
      return;
    }
    if (v.state === 'hooked') return; // push handled by the flight
    if (v.state === 'work' && t.st === 'done') {
      jobRec(v, v.cur).t1 = g.t;
      v.cur = null;
      if (!v.queue.length) {
        const tgt = KINDS[v.kind].walk ? { x: v.x, y: 5 } : { x: Math.min(205, Math.max(15, v.x)), y: ROAD_Y, ax: Math.min(205, Math.max(15, v.x)) };
        v.path = routeFor(v, tgt); v.state = 'return';
      } else v.state = 'idle';
    }
  }

  function fireDisruptions(g) {
    const S = g.scn;
    if (g.proj) { noshowFollowUp(g); return; } // projections only play out what is already known
    if (!S.storm.started && g.t >= S.storm.t0) { S.storm.started = true; log(g, 'Lightning within 5 nm. Ramp activity suspended (boarding via bridge continues).', 'bad'); }
    if (S.storm.started && !S.storm.ended && g.t >= S.storm.t0 + S.storm.len) { S.storm.ended = true; log(g, 'Lightning alert cancelled. Ramp ops resume.', 'good'); }
    if (!S.fault.fired && g.t >= S.fault.at) {
      const bl = g.vehicles.filter((v) => v.kind === 'BL');
      const v = bl.find((b) => b.state === 'work') || bl.find((b) => b.cur) || bl[0];
      S.fault.fired = true; S.fault.firedAt = g.t; S.fault.vid = v.id;
      v.state = 'broken'; v.brokenUntil = g.t + S.fault.truth;
      if (v.cur) { const t = flight(g, v.cur.fid).tasks[v.cur.task]; if (t.st === 'active') t.st = 'ready'; }
      g.pending = { type: 'fault', vid: v.id, fid: v.cur ? v.cur.fid : null, lo: S.fault.lo, hi: S.fault.hi };
      log(g, v.id + ' hydraulic leak. Engineer estimate ' + S.fault.lo + '–' + S.fault.hi + ' min.', 'bad');
    }
    for (const f of g.flights) {
      if (f.state !== 'onstand') continue;
      if (S.tech.fid === f.id && !S.tech.fired && f.tasks.deboard.st === 'done') {
        S.tech.fired = true; g.pending = { type: 'tech', fid: f.id, hist: TECH[S.tech.prof].hist };
        log(g, f.cs + ': captain has a tech log entry, PACK 2 FAULT.', 'bad');
      }
      if (S.fuel.fid === f.id && !S.fuel.fired && f.tasks.board.st === 'active') {
        S.fuel.fired = true; g.pending = { type: 'fuel', fid: f.id, kg: S.fuel.kg };
        log(g, f.cs + ': captain requests ' + S.fuel.kg + ' kg extra fuel.', 'warn');
      }
      const N = S.noshow;
      if (N.fid === f.id && !N.fired && f.tasks.board.st === 'active' && f.tasks.board.prog >= 0.85) {
        N.fired = true; N.firedAt = g.t; f.noshowHold = true;
        g.pending = { type: 'noshow', fid: f.id, clues: NOSHOW[N.prof].clues(g.t) };
        log(g, f.cs + ': one checked-in passenger missing at gate close.', 'bad');
      }
    }
    noshowFollowUp(g);
  }

  function noshowFollowUp(g) {
    const N = g.scn.noshow, f = flight(g, N.fid);
    if (f.state !== 'onstand') return;
      if (N.fired && f.noshowHold) {
        const shows = g.proj ? !!g.forceShow : N.shows;
        const after = g.proj ? (NOSHOW[N.prof].show[0] + NOSHOW[N.prof].show[1]) / 2 : N.after;
        if (shows && g.t >= N.firedAt + after) {
          f.noshowHold = false; log(g, f.cs + ': passenger made it to the gate.', 'good');
          if (f.tasks.offbag && f.tasks.offbag.st !== 'done') { const v = veh(g, f.tasks.offbag.veh); if (!(v && v.cur && v.cur.task === 'offbag' && v.state === 'work')) { if (v) { v.queue = v.queue.filter((q) => q.task !== 'offbag' || q.fid !== f.id); if (v.cur && v.cur.task === 'offbag' && v.cur.fid === f.id) { v.cur = null; v.state = 'idle'; v.jobs = v.jobs.filter((j) => !(j.task === 'offbag' && j.fid === f.id)); } } delete f.tasks.offbag; } }
        } else if (N.waitUntil != null && g.t >= N.waitUntil && !N.offloading) {
          N.waitUntil = null;
          if (g.proj) { f.tasks.offbag = newTask(); N.offloading = true; const bl = g.vehicles.filter((v) => v.kind === 'BL' && v.state !== 'broken'); assign(g, f.id, 'offbag', bl[0].id, 0); }
          else g.pending = { type: 'noshow', fid: f.id, clues: NOSHOW[N.prof].clues(N.firedAt).concat(['Still not at the gate, ' + clock(g.t)]) };
        }
      }
  }

  function step(g, dt) {
    if (g.over || g.pending) return;
    g.t += dt;
    fireDisruptions(g);
    if (g.pending) return;
    const st = storm(g);
    for (const f of g.flights) {
      if (f.state === 'inbound' && g.t >= f.eta) f.state = 'taxi';
      if (f.state === 'taxi') { f.pos = Math.max(0, 1 - (g.t - f.eta)); if (f.pos === 0) { f.state = 'onstand'; f.aibt = g.t; log(g, f.cs + ' on blocks, stand ' + f.stand + '.'); } }
      if (f.state === 'onstand') {
        for (const id in f.tasks) {
          const t = f.tasks[id];
          if (t.st === 'locked' && preMet(f, id)) t.st = 'ready';
          if (t.st === 'ready' && TASKS[id].auto && (id !== 'deboard' || g.t - f.aibt >= 1)) {
            if (id === 'board' && f.noshowHold) continue;
            t.st = 'active'; t.t0 = g.t;
          }
          if (t.st !== 'active' || id === 'push') continue;
          const v = t.veh && veh(g, t.veh);
          if (TASKS[id].kind && !(v && v.state === 'work' && v.cur && v.cur.fid === f.id && v.cur.task === id)) continue;
          let rate = 1;
          if (TASKS[id].kind && st) rate = 0;
          if ((id === 'fuel' || id === 'topup') && f.tasks.board.st === 'active') rate = 0.8;
          if (id === 'board' && (f.tasks.fuel.st === 'active' || (f.tasks.topup && f.tasks.topup.st === 'active'))) rate = 0.9;
          if (id === 'board' && f.noshowHold && t.prog >= 0.85) rate = 0;
          t.prog = Math.min(1, t.prog + dt / dur(g, f, id) * rate);
          if (t.prog >= 1) {
            t.st = 'done'; t.t1 = g.t;
            if (id === 'offbag') { f.noshowHold = false; }
            if (id === 'tech') log(g, f.cs + ': tech item ' + (f.techDur <= 3 ? 'cleared by reset.' : 'resolved, MEL dispatch signed.'), 'good');
            if (id === 'doors') log(g, f.cs + ': doors closed.');
          }
        }
        // A-CDM: miss TSAT + 5 and the slot is gone.
        if (f.aobt == null && !f.slotLost && g.t > f.tsat + CDM_TOL) {
          f.slotLost = true; f.penalty = SLOT_PENALTY;
          f.tobt = Math.round(g.t) + 5; f.tsat = f.tobt + f.atcq + f.penalty;
          log(g, f.cs + ': TSAT missed, slot lost. New TSAT ' + clock(f.tsat) + '.', 'bad');
        }
        const ready = f.tasks.doors.st === 'done' && f.hookT != null;
        if (ready && f.readyT == null) f.readyT = Math.max(f.tasks.doors.t1, f.hookT);
        if (ready && g.t >= f.tsat - CDM_TOL && !st) beginPush(g, f);
      }
      if (f.state === 'pushing') {
        const pt = f.tasks.push;
        if (!st) pt.prog = Math.min(1, pt.prog + dt / dur(g, f, 'push'));
        f.pos = -pt.prog;
        if (pt.prog >= 1) {
          pt.st = 'done'; pt.t1 = g.t; f.state = 'gone';
          const v = veh(g, pt.veh); v.x = STANDS[f.stand]; v.y = TAXI_Y - 6; v.state = 'work';
          jobRec(v, v.cur).t1 = g.t;
          v.cur = null; v.state = v.queue.length ? 'idle' : 'return';
          if (v.state === 'return') v.path = routeFor(v, { x: v.x, y: ROAD_Y, ax: v.x });
        }
      }
    }
    for (const v of g.vehicles) stepVehicle(g, v, dt);
    if (g.flights.every((f) => f.state === 'gone') || g.t > 150) g.over = true;
  }

  function beginPush(g, f) {
    f.state = 'pushing'; f.aobt = g.t; f.tasks.push.st = 'active'; f.tasks.push.t0 = g.t;
    f.delay = Math.max(0, Math.floor(f.aobt - f.std + 1e-6));
    f.code = f.delay ? delayCode(g, f) : null;
    log(g, f.cs + ' off blocks ' + clock(f.aobt) + (f.delay ? ' (+' + f.delay + ')' : ', on time'), f.delay ? 'warn' : 'good');
  }
  function delayCode(g, f) {
    if (f.lateInbound && f.aibt - (f.sta + 1) >= f.delay) return '93';
    if (f.slotLost) return '89';
    if (f.readyT != null && f.aobt - f.readyT >= 2 && f.tasks.doors.t1 < f.hookT - 1) return '39';
    let last = null;
    for (const p of ['board', 'load', 'cater', 'water', 'fuel', 'topup', 'offbag', 'tech']) {
      const t = f.tasks[p]; if (t && t.t1 != null && (!last || t.t1 > f.tasks[last].t1)) last = p;
    }
    const lt = f.tasks[last], s = g.scn.storm;
    if (s.started && s.t0 < lt.t1 && s.t0 + s.len > lt.t0) return '77';
    return TASKS[last].code;
  }

  // ---------- projection ----------
  function clone(g) { return JSON.parse(JSON.stringify(g)); }
  function project(g, opts) {
    const p = clone(g);
    p.proj = true; p.realT = g.t; p.pending = null; p.events = [];
    if (opts) Object.assign(p, opts);
    let n = 0;
    while (!p.over && n++ < 3000) {
      step(p, 0.1);
      if (p.pending) { // a known decision still open inside a projection: take the cautious default
        if (p.pending.type === 'noshow') decide(p, 'off:' + (p.vehicles.find((v) => v.kind === 'BL' && v.state !== 'broken') || { id: 'BL-1' }).id);
        else if (p.pending.type === 'fault') decide(p, 'wait');
        else if (p.pending.type === 'fuel') decide(p, 'later');
        else decide(p, 'engineer');
      }
    }
    return p;
  }
  function decisionOptions(g) {
    const P = g.pending; if (!P) return [];
    const f = P.fid && flight(g, P.fid);
    const opts = [];
    const sim = (choice, extra) => { const c = clone(g); c.proj = true; c.realT = g.t; Object.assign(c, extra || {}); decide(c, choice); return summary(project(c, extra)); };
    if (P.type === 'fault') {
      opts.push({ id: 'wait', label: 'Wait for the repair', note: 'Projection assumes ' + ((P.lo + P.hi) / 2) + ' min', out: [sim('wait')] });
      for (const v of g.vehicles) if (v.kind === 'BL' && v.id !== P.vid) {
        const busy = v.state === 'work' && v.cur;
        opts.push({ id: 'swap:' + v.id, label: 'Give ' + P.vid + "'s jobs to " + v.id, note: busy ? v.id + ' finishes its current job first, then does them before the rest of its list' : v.id + ' does them before the rest of its list', out: [sim('swap:' + v.id)] });
      }
    } else if (P.type === 'noshow') {
      for (const v of g.vehicles) if (v.kind === 'BL' && v.state !== 'broken') opts.push({ id: 'off:' + v.id, label: 'Offload the bag now, ' + v.id, out: [sim('off:' + v.id)] });
      opts.push({ id: 'wait', label: 'Hold 3 more minutes', out: [Object.assign(sim('wait', { forceShow: true }), { tag: 'if they show' }), Object.assign(sim('wait', { forceShow: false }), { tag: 'if not' })] });
    } else if (P.type === 'fuel') {
      opts.push({ id: 'next', label: 'HD-1 does it next', out: [sim('next')] });
      opts.push({ id: 'later', label: 'HD-1 does it after its planned jobs', out: [sim('later')] });
    } else if (P.type === 'tech') {
      opts.push({ id: 'reset', label: 'Captain tries a reset (3 min)', out: [Object.assign(sim('reset', { forceTech: true }), { tag: 'if it clears' }), Object.assign(sim('reset', { forceTech: false }), { tag: 'if not (+engineer)' })] });
      opts.push({ id: 'engineer', label: 'Call the engineer now (MEL dispatch, ~16 min)', out: [sim('engineer')] });
    }
    return opts;
  }
  function summary(p) {
    return { flights: p.flights.map((f) => ({ id: f.id, cs: f.cs, aobt: f.aobt, delay: f.aobt == null ? null : Math.max(0, Math.floor(f.aobt - f.std + 1e-6)), slotLost: f.slotLost, readyT: f.readyT, tsat: f.tsat })),
      total: p.flights.reduce((a, f) => a + (f.aobt == null ? 30 : Math.max(0, Math.floor(f.aobt - f.std + 1e-6))), 0) };
  }
  function result(g) {
    const s = summary(g);
    const onTime = s.flights.filter((f) => f.delay === 0).length, slots = s.flights.filter((f) => f.slotLost).length;
    const stars = s.total <= 2 ? 3 : s.total <= 8 ? 2 : s.total <= 18 ? 1 : 0;
    return Object.assign(s, { onTime, slots, stars, codes: g.flights.map((f) => f.code) });
  }

  const api = { create, step, assign, movable, setTobt, decide, project, decisionOptions, summary, result, clock, servicePoint, storm,
    TASKS, ORDER, KINDS, TYPES, STANDS, CODE_TEXT, ROAD_Y, TAXI_Y, NOSE_Y, TERM_Y, CDM_TOL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.OffBlocksSim2 = api;
})(typeof self !== 'undefined' ? self : this);
