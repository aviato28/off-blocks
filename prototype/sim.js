// Off Blocks — turnaround simulation (prototype). Pure logic, no DOM.
// Time unit: game minutes from 18:40 local. Distance unit: metres.
(function (root) {
  'use strict';

  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const ROAD_Y = 72, TAXI_Y = 100, NOSE_Y = 16, TERM_Y = 9;
  const SPEED = 70;   // effective GSE speed on the apron, m per game minute
  const WALK = 45;    // cleaners walking through the terminal
  const STANDS = { '20': 40, '21': 95, '22': 150 };
  const DEPOT = { x: 212, y: ROAD_Y };
  const CREW_ROOM = { x: 120, y: 4 };

  const TYPES = {
    A320: { len: 37.6, span: 35.8, dur: { deboard: 7, offload: 8, fuel: 9, clean: 6, cater: 6, water: 5, load: 9, board: 10 } },
    A321: { len: 44.5, span: 35.8, dur: { deboard: 9, offload: 10, fuel: 11, clean: 8, cater: 7, water: 5, load: 11, board: 13 } }
  };

  const KINDS = {
    BL: { name: 'Belt loader', setup: 1 },
    HD: { name: 'Hydrant dispenser', setup: 1.5 },
    CT: { name: 'Catering truck', setup: 1.5 },
    CL: { name: 'Cleaning team', setup: 0, walk: true },
    WL: { name: 'Water/lav truck', setup: 1 },
    TG: { name: 'Pushback tug', setup: 1 }
  };

  // IATA delay codes (AHM 730) used for the debrief.
  const TASKS = {
    deboard: { label: 'Deboarding', kind: null, pre: [], code: '15', auto: true },
    offload: { label: 'Bags offload', kind: 'BL', pre: [], code: '32' },
    fuel:    { label: 'Refuelling', kind: 'HD', pre: [], code: '36' },
    clean:   { label: 'Cabin cleaning', kind: 'CL', pre: ['deboard'], code: '35' },
    cater:   { label: 'Catering', kind: 'CT', pre: ['deboard'], code: '37' },
    water:   { label: 'Water & lav', kind: 'WL', pre: ['deboard'], code: '34' },
    load:    { label: 'Bags load', kind: 'BL', pre: ['offload'], code: '32' },
    board:   { label: 'Boarding', kind: null, pre: ['clean'], code: '15', manual: true },
    offbag:  { label: 'Offload no-show bag', kind: 'BL', pre: ['load'], code: '15', dur: 3 },
    doors:   { label: 'Load sheet & doors', kind: null, pre: ['board', 'load', 'cater', 'water', 'fuel'], code: '31', auto: true, dur: 2 },
    push:    { label: 'Pushback', kind: 'TG', pre: ['doors'], code: '39', dur: 3 }
  };
  const ORDER = ['deboard', 'offload', 'fuel', 'clean', 'cater', 'water', 'load', 'board', 'offbag', 'doors', 'push'];
  const CODE_TEXT = {
    '15': 'Boarding / missing passenger', '31': 'Load sheet late', '32': 'Loading / unloading',
    '34': 'Servicing equipment', '35': 'Aircraft cleaning', '36': 'Fuelling', '37': 'Catering',
    '39': 'Pushback equipment', '77': 'Ramp ops impaired by weather', '93': 'Late inbound aircraft'
  };

  const SCHEDULE = [
    { id: 'F1', cs: '6E 6417', dest: 'GOI', from: 'DEL', type: 'A320', stand: '21', sta: 0, std: 38 },
    { id: 'F2', cs: '6E 2134', dest: 'CCU', from: 'BOM', type: 'A321', stand: '22', sta: 6, std: 49 },
    { id: 'F3', cs: '6E 587', dest: 'HYD', from: 'MAA', type: 'A320', stand: '20', sta: 15, std: 55 }
  ];
  const FLEET = [['BL', 3], ['HD', 1], ['CT', 1], ['CL', 2], ['WL', 1], ['TG', 1]];

  function servicePoint(f, task) {
    const sx = STANDS[f.stand], L = TYPES[f.type].len, n = NOSE_Y;
    switch (task) {
      case 'offload': case 'load': case 'offbag': return { x: sx + 5, y: n + 9, ax: sx + 5 };
      case 'fuel': return { x: sx + 12, y: n + 0.47 * L, ax: sx + 12 };
      case 'clean': return { x: sx - 4, y: n + 5, ax: sx - 4 };
      case 'cater': return { x: sx + 4, y: n + L - 4, ax: sx + 4 };
      case 'water': return { x: sx + 3, y: n + L - 8, ax: sx + 22 };
      case 'push': return { x: sx, y: n + 2, ax: sx - 22 };
    }
  }

  function routeFor(v, to) {
    const p = [{ x: v.x, y: v.y }];
    if (KINDS[v.kind].walk) {
      p.push({ x: v.x, y: TERM_Y }, { x: to.x, y: TERM_Y }, { x: to.x, y: to.y });
    } else {
      p.push({ x: v.x, y: ROAD_Y }, { x: to.ax, y: ROAD_Y }, { x: to.ax, y: to.y }, { x: to.x, y: to.y });
    }
    return p.filter((q, i) => i === 0 || q.x !== p[i - 1].x || q.y !== p[i - 1].y);
  }
  function routeLen(p) {
    let d = 0;
    for (let i = 1; i < p.length; i++) d += Math.abs(p[i].x - p[i - 1].x) + Math.abs(p[i].y - p[i - 1].y);
    return d;
  }

  function create(seed) {
    const r = rng(seed);
    const ri = (a, b) => a + Math.floor(r() * (b - a + 1));
    const g = { seed, t: 0, flights: [], vehicles: [], events: [], lightning: null, over: false, rnd: r };
    for (const s of SCHEDULE) {
      const f = Object.assign({}, s, { eta: s.sta + ri(-2, 2), state: 'inbound', aibt: null, aobt: null, pos: 1, tasks: {}, noShow: null, tugWaitFrom: null });
      for (const id of ORDER) if (id !== 'offbag') f.tasks[id] = { st: 'locked', prog: 0, veh: null, t0: null, t1: null };
      g.flights.push(f);
    }
    const late = g.flights[ri(1, 2)];
    late.eta += ri(4, 8);
    late.lateInbound = true;
    for (const [k, n] of FLEET) {
      for (let i = 1; i <= n; i++) {
        const slot = g.vehicles.filter((v) => !KINDS[v.kind].walk).length;
        const home = KINDS[k].walk ? { x: CREW_ROOM.x + i * 6, y: CREW_ROOM.y } : { x: 202 + (slot % 2) * 11, y: 61 + Math.floor(slot / 2) * 4.2 };
        g.vehicles.push({ id: k + '-' + i, kind: k, x: home.x, y: home.y, dir: 0, state: 'idle', path: null, queue: [], cur: null, brokenUntil: 0, waitT: 0 });
      }
    }
    g.lightningAt = ri(16, 34);
    g.lightningLen = ri(3, 5);
    g.breakAt = ri(8, 24);
    g.noShowFlight = g.flights[ri(0, 2)].id;
    log(g, 'Shift start. ' + late.cs + ' inbound is running late: EXP ' + clock(late.eta) + '.', 'warn');
    return g;
  }

  function clock(t) {
    const m = Math.floor(18 * 60 + 40 + t + 1e-6);
    return String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  }
  function log(g, msg, kind) { g.events.push({ t: g.t, msg, kind: kind || 'info' }); }
  function flight(g, id) { return g.flights.find((f) => f.id === id); }
  function veh(g, id) { return g.vehicles.find((v) => v.id === id); }
  function dur(f, task) { return TASKS[task].dur || TYPES[f.type].dur[task]; }
  function stormNow(g) { return !!g.lightning && g.t >= g.lightning.t0 && g.t < g.lightning.t1; }

  function preMet(f, task) {
    if (f.state !== 'onstand') return false;
    return TASKS[task].pre.every((p) => f.tasks[p] && f.tasks[p].st === 'done') &&
      (task !== 'doors' || !f.tasks.offbag || f.tasks.offbag.st === 'done');
  }

  function refreshLocks(g) {
    for (const f of g.flights) {
      for (const id in f.tasks) {
        const t = f.tasks[id];
        if (t.st === 'locked' && preMet(f, id)) t.st = 'ready';
      }
    }
  }

  // Remaining minutes before vehicle v could start `task` on flight f if it were queued now.
  function eta(g, v, f, task) {
    let t = 0, x = v.x, y = v.y;
    const legs = [];
    if (v.cur) legs.push(v.cur);
    for (const q of v.queue) legs.push(q);
    const spd = KINDS[v.kind].walk ? WALK : SPEED;
    if (v.state === 'broken') t += Math.max(0, v.brokenUntil - g.t);
    for (const q of legs) {
      const qf = flight(g, q.fid), sp = servicePoint(qf, q.task);
      if (!(q === v.cur && v.state !== 'travel')) t += routeLen(routeFor({ x, y, kind: v.kind }, sp)) / spd; // not there yet
      if (q.fid === f.id && q.task === task) return t; // already assigned: time until it is on position
      const qt = qf.tasks[q.task];
      t += KINDS[v.kind].setup + dur(qf, q.task) * (1 - qt.prog);
      x = sp.x; y = sp.y;
    }
    t += routeLen(routeFor({ x, y, kind: v.kind }, servicePoint(f, task))) / spd;
    return t;
  }

  function unassign(g, f, task) {
    const t = f.tasks[task];
    if (!t || !t.veh) return;
    const v = veh(g, t.veh);
    v.queue = v.queue.filter((q) => !(q.fid === f.id && q.task === task));
    if (v.cur && v.cur.fid === f.id && v.cur.task === task) {
      v.cur = null;
      if (v.state !== 'broken') { v.state = 'idle'; v.path = null; }
    }
    if (t.st === 'active') t.st = 'ready';
    t.veh = null;
  }

  function assign(g, fid, task, vid) {
    const f = flight(g, fid), v = veh(g, vid), t = f && f.tasks[task];
    if (!f || !v || !t || t.st === 'done' || TASKS[task].kind !== v.kind) return false;
    if (f.state === 'gone' || f.state === 'pushing') return false;
    if (t.veh === vid) return true;
    unassign(g, f, task);
    t.veh = vid;
    v.queue.push({ fid, task });
    log(g, v.id + ' → ' + TASKS[task].label + ', ' + f.cs, 'info');
    return true;
  }

  function startBoarding(g, fid) {
    const f = flight(g, fid), t = f && f.tasks.board;
    if (!t || t.st !== 'ready') return false;
    t.st = 'active'; t.t0 = g.t;
    if (f.tasks.fuel.st === 'active') log(g, f.cs + ': boarding with fuelling in progress. Fire cover notified, crew at doors.', 'warn');
    else log(g, f.cs + ': boarding started.', 'info');
    return true;
  }

  function resolveNoShow(g, fid, choice) {
    const f = flight(g, fid);
    if (!f || !f.noShow || f.noShow.state !== 'pending') return false;
    if (choice === 'offload') {
      f.noShow.state = 'offloading';
      f.tasks.offbag = { st: 'locked', prog: 0, veh: null, t0: null, t1: null };
      log(g, f.cs + ': offloading the no-show bag. Assign a belt loader.', 'warn');
    } else {
      f.noShow.decided = 'wait';
    }
    return true;
  }

  function moveAlong(v, dist) {
    while (dist > 0 && v.path && v.path.length > 1) {
      const a = v.path[0], b = v.path[1];
      const dx = b.x - a.x, dy = b.y - a.y, seg = Math.abs(dx) + Math.abs(dy);
      if (seg <= dist) { v.path.shift(); dist -= seg; v.x = b.x; v.y = b.y; }
      else {
        const k = dist / seg;
        v.x = a.x + dx * k; v.y = a.y + dy * k; v.path[0] = { x: v.x, y: v.y }; dist = 0;
      }
      if (dx || dy) v.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 0 : Math.PI) : (dy > 0 ? Math.PI / 2 : -Math.PI / 2);
    }
    return !v.path || v.path.length <= 1;
  }

  function parkSpot(g, v) {
    // After a job, vehicles pull back to the GSE road behind the stand they served.
    const n = g.vehicles.filter((o) => o !== v && Math.abs(o.y - ROAD_Y) < 1).length;
    return { x: Math.min(205, Math.max(15, v.x + ((n % 3) - 1) * 7)), y: ROAD_Y, ax: Math.min(205, Math.max(15, v.x)) };
  }

  function isStartable(g, q) {
    const f = flight(g, q.fid), t = f.tasks[q.task];
    return f.state === 'onstand' && (t.st === 'ready' || t.st === 'active');
  }

  function stepVehicle(g, v, dt) {
    if (v.state === 'broken') {
      if (g.t >= v.brokenUntil) { v.state = v.cur ? 'travel' : 'idle'; log(g, v.id + ' is serviceable again.', 'good'); if (v.cur) v.path = routeFor(v, servicePoint(flight(g, v.cur.fid), v.cur.task)); }
      else return;
    }
    if (stormNow(g)) return;
    if (!v.cur && v.queue.length) {
      // Smart queue: take the first job that can start now; otherwise pre-position for the first one.
      let i = v.queue.findIndex((q) => isStartable(g, q));
      if (i < 0) i = 0;
      v.cur = v.queue.splice(i, 1)[0];
      const f = flight(g, v.cur.fid);
      v.path = routeFor(v, servicePoint(f, v.cur.task));
      v.state = 'travel';
    }
    const spd = (KINDS[v.kind].walk ? WALK : SPEED) * dt;
    if (v.state === 'travel' || v.state === 'return') {
      if (moveAlong(v, spd)) {
        v.path = null;
        if (v.state === 'return') { v.state = 'idle'; return; }
        v.state = 'wait'; v.waitT = 0;
      }
      return;
    }
    if (v.state === 'idle') return;
    const f = flight(g, v.cur.fid), t = f.tasks[v.cur.task];
    if (v.state === 'wait') {
      const hookEarly = v.cur.task === 'push' && f.state === 'onstand' && f.tasks.board.st !== 'locked' && f.tasks.board.st !== 'ready';
      if (f.state === 'onstand' && (t.st === 'ready' || t.st === 'active' || hookEarly)) { v.state = 'setup'; v.waitT = 0; return; }
      const i = v.queue.findIndex((q) => isStartable(g, q));
      if (i >= 0) { // don't sit idle here while another queued job is waiting
        const next = v.queue.splice(i, 1)[0];
        v.queue.unshift(v.cur);
        v.cur = next;
        v.path = routeFor(v, servicePoint(flight(g, next.fid), next.task));
        v.state = 'travel';
      }
      return;
    }
    if (v.state === 'setup') {
      v.waitT += dt;
      if (v.waitT >= KINDS[v.kind].setup) {
        if (v.cur.task === 'push' && t.st !== 'ready') { v.state = 'hooked'; return; } // towbarless tug connected, waiting for doors
        v.state = 'work';
        if (t.st !== 'active') { t.st = 'active'; t.t0 = t.t0 == null ? g.t : t.t0; }
        if (v.cur.task === 'push') beginPush(g, f);
      }
      return;
    }
    if (v.state === 'hooked') {
      if (t.st === 'ready') { v.state = 'work'; t.st = 'active'; t.t0 = g.t; beginPush(g, f); }
      return;
    }
    if (v.state === 'work' && t.st === 'done') {
      v.cur = null;
      if (v.queue.length === 0) {
        v.path = routeFor(v, KINDS[v.kind].walk ? { x: v.x, y: 5 } : parkSpot(g, v));
        v.state = 'return';
      } else v.state = 'idle';
    }
  }

  function beginPush(g, f) {
    f.state = 'pushing';
    f.aobt = g.t;
    const d = Math.max(0, Math.round(f.aobt - f.std));
    log(g, f.cs + ' off blocks ' + clock(f.aobt) + (d ? ' (+' + d + ')' : ' on time'), d ? 'warn' : 'good');
    f.delay = d;
    f.code = d ? delayCode(g, f) : null;
  }

  function delayCode(g, f) {
    if (f.lateInbound && f.aibt - (f.sta + 1) >= f.delay) return '93';
    if (f.tugWaitFrom != null && f.aobt - f.tugWaitFrom >= Math.min(f.delay, 2)) return '39';
    let last = null;
    for (const p of TASKS.doors.pre.concat(f.tasks.offbag ? ['offbag'] : [])) {
      if (!last || f.tasks[p].t1 > f.tasks[last].t1) last = p;
    }
    const lt = f.tasks[last];
    if (g.lightning && g.lightning.t0 < lt.t1 && g.lightning.t1 > lt.t0) return '77';
    if (last === 'board' && f.noShow) return '15';
    return TASKS[last].code;
  }

  function rateFor(g, f, id) {
    const storm = stormNow(g);
    if (id === 'deboard' || id === 'board') {
      if (id === 'board' && f.noShow && f.noShow.state !== 'resolved' && f.tasks.board.prog >= 0.85) return 0;
      return id === 'board' && f.tasks.fuel.st === 'active' ? 0.9 : 1;
    }
    if (id === 'doors') return 1;
    if (storm) return 0;
    if (id === 'fuel' && f.tasks.board.st === 'active') return 0.8;
    return 1;
  }

  function step(g, dt) {
    if (g.over) return;
    g.t += dt;
    const r = g.rnd;

    if (!g.lightning && g.t >= g.lightningAt) {
      g.lightning = { t0: g.t, t1: g.t + g.lightningLen };
      log(g, 'Lightning within 5 nm. All ramp activity suspended.', 'bad');
    }
    if (g.lightning && !g.lightning.cleared && g.t >= g.lightning.t1) {
      g.lightning.cleared = true;
      log(g, 'Lightning alert cancelled. Ramp ops resume.', 'good');
    }
    if (g.breakAt != null && g.t >= g.breakAt) {
      const bl = g.vehicles.filter((v) => v.kind === 'BL');
      const v = bl.find((b) => b.state === 'work') || bl[0];
      v.state = 'broken'; v.brokenUntil = g.t + 9;
      if (v.cur) { const f = flight(g, v.cur.fid); const t = f.tasks[v.cur.task]; if (t.st === 'active') t.st = 'ready'; }
      log(g, v.id + ' hydraulic fault. Out of service about 9 min.', 'bad');
      g.breakAt = null;
    }

    for (const f of g.flights) {
      if (f.state === 'inbound' && g.t >= f.eta) { f.state = 'taxi'; f.pos = 1; }
      if (f.state === 'taxi') {
        f.pos = Math.max(0, 1 - (g.t - f.eta));
        if (f.pos === 0) {
          f.state = 'onstand'; f.aibt = g.t;
          log(g, f.cs + ' on blocks, stand ' + f.stand + '.', 'info');
        }
      }
      if (f.state === 'onstand' || f.state === 'pushing') {
        for (const id in f.tasks) {
          const t = f.tasks[id];
          if (t.st === 'ready' && TASKS[id].auto && (id !== 'deboard' || g.t - f.aibt >= 1)) { t.st = 'active'; t.t0 = g.t; }
          if (t.st !== 'active') continue;
          if (id === 'push') continue;
          const v = t.veh && veh(g, t.veh);
          if (TASKS[id].kind && (!v || v.state !== 'work' || !v.cur || v.cur.fid !== f.id || v.cur.task !== id)) continue;
          t.prog = Math.min(1, t.prog + dt / dur(f, id) * rateFor(g, f, id));
          if (id === 'board' && f.id === g.noShowFlight && !f.noShow && t.prog >= 0.8) {
            f.noShow = { state: 'pending', showAt: r() < 0.5 ? g.t + 2 + r() * 4 : Infinity }; // half of no-shows never turn up
            log(g, f.cs + ': one checked-in passenger missing at the gate (seat 14C). Wait, or offload the bag?', 'bad');
          }
          if (t.prog >= 1) {
            t.st = 'done'; t.t1 = g.t;
            if (id === 'offbag') { f.noShow.state = 'resolved'; }
            if (id === 'doors') { f.tugWaitFrom = g.t; log(g, f.cs + ': doors closed, ready for push.', 'info'); }
          }
        }
        if (f.noShow && f.noShow.state === 'pending' && g.t >= f.noShow.showAt && f.tasks.board.prog >= 0.85) {
          f.noShow.state = 'resolved';
          log(g, f.cs + ': passenger 14C made it to the gate.', 'good');
        }
      }
      if (f.state === 'pushing') {
        const pt = f.tasks.push;
        if (!stormNow(g)) pt.prog = Math.min(1, pt.prog + dt / dur(f, 'push'));
        f.pos = -pt.prog;
        if (pt.prog >= 1) {
          pt.st = 'done'; pt.t1 = g.t; f.state = 'gone';
          const v = veh(g, pt.veh);
          v.y = TAXI_Y - 6; v.x = STANDS[f.stand];
        }
      }
    }
    refreshLocks(g);
    for (const v of g.vehicles) stepVehicle(g, v, dt);
    if (g.flights.every((f) => f.state === 'gone') || g.t > 120) g.over = true;
  }

  function result(g) {
    const fl = g.flights.map((f) => ({ cs: f.cs, dest: f.dest, std: f.std, aobt: f.aobt, delay: f.aobt == null ? null : f.delay, code: f.code }));
    const total = fl.reduce((a, f) => a + (f.delay == null ? 30 : f.delay), 0);
    const onTime = fl.filter((f) => f.delay === 0).length;
    const stars = total <= 2 ? 3 : total <= 8 ? 2 : total <= 18 ? 1 : 0;
    return { flights: fl, total, onTime, stars };
  }

  const api = { create, step, assign, unassign, startBoarding, resolveNoShow, eta, result, clock, servicePoint, stormNow, dur,
    TASKS, ORDER, KINDS, TYPES, STANDS, CODE_TEXT, ROAD_Y, TAXI_Y, NOSE_Y, TERM_Y, DEPOT, CREW_ROOM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.OffBlocksSim = api;
})(typeof self !== 'undefined' ? self : this);
