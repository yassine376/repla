/* Strategy Replay — backtest engine (browser).
   Times are minutes since 1970-01-01 in New York local time (DST already applied in the data). */
(function (global) {
  'use strict';

  const TF = {
    '1m': { size: 1, anchor: 0, label: '1m' }, '5m': { size: 5, anchor: 0, label: '5m' },
    '15m': { size: 15, anchor: 0, label: '15m' }, '30m': { size: 30, anchor: 0, label: '30m' },
    '1h': { size: 60, anchor: 0, label: '1H' }, '2h': { size: 120, anchor: 1080, label: '2H' },
    '3h': { size: 180, anchor: 1080, label: '3H' }, '4h': { size: 240, anchor: 1020, label: '4H' },
    'D': { size: 1440, anchor: 1080, label: 'D' }, 'W': { size: 10080, anchor: 5400, label: 'W' }
  };
  const TF_ORDER = ['1m', '5m', '15m', '30m', '1h', '2h', '3h', '4h', 'D', 'W'];

  const MARKETS = {
    XAUUSD: { name: 'Gold (XAUUSD)', tick: 0.01, buffer: 0.5, digits: 2, scale: 100, spread: 0.30,
      cfdValue: 100, futures: { micro: { sym: 'MGC', value: 10, tick: 0.1, comm: 1 }, mini: { sym: 'GC', value: 100, tick: 0.1, comm: 4 } } },
    NAS100: { name: 'Nasdaq 100 (NAS100)', tick: 0.25, buffer: 2, digits: 2, scale: 1000, spread: 1.0,
      cfdValue: 1, futures: { micro: { sym: 'MNQ', value: 2, tick: 0.25, comm: 1 }, mini: { sym: 'NQ', value: 20, tick: 0.25, comm: 4 } } }
  };

  const NEWS = [
    ['2024-01-05', '08:30', 'NFP'], ['2024-01-11', '08:30', 'CPI'], ['2024-01-31', '14:00', 'FOMC'], ['2024-02-02', '08:30', 'NFP'], ['2024-02-13', '08:30', 'CPI'],
    ['2024-03-08', '08:30', 'NFP'], ['2024-03-12', '08:30', 'CPI'], ['2024-03-20', '14:00', 'FOMC'], ['2024-04-05', '08:30', 'NFP'], ['2024-04-10', '08:30', 'CPI'],
    ['2024-05-01', '14:00', 'FOMC'], ['2024-05-03', '08:30', 'NFP'], ['2024-05-15', '08:30', 'CPI'], ['2024-06-07', '08:30', 'NFP'], ['2024-06-12', '08:30', 'CPI'],
    ['2024-06-12', '14:00', 'FOMC'], ['2024-07-05', '08:30', 'NFP'], ['2024-07-11', '08:30', 'CPI'], ['2024-07-31', '14:00', 'FOMC'], ['2024-08-02', '08:30', 'NFP'],
    ['2024-08-14', '08:30', 'CPI'], ['2024-09-06', '08:30', 'NFP'], ['2024-09-11', '08:30', 'CPI'], ['2024-09-18', '14:00', 'FOMC'],
    ['2024-10-04', '08:30', 'NFP'], ['2024-10-10', '08:30', 'CPI'], ['2024-11-01', '08:30', 'NFP'],
    ['2024-11-07', '14:00', 'FOMC'], ['2024-11-13', '08:30', 'CPI'], ['2024-12-06', '08:30', 'NFP'],
    ['2024-12-11', '08:30', 'CPI'], ['2024-12-18', '14:00', 'FOMC']
  ].map(([d, h, e]) => ({ t: dateToMin(d) + hhmmToMin(h), event: e }));

  // ---------- time helpers ----------
  function dateToMin(s) { return Math.floor(Date.parse(s + 'T00:00:00Z') / 60000); }
  function hhmmToMin(s) { const [h, m] = s.split(':').map(Number); return h * 60 + m; }
  const tod = (t) => ((t % 1440) + 1440) % 1440;
  const dow = (t) => (Math.floor(t / 1440) + 4) % 7; // 0 = Sunday
  const tradingDay = (t) => Math.floor((t - 1080) / 1440); // session day starting 18:00
  function inWindow(t, w) {
    const x = tod(t), a = hhmmToMin(w.start), b = hhmmToMin(w.end);
    return a <= b ? (x >= a && x < b) : (x >= a || x < b);
  }

  // ---------- data ----------
  async function decodeMarket(b64, scale) {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const ds = new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
    const buf = await new Response(ds).arrayBuffer();
    const a = new Int32Array(buf), n = a.length / 5;
    const t = new Int32Array(n), O = new Float64Array(n), H = new Float64Array(n), L = new Float64Array(n), C = new Float64Array(n);
    let tt = 0, pc = 0;
    for (let i = 0; i < n; i++) {
      const j = i * 5;
      tt += a[j]; t[i] = tt;
      const o = (i === 0 ? a[j + 1] : pc + a[j + 1]);
      O[i] = o / scale; H[i] = (o + a[j + 2]) / scale; L[i] = (o + a[j + 3]) / scale;
      const c = o + a[j + 4]; C[i] = c / scale; pc = c;
    }
    return { t, O, H, L, C, n, cache: {} };
  }

  function lowerBound(arr, v) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < v) lo = m + 1; else hi = m; } return lo; }
  function barAt(B, t) { let lo = 0, hi = B.n; while (lo < hi) { const m = (lo + hi) >> 1; if (B.s[m] <= t) lo = m + 1; else hi = m; } return lo - 1; }

  function bars(D, tf) {
    if (D.cache[tf]) return D.cache[tf];
    const { size, anchor } = TF[tf];
    const s = [], i0 = [], i1 = [], o = [], h = [], l = [], c = [];
    let cur = null;
    for (let i = 0; i < D.n; i++) {
      const key = Math.floor((D.t[i] - anchor) / size) * size + anchor;
      if (key !== cur) {
        cur = key; s.push(key); i0.push(i); i1.push(i); o.push(D.O[i]); h.push(D.H[i]); l.push(D.L[i]); c.push(D.C[i]);
      } else {
        const k = s.length - 1; i1[k] = i; if (D.H[i] > h[k]) h[k] = D.H[i]; if (D.L[i] < l[k]) l[k] = D.L[i]; c[k] = D.C[i];
      }
    }
    const B = { tf, size, n: s.length, s: Int32Array.from(s), i0: Int32Array.from(i0), i1: Int32Array.from(i1),
      o: Float64Array.from(o), h: Float64Array.from(h), l: Float64Array.from(l), c: Float64Array.from(c) };
    B.e = new Int32Array(B.n); for (let k = 0; k < B.n; k++) B.e[k] = B.s[k] + size; // known at close
    D.cache[tf] = B; return B;
  }

  // Daily bias: close above previous high = bullish, below previous low = bearish, otherwise unchanged.
  function biasSeries(D) {
    if (D.cache.__bias) return D.cache.__bias;
    const B = bars(D, 'D'); const v = new Int8Array(B.n); let b = 0;
    for (let k = 1; k < B.n; k++) { if (B.c[k] > B.h[k - 1]) b = 1; else if (B.c[k] < B.l[k - 1]) b = -1; v[k] = b; }
    D.cache.__bias = { B, v }; return D.cache.__bias;
  }
  function biasAt(D, t) { const { B, v } = biasSeries(D); let k = barAt(B, t) - 1; return k >= 0 ? v[k] : 0; }

  function rsiSeries(B, len) {
    const r = new Float64Array(B.n).fill(50); let ag = 0, al = 0;
    for (let k = 1; k < B.n; k++) {
      const ch = B.c[k] - B.c[k - 1], g = Math.max(ch, 0), l = Math.max(-ch, 0);
      if (k <= len) { ag += g / len; al += l / len; } else { ag = (ag * (len - 1) + g) / len; al = (al * (len - 1) + l) / len; }
      if (k >= len) r[k] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    }
    return r;
  }

  // ---------- indicators (computed on completed candles of a timeframe, cached per bar set) ----------
  function indicator(B, name) {
    B.ind = B.ind || {}; if (B.ind[name]) return B.ind[name];
    let r;
    const m = /^(ema|sma)(\d+)$/.exec(name);
    if (name === 'rsi') r = rsiSeries(B, 14);
    else if (m && m[1] === 'sma') { const n = +m[2]; r = new Float64Array(B.n).fill(NaN); let s = 0; for (let k = 0; k < B.n; k++) { s += B.c[k]; if (k >= n) s -= B.c[k - n]; if (k >= n - 1) r[k] = s / n; } }
    else if (m && m[1] === 'ema') { const n = +m[2], a = 2 / (n + 1); r = new Float64Array(B.n).fill(NaN); let e = B.c[0]; for (let k = 0; k < B.n; k++) { e = k ? a * B.c[k] + (1 - a) * e : B.c[0]; if (k >= n - 1) r[k] = e; } }
    else if (name === 'atr') { const n = 14; r = new Float64Array(B.n).fill(NaN); let a = 0; for (let k = 1; k < B.n; k++) { const tr = Math.max(B.h[k] - B.l[k], Math.abs(B.h[k] - B.c[k - 1]), Math.abs(B.l[k] - B.c[k - 1])); a = k <= n ? a + tr / n : (a * (n - 1) + tr) / n; if (k >= n) r[k] = a; } }
    else r = new Float64Array(B.n).fill(NaN);
    B.ind[name] = r; return r;
  }

  // Liquidity sweeps: a candle of `tf` wicks beyond a level and closes back inside.
  // dir = +1 when sell-side liquidity (a low) is taken -> bullish reversal expected.
  // RSI divergence at candle k: k makes a new extreme beyond the extreme of the 30 previous candles
  // while RSI does not confirm it.
  function divAt(B, rsi, k, side) {
    let m = -1; for (let q = Math.max(0, k - 30); q <= k - 3; q++) { if (m < 0 || (side === -1 ? B.l[q] < B.l[m] : B.h[q] > B.h[m])) m = q; }
    if (m < 0) return { div: false, m: k };
    const div = side === -1 ? (B.l[k] < B.l[m] && rsi[k] > rsi[m]) : (B.h[k] > B.h[m] && rsi[k] < rsi[m]);
    return { div, m };
  }
  // confirm: 'take' = price simply trades beyond the level; 'close' = wick beyond and the candle closes back inside.
  function sweepEvents(D, cfg) {
    const key = 'sw_' + JSON.stringify(cfg); if (D.cache[key]) return D.cache[key];
    if (cfg.level === 'prev_15m_1h') {
      const out = [...sweepEvents(D, { ...cfg, level: 'prev_15m' }), ...sweepEvents(D, { ...cfg, level: 'prev_1h' })].sort((a, b) => a.t - b.t);
      D.cache[key] = out; return out;
    }
    const B = bars(D, cfg.tf); const rsi = rsiSeries(B, 14); const out = []; const used = new Set();
    const prevTf = { prev_15m: '15m', prev_1h: '1h', prev_4h: '4h', prev_d: 'D' }[cfg.level];
    const LB = prevTf ? bars(D, prevTf) : null;
    for (let k = 31; k < B.n; k++) {
      let lv = [];
      if (LB) {
        const j = barAt(LB, B.s[k]) - 1; if (j < 0) continue;
        if (LB.size <= B.size) continue;
        lv = [[`Prev ${LB.tf === 'D' ? 'day' : TF[LB.tf].label} high`, LB.h[j], 1, LB.s[j], 'p' + j], [`Prev ${LB.tf === 'D' ? 'day' : TF[LB.tf].label} low`, LB.l[j], -1, LB.s[j], 'p' + j]];
      } else {
        const L = levelsFor(D, cfg.level, B.s[k]); if (!L) continue;
        lv = L.map((x) => [...x, tradingDay(B.s[k])]);
      }
      for (const [name, price, side, t0, id] of lv) {
        const u = id + name; if (used.has(u)) continue;
        const take = cfg.confirm === 'take';
        const swept = side === 1 ? (B.h[k] > price && (take || B.c[k] < price)) : (B.l[k] < price && (take || B.c[k] > price));
        if (!swept) continue;
        used.add(u);
        // RSI divergence: new extreme beyond the window extreme while RSI does not confirm
        const { div, m } = divAt(B, rsi, k, side);
        out.push({ t: B.s[k], tEnd: B.e[k], dir: -side, price, ext: side === 1 ? B.h[k] : B.l[k], t0, name, div, tf: cfg.tf, divFrom: B.s[m], divP: side === 1 ? B.h[m] : B.l[m], rsiM: rsi[m], rsiK: rsi[k] });
      }
    }
    D.cache[key] = out; return out;
  }

  function prevDayLevels(D, t) {
    const B = bars(D, 'D'); const k = barAt(B, t) - 1;
    return k >= 0 ? { pdh: B.h[k], pdl: B.l[k], from: B.s[k] } : null;
  }

  // ---------- zones ----------
  function fvgZones(D, cfg) {
    const B = bars(D, cfg.tf); const out = [];
    const body = (k) => Math.abs(B.c[k] - B.o[k]);
    for (let k = 2; k < B.n; k++) {
      let dir = 0, top, bot;
      if (B.l[k] > B.h[k - 2]) { dir = 1; top = B.l[k]; bot = B.h[k - 2]; }
      else if (B.h[k] < B.l[k - 2]) { dir = -1; top = B.l[k - 2]; bot = B.h[k]; }
      if (!dir) continue;
      if (cfg.direction === 'bull' && dir !== 1) continue;
      if (cfg.direction === 'bear' && dir !== -1) continue;
      if (cfg.minDisplacement > 0) {
        let sum = 0, n = 0; for (let j = Math.max(0, k - 11); j < k - 1; j++) { sum += body(j); n++; }
        if (n < 5 || body(k - 1) < cfg.minDisplacement * (sum / n)) continue;
      }
      const t0 = B.s[k - 2], ready = B.e[k];
      if (cfg.formedFrom && cfg.formedTo) {
        const a = hhmmToMin(cfg.formedFrom), b = hhmmToMin(cfg.formedTo);
        if (tod(t0) < a || tod(ready) > b || Math.floor(t0 / 1440) !== Math.floor((ready - 1) / 1440)) continue;
      }
      out.push({ dir, top, bot, ce: (top + bot) / 2, t0, ready, kind: dir === 1 ? 'Bullish FVG' : 'Bearish FVG', tf: cfg.tf });
    }
    return out;
  }

  // ---------- simulation at 1-minute resolution ----------
  function simulate(D, from, dir, entry, sl, tp, be, maxMin, lastIdx) {
    const risk = Math.abs(entry - sl); let stop = sl, beT = null;
    const tEnd = D.t[from] + maxMin;
    for (let j = from; j <= lastIdx; j++) {
      if (D.t[j] > tEnd) return { idx: j - 1, price: D.C[j - 1], outcome: 'Time exit', beT };
      const hs = dir === 1 ? D.L[j] <= stop : D.H[j] >= stop;
      const ht = dir === 1 ? D.H[j] >= tp : D.L[j] <= tp;
      if (hs && ht) return { idx: j, price: entry, outcome: 'Ambiguous', beT };
      if (hs) return { idx: j, price: stop, outcome: beT !== null ? 'Break-even' : 'Stop loss', beT };
      if (ht) return { idx: j, price: tp, outcome: 'Take profit', beT };
      if (be && beT === null) {
        const fav = dir === 1 ? D.H[j] - entry : entry - D.L[j];
        if (fav >= be) { stop = entry; beT = D.t[j]; }
      }
    }
    return { idx: lastIdx, price: D.C[lastIdx], outcome: 'End of period', beT };
  }

  // ---------- strategy runner ----------
  function run(D, S, market, range) {
    const M = MARKETS[market];
    const iA = lowerBound(D.t, range.from), iB = lowerBound(D.t, range.to) - 1;
    const tA = D.t[iA], tB = D.t[iB];
    const sessions = S.session && S.session.length ? S.session : null;
    const okSession = (t) => !sessions || sessions.some((w) => inWindow(t, w));
    const okDay = (t) => !S.filters.weekdays || S.filters.weekdays.includes(dow(t));
    const okNews = (t) => {
      if (S.filters.news === 'off') return true;
      const day = Math.floor(t / 1440); const ev = NEWS.filter((n) => Math.floor(n.t / 1440) === day);
      if (!ev.length) return true;
      if (S.filters.news === 'skip_day') return false;
      return ev.every((n) => t >= n.t + 30 || t < n.t - 15);
    };
    const tB_ = bars(D, S.trigger.tf);
    const candidates = []; const zonesShown = [];

    const minuteAfter = (t) => lowerBound(D.t, t);
    const bufferPx = M.buffer;

    const F = { zones: null, bias: null, afterSweep: null, zonesKept: null, triggered: 0, session: 0, day: 0, news: 0, biasTrade: 0, candidates: 0, trades: 0 };
    function pushCandidate(c) {
      if (c.entryIdx > iB || c.entryIdx < iA) return;
      const t = D.t[c.entryIdx]; F.triggered++;
      if (!okSession(t) || (c.trigT !== undefined && c.zone && S.zone.type === 'fvg' && !okSession(c.trigT))) { F.session++; return false; }
      if (!okDay(t)) { F.day++; return false; }
      if (!okNews(t)) { F.news++; return false; }
      if (S.bias.mode === 'trade_with_bias' && biasAt(D, t) !== c.dir) { F.biasTrade++; return false; }
      F.candidates++;
      candidates.push(c); return true;
    }

    const zoneBased = S.zone.type === 'fvg';
    if (zoneBased) {
      let zones = fvgZones(D, S.zone).filter((z) => z.ready >= tA - 1440 * 5 && z.ready <= tB);
      F.zones = zones.length;
      if (S.bias.mode === 'zone_with_bias') { zones = zones.filter((z) => biasAt(D, z.ready) === z.dir); F.bias = zones.length; }
      const AS = S.zone.afterSweep;
      if (AS && AS.enabled) {
        const take = AS.confirm === 'take';
        const ev = sweepEvents(D, { tf: AS.tf || S.zone.tf, level: AS.level || 'prev_1h', confirm: take ? 'take' : 'close' });
        const SB = bars(D, AS.tf || S.zone.tf), SR = take ? rsiSeries(SB, 14) : null;
        // after a 'take' the low can keep going: the sweep extreme (stop, divergence) is the lowest point before the FVG
        const settle = (e, z) => {
          if (!take) return e;
          const side = -e.dir; let kx = barAt(SB, e.t); const kEnd = barAt(SB, z.t0);
          for (let q = kx + 1; q <= kEnd; q++) if (side === -1 ? SB.l[q] < SB.l[kx] : SB.h[q] > SB.h[kx]) kx = q;
          const { div, m } = divAt(SB, SR, kx, side);
          return { ...e, ext: side === 1 ? SB.h[kx] : SB.l[kx], tx: SB.s[kx], div, divFrom: SB.s[m], divP: side === 1 ? SB.h[m] : SB.l[m], rsiM: SR[m], rsiK: SR[kx], divTo: SB.s[kx] };
        };
        const win = (AS.withinBars || 20) * TF[S.zone.tf].size;
        const evT = Int32Array.from(ev.map((e) => e.t));
        zones = zones.filter((z) => {
          let q = lowerBound(evT, z.t0 + 1) - 1, best = null;
          for (; q >= 0 && z.t0 - ev[q].t <= win; q--) {
            const e = ev[q];
            if (e.dir !== z.dir || e.tEnd > z.ready) continue;
            const s = settle(e, z); if (!AS.rsiDivergence || s.div) { best = s; break; }
          }
          if (best) z.sweep = best; return !!best;
        });
        F.afterSweep = zones.length;
        // one zone per sweep: the first FVG that forms after it
        const seen = new Set(); zones = zones.filter((z) => { const id = z.sweep.t + z.sweep.name; if (seen.has(id)) return false; seen.add(id); return true; });
      } else if (S.zone.pick === 'last' && S.zone.formedFrom && S.zone.formedTo) {
        const byDay = new Map(); for (const z of zones) byDay.set(Math.floor(z.ready / 1440), z);
        zones = [...byDay.values()].sort((a, b) => a.ready - b.ready);
      }
      F.zonesKept = zones.length;
      for (const z of zones) {
        // expiry
        let expiry;
        if (S.zone.expiry === 'session' && sessions) {
          const w = sessions[sessions.length - 1]; let day = Math.floor(z.ready / 1440);
          expiry = day * 1440 + hhmmToMin(w.end); if (expiry <= z.ready) expiry += 1440;
        } else expiry = z.ready + (S.zone.expiryBars || 20) * TF[S.zone.tf].size;
        z.expiry = Math.min(expiry, tB);
        z.end = z.expiry;
        const k0 = barAt(tB_, z.ready) + (tB_.s[Math.max(0, barAt(tB_, z.ready))] < z.ready ? 1 : 0);
        const k1 = barAt(tB_, z.expiry);
        const tr = S.trigger.type; let found = null;

        if (tr === 'inversion') {
          for (let k = Math.max(k0, 0); k <= k1 && k < tB_.n; k++) {
            if (tB_.e[k] > z.expiry) break;
            if ((z.dir === 1 && tB_.c[k] < z.bot) || (z.dir === -1 && tB_.c[k] > z.top)) {
              const dir = -z.dir; const ei = minuteAfter(tB_.e[k]);
              found = { dir, entryIdx: ei, entryPx: D.O[ei], fill: 'open', trigT: tB_.s[k], trigLabel: 'Inversion', ext: dir === 1 ? tB_.l[k] : tB_.h[k] };
              z.end = tB_.e[k]; break;
            }
          }
        } else if (tr === 'fvg_retrace') {
          const a = minuteAfter(z.ready), b = Math.min(minuteAfter(z.expiry), iB);
          const at = S.trigger.entryAt || 'edge';
          if (at === 'immediate') {
            found = { dir: z.dir, entryIdx: a, entryPx: D.O[a], fill: 'open', trigT: z.ready - TF[z.tf].size, trigLabel: 'FVG formed', ext: z.dir === 1 ? z.bot : z.top };
          } else {
            const lvl = at === 'ce' ? z.ce : (z.dir === 1 ? z.top : z.bot);
            for (let j = a; j <= b; j++) {
              if ((z.dir === 1 && D.C[j] < z.bot) || (z.dir === -1 && D.C[j] > z.top)) { z.end = D.t[j]; break; }
              if ((z.dir === 1 && D.L[j] <= lvl - M.tick) || (z.dir === -1 && D.H[j] >= lvl + M.tick)) {
                found = { dir: z.dir, entryIdx: j, entryPx: lvl, fill: 'stop', trigT: D.t[j], trigLabel: 'Retrace into FVG', ext: z.dir === 1 ? z.bot : z.top };
                z.end = D.t[j]; break;
              }
            }
          }
        } else if (tr === 'ce_touch') {
          const a = minuteAfter(z.ready), b = Math.min(minuteAfter(z.expiry), iB);
          for (let j = a; j <= b; j++) {
            if ((z.dir === 1 && D.L[j] <= z.ce - M.tick) || (z.dir === -1 && D.H[j] >= z.ce + M.tick)) {
              const dir = S.trigger.direction === 'with' ? z.dir : -z.dir;
              found = { dir, entryIdx: j, entryPx: z.ce, fill: 'stop', trigT: D.t[j], trigLabel: 'CE touched', ext: dir === 1 ? z.bot : z.top };
              z.end = D.t[j]; break;
            }
          }
        } else if (tr === 'c1c2c3' && S.trigger.sequence === 'after_fvg') {
          // C1 = the displacement candle that creates the FVG (middle candle), C2 = the next candle (completes the gap, pulls back),
          // C3 = the candle after C2.
          const ZB = bars(D, S.zone.tf); const c2 = barAt(ZB, z.ready - 1), c1 = c2 - 1, k = c2 + 1, mid = c1 - 1;
          if (mid >= 0 && k < ZB.n && ZB.s[k] <= tB) {
            const up = z.dir === 1;
            const newFvg = false;
            const pulls = up ? ZB.l[c2] < ZB.c[c1] : ZB.h[c2] > ZB.c[c1];
            const c3m = S.trigger.c3 || 'sweep', delay = +S.trigger.entryDelay || 0;
            if (!newFvg && pulls && c3m === 'target') {
              // the trade IS the C3 candle: enter as C3 opens (+ delay), aiming at the C2 extreme on the zone side
              // (bearish FVG above: long toward the C2 high; bullish FVG below: short toward the C2 low)
              const dir = -z.dir, tgt = up ? ZB.l[c2] : ZB.h[c2];
              const ei = lowerBound(D.t, ZB.s[k] + delay);
              if (ei <= ZB.i1[k] && ei <= iB && (tgt - D.O[ei]) * dir > 0) {
                found = { dir, entryIdx: ei, entryPx: D.O[ei], fill: 'open', trigT: ZB.s[k], trigLabel: 'C3 opens', ext: up ? ZB.h[c2] : ZB.l[c2], crtTarget: tgt, exitBy: ZB.e[k],
                  level: { price: tgt, t0: ZB.s[c2], label: 'C2 extreme (target)' }, c2T: ZB.s[c2] };
              }
            } else if (!newFvg && pulls) {
              const swLvl = up ? ZB.l[c2] : ZB.h[c2], brLvl = up ? ZB.h[c2] : ZB.l[c2];
              const iEnd = delay > 0 ? lowerBound(D.t, ZB.s[k] + delay) : ZB.i1[k];
              let ei = -1, ok = c3m === 'none', lo = Infinity, hi = -Infinity;
              for (let j = ZB.i0[k]; j <= Math.min(iEnd, ZB.i1[k]); j++) {
                if (delay > 0 && j === iEnd) { ei = j; break; }
                lo = Math.min(lo, D.L[j]); hi = Math.max(hi, D.H[j]);
                if (!ok && c3m === 'sweep' && (up ? D.L[j] < swLvl : D.H[j] > swLvl)) { ok = true; if (!delay) { ei = j; break; } }
                if (!ok && c3m === 'break' && (up ? D.H[j] > brLvl : D.L[j] < brLvl)) { ok = true; if (!delay) { ei = j; break; } }
              }
              if (ok && ei >= 0 && ei <= iB) {
                const px = delay > 0 ? D.O[ei] : c3m === 'break' ? brLvl : swLvl;
                // stop reference: beyond the FVG far edge (the C3 extreme is not known at entry time)
                const ext = c3m === 'sweep' ? (up ? Math.min(z.bot, lo) : Math.max(z.top, hi)) : (up ? ZB.l[c2] : ZB.h[c2]);
                found = { dir: z.dir, entryIdx: ei, entryPx: px, fill: delay > 0 ? 'open' : c3m === 'break' ? 'stop' : 'limit', trigT: ZB.s[k],
                  trigLabel: c3m === 'sweep' ? 'C3 takes C2' : c3m === 'break' ? 'C3 breaks C2' : 'C3 open', ext,
                  level: { price: c3m === 'break' ? brLvl : swLvl, t0: ZB.s[c2], label: 'C2 extreme' }, c2T: ZB.s[c2] };
              }
            }
          }
          z.end = Math.min(z.end || Infinity, ZB.e[Math.min(k, ZB.n - 1)]);
        } else if (tr === 'c1c2c3' || tr === 'cisd' || tr === 'bos') {
          let touched = -1, extK = -1;
          for (let k = Math.max(k0, 1); k <= k1 && k < tB_.n; k++) {
            if (tB_.e[k] > z.expiry) break;
            const inZone = z.dir === 1 ? tB_.l[k] <= z.top : tB_.h[k] >= z.bot;
            if (touched < 0 && inZone) touched = k;
            if ((z.dir === 1 && tB_.c[k] < z.bot) || (z.dir === -1 && tB_.c[k] > z.top)) { z.end = tB_.e[k]; break; }
            if (touched < 0) continue;
            if (extK < 0 || (z.dir === 1 ? tB_.l[k] < tB_.l[extK] : tB_.h[k] > tB_.h[extK])) extK = k;
            if (tr === 'c1c2c3' && k > touched) {
              const c2 = k - 1; const c3m = S.trigger.c3 || 'break', delay = +S.trigger.entryDelay || 0;
              const c2ok = z.dir === 1 ? (tB_.l[c2] <= z.top && tB_.c[c2] > z.bot) : (tB_.h[c2] >= z.bot && tB_.c[c2] < z.top);
              if (c2ok && (delay > 0 || c3m === 'sweep')) {
                // C3 'sweep' = C3 takes the C2 extreme on the opposite side (bullish: C2 low), then the trade goes with the zone.
                // entryDelay = market entry N minutes after C3 opens; the C3 condition must be met before that minute (no lookahead).
                const swLvl = z.dir === 1 ? tB_.l[c2] : tB_.h[c2], brLvl = z.dir === 1 ? tB_.h[c2] : tB_.l[c2];
                let ei = -1, ok = c3m === 'none', lo = Infinity, hi = -Infinity;
                const iEnd = delay > 0 ? lowerBound(D.t, tB_.s[k] + delay) : tB_.i1[k];
                for (let j = tB_.i0[k]; j <= Math.min(iEnd, tB_.i1[k]); j++) {
                  if (delay > 0 && j === iEnd) { ei = j; break; }
                  lo = Math.min(lo, D.L[j]); hi = Math.max(hi, D.H[j]);
                  if (!ok && c3m === 'sweep' && (z.dir === 1 ? D.L[j] < swLvl : D.H[j] > swLvl)) { ok = true; if (!delay) { ei = j; break; } }
                  if (!ok && c3m === 'break' && (z.dir === 1 ? D.H[j] > brLvl : D.L[j] < brLvl)) ok = true;
                }
                if (ok && ei >= 0 && ei <= iB) {
                  const px = delay > 0 ? D.O[ei] : swLvl;
                  const ext = c3m === 'sweep' ? (z.dir === 1 ? Math.min(lo, D.L[ei]) : Math.max(hi, D.H[ei])) : (z.dir === 1 ? tB_.l[c2] : tB_.h[c2]);
                  found = { dir: z.dir, entryIdx: ei, entryPx: px, fill: delay > 0 ? 'open' : 'limit', trigT: tB_.s[k], trigLabel: c3m === 'sweep' ? 'C3 takes C2' : c3m === 'break' ? 'C3 breaks C2' : 'C3 open',
                    ext, level: { price: c3m === 'break' ? brLvl : swLvl, t0: tB_.s[c2], label: 'C2 extreme' }, c2T: tB_.s[c2] };
                  z.end = tB_.e[k]; break;
                }
                if (delay > 0 || c3m === 'sweep') { z.end = tB_.e[k]; break; }
              }
              const lvl = z.dir === 1 ? tB_.h[c2] : tB_.l[c2];
              const brk = z.dir === 1 ? tB_.h[k] > lvl : tB_.l[k] < lvl;
              if (c2ok && brk) {
                let ei = tB_.i0[k]; while (ei <= tB_.i1[k] && !(z.dir === 1 ? D.H[ei] > lvl : D.L[ei] < lvl)) ei++;
                found = { dir: z.dir, entryIdx: ei, entryPx: lvl, fill: 'stop', trigT: tB_.s[k], trigLabel: 'C3 breaks C2', ext: z.dir === 1 ? tB_.l[c2] : tB_.h[c2],
                  level: { price: lvl, t0: tB_.s[c2], label: 'C2 extreme' }, c2T: tB_.s[c2] };
                z.end = tB_.e[k]; break;
              }
            }
            if (tr === 'cisd' && k > extK) {
              let j = extK; const opp = (q) => z.dir === 1 ? tB_.c[q] < tB_.o[q] : tB_.c[q] > tB_.o[q];
              if (!opp(j)) continue;
              while (j - 1 >= touched && opp(j - 1)) j--;
              const lvl = tB_.o[j];
              if ((z.dir === 1 && tB_.c[k] > lvl) || (z.dir === -1 && tB_.c[k] < lvl)) {
                const ei = minuteAfter(tB_.e[k]);
                found = { dir: z.dir, entryIdx: ei, entryPx: D.O[ei], fill: 'open', trigT: tB_.s[k], trigLabel: 'CISD', ext: z.dir === 1 ? tB_.l[extK] : tB_.h[extK],
                  level: { price: lvl, t0: tB_.s[j], label: 'CISD level' } };
                z.end = tB_.e[k]; break;
              }
            }
            if (tr === 'bos' && k > extK + 1) {
              let sw = null, swT = null;
              for (let q = k - 1; q > Math.max(touched - 12, 1); q--) {
                if (z.dir === 1 && tB_.h[q] > tB_.h[q - 1] && tB_.h[q] > tB_.h[q + 1] && q < k - 1) { sw = tB_.h[q]; swT = tB_.s[q]; break; }
                if (z.dir === -1 && tB_.l[q] < tB_.l[q - 1] && tB_.l[q] < tB_.l[q + 1] && q < k - 1) { sw = tB_.l[q]; swT = tB_.s[q]; break; }
              }
              if (sw !== null && ((z.dir === 1 && tB_.c[k] > sw) || (z.dir === -1 && tB_.c[k] < sw))) {
                const ei = minuteAfter(tB_.e[k]);
                found = { dir: z.dir, entryIdx: ei, entryPx: D.O[ei], fill: 'open', trigT: tB_.s[k], trigLabel: 'Break of structure', ext: z.dir === 1 ? tB_.l[extK] : tB_.h[extK],
                  level: { price: sw, t0: swT, label: 'Swing' } };
                z.end = tB_.e[k]; break;
              }
            }
          }
        }
        if (z.ready >= tA) zonesShown.push(z);
        if (found) { found.zone = z; pushCandidate(found); }
      }
    } else if (S.trigger.type === 'crt') {
      for (let k = 2; k < tB_.n; k++) {
        const c1 = k - 2, c2 = k - 1;
        if (tB_.e[c2] < tA || tB_.s[k] > tB) continue;
        if (!(tB_.c[c2] > tB_.l[c1] && tB_.c[c2] < tB_.h[c1])) continue;
        let dir = 0;
        if (tB_.l[c2] < tB_.l[c1] && tB_.h[c2] <= tB_.h[c1]) dir = 1; else if (tB_.h[c2] > tB_.h[c1] && tB_.l[c2] >= tB_.l[c1]) dir = -1;
        if (!dir) continue;
        const ei = tB_.i0[k];
        const z = { dir, top: tB_.h[c1], bot: tB_.l[c1], ce: (tB_.h[c1] + tB_.l[c1]) / 2, t0: tB_.s[c1], ready: tB_.e[c2], end: tB_.e[k], kind: 'C1 range', tf: S.trigger.tf };
        pushCandidate({ dir, entryIdx: ei, entryPx: D.O[ei], fill: 'open', trigT: tB_.s[c2], trigLabel: dir === 1 ? 'C2 sweeps C1 low' : 'C2 sweeps C1 high',
          ext: dir === 1 ? tB_.l[c2] : tB_.h[c2], crtTarget: dir === 1 ? tB_.h[c1] : tB_.l[c1], zone: z, c2T: tB_.s[c2] });
      }
    } else if (S.trigger.type === 'sweep') {
      const used = new Set();
      for (let k = 1; k < tB_.n; k++) {
        if (tB_.s[k] < tA || tB_.e[k] > tB) continue;
        const lv = levelsFor(D, S.trigger.level, tB_.s[k]); if (!lv) continue;
        for (const [name, price, side, t0] of lv) {
          const key = tradingDay(tB_.s[k]) + name; if (used.has(key)) continue;
          const swept = side === 1 ? (tB_.h[k] > price && tB_.c[k] < price) : (tB_.l[k] < price && tB_.c[k] > price);
          if (!swept) continue;
          used.add(key);
          const dir = -side; const ei = minuteAfter(tB_.e[k]);
          pushCandidate({ dir, entryIdx: ei, entryPx: D.O[ei], fill: 'open', trigT: tB_.s[k], trigLabel: `${name} swept`, ext: dir === 1 ? tB_.l[k] : tB_.h[k],
            level: { price, t0, label: name } });
        }
      }
    }

    // ---- build trades (one at a time, max per day) ----
    candidates.sort((a, b) => a.entryIdx - b.entryIdx);
    const trades = []; let busyUntil = -1; const perDay = new Map();
    const maxHold = S.management.maxHoldMinutes || 1440;
    for (const c of candidates) {
      if (c.entryIdx <= busyUntil || c.entryIdx >= D.n) continue;
      const day = tradingDay(D.t[c.entryIdx]);
      if ((perDay.get(day) || 0) >= (S.management.maxTradesPerDay || 99)) continue;
      const dir = c.dir; const entry = c.entryPx;
      let sl;
      const st = S.stop;
      if (st.type === 'fixed_points') sl = entry - dir * st.value;
      else if (st.type === 'pct') sl = entry - dir * entry * st.value / 100;
      else if (st.type === 'zone' && c.zone) sl = (dir === 1 ? Math.min(c.zone.bot, c.zone.top) : Math.max(c.zone.top, c.zone.bot)) - dir * bufferPx;
      else if (st.type === 'sweep' && c.zone && c.zone.sweep) sl = c.zone.sweep.ext - dir * bufferPx;
      else sl = c.ext - dir * bufferPx;
      if ((entry - sl) * dir < entry * 0.0003) sl = entry - dir * entry * 0.0003;
      const risk = (entry - sl) * dir;
      let tp;
      const tg = S.target;
      if (tg.type === 'fixed_points') tp = entry + dir * tg.value;
      else if ((tg.type === 'crt' || tg.type === 'c2') && c.crtTarget !== undefined && (c.crtTarget - entry) * dir > 0) tp = c.crtTarget;
      else tp = entry + dir * risk * (tg.type === 'rr' ? tg.value : 2);
      if (S.target.minRR && (tp - entry) * dir < S.target.minRR * risk) continue;
      let be = null;
      if (S.management.breakEven === 'r') be = risk * S.management.beValue;
      else if (S.management.breakEven === 'points') be = S.management.beValue;
      const startCheck = c.fill === 'stop' ? c.entryIdx + 1 : c.entryIdx;
      // a C3 trade lives only inside C3: closed at the C3 close if neither level was hit
      const hold = c.exitBy ? Math.max(1, c.exitBy - D.t[c.entryIdx]) : maxHold;
      const res = simulate(D, Math.min(startCheck, iB), dir, entry, sl, tp, be, hold, iB);
      const R = res.outcome === 'Ambiguous' ? 0 : (res.price - entry) * dir / risk;
      trades.push({ dir, entryIdx: c.entryIdx, entryT: D.t[c.entryIdx], entry, sl, tp, risk, exitIdx: res.idx, exitT: D.t[res.idx], exit: res.price,
        outcome: res.outcome, R, beT: res.beT, zone: c.zone || null, sweep: (c.zone && c.zone.sweep) || null, trigT: c.trigT, trigLabel: c.trigLabel, level: c.level || null, c2T: c.c2T || null });
      busyUntil = res.idx; perDay.set(day, (perDay.get(day) || 0) + 1);
    }
    F.trades = trades.length;
    return { trades, zones: zonesShown, funnel: F };
  }

  function levelsFor(D, kind, t) {
    const out = [];
    if (kind === 'pdh_pdl' || kind === 'all') {
      const p = prevDayLevels(D, t); if (p) { out.push(['PDH', p.pdh, 1, p.from]); out.push(['PDL', p.pdl, -1, p.from]); }
    }
    if (kind === 'asia' || kind === 'all') {
      const day = Math.floor((t + 240) / 1440); // session that started at 20:00 the evening before
      const a = (day - 1) * 1440 + 1200, b = day * 1440;
      if (t >= b) { const r = rangeHL(D, a, b); if (r) { out.push(['Asia high', r[0], 1, a]); out.push(['Asia low', r[1], -1, a]); } }
    }
    if (kind === 'london' || kind === 'all') {
      const day = Math.floor(t / 1440); const a = day * 1440 + 120, b = day * 1440 + 300;
      if (t >= b) { const r = rangeHL(D, a, b); if (r) { out.push(['London high', r[0], 1, a]); out.push(['London low', r[1], -1, a]); } }
    }
    return out.length ? out : null;
  }
  function rangeHL(D, a, b) {
    const key = 'r' + a + '_' + b; if (D.cache[key] !== undefined) return D.cache[key];
    const i = lowerBound(D.t, a), j = lowerBound(D.t, b); if (j - i < 10) return (D.cache[key] = null);
    let h = -Infinity, l = Infinity; for (let q = i; q < j; q++) { if (D.H[q] > h) h = D.H[q]; if (D.L[q] < l) l = D.L[q]; }
    return (D.cache[key] = [h, l]);
  }

  // ---------- account / sizing ----------
  function applyAccount(trades, market, acc) {
    const M = MARKETS[market];
    let unitValue, step, fee = 0, slip = 0, unitName;
    if (acc.instrument === 'cfd') { unitValue = market === 'NAS100' ? acc.cfdValue : M.cfdValue; step = 0.01; slip = acc.spread; unitName = 'lot'; }
    else { const f = M.futures[acc.contract]; unitValue = f.value; step = 1; fee = acc.commission; slip = acc.slipTicks * f.tick; unitName = f.sym; }
    let bal = acc.balance, peak = bal, maxDD = 0, maxDDpct = 0; const out = [];
    for (const tr of trades) {
      let size;
      if (acc.sizeMode === 'fixed') size = acc.size;
      else {
        const raw = (bal * acc.riskPct / 100) / ((tr.risk + slip) * unitValue);
        size = Math.floor(raw / step + 1e-9) * step;
        if (size < step) { if (acc.instrument === 'cfd' || acc.forceOne) size = step; else { out.push({ ...tr, skipped: true, size: 0, pnl: 0, balance: bal, unitName, riskUsd: 0 }); continue; } }
      }
      if (acc.maxSize && size > acc.maxSize) size = acc.maxSize;
      const move = tr.outcome === 'Ambiguous' ? 0 : (tr.exit - tr.entry) * tr.dir;
      const pnl = (move - slip) * unitValue * size - fee * size;
      bal += pnl; peak = Math.max(peak, bal);
      const dd = peak - bal; if (dd > maxDD) { maxDD = dd; maxDDpct = dd / peak * 100; }
      out.push({ ...tr, size: +size.toFixed(2), pnl, balance: bal, unitName, riskUsd: (tr.risk + slip) * unitValue * size + fee * size });
    }
    return { trades: out, final: bal, maxDD, maxDDpct, unitName };
  }

  global.Engine = { simulate, levelsFor, rsiSeries, indicator, sweepEvents, TF, TF_ORDER, MARKETS, NEWS, decodeMarket, bars, barAt, lowerBound, run, applyAccount, biasAt, tod, dow, hhmmToMin, dateToMin, inWindow };
})(window);
