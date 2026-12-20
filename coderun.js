// Code engine: runs a strategy written as JavaScript against 1-minute data.
// The strategy only ever sees candles that are already closed: no lookahead is possible.
(function (global) {
  'use strict';
  const E = () => global.Engine;
  const DAY = 1440;
  const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const toMin = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0); };

  function compile(code) {
    const body = `"use strict";
const window = undefined, document = undefined, fetch = undefined, XMLHttpRequest = undefined, WebSocket = undefined,
  localStorage = undefined, sessionStorage = undefined, indexedDB = undefined, globalThis = undefined, self = undefined,
  importScripts = undefined, Function = undefined;
${code}
;return (typeof strategy !== 'undefined') ? strategy : null;`;
    let S;
    try { S = new global.Function(body)(); } catch (e) { throw new Error('Code error: ' + e.message); }
    if (!S || typeof S.onBar !== 'function') throw new Error('The code must define `const strategy = { tf, onBar(ctx) { … } }`.');
    return S;
  }

  // ---- precomputed structures per timeframe (cached on D)
  function fvgList(D, tf) {
    const key = 'cr_fvg_' + tf; if (D.cache[key]) return D.cache[key];
    const B = E().bars(D, tf), out = [];
    for (let k = 2; k < B.n; k++) {
      let dir = 0, top, bot;
      if (B.l[k] > B.h[k - 2]) { dir = 1; top = B.l[k]; bot = B.h[k - 2]; }
      else if (B.h[k] < B.l[k - 2]) { dir = -1; top = B.l[k - 2]; bot = B.h[k]; }
      if (!dir) continue;
      out.push({ dir, top, bot, ce: (top + bot) / 2, size: top - bot, tf, k1: k - 1, t0: B.s[k - 2], t1: B.s[k - 1], t2: B.s[k], readyIdx: B.i1[k], ready: D.t[B.i1[k]] + 1 });
    }
    return (D.cache[key] = out);
  }
  function swingList(D, tf, left, right) {
    const key = `cr_sw_${tf}_${left}_${right}`; if (D.cache[key]) return D.cache[key];
    const B = E().bars(D, tf), out = [];
    for (let k = left; k < B.n - right; k++) {
      let hi = true, lo = true;
      for (let q = k - left; q <= k + right; q++) { if (q === k) continue; if (B.h[q] >= B.h[k]) hi = false; if (B.l[q] <= B.l[k]) lo = false; }
      const readyIdx = B.i1[k + right];
      if (hi) out.push({ type: 'high', price: B.h[k], t: B.s[k], k, readyIdx });
      if (lo) out.push({ type: 'low', price: B.l[k], t: B.s[k], k, readyIdx });
    }
    out.sort((a, b) => a.readyIdx - b.readyIdx);
    return (D.cache[key] = out);
  }
  // Market structure from confirmed swings: a candle CLOSING beyond the last swing high/low breaks structure.
  // Break in the trend direction = BOS, break against the current trend = CHoCH. Each swing can be broken once.
  function structureList(D, tf, left = 2, right = 2) {
    const key = `cr_ms_${tf}_${left}_${right}`; if (D.cache[key]) return D.cache[key];
    const B = E().bars(D, tf), sw = swingList(D, tf, left, right), out = [];
    let trend = 0, hi = null, lo = null, si = 0;
    for (let k = 0; k < B.n; k++) {
      while (si < sw.length && sw[si].readyIdx < B.i1[k]) { const p = sw[si++]; if (p.type === 'high') hi = { ...p, broken: false }; else lo = { ...p, broken: false }; }
      if (hi && !hi.broken && B.c[k] > hi.price && k > hi.k) {
        hi.broken = true; const type = trend === 1 ? 'BOS' : 'CHoCH'; trend = 1;
        out.push({ type, dir: 1, level: hi.price, swingT: hi.t, swingK: hi.k, k, t: B.s[k], readyIdx: B.i1[k], ready: D.t[B.i1[k]] + 1, tf });
      }
      if (lo && !lo.broken && B.c[k] < lo.price && k > lo.k) {
        lo.broken = true; const type = trend === -1 ? 'BOS' : 'CHoCH'; trend = -1;
        out.push({ type, dir: -1, level: lo.price, swingT: lo.t, swingK: lo.k, k, t: B.s[k], readyIdx: B.i1[k], ready: D.t[B.i1[k]] + 1, tf });
      }
    }
    return (D.cache[key] = out);
  }
  // Order block: the last opposite candle before the move that broke structure
  // (bullish break -> last bearish candle at/before the lowest point of the leg; mirror for bearish).
  function obList(D, tf, left = 2, right = 2) {
    const key = `cr_ob_${tf}_${left}_${right}`; if (D.cache[key]) return D.cache[key];
    const B = E().bars(D, tf), ms = structureList(D, tf, left, right), out = [];
    for (const ev of ms) {
      let m = ev.swingK; for (let q = ev.swingK; q < ev.k; q++) if (ev.dir === 1 ? B.l[q] < B.l[m] : B.h[q] > B.h[m]) m = q;
      let ob = -1; for (let q = m; q >= Math.max(0, m - 10); q--) if (ev.dir === 1 ? B.c[q] < B.o[q] : B.c[q] > B.o[q]) { ob = q; break; }
      if (ob < 0) continue;
      out.push({ dir: ev.dir, top: B.h[ob], bot: B.l[ob], ce: (B.h[ob] + B.l[ob]) / 2, t: B.s[ob], t0: B.s[ob], via: ev.type, breakT: ev.t, level: ev.level, readyIdx: ev.readyIdx, ready: ev.ready, tf, kind: ev.dir === 1 ? 'Bullish OB' : 'Bearish OB' });
    }
    return (D.cache[key] = out);
  }
  const countReady = (arr, j) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].readyIdx <= j) lo = m + 1; else hi = m; } return lo; };

  function run(D, code, range, opts = {}) {
    const Eng = E(); const S = compile(code);
    const tf = Eng.TF[S.tf] ? S.tf : '1m';
    const B = Eng.bars(D, tf);
    const iA = Eng.lowerBound(D.t, range.from), iB = Math.min(D.n - 1, Eng.lowerBound(D.t, range.to) - 1);
    const maxTrades = opts.maxTrades || 5000, deadline = Date.now() + (opts.timeoutMs || 15000);
    const state = {}; const trades = []; let order = null, busyUntil = -1, drawings = [], err = null;
    let j = iA; // current minute index (decisions are taken at its close)

    const lastDone = (Bt) => { let k = Eng.barAt(Bt, D.t[j]); if (k < 0) return -1; if (Bt.i1[k] > j) k -= 1; return k; };
    const cObj = (Bt, k) => (k < 0 || k >= Bt.n ? null : { t: Bt.s[k], time: hhmm(((Bt.s[k] % DAY) + DAY) % DAY), o: Bt.o[k], h: Bt.h[k], l: Bt.l[k], c: Bt.c[k], bull: Bt.c[k] > Bt.o[k], bear: Bt.c[k] < Bt.o[k] });
    const ctx = {
      state,
      get now() { return D.t[j] + 1; },
      get time() { return hhmm((((D.t[j] + 1) % DAY) + DAY) % DAY); },
      get date() { return new Date((D.t[j] + 1) * 60000).toISOString().slice(0, 10); },
      get dow() { return (Math.floor((D.t[j] + 1) / DAY) + 4) % 7; },
      get price() { return D.C[j]; },
      get position() { return busyUntil >= j ? trades[trades.length - 1] && { dir: trades[trades.length - 1].dir, entry: trades[trades.length - 1].entry, sl: trades[trades.length - 1].sl, tp: trades[trades.length - 1].tp } : null; },
      get pending() { return order ? { dir: order.dir, type: order.type, price: order.price } : null; },
      between(a, b) { const x = (((D.t[j] + 1) % DAY) + DAY) % DAY, A = toMin(a), Bm = toMin(b); return A <= Bm ? x >= A && x < Bm : x >= A || x < Bm; },
      // closed candles: back 0 = the last closed candle
      candle(t, back = 0) { const Bt = Eng.bars(D, t || tf); return cObj(Bt, lastDone(Bt) - back); },
      candles(t, n = 20) { const Bt = Eng.bars(D, t || tf); const k = lastDone(Bt); const out = []; for (let q = Math.max(0, k - n + 1); q <= k; q++) out.push(cObj(Bt, q)); return out; },
      // the candle being formed right now (only what has happened so far)
      forming(t) { const Bt = Eng.bars(D, t || tf); const k = Eng.barAt(Bt, D.t[j]); if (Bt.i1[k] <= j) return null; let h = -Infinity, l = Infinity; for (let q = Bt.i0[k]; q <= j; q++) { if (D.H[q] > h) h = D.H[q]; if (D.L[q] < l) l = D.L[q]; } return { t: Bt.s[k], o: Bt.o[k], h, l, c: D.C[j] }; },
      justClosed(t) { const Bt = Eng.bars(D, t); const k = Eng.barAt(Bt, D.t[j]); return Bt.i1[k] === j; },
      fvgs(t, o = {}) { const L = fvgList(D, t || tf); const n = countReady(L, j); const out = []; const want = o.last || 5;
        for (let q = n - 1; q >= 0 && out.length < want; q--) { const z = L[q]; if (o.dir && z.dir !== o.dir) continue; if (o.since && z.ready < o.since) break; out.push(z); }
        return out.reverse(); },
      // has price traded into the zone since it formed? (closed 1m candles only)
      touched(z, upTo) { const i0 = z.readyIdx + 1, i1 = Math.min(j, upTo ? Eng.lowerBound(D.t, upTo) - 1 : j); for (let q = i0; q <= i1; q++) if (z.dir === 1 ? D.L[q] <= z.top : D.H[q] >= z.bot) return true; return false; },
      structure(t, o = {}) { const L = structureList(D, t || tf, o.left || 2, o.right || 2); const n = countReady(L, j); const out = [];
        for (let q = n - 1; q >= 0 && out.length < (o.last || 5); q--) { const e = L[q]; if (o.type && e.type !== o.type) continue; if (o.dir && e.dir !== o.dir) continue; if (o.since && e.ready < o.since) break; out.push(e); } return out.reverse(); },
      trend(t, o = {}) { const L = structureList(D, t || tf, o.left || 2, o.right || 2); const n = countReady(L, j); return n ? L[n - 1].dir : 0; },
      orderBlocks(t, o = {}) { const L = obList(D, t || tf, o.left || 2, o.right || 2); const n = countReady(L, j); const out = [];
        for (let q = n - 1; q >= 0 && out.length < (o.last || 5); q--) { const z = L[q]; if (o.dir && z.dir !== o.dir) continue; if (o.since && z.ready < o.since) break; if (o.fresh && ctx.touched(z)) continue; if (o.valid && ctx.brokenThrough(z)) continue; out.push(z); } return out.reverse(); },
      // has a 1m candle closed beyond the far side of the zone since it formed? (invalidated)
      brokenThrough(z) { for (let q = z.readyIdx + 1; q <= j; q++) if (z.dir === 1 ? D.C[q] < z.bot : D.C[q] > z.top) return true; return false; },
      swings(t, o = {}) { const L = swingList(D, t || tf, o.left || 2, o.right || 2); const n = countReady(L, j); const out = []; for (let q = n - 1; q >= 0 && out.length < (o.last || 5); q--) { if (o.type && L[q].type !== o.type) continue; out.push(L[q]); } return out.reverse(); },
      level(name) {
        const t = D.t[j] + 1; const n = String(name).toLowerCase();
        const m = /^prev_(high|low):(\w+)$/.exec(n); if (m) { const c = ctx.candle(m[2], 0); return c ? (m[1] === 'high' ? c.h : c.l) : null; }
        const kind = /pdh|pdl/.test(n) ? 'pdh_pdl' : /asia/.test(n) ? 'asia' : /london/.test(n) ? 'london' : null; if (!kind) return null;
        const L = Eng.levelsFor(D, kind, t); if (!L) return null; const want = { pdh: 'PDH', pdl: 'PDL', asia_high: 'Asia high', asia_low: 'Asia low', london_high: 'London high', london_low: 'London low' }[n];
        const f = L.find((x) => x[0] === want); return f ? f[1] : null; },
      rsi(t, back = 0) { const Bt = Eng.bars(D, t || tf); const v = Eng.indicator(Bt, 'rsi'); const k = lastDone(Bt) - back; return k >= 0 ? v[k] : NaN; },
      ema(t, n, back = 0) { const Bt = Eng.bars(D, t || tf); const v = Eng.indicator(Bt, 'ema' + n); const k = lastDone(Bt) - back; return k >= 0 ? v[k] : NaN; },
      sma(t, n, back = 0) { const Bt = Eng.bars(D, t || tf); const v = Eng.indicator(Bt, 'sma' + n); const k = lastDone(Bt) - back; return k >= 0 ? v[k] : NaN; },
      atr(t, back = 0) { const Bt = Eng.bars(D, t || tf); const v = Eng.indicator(Bt, 'atr'); const k = lastDone(Bt) - back; return k >= 0 ? v[k] : NaN; },
      bias() { const Bd = Eng.bars(D, 'D'); const k = lastDone(Bd); return k > 0 ? Eng.biasAt(D, D.t[j] + 1) : 0; },
      newsToday() { const day = Math.floor((D.t[j] + 1) / DAY); return Eng.NEWS.filter((x) => Math.floor(x.t / DAY) === day).map((x) => ({ time: hhmm(x.t % DAY), event: x.event })); },
      // drawings attached to the next trade (shown on the chart)
      mark(t, price, text) { drawings.push({ kind: 'mark', t, price, text: String(text || '') }); },
      box(t0, t1, top, bot, text) { drawings.push({ kind: 'box', t0, t1, top, bot, text: String(text || '') }); },
      line(t0, t1, price, text) { drawings.push({ kind: 'line', t0, t1, price, text: String(text || '') }); },
      label(t, text) { drawings.push({ kind: 'label', t, text: String(text || '') }); },
      buy(o) { place(1, o); }, sell(o) { place(-1, o); },
      cancel() { order = null; },
    };
    function place(dir, o = {}) {
      if (busyUntil >= j || order) return; // one position or order at a time
      const type = ['market', 'limit', 'stop'].includes(o.type) ? o.type : 'market';
      if (type !== 'market' && !(o.price > 0)) throw new Error('limit/stop orders need a price');
      if (!(o.sl > 0)) throw new Error('every order needs a stop loss (sl)');
      if (!(o.tp > 0) && !(o.rr > 0)) throw new Error('every order needs a target (tp or rr)');
      const exitAt = o.exitAt ? (typeof o.exitAt === 'number' ? o.exitAt : null) : null;
      order = { dir, type, price: o.price, sl: o.sl, tp: o.tp, rr: o.rr, placedIdx: j, expires: o.expiresMin ? D.t[j] + 1 + o.expiresMin : null,
        exitAt, exitAtTime: typeof o.exitAt === 'string' ? toMin(o.exitAt) : null, maxMinutes: o.maxMinutes || opts.maxHoldMin || 1440 * 3, be: o.breakEvenAt || null, note: o.note || '', drawings: dedupe(drawings.filter((d) => (d.t1 || d.t || d.t0) >= D.t[j] - 5 * DAY)).slice(-30) };
      drawings = [];
    }
    function dedupe(a) { const seen = new Set(); return a.filter((d) => { const k = JSON.stringify(d); if (seen.has(k)) return false; seen.add(k); return true; }); }
    function tryFill(q) {
      const o = order; if (!o || q <= o.placedIdx) return;
      if (o.expires && D.t[q] >= o.expires) { order = null; return; }
      let px = null;
      if (o.type === 'market') px = D.O[q];
      else if (o.type === 'limit') { if (o.dir === 1 ? D.L[q] <= o.price : D.H[q] >= o.price) px = o.dir === 1 ? Math.min(o.price, D.O[q]) : Math.max(o.price, D.O[q]); }
      else if (o.dir === 1 ? D.H[q] >= o.price : D.L[q] <= o.price) px = o.dir === 1 ? Math.max(o.price, D.O[q]) : Math.min(o.price, D.O[q]);
      if (px === null) return;
      order = null;
      const dir = o.dir, entry = px; const risk = (entry - o.sl) * dir;
      if (!(risk > 0)) return; // stop on the wrong side at fill: no trade
      const tp = o.tp > 0 ? o.tp : entry + dir * risk * o.rr;
      if ((tp - entry) * dir <= 0) return;
      let hold = o.maxMinutes;
      if (o.exitAt) hold = Math.max(1, o.exitAt - D.t[q]);
      if (o.exitAtTime !== null) { const tod = ((D.t[q] % DAY) + DAY) % DAY; let d = o.exitAtTime - tod; if (d <= 0) d += DAY; hold = d; }
      const be = o.be ? Math.abs(o.be - entry) : null;
      const start = o.type === 'stop' ? Math.min(q + 1, iB) : q;
      const res = Eng.simulate(D, start, dir, entry, o.sl, tp, be, hold, iB);
      const R = res.outcome === 'Ambiguous' ? 0 : (res.price - entry) * dir / risk;
      trades.push({ dir, entryIdx: q, entryT: D.t[q], entry, sl: o.sl, tp, risk, exitIdx: res.idx, exitT: D.t[res.idx], exit: res.price, outcome: res.outcome, R, beT: res.beT,
        trigT: D.t[o.placedIdx], trigLabel: o.note || (o.type === 'market' ? 'Entry' : o.type === 'limit' ? 'Limit order' : 'Stop order'), custom: { drawings: o.drawings, note: o.note } });
      busyUntil = res.idx;
    }
    let calls = 0;
    for (; j <= iB; j++) {
      tryFill(j);
      if (B.i1[Eng.barAt(B, D.t[j])] !== j) continue; // only at the close of a strategy candle
      try { S.onBar(ctx); } catch (e) { err = { message: e.message, at: D.t[j] }; break; }
      if (++calls % 2000 === 0 && Date.now() > deadline) { err = { message: 'The strategy is too slow (time limit reached).', at: D.t[j] }; break; }
      if (trades.length >= maxTrades) break;
    }
    return { trades, error: err, tf, name: S.name || 'Strategy' };
  }

  global.CodeEngine = { run, compile, structureList, obList };
})(window);
