// Ask the data: mechanical statistics on 1-minute data (no judgment needed).
// Trading day = 18:00 -> 17:00 New York. Killzones (NY time): Asia 20:00-00:00, London 02:00-05:00, NY AM 08:30-11:00, NY PM 13:30-16:00.
(function (global) {
  'use strict';
  const DAY = 1440, OPEN = 1080; // trading day opens 18:00
  const SESS = { asia: ['Asia', 1200, 1440], london: ['London', 120, 300], nyam: ['NY AM', 510, 660], nypm: ['NY PM', 810, 960], ny: ['NY session', 510, 960] };
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const tod = (t) => ((t % DAY) + DAY) % DAY;
  // minutes since the 18:00 open (0..1379)
  const sinceOpen = (t) => (tod(t) - OPEN + DAY) % DAY;
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  const median = (a) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);

  function inSess(t, key) { const [, a, b] = SESS[key]; const x = tod(t); return a < b ? x >= a && x < b : x >= a || x < b; }

  // one record per trading day
  function days(D, range) {
    const key = `ask_days_${range.from}_${range.to}`; if (D.cache[key]) return D.cache[key];
    const out = []; let cur = null;
    const i0 = global.Engine.lowerBound(D.t, range.from), i1 = global.Engine.lowerBound(D.t, range.to);
    const close = () => { if (cur && cur.n >= 600) out.push(cur); };
    for (let i = i0; i < i1; i++) {
      const t = D.t[i]; const td = Math.floor((t - OPEN) / DAY);
      if (!cur || cur.td !== td) {
        close();
        cur = { td, date: new Date((td + 1) * DAY * 60000).toISOString().slice(0, 10), dow: ((td + 1) % 7 + 4 + 7) % 7, o: D.O[i], h: -Infinity, l: Infinity, c: 0, hT: 0, lT: 0, n: 0, s: {}, t0: t };
        for (const k in SESS) cur.s[k] = { h: -Infinity, l: Infinity, hT: 0, lT: 0, n: 0 };
      }
      cur.n++; cur.c = D.C[i];
      if (D.H[i] > cur.h) { cur.h = D.H[i]; cur.hT = t; }
      if (D.L[i] < cur.l) { cur.l = D.L[i]; cur.lT = t; }
      for (const k in SESS) if (inSess(t, k)) { const s = cur.s[k]; s.n++; if (D.H[i] > s.h) { s.h = D.H[i]; s.hT = t; } if (D.L[i] < s.l) { s.l = D.L[i]; s.lT = t; } }
      cur.i1 = i; if (cur.i0 === undefined) cur.i0 = i;
    }
    close();
    for (let k = 1; k < out.length; k++) {
      const d = out[k], p = out[k - 1]; d.prev = p;
      d.weekStart = d.td - p.td > 1 && d.dow <= p.dow || d.td - p.td > 3; // first trading day after a weekend
      d.gap = { prevClose: p.c, open: d.o, top: Math.max(p.c, d.o), bot: Math.min(p.c, d.o), dir: Math.sign(d.o - p.c) };
    }
    for (const d of out) d.t1 = D.t[d.i1];
    return (D.cache[key] = out);
  }
  // first minute (index) in [a,b) of the trading day where price trades beyond level
  function firstTake(D, d, level, side, fromMin, toMin) {
    for (let i = d.i0; i <= d.i1; i++) { const m = sinceOpen(D.t[i]); if (m < fromMin || m >= toMin) continue; if (side > 0 ? D.H[i] > level : D.L[i] < level) return D.t[i]; }
    return null;
  }
  const sessOffset = (key) => { const [, a, b] = SESS[key]; return [(a - OPEN + DAY) % DAY, ((b - OPEN + DAY) % DAY) || DAY]; };

  function filterDays(list, p) {
    let L = list;
    if (p.weekdays && p.weekdays.length) L = L.filter((d) => p.weekdays.includes(d.dow));
    if (p.dayType === 'bull') L = L.filter((d) => d.c > d.o); else if (p.dayType === 'bear') L = L.filter((d) => d.c < d.o);
    return L;
  }

  // ---------- 1. when do the high / low of the day form (reversal times)
  function hodLod(D, range, p = {}) {
    const bin = [15, 30, 60].includes(p.binMinutes) ? p.binMinutes : 30;
    const L0 = filterDays(days(D, range), p); const nb = Math.ceil(1380 / bin);
    const kzOf = (t) => ['asia', 'london', 'nyam', 'nypm'].find((k) => inSess(t, k)) || 'other';
    // optional: keep only extremes formed in one killzone (e.g. 'other' = outside the killzones)
    const kzF = p.killzone && p.killzone !== 'any' ? p.killzone : null;
    const L = L0;
    const useH = (d) => (!kzF || kzOf(d.hT) === kzF) && p.which !== 'low', useL = (d) => (!kzF || kzOf(d.lT) === kzF) && p.which !== 'high';
    const H = new Array(nb).fill(0), Lw = new Array(nb).fill(0);
    const share = { hod: {}, lod: {} }; const keys = ['asia', 'london', 'nyam', 'nypm'];
    let nH = 0, nL = 0;
    for (const d of L) {
      if (useH(d)) { H[Math.min(nb - 1, Math.floor(sinceOpen(d.hT) / bin))]++; nH++; }
      if (useL(d)) { Lw[Math.min(nb - 1, Math.floor(sinceOpen(d.lT) / bin))]++; nL++; }
      const kh = keys.find((k) => inSess(d.hT, k)) || 'other', kl = keys.find((k) => inSess(d.lT, k)) || 'other';
      share.hod[kh] = (share.hod[kh] || 0) + 1; share.lod[kl] = (share.lod[kl] || 0) + 1;
    }
    const labels = H.map((_, k) => hhmm(OPEN + k * bin));
    const top = (arr, base = L.length) => arr.map((v, k) => [v, k]).sort((a, b) => b[0] - a[0]).slice(0, 3).map(([v, k]) => ({ label: `${labels[k]}–${hhmm(OPEN + (k + 1) * bin)}`, pct: pct(v, base), n: v }));
    const tH = top(H), tL = top(Lw);
    if (kzF) {
      const kzName = { asia: 'Asia', london: 'London', nyam: 'NY AM', nypm: 'NY PM', other: 'outside the killzones' }[kzF];
      const showH = p.which !== 'low', showL = p.which !== 'high';
      return { title: `Highs and lows formed ${kzF === 'other' ? kzName : 'in ' + kzName}: at what time`,
        headline: `${showH ? `${nH} highs of the day formed ${kzF === 'other' ? kzName : 'in ' + kzName} (${pct(nH, L.length)} % of ${L.length} days); most often ${tH[0].label} (${tH[0].n} days).` : ''} ${showL ? `${nL} lows formed there (${pct(nL, L.length)} %); most often ${tL[0].label} (${tL[0].n} days).` : ''}`.trim(),
        kpis: [showH && { label: 'Highs there', value: String(nH), sub: `${pct(nH, L.length)} % of days` }, showL && { label: 'Lows there', value: String(nL), sub: `${pct(nL, L.length)} % of days` }, showH && { label: 'Top window (high)', value: tH[0].label }, showL && { label: 'Top window (low)', value: tL[0].label }].filter(Boolean),
        charts: [{ title: `Time of the extremes formed ${kzF === 'other' ? kzName : 'in ' + kzName} (${bin}-min windows, % of days)`, labels, series: [showH && { name: 'High of day', values: H.map((v) => pct(v, L.length)), color: 'bear' }, showL && { name: 'Low of day', values: Lw.map((v) => pct(v, L.length)), color: 'bull' }].filter(Boolean), unit: '%' }],
        tables: [{ title: 'Top windows', columns: ['Rank', 'High of day', 'Low of day'], rows: [0, 1, 2].map((k) => [String(k + 1), showH ? `${tH[k].label} · ${tH[k].n} days` : '–', showL ? `${tL[k].label} · ${tL[k].n} days` : '–']) }],
        notes: ['Killzones (NY time): Asia 20:00–00:00, London 02:00–05:00, NY AM 08:30–11:00, NY PM 13:30–16:00. "Outside" = any other time of the trading day (18:00 → 17:00).'], n: L.length };
    }
    const either = new Array(nb).fill(0); L.forEach((d) => { const a = Math.floor(sinceOpen(d.hT) / bin), b = Math.floor(sinceOpen(d.lT) / bin); either[Math.min(nb - 1, a)]++; if (b !== a) either[Math.min(nb - 1, b)]++; });
    const tE = top(either);
    const names = { asia: 'Asia', london: 'London', nyam: 'NY AM', nypm: 'NY PM', other: 'Outside killzones' };
    const rows = [...keys, 'other'].map((k) => [names[k], `${pct(share.hod[k] || 0, L.length)} %`, `${pct(share.lod[k] || 0, L.length)} %`]);
    // stability: most frequent bin per year
    const years = {}; L.forEach((d) => { const y = d.date.slice(0, 4); (years[y] = years[y] || []).push(d); });
    const stab = Object.entries(years).filter(([, v]) => v.length > 40).map(([y, v]) => { const hh = new Array(nb).fill(0), ll = new Array(nb).fill(0); v.forEach((d) => { hh[Math.min(nb - 1, Math.floor(sinceOpen(d.hT) / bin))]++; ll[Math.min(nb - 1, Math.floor(sinceOpen(d.lT) / bin))]++; }); const bh = hh.indexOf(Math.max(...hh)), bl = ll.indexOf(Math.max(...ll)); return [y, `${labels[bh]} (${pct(hh[bh], v.length)} %)`, `${labels[bl]} (${pct(ll[bl], v.length)} %)`, v.length]; });
    return {
      title: 'When the high and the low of the day form',
      headline: `Over ${L.length} trading days, the high of the day formed most often between ${tH[0].label} (${tH[0].pct} % of days) and the low between ${tL[0].label} (${tL[0].pct} %). The most frequent reversal window (high or low) is ${tE[0].label}.`,
      kpis: [{ label: 'Top window, high of day', value: `${tH[0].label}`, sub: `${tH[0].pct} % of days` }, { label: 'Top window, low of day', value: `${tL[0].label}`, sub: `${tL[0].pct} % of days` },
        { label: 'High or low in a killzone', value: `${pct(L.length * 2 - (share.hod.other || 0) - (share.lod.other || 0), L.length * 2)} %` }, { label: 'Days', value: String(L.length) }],
      charts: [{ title: `Time of the high and of the low of the day (${bin}-minute windows, NY time)`, labels, series: [{ name: 'High of day', values: H.map((v) => pct(v, L.length)), color: 'bear' }, { name: 'Low of day', values: Lw.map((v) => pct(v, L.length)), color: 'bull' }], unit: '%' }],
      tables: [{ title: 'Killzone where the extremes formed', columns: ['Killzone', 'High of day', 'Low of day'], rows },
        { title: 'Top 3 windows', columns: ['Rank', 'High of day', 'Low of day'], rows: [0, 1, 2].map((k) => [String(k + 1), `${tH[k].label} (${tH[k].pct} %)`, `${tL[k].label} (${tL[k].pct} %)`]) },
        ...(stab.length > 1 ? [{ title: 'Stability year by year (most frequent window)', columns: ['Year', 'High of day', 'Low of day', 'Days'], rows: stab }] : [])],
      notes: ['Trading day 18:00 → 17:00 New York. The time is the first minute that printed the day\'s high (or low).', 'A window that stands out in one year only is not a pattern. Compare with the year-by-year table.', 'Highs and lows cluster in volatile hours (opens, news) by construction: a frequent window is a fact about volatility, not an edge by itself.'],
      n: L.length,
    };
  }

  // ---------- 2. which killzone takes the other's high / low
  function sessionSweeps(D, range, p = {}) {
    const L = filterDays(days(D, range), p);
    const pairs = [['london', 'asia'], ['nyam', 'asia'], ['nyam', 'london'], ['nypm', 'nyam'], ['ny', 'london']];
    const rows = [], chartVals = { high: [], low: [], both: [], none: [] };
    const labels = [];
    for (const [b, a] of pairs) {
      let hi = 0, lo = 0, both = 0, none = 0, n = 0, hiFirst = 0;
      const [fb, tb] = sessOffset(b);
      for (const d of L) {
        const A = d.s[a], Bs = d.s[b]; if (A.n < 30 || Bs.n < 30) continue; n++;
        const th = firstTake(D, d, A.h, 1, fb, tb), tl = firstTake(D, d, A.l, -1, fb, tb);
        if (th && tl) { both++; if (th < tl) hiFirst++; } else if (th) hi++; else if (tl) lo++; else none++;
      }
      const name = `${SESS[b][0]} vs ${SESS[a][0]}`; labels.push(name);
      chartVals.high.push(pct(hi, n)); chartVals.low.push(pct(lo, n)); chartVals.both.push(pct(both, n)); chartVals.none.push(pct(none, n));
      rows.push([name, `${pct(hi + both, n)} %`, `${pct(lo + both, n)} %`, `${pct(both, n)} %`, `${pct(none, n)} %`, both ? `${pct(hiFirst, both)} % high first` : '–', String(n)]);
    }
    const lon = rows[0];
    return {
      title: 'Which killzone takes the other\'s high or low',
      headline: `London traded above the Asia high on ${lon[1]} of days and below the Asia low on ${lon[2]}; it took both on ${lon[3]} and neither on ${lon[4]} (${lon[6]} days).`,
      kpis: rows.slice(0, 3).map((r) => ({ label: r[0], value: `${(100 - parseFloat(r[4])).toFixed(1)} %`, sub: 'takes at least one side' })).concat([{ label: 'Days', value: String(L.length) }]),
      charts: [{ title: 'Outcome per pair (% of days)', labels, series: [{ name: 'Takes the high only', values: chartVals.high, color: 'bull' }, { name: 'Takes the low only', values: chartVals.low, color: 'bear' }, { name: 'Takes both', values: chartVals.both, color: 'accent' }, { name: 'Takes neither', values: chartVals.none, color: 'muted' }], unit: '%' }],
      tables: [{ title: 'Details', columns: ['Pair', 'Takes the high', 'Takes the low', 'Both', 'Neither', 'When both: which first', 'Days'], rows }],
      notes: ['"Takes" = trades beyond the other session\'s high or low during the session (a wick is enough).', 'Killzones (NY time): Asia 20:00–00:00, London 02:00–05:00, NY AM 08:30–11:00, NY PM 13:30–16:00, NY session 08:30–16:00.'],
      n: L.length,
    };
  }

  // ---------- 3. ranges per killzone
  function ranges(D, range, p = {}) {
    const L = filterDays(days(D, range), p); const keys = ['asia', 'london', 'nyam', 'nypm'];
    const dr = L.map((d) => d.h - d.l);
    const rows = keys.map((k) => { const v = L.filter((d) => d.s[k].n > 30).map((d) => d.s[k].h - d.s[k].l); return [SESS[k][0], mean(v).toFixed(1), median(v).toFixed(1), `${pct(mean(v), mean(dr))} %`]; });
    rows.push(['Full day', mean(dr).toFixed(1), median(dr).toFixed(1), '100 %']);
    return {
      title: 'Average range per killzone',
      headline: `Average daily range: ${mean(dr).toFixed(1)} (median ${median(dr).toFixed(1)}) over ${L.length} days. The widest killzone on average is ${rows.slice(0, 4).sort((a, b) => b[1] - a[1])[0][0]}.`,
      kpis: [{ label: 'Average daily range', value: mean(dr).toFixed(1) }, { label: 'Median daily range', value: median(dr).toFixed(1) }, { label: 'Days', value: String(L.length) }],
      charts: [{ title: 'Average range (price units)', labels: rows.map((r) => r[0]), series: [{ name: 'Average', values: rows.map((r) => +r[1]), color: 'accent' }, { name: 'Median', values: rows.map((r) => +r[2]), color: 'muted' }], unit: '' }],
      tables: [{ title: 'Ranges', columns: ['Killzone', 'Average', 'Median', 'Share of the daily range'], rows }],
      notes: ['Range = high − low inside the window, in price units (dollars for gold, points for Nasdaq).'], n: L.length,
    };
  }

  // ---------- 4. weekdays
  function weekdays(D, range, p = {}) {
    const L = days(D, range); const byW = {}; L.forEach((d) => { (byW[d.dow] = byW[d.dow] || []).push(d); });
    // weekly high / low: which weekday made it
    const weeks = {}; L.forEach((d) => { const wk = Math.floor((d.td + 4) / 7); (weeks[wk] = weeks[wk] || []).push(d); });
    const wH = {}, wL = {}; let nw = 0;
    Object.values(weeks).forEach((w) => { if (w.length < 4) return; nw++; const h = w.reduce((a, b) => (b.h > a.h ? b : a)), l = w.reduce((a, b) => (b.l < a.l ? b : a)); wH[h.dow] = (wH[h.dow] || 0) + 1; wL[l.dow] = (wL[l.dow] || 0) + 1; });
    const ws = [1, 2, 3, 4, 5];
    const rows = ws.map((w) => { const v = byW[w] || []; return [WD[w], String(v.length), mean(v.map((d) => d.h - d.l)).toFixed(1), `${pct(v.filter((d) => d.c > d.o).length, v.length)} %`, `${pct(wH[w] || 0, nw)} %`, `${pct(wL[w] || 0, nw)} %`]; });
    const bestH = ws.reduce((a, b) => ((wH[b] || 0) > (wH[a] || 0) ? b : a)), bestL = ws.reduce((a, b) => ((wL[b] || 0) > (wL[a] || 0) ? b : a));
    return {
      title: 'Weekdays',
      headline: `Over ${nw} full weeks, the weekly high was made most often on ${WD[bestH]} (${pct(wH[bestH], nw)} %) and the weekly low on ${WD[bestL]} (${pct(wL[bestL], nw)} %).`,
      kpis: [{ label: 'Weekly high, most often', value: WD[bestH], sub: `${pct(wH[bestH], nw)} % of weeks` }, { label: 'Weekly low, most often', value: WD[bestL], sub: `${pct(wL[bestL], nw)} % of weeks` }, { label: 'Weeks', value: String(nw) }],
      charts: [{ title: 'Day that made the weekly high / low (% of weeks)', labels: ws.map((w) => WD[w]), series: [{ name: 'Weekly high', values: ws.map((w) => pct(wH[w] || 0, nw)), color: 'bear' }, { name: 'Weekly low', values: ws.map((w) => pct(wL[w] || 0, nw)), color: 'bull' }], unit: '%' },
        { title: 'Average daily range by weekday', labels: ws.map((w) => WD[w]), series: [{ name: 'Average range', values: rows.map((r) => +r[2]), color: 'accent' }], unit: '' }],
      tables: [{ title: 'By weekday', columns: ['Day', 'Days', 'Average range', 'Bullish days', 'Makes the weekly high', 'Makes the weekly low'], rows }],
      notes: ['A trading day is named after the date it closes (17:00 NY). Weeks with fewer than 4 trading days are ignored.'], n: L.length,
    };
  }

  // ---------- 5. previous day high / low
  function pdhPdl(D, range, p = {}) {
    const L = filterDays(days(D, range), p).filter((d) => d.prev);
    let h = 0, l = 0, both = 0, none = 0, hFirst = 0; const tH = [], tL = [];
    for (const d of L) {
      const th = firstTake(D, d, d.prev.h, 1, 0, DAY), tl = firstTake(D, d, d.prev.l, -1, 0, DAY);
      if (th) tH.push(tod(th)); if (tl) tL.push(tod(tl));
      if (th && tl) { both++; if (th < tl) hFirst++; } else if (th) h++; else if (tl) l++; else none++;
    }
    const n = L.length; const med = (a) => (a.length ? hhmm(Math.round(median(a.map((x) => (x - OPEN + DAY) % DAY))) + OPEN) : '–');
    return {
      title: 'Previous day high and low (PDH / PDL)',
      headline: `The previous day high was taken on ${pct(h + both, n)} % of days and the previous day low on ${pct(l + both, n)} %; both on ${pct(both, n)} %, neither (inside day) on ${pct(none, n)} % (${n} days).`,
      kpis: [{ label: 'PDH taken', value: `${pct(h + both, n)} %`, sub: `median time ${med(tH)}` }, { label: 'PDL taken', value: `${pct(l + both, n)} %`, sub: `median time ${med(tL)}` }, { label: 'Both', value: `${pct(both, n)} %`, sub: both ? `${pct(hFirst, both)} % PDH first` : '' }, { label: 'Days', value: String(n) }],
      charts: [{ title: 'Outcome (% of days)', labels: ['PDH only', 'PDL only', 'Both', 'Neither'], series: [{ name: 'Days', values: [pct(h, n), pct(l, n), pct(both, n), pct(none, n)], color: 'accent' }], unit: '%' }],
      tables: [], notes: ['"Taken" = price trades beyond the level at any time of the trading day (18:00 → 17:00 NY).'], n,
    };
  }

  // ---------- opening gaps: NWOG (Friday close -> Sunday open) and NDOG (17:00 close -> 18:00 open)
  function firstReach(D, price, fromT, toT) { const E2 = global.Engine; for (let i = E2.lowerBound(D.t, fromT); i < D.n && D.t[i] < toT; i++) if (D.L[i] <= price && D.H[i] >= price) return D.t[i]; return null; }
  function gaps(D, range, p = {}) {
    const weekly = p.kind !== 'day'; const L = days(D, range);
    const starts = L.filter((d) => d.prev && (weekly ? d.weekStart : true));
    const res = []; const byDay = {}; let filled = 0, ce = 0, quick = 0;
    const calDay = (t) => WD[(Math.floor(t / DAY) + 4) % 7];
    starts.forEach((d, k) => {
      const g = d.gap; if (!g || g.top - g.bot <= 0 || (p.minSize && g.top - g.bot < p.minSize)) return;
      // window: until the next week start (weekly) or the end of the trading day (daily)
      let end = d.t1 + 1; if (weekly) { const j = L.indexOf(d); for (let q = j + 1; q < L.length && !L[q].weekStart; q++) end = L[q].t1 + 1; }
      const tF = firstReach(D, g.prevClose, d.t0, end), tC = firstReach(D, (g.top + g.bot) / 2, d.t0, end);
      if (tC) ce++;
      if (tF) { filled++; if (tF - d.t0 < 15) quick++; const key = calDay(tF); byDay[key] = (byDay[key] || 0) + 1; }
      res.push({ d, g, tF, tC });
    });
    const n = res.length; const ws = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    const name = weekly ? 'weekly opening gap (NWOG)' : 'daily opening gap (NDOG)';
    const best = ws.reduce((a, b) => ((byDay[b] || 0) > (byDay[a] || 0) ? b : a), 'Mon');
    const medSize = median(res.map((r) => r.g.top - r.g.bot));
    const fillTimes = res.filter((r) => r.tF).map((r) => tod(r.tF));
    return {
      title: weekly ? 'Weekly opening gap (NWOG): when price comes back' : 'Daily opening gap (NDOG): when price comes back',
      headline: weekly
        ? `The ${name} was fully filled (price back to the Friday close) within the same week on ${pct(filled, n)} % of ${n} weeks, and its middle (CE) was reached on ${pct(ce, n)} %. When filled, it was most often on ${best} (${pct(byDay[best] || 0, filled)} % of fills).`
        : `The ${name} was filled during the same trading day on ${pct(filled, n)} % of ${n} days; its middle was reached on ${pct(ce, n)} %.`,
      kpis: [{ label: 'Filled', value: `${pct(filled, n)} %`, sub: weekly ? 'within the week' : 'same day' }, { label: 'Filled in the first 15 min', value: `${pct(quick, n)} %`, sub: 'right after the reopen' }, { label: 'CE reached', value: `${pct(ce, n)} %` }, ...(weekly ? [{ label: 'Most frequent fill day', value: best, sub: `${pct(byDay[best] || 0, filled)} % of fills` }] : []), { label: 'Median gap size', value: medSize.toFixed(2) }, { label: weekly ? 'Weeks' : 'Days', value: String(n) }],
      charts: weekly ? [{ title: 'Day the weekly gap was filled (% of weeks)', labels: [...ws, 'Not filled'], series: [{ name: 'Weeks', values: [...ws.map((w) => pct(byDay[w] || 0, n)), pct(n - filled, n)], color: 'accent' }], unit: '%' }]
        : [{ title: 'Time of the fill (30-min windows, % of days)', labels: Array.from({ length: 46 }, (_, k) => hhmm(OPEN + k * 30)), series: [{ name: 'Fills', values: (() => { const c = new Array(46).fill(0); fillTimes.forEach((m) => c[Math.min(45, Math.floor(((m - OPEN + DAY) % DAY) / 30))]++); return c.map((v) => pct(v, n)); })(), color: 'accent' }], unit: '%' }],
      tables: [{ title: 'Last 12', columns: ['Date', 'Gap', 'Size', 'Filled', 'CE reached'], rows: res.slice(-12).reverse().map((r) => [r.d.date, r.g.dir > 0 ? 'up' : 'down', (r.g.top - r.g.bot).toFixed(2), r.tF ? `${calDay(r.tF)} ${hhmm(tod(r.tF))}` : 'no', r.tC ? hhmm(tod(r.tC)) : 'no']) }],
      notes: [weekly ? 'NWOG = from the last price of the week (Friday 17:00 NY) to the first price of the new week (Sunday 18:00 NY). Filled = price trades back to the Friday close before the next week opens. Days are calendar days in New York time (the reopen is on Sunday evening). CFD data: weekend gaps are often small; ask for a minimum gap size to keep only real gaps (e.g. "only gaps bigger than 20 points").' : 'NDOG = from the 17:00 close to the 18:00 reopen. Filled = price trades back to the 17:00 close before the end of the trading day.', 'CE = middle of the gap.'],
      n, nLabel: weekly ? 'weeks' : 'days',
    };
  }

  // ---------- custom analysis written by the AI (runs on the day records, numbers come from the data)
  function custom(D, range, p = {}) {
    const L = filterDays(days(D, range), p);
    const rows = L.map((d) => ({ date: d.date, dow: d.dow, o: d.o, h: d.h, l: d.l, c: d.c, range: d.h - d.l, bull: d.c > d.o,
      hT: tod(d.hT), lT: tod(d.lT), hSess: ['asia', 'london', 'nyam', 'nypm'].find((k) => inSess(d.hT, k)) || 'other', lSess: ['asia', 'london', 'nyam', 'nypm'].find((k) => inSess(d.lT, k)) || 'other',
      highFirst: d.hT < d.lT, s: Object.fromEntries(Object.entries(d.s).map(([k, v]) => [k, v.n ? { h: v.h, l: v.l, hT: tod(v.hT), lT: tod(v.lT), range: v.h - v.l } : null])),
      prev: d.prev ? { h: d.prev.h, l: d.prev.l, c: d.prev.c } : null,
      news: global.Engine.NEWS.filter((x) => Math.floor((x.t - OPEN) / DAY) === d.td).map((x) => ({ time: hhmm(tod(x.t)), event: x.event })),
      takesPrevHigh: d.prev ? d.h > d.prev.h : false, takesPrevLow: d.prev ? d.l < d.prev.l : false,
      weekStart: !!d.weekStart, gap: d.gap || null, t0: d.t0, t1: d.t1 }));
    const helpers = { hhmm, pct, mean, median, sinceOpen: (m) => (m - OPEN + DAY) % DAY,
      bins(values, binMinutes = 30) { const nb = Math.ceil(1380 / binMinutes); const counts = new Array(nb).fill(0); values.forEach((m) => { counts[Math.min(nb - 1, Math.floor(((m - OPEN + DAY) % DAY) / binMinutes))]++; }); return { labels: counts.map((_, k) => hhmm(OPEN + k * binMinutes)), counts }; },
      // absolute times (minutes) are given by t0/t1 of each day; firstReach scans 1-minute data
      firstReach: (price, fromT, toT) => firstReach(D, price, fromT, toT), weekday: (t) => WD[(Math.floor(t / DAY) + 4) % 7], timeOf: (t) => hhmm(tod(t)),
      candles(tfName, fromT, toT) { const B = global.Engine.bars(D, tfName); const out = []; for (let k = Math.max(0, global.Engine.barAt(B, fromT)); k < B.n && B.s[k] < toT; k++) out.push({ t: B.s[k], o: B.o[k], h: B.h[k], l: B.l[k], c: B.c[k] }); return out; },
      sessionOf(m) { const k = ['asia', 'london', 'nyam', 'nypm'].find((s) => { const [, a, b] = SESS[s]; return a < b ? m >= a && m < b : m >= a || m < b; }); return k || 'other'; } };
    let f; try { f = new Function('"use strict"; const window=undefined, document=undefined, fetch=undefined, globalThis=undefined, self=undefined;\n' + p.code + '\n;return typeof analyze === "function" ? analyze : null;')(); } catch (e) { throw new Error('Analysis code error: ' + e.message); }
    if (!f) throw new Error('The analysis code must define function analyze(days, h).');
    const r = f(rows, helpers) || {};
    const num = (v) => (typeof v === 'number' && isFinite(v) ? Math.round(v * 100) / 100 : v);
    return { title: String(r.title || 'Analysis'), headline: String(r.headline || ''), kpis: (r.kpis || []).slice(0, 6).map((k) => ({ label: String(k.label), value: String(num(k.value)), sub: k.sub ? String(k.sub) : '' })),
      charts: r.chart && Array.isArray(r.chart.labels) ? [{ title: String(r.chart.title || ''), labels: r.chart.labels.map(String), series: (r.chart.series || []).slice(0, 4).map((x) => ({ name: String(x.name), values: (x.values || []).map((v) => num(+v) || 0), color: x.color || 'accent' })), unit: r.chart.unit || '' }] : [],
      tables: r.table && Array.isArray(r.table.rows) ? [{ title: String(r.table.title || 'Details'), columns: (r.table.columns || []).map(String), rows: r.table.rows.slice(0, 60).map((row) => row.map((c) => String(num(c)))) }] : [],
      notes: (r.notes || []).map(String).concat(['Computed by analysis code written for this question (see "Analysis code").']), n: L.length, code: p.code };
  }

  // ---------- statistics on the trades of a saved strategy (the strategy engine produced them; nothing is estimated)
  function tradeRows(trades) {
    return trades.map((t) => { const m = tod(t.entryT); return { entryT: t.entryT, exitT: t.exitT, dir: t.dir > 0 ? 'long' : 'short', entry: t.entry, sl: t.sl, tp: t.tp, exit: t.exit, R: Math.round(t.R * 100) / 100, outcome: t.outcome,
      win: t.R > 0, time: hhmm(m), minute: m, date: new Date(t.entryT * 60000).toISOString().slice(0, 10), dow: (Math.floor(t.entryT / DAY) + 4) % 7, month: new Date(t.entryT * 60000).toISOString().slice(0, 7),
      session: ['asia', 'london', 'nyam', 'nypm'].find((k) => inSess(t.entryT, k)) || 'other', minutes: t.exitT - t.entryT,
      news: (global.Engine.NEWS || []).filter((x) => Math.floor((x.t - OPEN) / DAY) === Math.floor((t.entryT - OPEN) / DAY)).map((x) => x.event) }; });
  }
  function rStats(rows) {
    const n = rows.length, w = rows.filter((r) => r.win).length, tot = rows.reduce((a, r) => a + r.R, 0);
    let eq = 0, peak = 0, dd = 0; rows.forEach((r) => { eq += r.R; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); });
    return { n, wins: w, wr: pct(w, n), total: Math.round(tot * 100) / 100, avg: n ? Math.round((tot / n) * 100) / 100 : 0, dd: Math.round(dd * 100) / 100, dur: n ? Math.round(median(rows.map((r) => r.minutes))) : 0 };
  }
  const sgn = (v) => (v > 0 ? '+' : '') + v;
  function strategyStats(trades, p = {}) {
    const rows = tradeRows(trades); const S = rStats(rows); const name = p.name || 'Your strategy';
    const kpis = [{ label: 'Trades', value: String(S.n) }, { label: 'Win rate', value: S.wr + '%' }, { label: 'Average', value: sgn(S.avg) + 'R' }, { label: 'Total', value: sgn(S.total) + 'R' }, { label: 'Max drawdown', value: S.dd + 'R' }, { label: 'Median duration', value: S.dur + ' min' }];
    const notes = ['Computed by running the saved strategy on 1-minute data, minute by minute, without lookahead.', 'R = result divided by the initial risk. Win = trade closed above 0R. No spread or commission.'];
    if (!S.n) return { title: name, headline: `${name} found no trade in this period.`, kpis, charts: [], tables: [], notes, n: 0, nLabel: 'trades' };
    if (p.code) {
      const helpers = { hhmm, pct, mean, median, stats: rStats, weekday: (d) => WD[d],
        bins(values, binMinutes = 30) { const nb = Math.ceil(1380 / binMinutes); const counts = new Array(nb).fill(0); values.forEach((m) => { counts[Math.min(nb - 1, Math.floor(((m - OPEN + DAY) % DAY) / binMinutes))]++; }); return { labels: counts.map((_, k) => hhmm(OPEN + k * binMinutes)), counts }; } };
      let f; try { f = new Function('"use strict"; const window=undefined, document=undefined, fetch=undefined, globalThis=undefined, self=undefined;\n' + p.code + '\n;return typeof analyzeTrades === "function" ? analyzeTrades : null;')(); } catch (e) { throw new Error('Analysis code error: ' + e.message); }
      if (!f) throw new Error('The analysis code must define function analyzeTrades(trades, h).');
      const r = f(rows, helpers) || {}; const num = (v) => (typeof v === 'number' && isFinite(v) ? Math.round(v * 100) / 100 : v);
      return { title: String(r.title || name), headline: String(r.headline || ''), kpis: (r.kpis || []).slice(0, 6).map((k) => ({ label: String(k.label), value: String(num(k.value)), sub: k.sub ? String(k.sub) : '' })),
        charts: r.chart && Array.isArray(r.chart.labels) ? [{ title: String(r.chart.title || ''), labels: r.chart.labels.map(String), series: (r.chart.series || []).slice(0, 4).map((x) => ({ name: String(x.name), values: (x.values || []).map((v) => num(+v) || 0), color: x.color || 'accent' })), unit: r.chart.unit || '' }] : [],
        tables: r.table && Array.isArray(r.table.rows) ? [{ title: String(r.table.title || 'Details'), columns: (r.table.columns || []).map(String), rows: r.table.rows.slice(0, 60).map((row) => row.map((c) => String(num(c)))) }] : [],
        notes: (r.notes || []).map(String).concat(notes, ['Computed by analysis code written for this question (see "Analysis code").']), n: S.n, nLabel: 'trades', code: p.code };
    }
    const focus = p.focus || 'time'; const charts = []; const tables = []; let headline = '';
    const group = (keyOf, keys, labelOf) => keys.map((k) => { const g = rows.filter((r) => keyOf(r) === k); return { k, label: labelOf(k), ...rStats(g) }; });
    if (focus === 'time') {
      const bm = p.binMinutes || 30; const nb = Math.ceil(1380 / bm); const keyOf = (r) => Math.min(nb - 1, Math.floor(((r.minute - OPEN + DAY) % DAY) / bm));
      const G = group(keyOf, [...Array(nb).keys()], (k) => hhmm(OPEN + k * bm)).filter((g, i, a) => { const first = a.findIndex((x) => x.n), last = a.length - 1 - [...a].reverse().findIndex((x) => x.n); return i >= first - 1 && i <= last + 1; });
      const top = [...G].sort((a, b) => b.n - a.n)[0];
      headline = `${name} triggers most often between ${top.label} and ${hhmm(OPEN + (top.k + 1) * bm)} (New York time): ${top.n} of ${S.n} trades (${pct(top.n, S.n)}%). Overall win rate ${S.wr}%, average ${sgn(S.avg)}R.`;
      charts.push({ title: `Entries per ${bm}-minute slot (New York time)`, labels: G.map((g) => g.label), series: [{ name: 'Trades', values: G.map((g) => g.n), color: 'accent' }], unit: '' });
      charts.push({ title: 'Win rate per slot', labels: G.map((g) => g.label), series: [{ name: 'Win rate', values: G.map((g) => g.wr), color: 'bull' }], unit: '%' });
      tables.push({ title: 'By time of entry', columns: ['Slot', 'Trades', 'Win rate', 'Avg R', 'Total R'], rows: G.filter((g) => g.n).map((g) => [g.label, String(g.n), g.wr + '%', sgn(g.avg), sgn(g.total)]) });
    } else if (focus === 'weekday') {
      const G = group((r) => r.dow, [1, 2, 3, 4, 5], (k) => WD[k]); const best = [...G].filter((g) => g.n).sort((a, b) => b.avg - a.avg)[0];
      headline = `Best weekday for ${name}: ${best.label} (${best.n} trades, win rate ${best.wr}%, average ${sgn(best.avg)}R). Overall: ${S.n} trades, win rate ${S.wr}%.`;
      charts.push({ title: 'Average R per weekday', labels: G.map((g) => g.label), series: [{ name: 'Average R', values: G.map((g) => g.avg), color: 'accent' }], unit: 'R' });
      tables.push({ title: 'By weekday', columns: ['Day', 'Trades', 'Win rate', 'Avg R', 'Total R'], rows: G.map((g) => [g.label, String(g.n), g.wr + '%', sgn(g.avg), sgn(g.total)]) });
    } else if (focus === 'session') {
      const K = ['asia', 'london', 'nyam', 'nypm', 'other']; const G = group((r) => r.session, K, (k) => (SESS[k] ? SESS[k][0] : 'Outside killzones'));
      const top = [...G].sort((a, b) => b.n - a.n)[0];
      headline = `${top.label} gives the most trades for ${name}: ${top.n} of ${S.n} (${pct(top.n, S.n)}%), win rate ${top.wr}%, average ${sgn(top.avg)}R.`;
      charts.push({ title: 'Trades and win rate per killzone', labels: G.map((g) => g.label), series: [{ name: 'Trades', values: G.map((g) => g.n), color: 'accent' }, { name: 'Win rate %', values: G.map((g) => g.wr), color: 'bull' }], unit: '' });
      tables.push({ title: 'By killzone', columns: ['Killzone', 'Trades', 'Win rate', 'Avg R', 'Total R'], rows: G.map((g) => [g.label, String(g.n), g.wr + '%', sgn(g.avg), sgn(g.total)]) });
    } else if (focus === 'month') {
      const K = [...new Set(rows.map((r) => r.month))].sort(); const G = group((r) => r.month, K, (k) => k);
      const pos = G.filter((g) => g.total > 0).length;
      headline = `${name}: ${pos} of ${G.length} months positive. Total ${sgn(S.total)}R over ${S.n} trades, max drawdown ${S.dd}R.`;
      charts.push({ title: 'Result per month (R)', labels: G.map((g) => g.label.slice(2)), series: [{ name: 'Total R', values: G.map((g) => Math.max(0, g.total)), color: 'bull' }, { name: 'Loss R', values: G.map((g) => Math.max(0, -g.total)), color: 'bear' }], unit: 'R' });
      tables.push({ title: 'By month', columns: ['Month', 'Trades', 'Win rate', 'Total R'], rows: G.map((g) => [g.label, String(g.n), g.wr + '%', sgn(g.total)]) });
    } else { // outcome
      const tp = rows.filter((r) => r.outcome === 'tp').length, sl = rows.filter((r) => r.outcome === 'sl').length, other = S.n - tp - sl;
      const L = rows.filter((r) => r.dir === 'long'), Sh = rows.filter((r) => r.dir === 'short'); const a = rStats(L), b = rStats(Sh);
      headline = `${name}: ${S.n} trades, ${tp} hit the target, ${sl} hit the stop, ${other} closed otherwise. Longs: win rate ${a.wr}% (${a.n}); shorts: ${b.wr}% (${b.n}).`;
      charts.push({ title: 'How trades end', labels: ['Target', 'Stop', 'Other exit'], series: [{ name: 'Trades', values: [tp, sl, other], color: 'accent' }], unit: '' });
      tables.push({ title: 'Long vs short', columns: ['Side', 'Trades', 'Win rate', 'Avg R', 'Total R'], rows: [['Long', String(a.n), a.wr + '%', sgn(a.avg), sgn(a.total)], ['Short', String(b.n), b.wr + '%', sgn(b.avg), sgn(b.total)]] });
    }
    tables.push({ title: 'Last trades', columns: ['Date', 'Time', 'Side', 'Result'], rows: rows.slice(-12).reverse().map((r) => [r.date, r.time, r.dir, sgn(r.R) + 'R']) });
    return { title: name, headline, kpis, charts, tables, notes, n: S.n, nLabel: 'trades' };
  }
  // side-by-side comparison of two versions of a strategy
  function compareTrades(a, b, names) {
    const A = rStats(tradeRows(a)), B = rStats(tradeRows(b));
    const row = (l, x, y, u = '') => [l, x + u, y + u];
    const better = B.total > A.total ? `${names[1]} does better` : B.total < A.total ? `${names[0]} does better` : 'Same total';
    return { title: 'Comparison', headline: `${better}: ${sgn(A.total)}R over ${A.n} trades (win rate ${A.wr}%) vs ${sgn(B.total)}R over ${B.n} trades (win rate ${B.wr}%).`,
      kpis: [{ label: 'Trades', value: `${A.n} → ${B.n}` }, { label: 'Win rate', value: `${A.wr}% → ${B.wr}%` }, { label: 'Total', value: `${sgn(A.total)}R → ${sgn(B.total)}R` }, { label: 'Max drawdown', value: `${A.dd}R → ${B.dd}R` }],
      charts: [{ title: 'Total R', labels: names, series: [{ name: 'Total R', values: [Math.max(0, A.total), Math.max(0, B.total)], color: 'bull' }, { name: 'Loss R', values: [Math.max(0, -A.total), Math.max(0, -B.total)], color: 'bear' }], unit: 'R' }],
      tables: [{ title: 'Side by side', columns: ['', names[0], names[1]], rows: [row('Trades', A.n, B.n), row('Win rate', A.wr, B.wr, '%'), row('Average R', sgn(A.avg), sgn(B.avg)), row('Total R', sgn(A.total), sgn(B.total)), row('Max drawdown R', A.dd, B.dd), row('Median duration', A.dur, B.dur, ' min')] }],
      notes: ['Both versions run on the same market and period, minute by minute, without lookahead. No spread or commission.'], n: A.n + B.n, nLabel: 'trades' };
  }

  // ---------- diagnosis of a subset of a strategy's trades (why does it lose? should it be excluded?)
  function diagnose(trades, f = {}, p = {}) {
    const rows = tradeRows(trades); const label = p.label || 'Selected trades';
    const hm = (x) => (typeof x === 'string' && /^\d{1,2}:\d{2}$/.test(x) ? +x.split(':')[0] * 60 + +x.split(':')[1] : null);
    const h0 = f.hours ? hm(f.hours[0]) : null, h1 = f.hours ? hm(f.hours[1]) : null;
    const match = (r) => (!f.weekdays || !f.weekdays.length || f.weekdays.includes(r.dow)) && (!f.sessions || !f.sessions.length || f.sessions.includes(r.session)) && (!f.months || !f.months.length || f.months.includes(r.month))
      && (!f.side || r.dir === f.side) && (h0 == null || h1 == null || (h0 < h1 ? r.minute >= h0 && r.minute < h1 : r.minute >= h0 || r.minute < h1)) && (f.news == null || (f.news ? r.news.length > 0 : r.news.length === 0));
    const A = rows.filter(match), B = rows.filter((r) => !match(r)); const sa = rStats(A), sb = rStats(B), all = rStats(rows);
    const notes = ['Computed on the strategy’s own trades (1-minute simulation, no lookahead). R = result / initial risk. No spread or commission.'];
    if (!A.length) return { title: label, headline: `No trade matches "${label}" in this period.`, kpis: [], charts: [], tables: [], notes, n: 0, nLabel: 'trades', facts: { label, subset: sa, rest: sb } };
    // concentration: how much of the subset result comes from its worst days
    const dm = new Map(); A.forEach((r) => { const d = dm.get(r.date) || { date: r.date, n: 0, R: 0, news: r.news }; d.n++; d.R += r.R; dm.set(r.date, d); });
    const days = [...dm.values()].map((d) => ({ ...d, R: Math.round(d.R * 100) / 100 })).sort((a, b) => a.R - b.R);
    const worst = days.slice(0, 5), w3 = new Set(days.slice(0, 3).map((d) => d.date));
    const w3R = days.slice(0, 3).reduce((x, d) => x + d.R, 0); const exW3 = rStats(A.filter((r) => !w3.has(r.date)));
    const lossShare = sa.total < 0 ? Math.round((w3R / sa.total) * 100) : null;
    // months and halves
    const mm = new Map(); A.forEach((r) => { const m = mm.get(r.month) || { month: r.month, n: 0, R: 0 }; m.n++; m.R += r.R; mm.set(r.month, m); });
    const months = [...mm.values()].sort((a, b) => (a.month < b.month ? -1 : 1)).map((m) => ({ ...m, R: Math.round(m.R * 100) / 100 }));
    const negMonths = months.filter((m) => m.R < 0).length;
    const mid = (rows[0].entryT + rows[rows.length - 1].entryT) / 2;
    const half = (side) => rStats(A.filter((r) => (side ? r.entryT >= mid : r.entryT < mid))), halfRest = (side) => rStats(B.filter((r) => (side ? r.entryT >= mid : r.entryT < mid)));
    const halves = { first: half(false), second: half(true), restFirst: halfRest(false), restSecond: halfRest(true) };
    // luck: how often a random group of the same size, drawn from all trades, does at least as badly (or as well)
    let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    const worse = sa.avg < all.avg; let hit = 0; const N = 4000, allR = rows.map((r) => r.R);
    for (let i = 0; i < N; i++) { let sum = 0; for (let k = 0; k < A.length; k++) sum += allR[Math.floor(rnd() * allR.length)]; const m = sum / A.length; if (worse ? m <= sa.avg : m >= sa.avg) hit++; }
    const luck = Math.round((hit / N) * 1000) / 10;
    // news split
    const An = A.filter((r) => r.news.length), A0 = A.filter((r) => !r.news.length), Bn = B.filter((r) => r.news.length);
    const news = { subsetNews: rStats(An), subsetNoNews: rStats(A0), restNews: rStats(Bn) };
    const medT = (L) => (L.length ? hhmm(Math.round(median(L.map((r) => r.minute)))) : '-');
    const facts = { label, filter: f, subset: sa, rest: sb, all, withoutSubset: sb, worstDays: worst, lossShareWorst3Days: lossShare, subsetWithoutWorst3Days: exW3,
      subsetByMonth: months, negativeMonths: `${negMonths} of ${months.length}`, halves, luckProbabilityPct: luck, news, medianEntryTime: { subset: medT(A), rest: medT(B) },
      sideShareLong: { subset: pct(A.filter((r) => r.dir === 'long').length, A.length), rest: pct(B.filter((r) => r.dir === 'long').length, B.length) } };
    const headline = `${label}: ${sa.n} trades, average ${sgn(sa.avg)}R (win rate ${sa.wr}%) vs ${sgn(sb.avg)}R (${sb.wr}%) on the other ${sb.n}. Without them the strategy makes ${sgn(sb.total)}R instead of ${sgn(all.total)}R, max drawdown ${sb.dd}R instead of ${all.dd}R. A random group of ${sa.n} trades does ${worse ? 'as badly' : 'as well'} ${luck}% of the time.`;
    const kpis = [{ label: `${label} avg`, value: sgn(sa.avg) + 'R', sub: `${sa.n} trades · ${sa.wr}% win` }, { label: 'Other trades avg', value: sgn(sb.avg) + 'R', sub: `${sb.n} trades · ${sb.wr}% win` },
      { label: 'Total without them', value: sgn(sb.total) + 'R', sub: `instead of ${sgn(all.total)}R` }, { label: 'Max drawdown without', value: sb.dd + 'R', sub: `instead of ${all.dd}R` },
      { label: 'Could be luck', value: luck + '%', sub: 'random groups as extreme' }, { label: 'Worst 3 days', value: lossShare != null ? lossShare + '%' : sgn(Math.round(w3R * 100) / 100) + 'R', sub: lossShare != null ? 'of the loss' : 'result' }];
    const charts = [{ title: `${label}: result per month (R)`, labels: months.map((m) => m.month.slice(2)), series: [{ name: 'Gain', values: months.map((m) => Math.max(0, m.R)), color: 'bull' }, { name: 'Loss', values: months.map((m) => Math.max(0, -m.R)), color: 'bear' }], unit: 'R' }];
    const tables = [
      { title: `Worst ${label.toLowerCase()} days`, columns: ['Date', 'Trades', 'Result', 'News'], rows: worst.map((d) => [d.date, String(d.n), sgn(d.R) + 'R', d.news.join(', ') || '-']) },
      { title: 'Stability: first vs second half of the period', columns: ['', 'First half', 'Second half'], rows: [[label + ' avg R', sgn(halves.first.avg) + ` (${halves.first.n})`, sgn(halves.second.avg) + ` (${halves.second.n})`], ['Other trades avg R', sgn(halves.restFirst.avg) + ` (${halves.restFirst.n})`, sgn(halves.restSecond.avg) + ` (${halves.restSecond.n})`]] },
      { title: 'News days (NFP, CPI, FOMC)', columns: ['', 'Trades', 'Avg R', 'Total R'], rows: [[label + ' on news days', String(news.subsetNews.n), sgn(news.subsetNews.avg), sgn(news.subsetNews.total)], [label + ' without news', String(news.subsetNoNews.n), sgn(news.subsetNoNews.avg), sgn(news.subsetNoNews.total)], ['Other days with news', String(news.restNews.n), sgn(news.restNews.avg), sgn(news.restNews.total)]] },
      { title: 'Without the 3 worst days', columns: ['', 'Trades', 'Avg R', 'Total R'], rows: [[label, String(exW3.n), sgn(exW3.avg), sgn(exW3.total)]] }];
    notes.push('"Could be luck": share of 4,000 random groups of the same size, drawn from all the strategy’s trades, whose average is as extreme. Below 5% the difference is unlikely to be chance alone; above 20% it may well be noise.');
    return { title: label, headline, kpis, charts, tables, notes, n: sa.n + sb.n, nLabel: 'trades', facts };
  }

  const QUERIES = { gaps, custom, hod_lod: hodLod, session_sweeps: sessionSweeps, ranges, weekdays, pdh_pdl: pdhPdl };
  function run(D, q, range) { const f = QUERIES[q.type]; if (!f) throw new Error('Unknown question type'); const r = f(D, range, q.params || {}); r.type = q.type; return r; }

  // keyword fallback when no AI is available
  function guess(text) {
    const s = String(text).toLowerCase(); const q = { type: 'hod_lod', params: {} };
    if (/kill ?zone|london.*asia|asia.*london|ny.*london|session.*(take|sweep|break|casse)|casse/.test(s)) q.type = 'session_sweeps';
    else if (/range|amplitude|volatil/.test(s)) q.type = 'ranges';
    else if (/weekly|semaine|week|monday|tuesday|lundi|mardi|which day|quel jour/.test(s)) q.type = 'weekdays';
    else if (/pdh|pdl|previous day|veille/.test(s)) q.type = 'pdh_pdl';
    if (/gap|nwog|ndog/.test(s)) { q.type = 'gaps'; q.params.kind = /ndog|daily gap|day gap/.test(s) ? 'day' : 'week'; }
    if (/gold|xau|or\b/.test(s)) q.market = 'XAUUSD'; else if (/nasdaq|nq|nas|us100/.test(s)) q.market = 'NAS100';
    const days = { monday: 1, lundi: 1, tuesday: 2, mardi: 2, wednesday: 3, mercredi: 3, thursday: 4, jeudi: 4, friday: 5, vendredi: 5 };
    const wd = Object.entries(days).filter(([k]) => s.includes(k)).map(([, v]) => v); if (wd.length) q.params.weekdays = [...new Set(wd)];
    const y = s.match(/20\d\d/g); if (y) { q.from = `${y[0]}-01-01`; q.to = `${y[y.length - 1]}-12-31`; }
    return q;
  }

  global.Ask = { run, guess, QUERIES, SESS, strategyStats, compareTrades, tradeRows, diagnose };
})(window);
