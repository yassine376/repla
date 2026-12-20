/* Strategy Replay — demo app */
(function () {
  'use strict';
  const E = window.Engine;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('sr:' + k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem('sr:' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
  };

  // ---------------------------------------------------------------- constants
  const SESSIONS = {
    asia: { start: '20:00', end: '00:00', label: 'Asia 20:00–00:00' },
    london: { start: '02:00', end: '05:00', label: 'London 02:00–05:00' },
    nyam: { start: '08:30', end: '11:00', label: 'NY AM 08:30–11:00' },
    nyopen: { start: '09:30', end: '12:00', label: 'NY open 09:30–12:00' },
    nypm: { start: '13:30', end: '16:00', label: 'NY PM 13:30–16:00' }
  };
  const TF_OPTS = E.TF_ORDER.map((k) => [k, E.TF[k].label]);
  const TRIGGERS = {
    inversion: { label: 'Inversion (close through the zone)', zone: true, text: (S) => `A ${tfL(S.trigger.tf)} candle closes through the far edge of the zone: it becomes an inversion FVG. Trade in the direction of the break.` },
    fvg_retrace: { label: 'Retrace into the FVG', zone: true, text: (S) => ({ edge: 'Price comes back to the near edge of the FVG: limit entry at the edge.', ce: 'Price comes back to the 50% of the FVG: limit entry at the CE.', immediate: 'The FVG completes (its third candle closes).' })[S.trigger.entryAt || 'edge'] },
    ce_touch: { label: 'Touch of the 50% (CE)', zone: true, text: (S) => `Price trades through the 50% (consequent encroachment) of the zone. Entry at the CE, ${S.trigger.direction === 'with' ? 'in the direction of the zone' : 'against the zone (inverse)'}.` },
    c1c2c3: { label: 'C1-C2-C3', zone: true, text: (S) => {
      const t = S.trigger, bull = S.zone.direction === 'bull', bear = S.zone.direction === 'bear';
      const ext = (side) => (bull ? (side === 'with' ? 'high' : 'low') : bear ? (side === 'with' ? 'low' : 'high') : (side === 'with' ? 'high (bullish) / low (bearish)' : 'low (bullish) / high (bearish)'));
      if (t.c3 === 'target') return `C1: the ${tfL(S.zone.tf)} candle that creates the FVG. C2: the next candle tests back (it completes the gap). As soon as C3 opens${t.entryDelay ? ` (+${t.entryDelay} min)` : ''}, enter toward the C2 ${bull ? 'low (short)' : bear ? 'high (long)' : 'extreme on the zone side'}: C3 is expected to take it. If not, the trade is closed at the C3 close.`;
      const c3 = t.c3 === 'sweep' ? `C3 takes the C2 ${ext('against')}` : t.c3 === 'none' ? 'No condition on C3' : `C3 breaks the C2 ${ext('with')}`;
      const entry = t.entryDelay > 0 ? `market entry ${t.entryDelay} min after C3 opens${t.c3 !== 'none' ? ' (only if C3 has done it by then)' : ''}` : t.c3 === 'sweep' ? 'entry at the C2 level when it is taken' : 'entry on the break';
      if (t.sequence === 'after_fvg') return `C1: the ${tfL(S.zone.tf)} candle that creates the FVG. C2: the next candle tests back (it completes the gap). ${c3}: ${entry}.`;
      return `C2: a ${tfL(t.tf)} candle retests the zone without closing beyond it. ${c3}: ${entry}.`; } },
    cisd: { label: 'CISD inside the zone', zone: true, text: (S) => `After price enters the zone, a ${tfL(S.trigger.tf)} close beyond the open of the last opposite series (change in state of delivery).` },
    bos: { label: 'Break of structure (MSS/BOS)', zone: true, text: (S) => `After price enters the zone, a ${tfL(S.trigger.tf)} close beyond the last swing (market structure shift).` },
    crt: { label: 'CRT · Candle Range Theory', zone: false, text: (S) => `C1 sets the range. C2 sweeps one side of C1 and closes back inside. Entry at the open of C3, toward the other side (${tfL(S.trigger.tf)}).` },
    sweep: { label: 'Liquidity sweep and reclaim', zone: false, text: (S) => `A ${tfL(S.trigger.tf)} candle wicks beyond ${({ pdh_pdl: 'the previous day high/low', asia: 'the Asia high/low', london: 'the London high/low', all: 'PDH/PDL, Asia or London highs/lows' })[S.trigger.level]} and closes back inside. Entry at the next open, in reversal.` }
  };
  const UNSUPPORTED = ['Order block', 'SMT divergence', 'Fibonacci / OTE', 'Elliott waves', 'Volume profile', 'Volume confirmation'];

  const BASE = {
    name: 'My strategy', market: 'NAS100',
    session: [], bias: { mode: 'off' },
    zone: { type: 'fvg', tf: '15m', direction: 'any', minDisplacement: 0, formedFrom: '', formedTo: '', pick: 'all', expiry: 'bars', expiryBars: 20,
      afterSweep: { enabled: false, level: 'prev_1h', tf: '1m', withinBars: 20, rsiDivergence: false, confirm: 'take' } },
    trigger: { type: 'inversion', tf: '15m', direction: 'against', level: 'pdh_pdl', entryAt: 'edge' },
    stop: { type: 'zone', value: 0 }, target: { type: 'rr', value: 2 },
    management: { breakEven: 'none', beValue: 1, maxHoldMinutes: 480, maxTradesPerDay: 1 },
    filters: { news: 'off', weekdays: [1, 2, 3, 4, 5] }
  };
  const sess = (...k) => k.map((x) => ({ key: x, ...SESSIONS[x] }));
  const TEMPLATES = [
    { id: 'sweepfvg', title: 'Liquidity sweep + 1m FVG', tag: 'NAS100 · 1m · NY open', desc: 'At the 9:30 open, wait for a sweep of the previous 1H high/low, then the first 1m FVG in the reversal direction. Limit entry at the FVG, stop beyond the sweep, 3R.',
      text: "At the New York 9:30 open I wait for price to sweep the high or the low of the previous 1H candle (wick through, close back inside). Then I wait for a 1 minute FVG in the opposite direction and enter when price comes back into it. Stop beyond the sweep wick, target 3R.",
      S: { ...clone(BASE), name: 'Sweep + 1m FVG', market: 'NAS100', session: sess('nyopen'),
        zone: { type: 'fvg', tf: '1m', direction: 'any', minDisplacement: 0, formedFrom: '', formedTo: '', pick: 'all', expiry: 'bars', expiryBars: 30,
          afterSweep: { enabled: true, level: 'prev_1h', tf: '1m', withinBars: 20, rsiDivergence: false, confirm: 'close' } },
        trigger: { type: 'fvg_retrace', tf: '1m', direction: 'with', level: 'pdh_pdl', entryAt: 'edge' }, stop: { type: 'sweep', value: 0 }, target: { type: 'rr', value: 3 },
        management: { breakEven: 'none', beValue: 1, maxHoldMinutes: 240, maxTradesPerDay: 1 } } },
    { id: 'ifvg', title: 'IFVG at the New York open', tag: 'NAS100 · 15m', desc: 'Last BISI/SIBI before 9:30, inversion between 9:30 and 12:00, SL 40 pts, TP 100 pts, BE at +40.',
      text: "On the 15 minute chart I mark the last BISI or SIBI formed before the 9:30 New York open. When price comes back and closes through it with force, it becomes an inversion FVG. I enter at the open of the next candle. Stop loss fixed at 40 points, take profit 100 points, break-even at +40 points. No trading on major news.",
      S: { ...clone(BASE), name: 'IFVG · NY open', market: 'NAS100', session: sess('nyopen'),
        zone: { type: 'fvg', tf: '15m', direction: 'any', minDisplacement: 0, formedFrom: '00:00', formedTo: '09:30', pick: 'last', expiry: 'session', expiryBars: 20 },
        trigger: { type: 'inversion', tf: '15m', direction: 'against', level: 'pdh_pdl' },
        stop: { type: 'fixed_points', value: 40 }, target: { type: 'fixed_points', value: 100 },
        management: { breakEven: 'points', beValue: 40, maxHoldMinutes: 480, maxTradesPerDay: 1 }, filters: { news: 'skip_day', weekdays: [1, 2, 3, 4, 5] } } },
    { id: 'c123', title: 'Daily FVG + 1H C1-C2-C3', tag: 'XAUUSD · D / 1H', desc: 'Daily FVG with displacement, in the daily bias. 1H C2 enters, C3 breaks C2. Stop beyond the zone, 2R.',
      text: "I use a daily fair value gap with a strong displacement candle, only in the direction of the daily bias. When price comes back into the daily FVG, I wait for a 1H candle (C2) to enter the zone and close inside, then the next 1H candle (C3) breaks the C2 extreme: I enter on the break. Stop beyond the zone, target 2R. London and New York AM only.",
      S: { ...clone(BASE), name: 'Daily FVG + 1H C1-C2-C3', market: 'XAUUSD', session: sess('london', 'nyam'), bias: { mode: 'trade_with_bias' },
        zone: { type: 'fvg', tf: 'D', direction: 'any', minDisplacement: 1.5, formedFrom: '', formedTo: '', pick: 'all', expiry: 'bars', expiryBars: 20 },
        trigger: { type: 'c1c2c3', tf: '1h', direction: 'with', level: 'pdh_pdl' }, stop: { type: 'zone', value: 0 }, target: { type: 'rr', value: 2 },
        management: { breakEven: 'none', beValue: 1, maxHoldMinutes: 7200, maxTradesPerDay: 1 } } },
    { id: 'crt', title: 'CRT 3-candle model', tag: 'XAUUSD · 4H', desc: 'C1 range, C2 sweeps one side and closes inside, C3 delivers to the opposite side.',
      text: "Candle Range Theory on the 4H. Candle 1 sets the range. Candle 2 sweeps the high or the low of candle 1 and closes back inside the range. I enter at the open of candle 3 and target the opposite side of candle 1. Stop beyond the candle 2 wick.",
      S: { ...clone(BASE), name: 'CRT 4H', market: 'XAUUSD', session: [], zone: { ...clone(BASE.zone), type: 'none' },
        trigger: { type: 'crt', tf: '4h', direction: 'with', level: 'pdh_pdl' }, stop: { type: 'trigger', value: 0 }, target: { type: 'crt', value: 2 },
        management: { breakEven: 'none', beValue: 1, maxHoldMinutes: 1440, maxTradesPerDay: 3 } } },
    { id: 'sweep', title: 'PDH / PDL sweep reversal', tag: 'NAS100 · 15m', desc: 'Wick through the previous day high or low, close back inside, reverse. 2R target.',
      text: "During London and New York AM, when a 15 minute candle sweeps the previous day high or low and closes back inside, I take the reversal at the next open. Stop beyond the sweep wick, target 2R.",
      S: { ...clone(BASE), name: 'PDH/PDL sweep', market: 'NAS100', session: sess('london', 'nyam'), zone: { ...clone(BASE.zone), type: 'none' },
        trigger: { type: 'sweep', tf: '15m', direction: 'with', level: 'pdh_pdl' }, stop: { type: 'trigger', value: 0 }, target: { type: 'rr', value: 2 } } },
    { id: 'inv4h', title: 'Inverse 4H FVG at the CE', tag: 'XAUUSD · 4H', desc: '4H FVG in the daily bias. When price trades through the 50%, trade against the zone. 2R.',
      text: "I mark 4H fair value gaps with displacement that agree with the daily bias. When price trades back through the 50% of the gap during London or NY AM, I trade against the zone, expecting it to fail. Stop beyond the zone, 2R. On news days I wait 30 minutes after the release.",
      S: { ...clone(BASE), name: 'Inverse 4H FVG', market: 'XAUUSD', session: sess('london', 'nyam'), bias: { mode: 'zone_with_bias' },
        zone: { type: 'fvg', tf: '4h', direction: 'any', minDisplacement: 1.5, formedFrom: '', formedTo: '', pick: 'all', expiry: 'bars', expiryBars: 30 },
        trigger: { type: 'ce_touch', tf: '4h', direction: 'against', level: 'pdh_pdl' }, stop: { type: 'zone', value: 0 }, target: { type: 'rr', value: 2 },
        management: { breakEven: 'none', beValue: 1, maxHoldMinutes: 1440, maxTradesPerDay: 1 }, filters: { news: 'after_release', weekdays: [1, 2, 3, 4, 5] } } }
  ];

  const CHECKLIST = [
    ['Context & zone', ['Liquidity sweep', 'Sweep of previous 15m/1H high-low', 'RSI divergence', 'FVG (BISI / SIBI)', 'Inversion FVG', 'CE (50% of FVG)', 'Displacement', 'PDH / PDL', 'Asia high/low', 'London high/low', 'Daily bias', 'Order block', 'SMT divergence', 'Fibonacci / OTE', 'Volume confirmation']],
    ['Trigger', ['Retrace into FVG', 'Close through zone', 'CISD', 'MSS / BOS', 'C1-C2-C3', 'CRT']],
    ['Timeframes', ['1m', '5m', '15m', '30m', '1H', '4H', 'Daily']],
    ['Session', ['Asia', 'London', 'NY AM', 'NY open 9:30', 'NY PM']],
    ['Management', ['Fixed stop (points)', 'Stop beyond zone', 'Stop beyond sweep', 'Fixed R target', 'Break-even', 'Skip news days']]
  ];

  // ---------------------------------------------------------------- state
  const st = {
    step: 'home', maxStep: 0,
    photos: [], checks: new Set(),
    S: null, ai: null, certainty: {}, questions: [], unsupported: [], summary: '',
    settings: store.get('settings') || { market: 'NAS100', from: '2024-01-02', to: '2024-12-31', balance: 10000, instrument: 'cfd', contract: 'micro', commission: null, slipTicks: 1, cfdValue: 1, spread: null, sizeMode: 'risk', size: 0.01, riskPct: 1, forceOne: false, maxSize: null },
    data: {}, result: null, acct: null, sample: null, downloads: null,
    replay: { i: 0, iMin: 0, iMax: 0, timer: null, views: [], dual: false, tf2: '1h', tf: '15m' }
  };
  const STEPS = [['describe', 'Describe'], ['validate', 'Validate'], ['sketch', 'Your setup'], ['setup', 'Backtest'], ['replay', 'Replay'], ['results', 'Results']];

  // ---------------------------------------------------------------- helpers
  const tfL = (k) => E.TF[k] ? E.TF[k].label : k;
  const digits = () => 2;
  const fmtP = (p) => (p === null || p === undefined || Number.isNaN(p)) ? '—' : Number(p).toLocaleString('en-US', { minimumFractionDigits: digits(), maximumFractionDigits: digits() });
  const fmtUSD = (v, sign) => (sign && v > 0 ? '+' : v < 0 ? '−' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtR = (r) => (r > 0 ? '+' : r < 0 ? '−' : '') + Math.abs(r).toFixed(2) + 'R';
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtT(t, withDay = true) {
    const d = new Date(t * 60000);
    const s = `${String(d.getUTCDate()).padStart(2, '0')} ${MON[d.getUTCMonth()]} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    return withDay ? `${DOW[d.getUTCDay()]} ${s}` : s;
  }
  const isoDay = (t) => new Date(t * 60000).toISOString().slice(0, 10);
  const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
  const setPath = (o, p, v) => { const ks = p.split('.'); let a = o; ks.slice(0, -1).forEach((k) => { if (a[k] == null) a[k] = {}; a = a[k]; }); a[ks[ks.length - 1]] = v; };
  const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  // ---------------------------------------------------------------- stepper
  function renderSteps() {
    const idx = STEPS.findIndex((s) => s[0] === st.step);
    $('#steps').innerHTML = STEPS.map(([id, label], k) => `<button type="button" data-step="${id}" ${k > st.maxStep ? 'disabled' : ''} class="${k < idx ? 'done' : ''}" ${id === st.step ? 'aria-current="step"' : ''}><span class="n">${k + 1}</span><span class="lbl">${label}</span></button>`).join('');
  }
  // ================================================================ NAVIGATION: home, Strategy Lab, Ask the data
  function setArea(area) {
    document.body.classList.toggle('in-lab', area === 'lab');
    $('#nav-lab').setAttribute('aria-current', area === 'lab' ? 'page' : 'false');
    $('#nav-ask').setAttribute('aria-current', area === 'ask' ? 'page' : 'false');
  }
  function showHome() {
    if (st.step === 'replay') stopPlay();
    st.step = 'home'; setArea('home');
    $$('main.screen').forEach((m) => m.classList.toggle('active', m.id === 'screen-home'));
    window.scrollTo(0, 0);
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-nav]'); if (!b) return;
    const to = b.dataset.nav;
    if (to === 'home') showHome(); else if (to === 'ask') openAsk(); else go(st.lastLab && STEPS.findIndex((s) => s[0] === st.lastLab) <= st.maxStep ? st.lastLab : 'describe');
  });
  // home visuals (static illustration, drawn once)
  (function homeArt() {
    const g = document.getElementById('hv-candles'); if (!g) return;
    // Bearish daily FVG (C0 low -> C2 high), C2 tests back, buy at the C3 open toward the C2 high.
    // [open, high, low, close] in chart y units (lower y = higher price)
    const pre = [[214, 206, 236, 224], [224, 196, 230, 202], [202, 188, 216, 194], [194, 150, 200, 158], [158, 132, 170, 140]];
    const C0 = [140, 84, 146, 92], C1 = [104, 96, 214, 204], C2 = [182, 150, 198, 194], C3 = [192, 146, 204, 150];
    const post = [[150, 120, 160, 126], [126, 116, 150, 144]];
    const all = [...pre, C0, C1, C2, C3, ...post];
    const x0 = 22, w = 14, gap = 31, X = (i) => x0 + i * gap, mid = (i) => X(i) + w / 2;
    const iC0 = pre.length, iC1 = iC0 + 1, iC2 = iC0 + 2, iC3 = iC0 + 3, right = 392;
    let s = '';
    s = `<rect x="${X(iC0) - 3}" y="146" width="${right - X(iC0) + 3}" height="26" class="hv-zone"/><rect x="14" y="16" width="14" height="9" class="hv-zone"/><text x="34" y="24" class="hv-tag">FVG · Daily</text><rect x="112" y="16" width="14" height="9" class="hv-target"/><text x="132" y="24" class="hv-lbl">Target</text><rect x="186" y="16" width="14" height="9" class="hv-risk"/><text x="206" y="24" class="hv-lbl">Risk</text>`;
    s += `<rect x="${X(iC3) - 3}" y="150" width="${right - X(iC3) + 3}" height="${192 - 150}" class="hv-target"/><rect x="${X(iC3) - 3}" y="192" width="${right - X(iC3) + 3}" height="${222 - 192}" class="hv-risk"/>`;
    s += `<line x1="${X(iC3) - 3}" x2="${right}" y1="150" y2="150" class="hv-tp"/><line x1="${X(iC3) - 3}" x2="${right}" y1="222" y2="222" class="hv-sl"/><line x1="${X(iC3) - 3}" x2="${right}" y1="192" y2="192" stroke="var(--muted)" stroke-dasharray="3 3"/>`;
    all.forEach(([o, hi, lo, c], i) => { const up = c < o; const col = up ? 'var(--bull)' : 'var(--bear)';
      s += `<line x1="${mid(i)}" x2="${mid(i)}" y1="${hi}" y2="${lo}" stroke="${col}" stroke-width="1.5"/><rect x="${X(i)}" y="${Math.min(o, c)}" width="${w}" height="${Math.max(2, Math.abs(c - o))}" rx="2" fill="${col}"/>`; });
    const lbl = (i, txt, y) => `<text x="${mid(i)}" y="${y}" text-anchor="middle" class="hv-c">${txt}</text>`;
    s += lbl(iC1, 'C1', 88) + lbl(iC2, 'C2', 214) + lbl(iC3, 'C3', 218 + 0) ;
    s += `<text x="${right + 8}" y="153" class="hv-lbl bull">TP · C2 high</text><text x="${right + 8}" y="195" class="hv-lbl">Entry · C3 open</text><text x="${right + 8}" y="225" class="hv-lbl bear">SL</text>`;
    g.innerHTML = s;
    const bars = document.querySelector('.ad-bars');
    if (bars) bars.innerHTML = [30, 18, 22, 14, 10, 12, 16, 12, 9, 11, 14, 10, 12, 18, 24, 46, 62, 40, 34, 28, 22, 18, 26, 44].map((v) => `<i style="height:${v}%"></i>`).join('');
  })();
  new MutationObserver(() => { const t = $('#ai-status').textContent; $('#ai-dot').classList.toggle('on', t === 'AI ready'); }).observe($('#ai-status'), { childList: true, characterData: true, subtree: true });

  // ================================================================ ASK THE DATA (chat)
  // ================================================================ LIBRARY: the trader's saved strategies (kept in this browser)
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  function lsSave(key, list, min = 1) {
    // localStorage can be full: drop the oldest entries until it fits
    let L = list.slice();
    while (true) {
      try { localStorage.setItem('sr:' + key, JSON.stringify(L)); return true; }
      catch (e) { if (L.length <= min) return false; L = L.slice(0, Math.max(min, Math.floor(L.length * 0.8))); }
    }
  }
  const LIB = {
    list() { return store.get('lib') || []; },
    get(id) { return LIB.list().find((s) => s.id === id) || null; },
    save(s) { s.updatedAt = Date.now(); lsSave('lib', [s, ...LIB.list().filter((x) => x.id !== s.id)].slice(0, 60)); renderLibrary(); return s; },
    remove(id) { lsSave('lib', LIB.list().filter((x) => x.id !== id), 0); renderLibrary(); }
  };
  st.libId = null;
  function saveCurrent(extra = {}) {
    if (!st.code && !st.S) return null;
    const prev = st.libId ? LIB.get(st.libId) : null; const ci = st.codeInfo || {};
    let rules = []; try { rules = st.code ? (ci.rules || []) : ruleList().map((r) => r.text); } catch (e) { /* rules optional */ }
    const s = { id: st.libId || uid(), createdAt: prev ? prev.createdAt : Date.now(),
      name: String((st.code ? ci.name : st.S && st.S.name) || 'My strategy').slice(0, 80), market: st.code ? (ci.market || st.S.market) : st.S.market,
      description: $('#desc-text').value.trim(), engine: st.code ? 'code' : 'rules', code: st.code || null,
      info: { summary: st.code ? (ci.summary || '') : (st.summary || ''), rules, assumptions: st.code ? (ci.assumptions || []) : [] },
      S: st.S ? clone(st.S) : null, lastRun: extra.lastRun || (prev && prev.lastRun) || null };
    st.libId = s.id; renderEditing(); return LIB.save(s);
  }
  function runSaved(s, D, range) {
    if (s.engine === 'code') { const r = CodeEngine.run(D, s.code, range); if (r.error) throw new Error(`The strategy code failed: ${r.error.message}`); return r.trades; }
    return E.run(D, normalizeStrategy(clone(s.S)), s.market, range).trades;
  }
  const fmtDate = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const sgnR = (v) => (v > 0 ? '+' : '') + (Math.round(v * 10) / 10) + 'R';
  function renderLibrary() {
    const box = $('#lib-grid'); if (!box) return;
    const L = LIB.list(); $('#lib-count').textContent = L.length ? String(L.length) : '';
    if (!L.length) { box.innerHTML = `<div class="lib-empty"><p><b>No saved strategy yet.</b> Every strategy you draw or backtest in Strategy Lab is saved here, so you can reopen it, backtest it again or discuss it in the chat.</p><button class="btn primary" type="button" data-lib-new>Create my first strategy</button></div>`; return; }
    box.innerHTML = L.map((s) => {
      const lr = s.lastRun;
      return `<article class="lib-card">
        <div class="lib-top"><span class="lib-mkt mono">${s.market === 'XAUUSD' ? 'Gold' : 'Nasdaq 100'}</span><span class="note">${esc(fmtDate(s.updatedAt))}</span></div>
        <h3>${esc(s.name)}</h3>
        <p class="lib-sum">${esc((s.info.summary || s.description || '').replace(/^I understood:\s*/i, '').slice(0, 150))}</p>
        <p class="lib-run mono">${lr ? `${lr.n} trades · ${lr.wr}% win · ${sgnR(lr.total)}<span> · ${lr.from.slice(0, 4)}${lr.to.slice(0, 4) !== lr.from.slice(0, 4) ? '–' + lr.to.slice(0, 4) : ''}</span>` : '<span>Not backtested yet</span>'}</p>
        <div class="lib-actions"><button class="btn" type="button" data-lib-open="${s.id}">Open</button><button class="btn" type="button" data-lib-chat="${s.id}">Discuss</button><button class="lib-del" type="button" data-lib-del="${s.id}" aria-label="Delete ${esc(s.name)}">Delete</button></div>
      </article>`;
    }).join('') + `<button class="lib-add" type="button" data-lib-new><span>+</span>New strategy</button>`;
  }
  function renderEditing() {
    const el = $('#lib-editing'); if (!el) return; const s = st.libId && LIB.get(st.libId);
    el.hidden = !s; if (s) el.innerHTML = `Editing <b>${esc(s.name)}</b>. Changes are saved to My strategies. <button type="button" class="linkbtn" data-lib-new>Start a new strategy instead</button>`;
  }
  function newStrategy() {
    st.libId = null; st.code = null; st.codeInfo = null; st.engineMode = 'rules'; st.photos = []; st.checks = new Set();
    $('#desc-text').value = ''; renderThumbs(); $$('#checklist [data-chip]').forEach((c) => c.setAttribute('aria-pressed', 'false'));
    $('#describe-msg').innerHTML = ''; st.maxStep = 0; renderEditing(); go('describe'); $('#desc-text').focus();
  }
  function openInLab(id) {
    const s = LIB.get(id); if (!s) return;
    st.libId = s.id; $('#desc-text').value = s.description || ''; st.photos = []; renderThumbs(); st.checks = new Set();
    if (s.engine === 'code') applyCode({ name: s.name, market: s.market, code: s.code, summary: s.info.summary, rules: s.info.rules, assumptions: s.info.assumptions, questions: [], unsupported: [], dry: null });
    else { st.code = null; st.codeInfo = null; st.engineMode = 'rules'; st.S = normalizeStrategy(clone(s.S)); st.summary = s.info.summary; st.questions = []; st.unsupported = []; st.blocking = ''; st.reading = null; st.alternative = null; st.certainty = {}; st.settings.market = st.S.market; }
    st.maxStep = 0; unlock('validate'); renderEditing(); go('validate');
  }
  document.addEventListener('click', (e) => {
    const n = e.target.closest('[data-lib-new]'); if (n) { newStrategy(); return; }
    const o = e.target.closest('[data-lib-open]'); if (o) { openInLab(o.dataset.libOpen); return; }
    const c = e.target.closest('[data-lib-chat]'); if (c) { openAsk(); newChat(c.dataset.libChat); return; }
    const d = e.target.closest('[data-lib-del]');
    if (d) { if (d.dataset.armed) { LIB.remove(d.dataset.libDel); if (st.libId === d.dataset.libDel) { st.libId = null; renderEditing(); } } else { d.dataset.armed = '1'; d.textContent = 'Confirm delete'; d.classList.add('armed'); setTimeout(() => { if (d.isConnected) { delete d.dataset.armed; d.textContent = 'Delete'; d.classList.remove('armed'); } }, 3000); } }
  });

  // ================================================================ CHAT: research on the data and on the trader's own strategies
  const ASK_EXAMPLES = ['At what time are the high and the low of the day made?', 'Does London take the Asia high or low?', 'Which day makes the weekly high?', 'Average range of each killzone', 'How often is the previous day high taken?'];
  const STRAT_EXAMPLES = ['At what time does this setup trigger?', 'Which weekday works best?', 'Results by killzone', 'How do the trades end?', 'What if I only take trades before 11:00?'];
  const CHATS = {
    list() { return store.get('chats') || []; },
    save(c) { c.updatedAt = Date.now(); lsSave('chats', [c, ...CHATS.list().filter((x) => x.id !== c.id)].slice(0, 50)); },
    remove(id) { lsSave('chats', CHATS.list().filter((x) => x.id !== id), 0); }
  };
  st.chat = null; st.attach = [];
  const msgs = () => (st.chat ? st.chat.messages : []);
  function newChat(strategyId = null) {
    st.chat = { id: uid(), title: '', createdAt: Date.now(), messages: [], strategyId }; st.attach = [];
    if (strategyId) { const s = LIB.get(strategyId); if (s) $('#ask-market').value = s.market; }
    renderChats(); renderChat(); renderComposer(); setTimeout(() => $('#ask-q').focus(), 30);
  }
  function loadChat(id) {
    const c = CHATS.list().find((x) => x.id === id); if (!c) return;
    st.chat = c; st.attach = []; const last = [...c.messages].reverse().find((m) => m.ctx);
    if (last) { $('#ask-market').value = last.ctx.market; $('#ask-from').value = last.ctx.from; $('#ask-to').value = last.ctx.to; }
    renderChats(); renderChat(); renderComposer();
  }
  function persistChat() {
    if (!st.chat || !st.chat.messages.length) return;
    if (!st.chat.title) { const f = st.chat.messages.find((m) => m.role === 'user'); st.chat.title = (f ? f.text : 'Chat').replace(/\s+/g, ' ').slice(0, 70); }
    CHATS.save({ ...st.chat, messages: st.chat.messages.filter((m) => !m.pending) }); renderChats();
  }
  function renderChats() {
    const L = CHATS.list(); const box = $('#chat-list');
    box.innerHTML = L.length ? L.map((c) => `<div class="chat-item${st.chat && st.chat.id === c.id ? ' on' : ''}"><button type="button" data-chat="${c.id}"><span>${esc(c.title || 'Chat')}</span><small>${esc(fmtDate(c.updatedAt))}${c.strategyId && LIB.get(c.strategyId) ? ' · ' + esc(LIB.get(c.strategyId).name) : ''}</small></button><button type="button" class="chat-del" data-chat-del="${c.id}" aria-label="Delete this chat">×</button></div>`).join('') : '<p class="note" style="padding:4px 10px">Your conversations appear here. They are kept when you start a new chat.</p>';
  }
  $('#chat-list').addEventListener('click', (e) => {
    const d = e.target.closest('[data-chat-del]');
    if (d) { CHATS.remove(d.dataset.chatDel); if (st.chat && st.chat.id === d.dataset.chatDel) newChat(); else renderChats(); return; }
    const b = e.target.closest('[data-chat]'); if (b) loadChat(b.dataset.chat);
  });
  function openAsk() {
    if (st.step === 'replay') stopPlay();
    st.step = 'ask'; setArea('ask');
    $$('main.screen').forEach((m) => m.classList.toggle('active', m.id === 'screen-ask'));
    renderSteps();
    const lim = askLimits(); ['#ask-from', '#ask-to'].forEach((id) => { $(id).min = lim.from; $(id).max = lim.to; });
    if (!$('#ask-from').value) { $('#ask-from').value = lim.dFrom; $('#ask-to').value = lim.to; }
    if (!st.chat) { const L = CHATS.list(); if (L.length) loadChat(L[0].id); else newChat(); }
    else { renderChats(); renderChat(); renderComposer(); }
    setTimeout(() => $('#ask-q').focus(), 50);
  }
  function askLimits() {
    const m = $('#ask-market').value;
    if (typeof MANIFEST !== 'undefined' && MANIFEST && MANIFEST[m]) { const M = MANIFEST[m]; return { from: M.from, to: M.to, dFrom: M.from }; }
    return { from: '2024-01-02', to: '2024-12-31', dFrom: '2024-01-02' };
  }
  const ASK_TYPES = `Fixed query types:
- "hod_lod": time of day when the high and the low of the day form (= reversal times). params: binMinutes 15|30|60 (default 30), which "high"|"low"|"both", killzone "asia"|"london"|"nyam"|"nypm"|"other" (keep only extremes formed in that killzone; "other" = outside the killzones)
- "session_sweeps": which killzone takes the high/low of another (London vs Asia, NY AM vs Asia, NY AM vs London, NY PM vs NY AM, NY session vs London)
- "ranges": average/median range per killzone and per day
- "weekdays": weekday of the weekly high/low, range and % bullish days per weekday
- "pdh_pdl": how often the previous day high/low is taken and when
- "gaps": opening gaps. params: kind "week" (NWOG, Friday close -> Sunday open: is it filled within the week, on which weekday, CE reached) | "day" (NDOG, 17:00 close -> 18:00 open), minSize (price units, keep only bigger gaps)
Common params for every type: weekdays [1..5] (1=Monday), dayType "bull"|"bear".
Killzones (NY time): Asia 20:00-00:00, London 02:00-05:00, NY AM 08:30-11:00, NY PM 13:30-16:00. Trading day 18:00-17:00 NY.

For anything the fixed types cannot answer, use mode "code" and write:
function analyze(days, h) { … return { title, headline, kpis: [{label, value, sub}], chart: {title, labels, series: [{name, values, color: 'bull'|'bear'|'accent'|'muted'}], unit: '%'|''}, table: {title, columns, rows} }; }
days = one record per trading day (already filtered by market, period, weekdays, dayType), each:
 {date 'YYYY-MM-DD', dow 1..5, o, h, l, c, range, bull, hT, lT (minute of the day 0..1439, NY time, of the day's high/low), hSess, lSess ('asia'|'london'|'nyam'|'nypm'|'other'),
  highFirst (high printed before the low), weekStart (first day after a weekend), gap {prevClose, open, top, bot, dir} (opening gap vs the previous close: on weekStart days it is the NWOG), t0, t1 (absolute minutes of the day's first/last 1m candle), s: {asia|london|nyam|nypm|ny: {h, l, hT, lT, range} or null}, prev: {h, l, c} or null, takesPrevHigh, takesPrevLow, news: [{time, event: 'NFP'|'CPI'|'FOMC'}]}
h = helpers: h.hhmm(minute), h.pct(a, b) (percent, 1 decimal), h.mean(arr), h.median(arr), h.bins(minutesArray, binMinutes) -> {labels, counts} (trading-day order from 18:00), h.sessionOf(minute), h.sinceOpen(minute), h.firstReach(price, fromT, toT) -> absolute minute when price first trades at that level or null, h.weekday(t) 'Mon'.., h.timeOf(t) 'HH:MM', h.candles(tf, fromT, toT) -> [{t,o,h,l,c}] closed candles of any timeframe ('1m'..'D')
The headline must state the numbers the code computed (build it with template strings), never numbers you guess. Plain JS, no async, no DOM.`;

  const TRADES_API = `For questions about the attached strategy that the fixed focuses cannot answer, write:
function analyzeTrades(trades, h) { … return { title, headline, kpis: [{label, value, sub}], chart: {title, labels, series: [{name, values, color: 'bull'|'bear'|'accent'|'muted'}], unit}, table: {title, columns, rows} }; }
trades = the strategy's trades in the period, each: {entryT, exitT (absolute minutes), dir 'long'|'short', entry, sl, tp, exit, R (result in R), outcome ('tp'|'sl'|other exit), win (R > 0), time 'HH:MM' and minute 0..1439 (entry, New York time), date 'YYYY-MM-DD', dow 1..5, month 'YYYY-MM', session 'asia'|'london'|'nyam'|'nypm'|'other', minutes (duration), news: ['NFP'|'CPI'|'FOMC'…] events on the entry's trading day ([] if none)}
h = helpers: h.hhmm(minute), h.pct(a, b), h.mean(arr), h.median(arr), h.stats(trades) -> {n, wins, wr, total, avg, dd, dur}, h.bins(minutesArray, binMinutes) -> {labels, counts} (trading-day order from 18:00), h.weekday(dow) 'Mon'..
The headline must state the numbers the code computed (template strings), never guessed numbers. Plain JS, no async, no DOM.`;
  function stratContext(s) {
    if (!s) return '';
    return `ATTACHED STRATEGY (the trader's own, saved): "${s.name}" on ${s.market}, engine: ${s.engine}.
Description: ${(s.description || '').slice(0, 1500) || '(none)'}
Rules: ${(s.info.rules || []).map((r, k) => `${k + 1}. ${r}`).join(' ') || '(none)'}
Assumptions: ${(s.info.assumptions || []).join('; ') || '(none)'}${s.code ? `\nCode:\n${s.code.slice(0, 5000)}` : ''}`;
  }
  function askHistory() {
    return msgs().filter((m) => m.role === 'assistant' && !m.pending).slice(-6).map((m, k) => `#${k + 1} Q: ${m.q || ''}\n   ${m.plan ? 'computed: ' + JSON.stringify({ mode: m.plan.mode, type: m.plan.type, focus: m.plan.focus, change: m.plan.change, filter: m.plan.filter, label: m.plan.label, market: m.ctx && m.ctx.market, from: m.ctx && m.ctx.from, to: m.ctx && m.ctx.to, params: m.ctx && m.ctx.params }) : ''}\n   answer: ${m.result ? m.result.headline : m.build ? 'built strategy "' + m.build.name + '"' : m.text || ''}`).join('\n');
  }
  function guessStrat(q) {
    const t = q.toLowerCase();
    const WDK = [[/monday|lundi|mondays|lundis/, 1, 'Mondays'], [/tuesday|mardi/, 2, 'Tuesdays'], [/wednesday|mercredi/, 3, 'Wednesdays'], [/thursday|jeudi/, 4, 'Thursdays'], [/friday|vendredi/, 5, 'Fridays']];
    const wd = WDK.find(([re]) => re.test(t));
    if (wd && /why|pourquoi|exclu|skip|stop|avoid|éviter|eviter|lose|losing|perd|news|event/.test(t)) return { mode: 'diagnose', filter: { weekdays: [wd[1]] }, label: wd[2], understood: '' };
    const focus = /heure|time|when|quand|o.clock|minute/.test(t) ? 'time' : /jour|weekday|day|lundi|monday|friday|vendredi/.test(t) ? 'weekday' : /session|killzone|london|londres|asia|asie|ny /.test(t) ? 'session' : /mois|month|year|ann/.test(t) ? 'month' : 'outcome';
    return { mode: 'strategy_stats', focus, understood: '' };
  }
  // second pass: an analyst reads the computed facts and answers like an expert (numbers only from the engine)
  async function analystNote(q, strat, plan, r, cov) {
    const facts = r.facts || { headline: r.headline, kpis: r.kpis, tables: r.tables.map((t) => ({ title: t.title, columns: t.columns, rows: t.rows.slice(0, 20) })) };
    const raw = await askJSON(`You are a senior quantitative analyst and experienced ICT/SMC trader. The trader who owns this strategy asked a question; the engine computed the facts below. Answer like a top expert talking to a peer: direct, concrete, decisive when the evidence allows, honest when it does not.
STRATEGY: ${strat ? `"${strat.name}" on ${strat.market}. Rules: ${(strat.info.rules || []).join(' | ').slice(0, 1500)}` : '(none)'}
DATA COVERAGE IN THIS APP: ${cov.market}, ${cov.from} to ${cov.to} only.
QUESTION: <<${q}>>
WHAT WAS COMPUTED: ${plan.mode}${plan.label ? ' on "' + plan.label + '"' : ''}${plan.change ? ' with the change "' + plan.change + '"' : ''}
COMPUTED FACTS (the ONLY numbers you may quote; never invent, extrapolate or recompute figures):
${JSON.stringify(facts).slice(0, 9000)}
HOW TO REASON
- Structural vs event-driven: a pattern spread over many weeks and months, present in both halves of the period, with a low luck probability (< 5%) is likely structural. A result driven by a few days (worst 3 days = most of the loss), absent in one half, or with a luck probability above 20% is likely noise or event-driven.
- Give plausible market reasons for this market and this group as HYPOTHESES (e.g. Thursday: US weekly jobless claims 08:30 ET, ECB rate decisions on Thursdays, PPI/GDP releases, pre-NFP positioning; London/NY session behaviour; gold's reaction to USD, yields and geopolitical risk).
- Warn about overfitting when a filter is based on one year of data, and say what would confirm it.
- If the question asks about news or geopolitical events: use the news split from the facts, and for the worst dates list notable macro or geopolitical events you know with confidence (your general knowledge, not the data).
Reply with ONLY JSON:
{"verdict": "exclude"|"keep"|"reduce risk"|"inconclusive"|"n/a",
 "confidence": "low"|"medium"|"high",
 "answer": "3 to 6 short paragraphs separated by \n\n, in the trader's language (French if the question is in French). Start with the direct answer to the question.",
 "events": [{"date": "YYYY-MM-DD", "event": "short description"}],
 "next": ["2 or 3 follow-up questions the trader can ask in this chat to confirm the conclusion, e.g. 'What if I never trade on Thursdays?', 'Thursdays without the 08:30 news window?'"]}`, { modelTier: 'complex' });
    if (!raw || !raw.answer) return null;
    const V = ['exclude', 'keep', 'reduce risk', 'inconclusive', 'n/a'];
    return { verdict: V.includes(raw.verdict) ? raw.verdict : 'n/a', confidence: ['low', 'medium', 'high'].includes(raw.confidence) ? raw.confidence : 'low', answer: String(raw.answer).slice(0, 4000),
      events: (Array.isArray(raw.events) ? raw.events : []).filter((x) => x && x.date && x.event).slice(0, 6).map((x) => ({ date: String(x.date).slice(0, 10), event: String(x.event).slice(0, 200) })),
      next: (Array.isArray(raw.next) ? raw.next : []).map(String).slice(0, 3) };
  }
  async function askQuestion(qIn) {
    if (st.askBusy) return;
    const q = (qIn || $('#ask-q').value).trim(); const files = st.attach.splice(0);
    if (!q && !files.length) { st.attach = files; return; }
    if (!st.chat) newChat();
    $('#ask-q').value = ''; autoGrow(); st.askBusy = true; renderComposer();
    const strat = st.chat.strategyId ? LIB.get(st.chat.strategyId) : null;
    msgs().push({ role: 'user', text: q || 'Build a strategy from this file.', files: files.map((f) => ({ name: f.name, kind: f.kind })) });
    const pending = { role: 'assistant', pending: true, label: 'Thinking…' }; msgs().push(pending); renderChat();
    const textFiles = files.filter((f) => f.kind === 'text'), imgFiles = files.filter((f) => f.kind === 'image');
    const fileText = textFiles.map((f) => `FILE "${f.name}":\n${f.text.slice(0, 20000)}`).join('\n\n');
    try {
      let plan = null;
      if (st.sample) {
        const opts = { modelTier: 'default' };
        if (imgFiles.length) { try { const lim = await st.sample.limits(); if (lim && lim.images) opts.images = imgFiles.map((f) => f.blob); } catch (e) { /* no images */ } }
        try {
          const raw = await askJSON(`You are a trading research assistant. You map the trader's latest message to ONE action. You never state statistics yourself: the engine or your code computes every number.
ACTIONS
1. mode "query" or "code": a question about market behaviour (no strategy needed).
${ASK_TYPES}
2. mode "strategy_stats" (only when a strategy is attached): statistics on the strategy's own trades. "focus": "time" (at what time it triggers, results per time slot) | "weekday" | "session" (per killzone) | "month" (per month, consistency) | "outcome" (how trades end, long vs short); "binMinutes" 15|30|60 for focus time. For anything else, put analysis code in "code".
${TRADES_API}
2b. mode "diagnose" (only when a strategy is attached): WHY a group of the strategy's trades loses or wins, SHOULD a group be excluded, was it news or events ("why are Thursdays losing", "should I stop trading London", "was it the news?"). "filter": {"weekdays": [1..5] (1=Monday), "sessions": ["asia"|"london"|"nyam"|"nypm"|"other"], "months": ["YYYY-MM"], "side": "long"|"short", "hours": ["HH:MM","HH:MM"] (entry time window, New York), "news": true|false (only news days / only days without news)}; "label": short name of the group in the trader's language ("Thursdays", "London trades"). Follow-ups about the same group keep the same filter. The engine computes a full diagnosis (comparison, concentration on a few days, month by month, first vs second half, luck probability, news split, result without the group) and an analyst writes the conclusion.
3. mode "strategy_change" (only when a strategy is attached): the trader asks what happens if the strategy changes ("what if the stop is…", "only London", "without the bias filter"). "change": the modification, precise, in the trader's words. The engine rewrites the strategy with this change and compares both versions.
4. mode "explain": a question about how the strategy or a concept works, or a discussion that needs no computation. "answer": a clear, short answer in the trader's language based on the strategy's rules and code. No statistics, no performance claims.
5. mode "build_strategy": the trader wants to create a strategy from their message and/or attached files (PDF, notes, screenshots). "description": the complete strategy as a trader would write it (market, timeframe, conditions in order, entry, stop, target, time window), keeping their exact rules and numbers; never add a rule they did not state.
6. mode "unsupported": needs judgment or data we do not have (volume, order flow, other markets). "message": why, one sentence.
Markets: "XAUUSD" (gold) or "NAS100" (Nasdaq). Current market: "${$('#ask-market').value}", period ${$('#ask-from').value} to ${$('#ask-to').value}.
${strat ? stratContext(strat) : 'NO STRATEGY ATTACHED (strategy_stats and strategy_change are not available; if the trader asks about "my strategy", use explain and tell them to pick it with the + button).'}
${fileText ? `\nATTACHED FILES:\n${fileText}\n` : ''}${imgFiles.length ? `\nATTACHED SCREENSHOTS: ${imgFiles.length}\n` : ''}
CONVERSATION SO FAR (follow-ups refine the previous action: keep its market, period and filters unless the trader changes them):
${askHistory() || '(none)'}
Reply with ONLY JSON: {"mode": "...", "type": "<fixed type for query>", "market": "...", "from": null|"YYYY-MM-DD", "to": null|"YYYY-MM-DD", "params": {}, "focus": "...", "binMinutes": 30, "code": "<analyze or analyzeTrades function when needed>", "filter": {}, "label": "...", "change": "...", "answer": "...", "description": "...", "understood": "one short sentence in the trader's language: what you will do", "message": "..."}
LATEST MESSAGE: <<${q || '(no text: use the attached files)'}>>`, opts);
          if (raw && raw.mode) plan = raw;
        } catch (e) { /* fallback below */ }
      }
      if (!plan) {
        if (files.length && !q) { Object.assign(pending, { pending: false, q, text: 'Building a strategy from a file needs the AI, which is not available right now.' }); return; }
        if (strat) plan = guessStrat(q);
        else { const g = Ask.guess(q); plan = { mode: 'query', type: g.type, market: g.market, from: g.from, to: g.to, params: g.params, understood: '' }; }
      }
      if ((plan.mode === 'strategy_stats' || plan.mode === 'strategy_change' || plan.mode === 'diagnose') && !strat) plan = { mode: 'explain', answer: 'Pick the strategy first with the + button (Pick a strategy), then ask again.' };
      if (plan.mode === 'unsupported') { Object.assign(pending, { pending: false, q, text: (plan.message || 'This question needs judgment rather than a mechanical count.') + ' I can compute anything defined by prices and times, on the market or on your strategy\'s trades.' }); return; }
      if (plan.mode === 'explain') { Object.assign(pending, { pending: false, q, text: String(plan.answer || 'I do not have an answer to that.') }); return; }
      if (plan.mode === 'build_strategy') {
        pending.label = 'Writing the strategy and testing it on the data…'; renderChat();
        const desc = String(plan.description || q || fileText).slice(0, 6000);
        let c = await aiCode(desc, imgFiles.map((f) => ({ blob: f.blob })), new Set(), {});
        let dry = await codeDryRun(c);
        if (!dry.ok) { try { const c2 = await aiCode(desc, imgFiles.map((f) => ({ blob: f.blob })), new Set(), { previousCode: c.code, error: dry.error }); const d2 = await codeDryRun(c2); if (d2.ok || d2.n >= dry.n) { c = c2; dry = d2; } } catch (e) { /* keep first */ } }
        Object.assign(pending, { pending: false, q, plan, build: { name: c.name, market: c.market, summary: c.summary, rules: c.rules, assumptions: c.assumptions, questions: c.questions, code: c.code, description: desc, n: dry.n, error: dry.ok ? '' : dry.error } });
        return;
      }
      // computations on data
      const market = strat && (plan.mode.startsWith('strategy') || plan.mode === 'diagnose') ? strat.market : (plan.market === 'XAUUSD' || plan.market === 'NAS100' ? plan.market : $('#ask-market').value);
      $('#ask-market').value = market; const lim = askLimits();
      let from = plan.from || $('#ask-from').value || lim.dFrom, to = plan.to || $('#ask-to').value || lim.to;
      if (from < lim.from) from = lim.from; if (to > lim.to) to = lim.to; if (from > to) [from, to] = [to, from];
      $('#ask-from').value = from; $('#ask-to').value = to;
      const range = { from: E.dateToMin(from), to: E.dateToMin(to) + 1440 };
      pending.label = 'Computing on the data…'; renderChat();
      const D = typeof sketchRange === 'function' ? await loadMarket(market, from, to) : await loadMarket(market);
      const params = Object.assign({}, plan.params || {});
      let r;
      if (plan.mode === 'strategy_stats') {
        const trades = runSaved(strat, D, range); const p = { name: strat.name, focus: plan.focus, binMinutes: +plan.binMinutes || 30, code: plan.code || null };
        try { r = Ask.strategyStats(trades, p); }
        catch (err) {
          if (!p.code || !st.sample) throw err;
          const fix = await askJSON(`This analysis code failed with: ${err.message}\nFix it. Same API:\n${TRADES_API}\nCODE:\n${p.code}\nReply with ONLY JSON: {"code": "function analyzeTrades(trades, h) {…}"}`, { modelTier: 'default' });
          p.code = plan.code = fix.code; r = Ask.strategyStats(trades, p);
        }
        r.type = 'strategy';
      } else if (plan.mode === 'diagnose') {
        const trades = runSaved(strat, D, range); const f = plan.filter && typeof plan.filter === 'object' ? plan.filter : {};
        if (Array.isArray(f.weekdays)) f.weekdays = f.weekdays.map(Number); if (f.side && !['long', 'short'].includes(f.side)) delete f.side;
        r = Ask.diagnose(trades, f, { label: String(plan.label || 'Selected trades').slice(0, 40) }); r.type = 'diagnose';
      } else if (plan.mode === 'strategy_change') {
        if (!st.sample) throw new Error('Testing a change needs the AI, which is not available right now.');
        pending.label = 'Rewriting the strategy with your change…'; renderChat();
        const base = strat.description || (strat.info.rules || []).join('\n');
        const c = await aiCode(base, [], new Set(), { previousCode: strat.code || undefined, feedback: `Apply ONLY this change, keep everything else identical: ${plan.change || q}` });
        pending.label = 'Running both versions…'; renderChat();
        const A = runSaved(strat, D, range); const rB = CodeEngine.run(D, c.code, range);
        if (rB.error) throw new Error(`The modified version failed: ${rB.error.message}`);
        r = Ask.compareTrades(A, rB.trades, ['Current', 'With the change']); r.type = 'compare';
        pending.variant = { name: c.name, code: c.code, info: { summary: c.summary, rules: c.rules, assumptions: c.assumptions }, change: String(plan.change || q) };
      } else {
        if ($('#ask-days').value && !params.dayType) params.dayType = $('#ask-days').value;
        const type = plan.mode === 'code' ? 'custom' : plan.type; if (type === 'custom') params.code = plan.code;
        try { r = Ask.run(D, { type, params }, range); }
        catch (err) {
          if (type !== 'custom' || !st.sample) throw err;
          const fix = await askJSON(`This analysis code failed with: ${err.message}\nFix it. Same API:\n${ASK_TYPES}\nCODE:\n${plan.code}\nReply with ONLY JSON: {"code": "function analyze(days, h) {…}"}`, { modelTier: 'default' });
          params.code = plan.code = fix.code; r = Ask.run(D, { type, params }, range);
        }
      }
      if (st.sample && plan.mode !== 'query' && plan.mode !== 'code' && r.n) {
        pending.label = 'Writing the analysis…'; renderChat();
        try { r.analysis = await analystNote(q, strat, plan, r, { market, from, to }); } catch (e) { /* the numbers stand on their own */ }
      }
      Object.assign(pending, { pending: false, q, plan, result: r, ctx: { market, from, to, params: (plan.mode.startsWith('strategy') || plan.mode === 'diagnose') ? {} : params, understood: String(plan.understood || ''), strategy: strat && (plan.mode.startsWith('strategy') || plan.mode === 'diagnose') ? strat.name : '' } });
    } catch (e) { Object.assign(pending, { pending: false, q, text: `I could not do it: ${e.message || 'error'}` }); }
    finally { st.askBusy = false; delete pending.label; renderChat(); renderComposer(); persistChat(); }
  }
  const askCol = (k) => ({ bull: 'var(--bull)', bear: 'var(--bear)', accent: 'var(--accent)', muted: 'var(--muted)' }[k] || 'var(--accent)');
  function askChart(c) {
    const W = 760, H = 210, P = { l: 38, r: 6, t: 8, b: 24 }; const n = c.labels.length, S = c.series.length;
    const max = Math.max(1e-9, ...c.series.flatMap((s) => s.values)) * 1.12; const gw = (W - P.l - P.r) / Math.max(1, n), bw = Math.min(34, Math.max(1.5, (gw * 0.78) / Math.max(1, S)));
    const y = (v) => P.t + (H - P.t - P.b) * (1 - v / max); const every = Math.ceil(n / 12);
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(c.title)}">`;
    for (let g = 1; g <= 3; g++) { const v = (max / 3) * g; svg += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="var(--line)" stroke-dasharray="2 3"/><text x="${P.l - 6}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="var(--muted)">${v.toFixed(v < 10 ? 1 : 0)}${c.unit}</text>`; }
    svg += `<line x1="${P.l}" x2="${W - P.r}" y1="${H - P.b}" y2="${H - P.b}" stroke="var(--line)"/>`;
    c.labels.forEach((lb, i) => {
      c.series.forEach((s, k) => { const v = s.values[i] || 0; const x = P.l + gw * i + (gw - bw * S) / 2 + bw * k; svg += `<rect x="${x.toFixed(1)}" y="${y(v).toFixed(1)}" width="${Math.max(1, bw - 1).toFixed(1)}" height="${Math.max(0, H - P.b - y(v)).toFixed(1)}" fill="${askCol(s.color)}" opacity=".9" rx="1.5"><title>${esc(lb)} · ${esc(s.name)}: ${v}${c.unit}</title></rect>`; });
      if (i % every === 0) svg += `<text x="${(P.l + gw * i + gw / 2).toFixed(1)}" y="${H - P.b + 15}" text-anchor="middle" font-size="9.5" fill="var(--muted)">${esc(lb)}</text>`;
    });
    return svg + '</svg>';
  }

  const ASK_NEXT = {
    hod_lod: ['At what time are the highs and lows formed outside the killzones?', 'Same on bullish days only', 'Same on Mondays only', 'Is the high usually made before the low?'],
    session_sweeps: ['Same on news days only (NFP, CPI, FOMC)', 'When London takes the Asia high, does NY take the London high?', 'Same by weekday'],
    ranges: ['Average range by weekday', 'Range on news days vs other days'],
    weekdays: ['At what time is the weekly high made on Fridays?', 'Average range by weekday'],
    pdh_pdl: ['At what time is the previous day high taken?', 'When the PDH is taken, how often is the PDL also taken?'],
    custom: ['Show it year by year', 'Same on bearish days'],
    gaps: ['Same with the daily gap (NDOG)', 'When the gap is filled, at what time?', 'Is the CE reached more often than the full fill?'],
  };

  ASK_NEXT.strategy = ['Results by killzone', 'Which weekday works best?', 'Month by month', 'What if the stop is 20% tighter?'];
  ASK_NEXT.diagnose = ['Was it the news days?', 'What if I never trade this group?', 'Same group, first vs second half'];
  ASK_NEXT.compare = ['Keep the change and show results by time of day', 'Try a different change'];
  function resultHtml(msg, k) {
    const r = msg.result, c = msg.ctx;
    const days = c.params.weekdays && c.params.weekdays.length ? ' · ' + c.params.weekdays.map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', ') : '';
    const dt = c.params.dayType ? ` · ${c.params.dayType === 'bull' ? 'bullish' : 'bearish'} days` : '';
    const next = (r.analysis && r.analysis.next.length ? r.analysis.next : ASK_NEXT[r.type] || []).slice(0, 3);
    const isStrat = r.type === 'strategy' || r.type === 'compare' || r.type === 'diagnose';
    return `<div class="ai-meta">${c.strategy ? esc(c.strategy) + ' · ' : ''}${esc(E.MARKETS[c.market].name)} · ${c.from} → ${c.to}${days}${dt} · ${r.n} ${r.nLabel || 'days'}</div>
      ${r.analysis ? analysisHtml(r.analysis) : ''}
      <p class="${r.analysis ? 'ai-facts' : 'ai-answer'}">${esc(r.headline)}</p>
      ${r.kpis.length ? `<div class="ai-kpis">${r.kpis.map((x) => `<div><span>${esc(x.label)}</span><b>${esc(x.value)}</b>${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</div>`).join('')}</div>` : ''}
      ${r.charts.map((ch) => `<div class="ai-chart"><div class="ai-chart-h"><span>${esc(ch.title)}</span><span class="ask-legend">${ch.series.map((s) => `<span><i style="background:${askCol(s.color)}"></i>${esc(s.name)}</span>`).join('')}</span></div>${askChart(ch)}</div>`).join('')}
      <details class="ai-more"><summary>Details and method</summary>
        ${r.tables.map((t) => `<p class="note" style="margin:10px 0 4px"><b>${esc(t.title)}</b></p><table class="ask-table"><thead><tr>${t.columns.map((x) => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${t.rows.map((row) => `<tr>${row.map((x) => `<td>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table>`).join('')}
        <ul style="margin:10px 0 0;padding-left:18px">${r.notes.map((x) => `<li class="note">${esc(x)}</li>`).join('')}</ul>
        ${c.understood ? `<p class="note" style="margin:8px 0 0">Understood as: ${esc(c.understood)}</p>` : ''}
        ${msg.variant ? `<p class="note" style="margin:10px 0 4px"><b>Change applied</b>: ${esc(msg.variant.change)}</p><pre class="ai-code">${esc(msg.variant.code)}</pre>` : ''}
        ${r.code ? `<p class="note" style="margin:10px 0 4px"><b>Analysis code</b></p><pre class="ai-code">${esc(r.code)}</pre>` : ''}
      </details>
      <div class="msg-actions">
        ${msg.variant ? `<button type="button" class="btn primary" data-var-new="${k}">${msg.savedVariant ? 'Saved as a new strategy' : 'Save as a new strategy'}</button><button type="button" class="btn" data-var-replace="${k}">${msg.replaced ? 'Strategy updated' : 'Replace my strategy'}</button>` : ''}
        ${!isStrat ? `<button type="button" class="btn" data-ask2strat="${k}">Test an idea from this answer</button>` : ''}
        ${r.type === 'diagnose' && r.facts && r.facts.subset && r.facts.subset.n ? `<button type="button" class="btn" data-askex="${esc(`What if I never take the trades in this group: ${r.facts.label}?`)}">Test the strategy without ${esc(r.facts.label)}</button>` : ''}
      </div>
      ${k === msgs().length - 1 && next.length ? `<div class="chips" style="margin-top:10px">${next.map((x) => `<button type="button" class="chip" data-askex="${esc(x)}">${esc(x)}</button>`).join('')}</div>` : ''}`;
  }
  const VERDICT = { exclude: ['Exclude', 'bear'], keep: ['Keep trading it', 'bull'], 'reduce risk': ['Reduce risk', 'warn'], inconclusive: ['Not enough evidence', 'muted'] };
  function analysisHtml(an) {
    const v = VERDICT[an.verdict];
    return `<div class="analysis">${v ? `<div class="verdict ${v[1]}"><b>${esc(v[0])}</b><span>Confidence: ${esc(an.confidence)}</span></div>` : ''}
      ${an.answer.split(/\n\n+/).map((p) => `<p>${esc(p)}</p>`).join('')}
      ${an.events.length ? `<div class="events"><b>Known events around the worst days</b><ul>${an.events.map((x) => `<li><span class="mono">${esc(x.date)}</span> ${esc(x.event)}</li>`).join('')}</ul><small>From the AI’s general knowledge, not from the data. Check before relying on it.</small></div>` : ''}
      <div class="facts-h">The numbers behind it</div></div>`;
  }
  function buildHtml(msg, k) {
    const b = msg.build;
    return `<p class="ai-answer"><b>${esc(b.name)}</b> · ${esc(E.MARKETS[b.market].name)}</p>
      ${b.summary ? `<p style="margin:0 0 8px">${esc(b.summary)}</p>` : ''}
      <ol class="build-rules">${b.rules.map((r) => `<li>${esc(r.replace(/^\d+[.)]\s*/, ''))}</li>`).join('')}</ol>
      ${b.assumptions.length ? `<p class="note" style="margin:6px 0 0"><b>Values I had to choose:</b> ${esc(b.assumptions.join(' · '))}</p>` : ''}
      ${b.questions && b.questions.length ? `<p class="note" style="margin:6px 0 0"><b>To check:</b> ${esc(b.questions.map((x) => x.question).join(' · '))}</p>` : ''}
      <p class="note mono" style="margin:8px 0 0">${b.error ? `Test on the last 12 months: ${esc(b.error)}` : `Tested on the last 12 months of data: ${b.n} trades found.`}</p>
      <div class="msg-actions"><button type="button" class="btn primary" data-build-save="${k}">${msg.savedId ? 'Saved to My strategies' : 'Save to My strategies'}</button><button type="button" class="btn" data-build-open="${k}">Open in Strategy Lab</button></div>`;
  }
  function msgHtml(msg, k) {
    if (msg.role === 'user') return `<div class="msg user"><div class="bubble">${esc(msg.text)}${msg.files && msg.files.length ? `<div class="bubble-files">${msg.files.map((f) => `<span>${f.kind === 'image' ? 'Image' : 'File'} · ${esc(f.name)}</span>`).join('')}</div>` : ''}</div></div>`;
    if (msg.pending) return `<div class="msg ai"><div class="ai-body"><span class="spinner"></span> <span class="note">${esc(msg.label || 'Thinking…')}</span></div></div>`;
    const body = msg.result ? resultHtml(msg, k) : msg.build ? buildHtml(msg, k) : `<p style="margin:0;white-space:pre-wrap">${esc(msg.text || '')}</p>${msg.chips && k === msgs().length - 1 ? `<div class="chips" style="margin-top:10px">${msg.chips.map((x) => `<button type="button" class="chip" data-askex="${esc(x)}">${esc(x)}</button>`).join('')}</div>` : ''}`;
    return `<div class="msg ai"><div class="ai-body">${body}</div></div>`;
  }
  function renderChat() {
    const box = $('#ask-thread'); const strat = st.chat && st.chat.strategyId ? LIB.get(st.chat.strategyId) : null;
    if (!msgs().length) {
      const ex = strat ? STRAT_EXAMPLES : ASK_EXAMPLES;
      box.innerHTML = `<div class="ask-empty"><h2>${strat ? `Let’s talk about ${esc(strat.name)}` : 'What do you want to know?'}</h2><p class="note">${strat ? 'Ask when it triggers, how it performs, or what changes if you modify a rule. Every number comes from running your strategy on the data.' : 'Ask about the market in your own words, pick one of your strategies with +, or attach a file (PDF, notes, screenshots) to build a strategy from it.'}</p><div class="chips" style="justify-content:center">${ex.map((q) => `<button type="button" class="chip" data-askex="${esc(q)}">${esc(q)}</button>`).join('')}</div></div>`;
      return;
    }
    box.innerHTML = msgs().map(msgHtml).join('');
    box.lastElementChild && box.lastElementChild.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  // composer: attached strategy, files, + menu
  function renderComposer() {
    const strat = st.chat && st.chat.strategyId ? LIB.get(st.chat.strategyId) : null;
    $('#ask-attach').innerHTML = (strat ? `<span class="att strat"><svg viewBox="0 0 40 32" width="16" height="13"><use href="#logo-mark"/></svg>${esc(strat.name)} <small>${esc(strat.market)}</small><button type="button" data-att-strat aria-label="Detach the strategy">×</button></span>` : '')
      + st.attach.map((f, k) => `<span class="att">${f.kind === 'image' ? `<img src="${f.url}" alt="">` : '<span class="att-ic">DOC</span>'}${esc(f.name)}<button type="button" data-att-rm="${k}" aria-label="Remove ${esc(f.name)}">×</button></span>`).join('');
    $('#ask-attach').hidden = !strat && !st.attach.length;
    $('#ask-market').disabled = !!strat; $('#ask-go').disabled = !!st.askBusy;
  }
  function autoGrow() { const t = $('#ask-q'); t.style.height = 'auto'; t.style.height = Math.min(160, t.scrollHeight) + 'px'; }
  function closeMenu() { $('#plus-menu').hidden = true; $('#ask-plus').setAttribute('aria-expanded', 'false'); }
  $('#ask-plus').addEventListener('click', (e) => {
    e.stopPropagation(); const m = $('#plus-menu'); const open = m.hidden;
    if (open) {
      const L = LIB.list();
      $('#pm-strats').innerHTML = L.length ? L.map((s) => `<button type="button" role="menuitem" data-pick="${s.id}"><b>${esc(s.name)}</b><small>${esc(s.market)}${s.lastRun ? ' · ' + s.lastRun.n + ' trades' : ''}</small></button>`).join('') : '<p class="note" style="margin:4px 10px 8px">No saved strategy yet. Build one in Strategy Lab, or attach a file to build it here.</p>';
    }
    m.hidden = !open; $('#ask-plus').setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.plus-wrap')) closeMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#plus-menu').hidden) { closeMenu(); $('#ask-plus').focus(); } });
  $('#plus-menu').addEventListener('click', (e) => {
    const p = e.target.closest('[data-pick]');
    if (p) { if (!st.chat) newChat(); if (st.chat.messages.length && st.chat.strategyId !== p.dataset.pick) { newChat(p.dataset.pick); } else { st.chat.strategyId = p.dataset.pick; const s = LIB.get(p.dataset.pick); if (s) $('#ask-market').value = s.market; renderChat(); renderComposer(); } closeMenu(); $('#ask-q').focus(); return; }
    if (e.target.closest('[data-pm-file]')) { closeMenu(); $('#ask-file').click(); }
  });
  async function pdfText(file) {
    if (!window.pdfjsLib) {
      await new Promise((ok, ko) => { const s = document.createElement('script'); s.src = 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.min.js'; s.onload = ok; s.onerror = () => ko(new Error('the PDF reader could not load')); document.head.appendChild(s); });
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
    }
    const pdf = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise; let out = '';
    for (let p = 1; p <= Math.min(pdf.numPages, 40) && out.length < 40000; p++) { const tc = await (await pdf.getPage(p)).getTextContent(); out += tc.items.map((i) => i.str).join(' ') + '\n'; }
    return out.trim();
  }
  async function addChatFiles(list) {
    const files = [...list].slice(0, 6); const errs = [];
    for (const f of files) {
      if (st.attach.length >= 6) break;
      try {
        if (f.type.startsWith('image/')) { if (st.attach.filter((x) => x.kind === 'image').length < 4) st.attach.push({ kind: 'image', name: f.name, blob: f, url: URL.createObjectURL(f) }); }
        else if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) { const t = await pdfText(f); if (!t) throw new Error('no text found (scanned PDF? attach screenshots instead)'); st.attach.push({ kind: 'text', name: f.name, text: t }); }
        else if (f.size < 2e6) st.attach.push({ kind: 'text', name: f.name, text: await f.text() });
        else throw new Error('file too large');
      } catch (e) { errs.push(`${f.name}: ${e.message}`); }
    }
    renderComposer();
    if (errs.length) { msgs().push({ role: 'assistant', text: `I could not read ${errs.join('; ')}.` }); renderChat(); }
  }
  $('#ask-file').addEventListener('change', (e) => { addChatFiles(e.target.files); e.target.value = ''; });
  const askWrap = $('.ask-composer');
  askWrap.addEventListener('dragover', (e) => { e.preventDefault(); askWrap.classList.add('drag'); });
  askWrap.addEventListener('dragleave', () => askWrap.classList.remove('drag'));
  askWrap.addEventListener('drop', (e) => { e.preventDefault(); askWrap.classList.remove('drag'); addChatFiles(e.dataTransfer.files); });
  $('#ask-attach').addEventListener('click', (e) => {
    if (e.target.closest('[data-att-strat]')) { st.chat.strategyId = null; renderComposer(); renderChat(); return; }
    const r = e.target.closest('[data-att-rm]'); if (r) { st.attach.splice(+r.dataset.attRm, 1); renderComposer(); }
  });
  // actions inside answers
  function saveBuild(k) {
    const m = msgs()[k]; if (!m || !m.build) return null;
    if (m.savedId && LIB.get(m.savedId)) return LIB.get(m.savedId);
    const b = m.build;
    const s = LIB.save({ id: uid(), createdAt: Date.now(), name: b.name, market: b.market, description: b.description, engine: 'code', code: b.code, info: { summary: b.summary, rules: b.rules, assumptions: b.assumptions }, S: normalizeStrategy({ ...clone(BASE), name: b.name, market: b.market }), lastRun: null });
    m.savedId = s.id; st.chat.strategyId = s.id; persistChat(); renderChat(); renderComposer(); return s;
  }
  $('#ask-thread').addEventListener('click', (e) => {
    const a = e.target.closest('[data-ask2strat]'); if (a) { askToStrategy(+a.dataset.ask2strat, a); return; }
    const bs = e.target.closest('[data-build-save]'); if (bs) { saveBuild(+bs.dataset.buildSave); return; }
    const bo = e.target.closest('[data-build-open]'); if (bo) { const s = saveBuild(+bo.dataset.buildOpen); if (s) openInLab(s.id); return; }
    const vn = e.target.closest('[data-var-new]');
    if (vn) {
      const m = msgs()[+vn.dataset.varNew]; const base = st.chat.strategyId && LIB.get(st.chat.strategyId); if (!m || !m.variant || m.savedVariant) return;
      const s = LIB.save({ id: uid(), createdAt: Date.now(), name: (base ? base.name : m.variant.name) + ' (variant)', market: base ? base.market : m.ctx.market, description: `${base ? base.description : ''}\nChange: ${m.variant.change}`.trim(), engine: 'code', code: m.variant.code, info: m.variant.info, S: base ? base.S : null, lastRun: null });
      m.savedVariant = s.id; persistChat(); renderChat(); return;
    }
    const vr = e.target.closest('[data-var-replace]');
    if (vr) {
      const m = msgs()[+vr.dataset.varReplace]; const base = st.chat.strategyId && LIB.get(st.chat.strategyId); if (!m || !m.variant || !base || m.replaced) return;
      LIB.save({ ...base, engine: 'code', code: m.variant.code, info: m.variant.info, description: `${base.description}\nChange: ${m.variant.change}`.trim(), lastRun: null });
      m.replaced = true; persistChat(); renderChat();
    }
  });
  // research -> strategy: the AI drafts a testable strategy from the conversation, then the strategy engine takes over
  async function askToStrategy(k, btn) {
    const msg = msgs()[k]; if (!msg || !msg.result) return;
    let text = `${msg.q}\nFinding: ${msg.result.headline}\nMarket: ${msg.ctx.market}.`;
    if (st.sample) {
      btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Drafting a strategy…';
      try {
        const raw = await askJSON(`A trader is researching an idea with market statistics. From this conversation, write ONE simple, testable trading strategy that uses the finding: market, timeframe, exact entry condition and timing, stop loss, target, and when the trade is closed if nothing is hit. Use the trader's language (French if they write in French, otherwise English). Keep every number from the findings; mark any value you choose with "(assumption)". Do not invent statistics.
CONVERSATION:
${msgs().filter((m) => m.role === 'assistant' && m.result).slice(-4).map((m) => `Q: ${m.q}\nA: ${m.result.headline}`).join('\n')}
Reply with ONLY JSON: {"description": "the strategy, 4-8 short lines"}`, { modelTier: 'default' });
        if (raw && raw.description) text = String(raw.description);
      } catch (e) { /* keep the plain version */ }
      finally { btn.disabled = false; btn.textContent = 'Test an idea from this answer'; }
    }
    $('#desc-text').value = text; st.photos = []; st.checks = new Set();
    try { renderPhotos && renderPhotos(); } catch (e) { /* optional */ }
    st.maxStep = 0; go('describe');
    $('#describe-msg').innerHTML = '<div class="notice">Strategy drafted from your research. Edit it if needed, then press "Analyze my strategy" to see it on the chart and backtest it.</div>';
    $('#desc-text').focus();
  }

  $('#ask-open').addEventListener('click', openAsk);
  $('#ask-go').addEventListener('click', () => askQuestion());
  $('#ask-new').addEventListener('click', () => newChat());
  $('#ask-q').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); askQuestion(); } });
  $('#ask-q').addEventListener('input', autoGrow);
  $('#screen-ask').addEventListener('click', (e) => { const b = e.target.closest('[data-askex]'); if (b) askQuestion(b.dataset.askex); });
  $('#ask-market').addEventListener('change', () => { const lim = askLimits(); ['#ask-from', '#ask-to'].forEach((id) => { $(id).min = lim.from; $(id).max = lim.to; }); $('#ask-from').value = lim.dFrom; $('#ask-to').value = lim.to; });

  function go(step) {
    const k = STEPS.findIndex((s) => s[0] === step);
    if (k < 0 || k > st.maxStep) return;
    if (st.step === 'replay' && step !== 'replay') stopPlay();
    st.step = step; st.lastLab = step; setArea('lab');
    $$('main.screen').forEach((m) => m.classList.toggle('active', m.id === 'screen-' + step));
    renderSteps();
    if (step === 'validate') renderValidate();
    if (step === 'sketch') renderSketch();
    if (step === 'setup') renderSetup();
    if (step === 'replay') enterReplay();
    if (step === 'results') renderResults();
    window.scrollTo(0, 0);
  }
  function unlock(step) { st.maxStep = Math.max(st.maxStep, STEPS.findIndex((s) => s[0] === step)); }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-step]'); if (b && !b.disabled) go(b.dataset.step);
    const g = e.target.closest('[data-go]'); if (g) go(g.dataset.go);
  });

  // ---------------------------------------------------------------- theme
  function applyTheme(t) {
    if (t) document.documentElement.setAttribute('data-theme', t); else document.documentElement.removeAttribute('data-theme');
    st.replay.views.forEach((v) => v.applyColors()); if (st.sketchView) st.sketchView.applyColors();
    if (st.equityChart) renderResults();
  }
  $('#theme-btn').addEventListener('click', () => {
    const dark = document.documentElement.getAttribute('data-theme') !== 'light';
    const t = dark ? 'light' : 'dark'; store.set('theme', t); applyTheme(t);
  });
  if (store.get('theme')) applyTheme(store.get('theme'));

  // ================================================================ 1. DESCRIBE
  function renderDescribe() {
    $('#templates').innerHTML = TEMPLATES.map((t) => `<button class="tpl" type="button" data-tpl="${t.id}"><em>${esc(t.tag)}</em><strong>${esc(t.title)}</strong><span>${esc(t.desc)}</span></button>`).join('');
    $('#checklist').innerHTML = CHECKLIST.map(([g, items]) => `<div class="chip-group"><span>${g}</span><div class="chips">${items.map((it) => `<button type="button" class="chip ${UNSUPPORTED.includes(it) ? 'unsupported' : ''}" data-chip="${esc(it)}" aria-pressed="${st.checks.has(it)}" title="${UNSUPPORTED.includes(it) ? 'Not supported by the engine yet' : ''}">${esc(it)}</button>`).join('')}</div></div>`).join('');
    renderThumbs();
  }
  $('#templates').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tpl]'); if (!b) return;
    const t = TEMPLATES.find((x) => x.id === b.dataset.tpl); st.libId = null; renderEditing();
    $('#desc-text').value = t.text;
    st.S = normalizeStrategy(clone(t.S)); st.blocking = ''; st.reading = null; st.alternative = null; st.code = null; st.engineMode = 'rules'; st.summary = `I understood: ${t.desc}`; st.certainty = {}; st.questions = []; st.unsupported = [];
    st.settings.market = st.S.market;
    unlock('validate'); go('validate');
  });
  $('#checklist').addEventListener('click', (e) => {
    const c = e.target.closest('[data-chip]'); if (!c) return;
    const k = c.dataset.chip; if (st.checks.has(k)) st.checks.delete(k); else st.checks.add(k);
    c.setAttribute('aria-pressed', st.checks.has(k));
  });
  // photos
  $('#add-photos').addEventListener('click', () => $('#file-input').click());
  $('#file-input').addEventListener('change', (e) => addPhotos(e.target.files));
  const drop = $('#drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.style.borderColor = 'var(--accent)'; });
  drop.addEventListener('dragleave', () => { drop.style.borderColor = ''; });
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.style.borderColor = ''; addPhotos(e.dataTransfer.files); });
  function addPhotos(files) {
    [...files].filter((f) => f.type.startsWith('image/')).slice(0, 4 - st.photos.length).forEach((f) => st.photos.push({ blob: f, url: URL.createObjectURL(f) }));
    renderThumbs();
  }
  function renderThumbs() {
    $('#thumbs').innerHTML = st.photos.map((p, k) => `<div class="thumb"><img src="${p.url}" alt="Screenshot ${k + 1}"><button type="button" data-rm="${k}" aria-label="Remove">✕</button></div>`).join('');
  }
  $('#thumbs').addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (b) { st.photos.splice(+b.dataset.rm, 1); renderThumbs(); } });

  // analyze
  $('#analyze-btn').addEventListener('click', analyze);
  async function analyze() {
    const text = $('#desc-text').value.trim();
    const msg = $('#describe-msg');
    if (!text && !st.photos.length && !st.checks.size) { msg.innerHTML = '<div class="notice error">Write a few lines, add a screenshot or tick the checklist first.</div>'; return; }
    const btn = $('#analyze-btn'); btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Reading your strategy…';
    msg.innerHTML = '';
    let out = null;
    if (st.sample && (!$('#engine-code') || $('#engine-code').checked)) {
      try { btn.innerHTML = '<span class="spinner"></span> Writing your strategy…'; const c = await buildCode(text); applyCode(c); btn.disabled = false; btn.textContent = 'Analyze my strategy'; unlock('validate'); go('validate'); return; }
      catch (err) { msg.innerHTML = `<div class="notice">The code engine failed (${esc(err.message || 'error')}). I used the rules engine instead.</div>`; }
    }
    st.code = null; st.engineMode = 'rules';
    if (st.sample) {
      try { out = await aiInterpret(text); }
      catch (err) {
        const why = err && err.code === 'rate_limited' ? 'The AI is busy right now.' : err && err.code === 'not_granted' ? 'AI access was not granted.' : 'The AI answer could not be read.';
        msg.innerHTML = `<div class="notice">${why} I used the built-in parser instead: check every block carefully.</div>`;
      }
    }
    if (!out) out = localInterpret(text);
    st.blocking = out.blocking || '';
    st.S = out.S; st.summary = out.summary; st.certainty = out.certainty || {}; st.questions = out.questions || []; st.unsupported = out.unsupported || []; st.reading = out.reading || null; st.alternative = out.alternative || null; st.altSwapped = false; st.audit = out.audit || null;
    st.settings.market = st.S.market;
    btn.disabled = false; btn.textContent = 'Analyze my strategy';
    unlock('validate'); go('validate');
  }

  // ---------- interpreter test bench: real AI, fixed descriptions, expected settings
  const TEST_CASES = [
    { name: 'Sweep 15m/1H + RSI + FVG, custom time', text: 'setup: nasdaq sell off and takes 15min/1H low,\n4 conditions : liquidity sweep\nBULLISH FVG\nBULLISH RSI\nTIME 9.40 To 10.00\nTP 120 PIPS\nSL 50 PIPS\nentry immediately after the conditions are met',
      expect: { market: 'NAS100', 'zone.afterSweep.enabled': true, 'zone.afterSweep.level': 'prev_15m_1h', 'zone.afterSweep.confirm': 'take', 'zone.direction': 'bull', 'trigger.entryAt': 'immediate', 'stop.value': 50, 'target.value': 120, session: 'custom 09:40-10:00' } },
    { name: 'Gold 4H FVG, 50% tap', text: 'Gold 4H FVG. Wait for price to tap the 50% of the FVG, then enter. Stop beyond the FVG, target 2R.',
      expect: { market: 'XAUUSD', 'zone.tf': '4h', 'trigger.type': 'ce_touch', 'stop.type': 'zone', 'target.type': 'rr', 'target.value': 2, 'zone.afterSweep.enabled': false } },
    { name: 'NQ IFVG before the open', text: 'NQ: mark the last 15m FVG formed before 9:30 New York. When a 15m candle closes through it, enter at the next candle. SL 40 points, TP 100 points, break-even at +40.',
      expect: { market: 'NAS100', 'zone.tf': '15m', 'zone.pick': 'last', 'zone.formedTo': '09:30', 'trigger.type': 'inversion', 'stop.value': 40, 'target.value': 100, 'management.breakEven': 'points', 'management.beValue': 40 } },
    { name: 'CRT 4H gold', text: 'CRT on gold 4H: candle 2 sweeps the high of candle 1 and closes back inside its range. Short at the open of candle 3, target the low of candle 1.',
      expect: { market: 'XAUUSD', 'zone.type': 'none', 'trigger.type': 'crt', 'trigger.tf': '4h', 'target.type': 'crt' } },
    { name: 'Asia high sweep in London, 5m FVG', text: 'Gold, London session only. Price sweeps the Asian high, then a bearish 5m FVG forms. Enter when price retraces into the FVG, stop above the sweep high, 3R.',
      expect: { market: 'XAUUSD', 'zone.afterSweep.enabled': true, 'zone.afterSweep.level': 'asia', 'zone.direction': 'bear', 'zone.tf': '5m', 'trigger.type': 'fvg_retrace', 'stop.type': 'sweep', 'target.value': 3, session: 'london' } },
    { name: 'Daily bias, 1H FVG CE, no Fridays', text: 'Nasdaq. Only trade in the direction of the daily bias. 1H FVG in the bias direction, enter when price touches the CE of the FVG. 2.5R. No trades on Fridays.',
      expect: { 'zone.tf': '1h', 'trigger.type': 'ce_touch', 'target.value': 2.5, 'bias.mode': ['trade_with_bias', 'zone_with_bias'], weekdays: 'no friday' } },
    { name: 'PDH/PDL sweep at NY open', text: 'Nasdaq at the NY open (9:30-12:00): when price sweeps the previous day high or low and comes back, take the reversal. SL 30 points, TP 90 points. Skip CPI and FOMC days.',
      expect: { 'zone.type': 'none', 'trigger.type': 'sweep', 'trigger.level': 'pdh_pdl', 'stop.value': 30, 'target.value': 90, 'filters.news': 'skip_day', session: 'nyopen' } },
    { name: 'Daily FVG + 1H C1C2C3', text: 'Gold: daily FVG, then on 1H wait for C1 C2 C3 inside the zone and enter on C3.',
      expect: { market: 'XAUUSD', 'zone.tf': 'D', 'trigger.type': 'c1c2c3', 'trigger.tf': '1h' } },
    { name: 'PDL wick + close back, 1m FVG', text: 'Buy when price wicks below the previous day low and the candle closes back above it, then a 1m bullish FVG forms. Enter at the FVG edge, stop 20 points, target 60 points. Nasdaq.',
      expect: { 'zone.afterSweep.enabled': true, 'zone.afterSweep.level': ['prev_d', 'pdh_pdl'], 'zone.afterSweep.confirm': 'close', 'zone.direction': 'bull', 'trigger.entryAt': 'edge', 'stop.value': 20, 'target.value': 60 } },
    { name: 'Daily C1 FVG, C2 retest, C3 takes C2, entry +5 min', text: 'A daily candle creates an FVG, second candle retests the fvg, third candle takes the high of the second candle if we\'re bearish, take the low of the candle if we\'re bullish. Entry after 5 min the third candle opens.',
      expect: { 'zone.tf': 'D', 'trigger.type': 'c1c2c3', 'trigger.sequence': 'after_fvg', 'trigger.tf': 'D', 'trigger.c3': 'target', 'target.type': 'c2', 'trigger.entryDelay': 5, 'zone.afterSweep.enabled': false } },
    { name: 'Plain 15m FVG, nothing else', text: 'Simple one: bullish 15m FVG on Nasdaq, buy at market as soon as it forms. SL 25 points, TP 50 points.',
      expect: { 'zone.tf': '15m', 'zone.direction': 'bull', 'trigger.entryAt': 'immediate', 'zone.afterSweep.enabled': false, 'zone.minDisplacement': 0, 'bias.mode': 'off', 'filters.news': 'off', session: 'any', 'stop.value': 25, 'target.value': 50 } },
  ];
  function checkExpect(S, exp) {
    const fails = [];
    for (const [k, want] of Object.entries(exp)) {
      let got;
      if (k === 'session') got = S.session.length ? S.session.map((w) => { if (w.key !== 'custom') return w.key; const p = Object.entries(SESSIONS).find(([, s]) => s.start === w.start && s.end === w.end); return p ? p[0] : `custom ${w.start}-${w.end}`; }).join('+') : 'any';
      else if (k === 'weekdays') { got = S.filters.weekdays.includes(5) ? 'friday included' : 'no friday'; }
      else got = getPath(S, k);
      const ok = Array.isArray(want) ? want.includes(got) : String(got) === String(want);
      if (!ok) fails.push(`${k}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
    }
    return fails;
  }
  async function runTests() {
    const box = $('#describe-msg'); if (!st.sample) { box.innerHTML = '<div class="notice">The AI is not available in this session.</div>'; return; }
    const rows = []; let pass = 0;
    const paint = (done) => { void 0; box.innerHTML = `<div class="notice"><b>AI quality check on sample strategies (not your description): ${pass}/${rows.length} passed${done ? '' : ` (running ${rows.length + 1}/${TEST_CASES.length}…)`}</b><table class="funnel">${rows.map((r) => `<tr><td>${r.ok ? '✓' : '✗'} ${esc(r.name)}${r.fails.length ? `<br><span class="note">${r.fails.map(esc).join('<br>')}</span>` : ''}</td></tr>`).join('')}</table></div>`; };
    paint(false);
    for (const c of TEST_CASES) {
      let fails;
      try { const out = await aiInterpret(c.text, [], new Set()); fails = checkExpect(out.S, c.expect); }
      catch (e) { fails = ['AI error: ' + (e && e.message || e)]; }
      rows.push({ name: c.name, ok: !fails.length, fails }); if (!fails.length) pass++; paint(false);
    }
    paint(true);
  }
  { const b = document.createElement('button'); b.className = 'btn ghost'; b.type = 'button'; b.textContent = 'Test the AI on 11 sample strategies'; b.title = 'Quality check of the interpreter on fixed examples. It does not analyze your own description.'; b.style.marginLeft = '8px'; b.addEventListener('click', runTests); $('#analyze-btn').after(b); }

  // ================================================================ CODE ENGINE (AI writes the strategy)
  const CODE_API = `You write the strategy as JavaScript for a backtest engine. Define exactly:
const strategy = {
  name: 'short name',
  tf: '1m' | '5m' | '15m' | '30m' | '1h' | '2h' | '3h' | '4h' | 'D' | 'W',   // onBar runs at the close of every candle of this timeframe
  onBar(ctx) { /* decide here */ },
};
Times are New York. The engine calls onBar after each candle of strategy.tf closes. Orders placed in onBar can only fill AFTER that moment (no lookahead).
Use the smallest tf you need for the decision: entries that depend on a 1m pattern need tf '1m'; a decision taken once per day at the daily close can use 'D'.

ctx API (everything returns ONLY closed candles / past information):
- ctx.now (minutes), ctx.time ('HH:MM' of now), ctx.date ('YYYY-MM-DD'), ctx.dow (0=Sun..6=Sat), ctx.price (last close)
- ctx.between('09:40','10:00') -> true if now is inside the window (handles windows across midnight)
- ctx.candle(tf, back=0) -> {t, time, o, h, l, c, bull, bear} last CLOSED candle of tf (back=1 the one before…)
- ctx.candles(tf, n) -> array of the last n closed candles, oldest first
- ctx.forming(tf) -> {t, o, h, l, c} of the candle still forming (only what happened so far) or null
- ctx.justClosed(tf) -> true if a candle of tf closed exactly now
- ctx.fvgs(tf, {last: 5, dir: 1|-1, since: minutes}) -> closed FVGs, oldest first: {dir, top, bot, ce, size, t0, t1, t2, ready}
    t0 = first candle, t1 = middle (displacement) candle, t2 = third candle (the FVG exists once t2 closed). dir 1 = bullish (gap below price), -1 = bearish.
- ctx.touched(fvg) -> true if price traded into it since it formed
- ctx.swings(tf, {left:2, right:2, last:5, type:'high'|'low'}) -> confirmed swing points {type, price, t}
- ctx.structure(tf, {last:5, type:'BOS'|'CHoCH', dir:1|-1, since, left:2, right:2}) -> market structure breaks, oldest first:
    {type:'BOS'|'CHoCH', dir, level, swingT, t, ready}. A candle CLOSING beyond the last confirmed swing high (dir 1) / low (dir -1) breaks structure;
    in the trend direction it is a BOS, against the current trend a CHoCH (= MSS). t = start of the breaking candle, swingT = the swing that was broken.
- ctx.trend(tf) -> 1 / -1 / 0: direction of the last structure break
- ctx.orderBlocks(tf, {last:5, dir, since, fresh:true (not touched yet), valid:true (no close through it)}) -> {dir, top, bot, ce, t, via:'BOS'|'CHoCH', breakT, level, ready, kind}
    = the last opposite candle before the move that broke structure (bullish OB = last bearish candle before the bullish break).
- ctx.brokenThrough(zone) -> true if a 1m candle closed beyond the far side of an FVG/OB since it formed
- ctx.level(name) -> number|null; names: 'pdh','pdl','asia_high','asia_low','london_high','london_low','prev_high:15m','prev_low:1h','prev_high:4h','prev_low:D' (prev_* = last closed candle of that tf)
- ctx.rsi(tf, back=0), ctx.ema(tf, n, back=0), ctx.sma(tf, n, back=0), ctx.atr(tf, back=0)   (RSI 14, ATR 14)
- ctx.bias() -> 1 bullish / -1 bearish / 0 (daily close above prev high = bullish, below prev low = bearish, else unchanged)
- ctx.newsToday() -> [{time:'08:30', event:'NFP'|'CPI'|'FOMC'}]
- ctx.state -> object kept between calls (use it for multi-step setups; reset it yourself, e.g. when ctx.date changes)
- ctx.position -> null or {dir, entry, sl, tp} while a trade is open; ctx.pending -> pending order or null
- ctx.buy({type:'market'|'limit'|'stop', price, sl, tp | rr, expiresMin, exitAt:'HH:MM' | minutes, maxMinutes, breakEvenAt, note})
  ctx.sell({...same})   One position or order at a time (extra calls are ignored). market = fills at the next 1m open.
  sl is mandatory, and tp or rr. exitAt 'HH:MM' closes the trade at that time if neither level was hit. breakEvenAt = price that moves the stop to entry.
- Drawings shown to the trader on the chart (attach them before placing the order, use the trader's own words):
  ctx.label(t, 'C1'), ctx.box(t0, t1, top, bot, 'Bearish FVG D'), ctx.line(t0, t1, price, 'Prev 1H low'), ctx.mark(t, price, 'Sweep')
Plain JavaScript only (no imports, no async, no DOM, no fetch). Keep it short and readable, with a comment per step.`;

  function codePrompt(text, checks, nPhotos, extra = {}) {
    return `You are an expert ICT/SMC trader AND a careful programmer. A trader describes a strategy; you write it as code for the engine below, exactly as described.
${CODE_API}

RULES FOR THE TRANSLATION
- Implement exactly what the trader says. NEVER add a condition they did not state or show. When the engine needs a value they did not give, choose the least restrictive one and say so in "assumptions".
- Ambiguous points that change the result (which candle is C1, is a "take" a condition or the target, what "retest" means…): pick the most likely reading, implement it, and ask a closed question with 2-3 options.
- Pips: gold 1 pip = 0.10 (100 pips = 10.00); Nasdaq "pips" = points.
- Screenshot times are often local/broker time: the US cash open 09:30 NY is 15:30 Paris most of the year; convert to New York.
- Name every step on the chart with ctx.label / ctx.box / ctx.line / ctx.mark using the trader's words (C1, C2, Sweep, FVG…), so the trader can check the candles you picked.
- Default market: the one named; gold/XAU -> XAUUSD, Nasdaq/NQ/US100/NAS -> NAS100.
${extra.previousCode ? `\nCURRENT CODE (revise it, keep what is right):\n${extra.previousCode}\n` : ''}${extra.feedback ? `\nTHE TRADER SAYS THIS IS WRONG OR ADDS: """${extra.feedback}"""\n` : ''}${extra.example ? `\nTHE EXAMPLE THE TRADER WAS LOOKING AT: ${extra.example}\n` : ''}${extra.error ? `\nYOUR PREVIOUS CODE FAILED WHEN RUN: ${extra.error}\nFix it.\n` : ''}
Reply with ONLY this JSON:
{"name": "short name", "market": "XAUUSD"|"NAS100",
 "summary": "I understood: … (2-3 sentences in the trader's language)",
 "rules": ["each rule in plain words, in the order the code applies them"],
 "assumptions": ["values you had to choose"],
 "questions": [{"question": "…", "options": ["…", "…"]}],
 "unsupported": ["what cannot be done with this data/engine, e.g. volume"],
 "code": "const strategy = { … };"}

TRADER DESCRIPTION:
"""${text || '(no text)'}"""
CHECKLIST: ${checks.length ? checks.join(', ') : '(none)'}
SCREENSHOTS: ${nPhotos}`;
  }
  async function aiCode(text, photos = st.photos, checkSet = st.checks, extra = {}) {
    const opts = { modelTier: 'default' };
    if (photos.length) { try { const lim = await st.sample.limits(); if (lim && lim.images) opts.images = photos.map((p) => p.blob); } catch (e) { /* none */ } }
    const raw = await askJSON(codePrompt(text, [...checkSet], photos.length, extra), opts);
    const arr = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, 12) : []);
    if (!raw || typeof raw.code !== 'string' || !/strategy/.test(raw.code)) throw new Error('No code returned');
    return { name: String(raw.name || 'My strategy').slice(0, 80), market: raw.market === 'XAUUSD' ? 'XAUUSD' : 'NAS100', summary: String(raw.summary || ''), rules: arr(raw.rules), assumptions: arr(raw.assumptions),
      questions: (Array.isArray(raw.questions) ? raw.questions : []).filter((q) => q && q.question && Array.isArray(q.options) && q.options.length >= 2).slice(0, 4).map((q) => ({ question: String(q.question), options: q.options.map(String).slice(0, 4) })),
      unsupported: arr(raw.unsupported), code: raw.code };
  }
  // run the code on the recent data; if it crashes or finds nothing, give the AI one chance to repair it
  async function codeDryRun(c) {
    const R = typeof sketchRange === 'function' ? await sketchRange(c.market) : { from: '2024-01-02', to: '2024-12-31' };
    const D = typeof sketchRange === 'function' ? await loadMarket(c.market, R.from, R.to) : await loadMarket(c.market);
    const range = { from: E.dateToMin(R.from), to: E.dateToMin(R.to) + 1440 };
    try { const r = CodeEngine.run(D, c.code, range); return { ok: !r.error && r.trades.length > 0, error: r.error ? `${r.error.message} (at ${fmtT(r.error.at)})` : r.trades.length ? '' : 'it found 0 trades in the last 12 months: a condition is probably impossible or too strict (check candle indexes, time windows, FVG timing).', n: r.trades.length }; }
    catch (e) { return { ok: false, error: e.message, n: 0 }; }
  }
  async function buildCode(text, extra = {}) {
    let c = await aiCode(text, st.photos, st.checks, extra);
    let dry = await codeDryRun(c);
    if (!dry.ok) { try { const c2 = await aiCode(text, st.photos, st.checks, { ...extra, previousCode: c.code, error: dry.error }); const d2 = await codeDryRun(c2); if (d2.ok || d2.n >= dry.n) { c = c2; dry = d2; } } catch (e) { /* keep first */ } }
    c.dry = dry; return c;
  }
  function applyCode(c) {
    st.code = c.code; st.codeInfo = c; st.engineMode = 'code';
    st.S = normalizeStrategy({ ...clone(BASE), name: c.name, market: c.market });
    st.summary = c.summary; st.questions = []; st.codeQuestions = c.questions; st.unsupported = c.unsupported; st.blocking = c.dry && !c.dry.ok ? `The code still fails: ${c.dry.error}` : '';
    st.reading = null; st.alternative = null; st.audit = null; st.settings.market = c.market;
  }
  async function reviseCode(feedback, example) {
    const c = await buildCode($('#desc-text').value.trim(), { previousCode: st.code, feedback, example });
    applyCode(c);
  }

  function catalogPrompt() {
    return `ENGINE SCHEMA (the only things the backtest engine can execute):
{
 "name": string,
 "market": "XAUUSD" | "NAS100",
 "session": array of session keys from ["asia","london","nyam","nyopen","nypm"]  (asia 20:00-00:00, london 02:00-05:00, nyam 08:30-11:00, nyopen 09:30-12:00, nypm 13:30-16:00 New York time; [] = any time) and/or ONE custom window {"key":"custom","start":"HH:MM","end":"HH:MM"} when the trader gives exact times (e.g. "9:40 to 10:00" = {"key":"custom","start":"09:40","end":"10:00"}, NOT the nyopen preset). Entries are only taken inside these windows.,
 "bias": { "mode": "off" | "trade_with_bias" | "zone_with_bias" }   (daily bias: close above previous day high = bullish, below previous low = bearish),
 "zone": { "type": "fvg" | "none", "tf": TF, "afterSweep": { "enabled": bool, "level": "prev_15m"|"prev_1h"|"prev_15m_1h"|"prev_4h"|"prev_d"|"pdh_pdl"|"asia"|"london"|"all", "confirm": "take"|"close" (take = price simply trades beyond the level; close = wick beyond and the candle closes back inside: ONLY if the trader says so), "tf": TF (candle that sweeps), "withinBars": integer (FVG must start within N zone candles after the sweep), "rsiDivergence": bool (RSI 14 divergence on the sweep candle) }, "direction": "any"|"bull"|"bear", "minDisplacement": number (0 = off, 1.5 = middle candle body >= 1.5x average), "formedFrom": "HH:MM"|"" , "formedTo": "HH:MM"|"", "pick": "last"|"all" (last = only the last zone formed in the window each day), "expiry": "session"|"bars", "expiryBars": integer },
 "trigger": { "type": "fvg_retrace"|"inversion"|"ce_touch"|"c1c2c3"|"cisd"|"bos"|"crt"|"sweep", "tf": TF, "entryAt": "edge"|"ce"|"immediate" (fvg_retrace only), "sequence": "zone_retest"|"after_fvg" (c1c2c3 only: after_fvg = C1 is the big displacement candle that creates the FVG (middle candle of the 3-candle gap), C2 is the very next candle (it completes the gap and tests back), C3 is the candle after; zone_retest = C2 is the first candle that comes back into an older zone), "c3": "break"|"sweep"|"none"|"target" (c1c2c3 only: target = the trade IS the C3 candle: enter when C3 opens (+entryDelay) toward the C2 extreme on the zone side and take profit there (use target.type "c2"; requires sequence "after_fvg"); break = C3 trades beyond the C2 extreme in the trade direction; sweep = C3 takes the C2 extreme on the OPPOSITE side, e.g. bullish setup and C3 takes the C2 low; none = no C3 condition), "entryDelay": minutes (c1c2c3 only: market entry N minutes after C3 opens, 0 = entry on the break/take), "direction": "with"|"against" (ce_touch only), "level": "pdh_pdl"|"asia"|"london"|"all" (sweep only) },
   fvg_retrace = price comes back into the FVG, limit entry at the edge or CE (or immediate market entry when the FVG forms)
   inversion = close through the far edge of the FVG, trade the break, entry next candle open
   ce_touch = price trades through the FVG 50%, entry at the CE
   c1c2c3 = C1 creates the zone (or the zone exists), C2 retests it without closing beyond it, then C3 (see trigger.c3 and trigger.entryDelay). Use it for any 'candle 1 / candle 2 retests / candle 3' model on any timeframe (D, 4h, 1h…)
   cisd = change in state of delivery inside the zone, entry next open
   bos = close beyond the last swing after entering the zone (MSS/BOS), entry next open
   crt = Candle Range Theory: C2 sweeps one side of C1 and closes inside, entry at C3 open (requires zone.type "none")
   sweep = candle wicks beyond a liquidity level and closes back inside, reversal at next open (requires zone.type "none")
 "stop": { "type": "fixed_points"|"pct"|"zone"|"trigger"|"sweep", "value": number } (zone = beyond the far edge of the zone; trigger = beyond the trigger candle / C2 extreme; sweep = beyond the sweep wick, needs zone.afterSweep.enabled),
 "target" rr value can be any number (e.g. 9 for 9R).
 "target": { "type": "rr"|"fixed_points"|"crt"|"c2", "value": number } (crt = opposite side of C1; c2 = the C2 extreme, with c3 "target"),
 "management": { "breakEven": "none"|"r"|"points", "beValue": number, "maxHoldMinutes": integer, "maxTradesPerDay": integer },
 "filters": { "news": "off"|"skip_day"|"after_release", "weekdays": array of integers 1-5 (1 = Monday) }
}
TF is one of "1m","5m","15m","30m","1h","2h","3h","4h","D","W".`;
  }

  async function aiInterpret(text, photos = st.photos, checkSet = st.checks) {
    const checks = [...checkSet];
    let tz = ''; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { /* unknown */ }
    const prompt = `You are an expert ICT/SMC trader and you translate a trader's strategy into a configuration for a backtest engine.
The trader may give text, screenshots, a checklist, or any mix. Your job is to understand the STRATEGY, the way a senior trader reading the same material would.
${catalogPrompt()}

HOW TO READ THE MATERIAL
1. Read the text and list its rules.
2. Read each screenshot like a trader: what is marked (zones, levels, labels, arrows), the sequence of events, where the entry, stop and target are, which indicators are shown.
3. TIME ZONES. The engine works in New York time. Screenshot times are often in the trader's local time or the broker's time, not New York time. The trader's computer is in "${tz || 'unknown'}". Use market landmarks to find the offset: the cash open of US indices is 09:30 New York (15:30 Paris/Madrid most of the year, 14:30 or 15:30 Morocco depending on the season, 13:30 or 14:30 London/UTC); a strong move or a label like "crash 15h30" on a Nasdaq chart is almost certainly the 09:30 NY open. Convert every screenshot time to New York time before using it, and say which offset you applied.
4. A screenshot attached to a text is, by default, an EXAMPLE of that same strategy, possibly in another time zone, on another day, with extra confirmations drawn. Reconcile them: map what you see to the text's rules. Only call them "different" if they truly cannot be the same setup after time-zone conversion.
5. Never silently drop anything. Each element of the screenshot is either (a) the same as a text rule, (b) an extra confirmation the text does not mention: turn it into a question proposing to add it (using the schema when possible), or (c) impossible for the engine: list it in "unsupported".
6. A risk/reward visible on ONE example trade (e.g. 9.08 on a position tool) is the result of that trade, not necessarily the rule. If the text gives explicit stop/target values, keep the text and mention the screenshot value in the reading. If the text gives none, use the screenshot's stop placement and R:R.
7. If after all this the text and the screenshot really describe two different setups, set "relation" to "different", build "strategy" from the text and "alternative" from the screenshot, and ask nothing about it (the interface will let the trader choose).

SCHEMA MAPPING HINTS
- "Sweep then FVG": zone.type "fvg" + zone.afterSweep.enabled true. Previous 15m/1H/4H/daily candle high/low = prev_15m/prev_1h/prev_4h/prev_d. Asian or London session range = asia/london. Unknown liquidity pool = "all".
- An FVG that price closes through and then uses in the other direction = trigger "inversion".
- RSI divergence at the sweep = zone.afterSweep.rsiDivergence true.
- "Closes through with force/displacement" can only be approximated with zone.minDisplacement (on the FVG candle). Say so once in "unsupported".
- "the last FVG formed before X" / "mark the last FVG before the open" = zone.pick "last" with formedTo X (and formedFrom the start of that trading day, e.g. "18:00" or "00:00").
- "candle 1 creates the FVG, candle 2 retests it (without creating an FVG), candle 3 …" = trigger "c1c2c3" with sequence "after_fvg", trigger.tf = zone.tf = the candle timeframe.
- If the trader enters when candle 3 OPENS (or a few minutes after) and "candle 3 takes the high/low of candle 2", the take is the TARGET, not a condition: c3 "target", target.type "c2", entryDelay = the minutes given (0 if none). Do not read it as a filter that must happen before entry.
- Pips: on gold 1 pip = 0.10 (100 pips = 10.00), on Nasdaq traders say "pips" for points (1 pip = 1 point). Say which conversion you used in the summary. "C2 comes back into an older zone" = sequence "zone_retest". "candle 3 takes the high of candle 2 if bearish / the low if bullish" = c3 "sweep". "entry 5 minutes after candle 3 opens" = entryDelay 5. If it is unclear whether the C3 condition must happen BEFORE the entry, ask with options c3 "sweep" vs c3 "none".
- A session given with exact times that equal a preset (09:30-12:00 = nyopen) can use the preset.
- zone.pick "last" only makes sense with a formedFrom/formedTo window (e.g. last FVG before the open). With afterSweep the engine already keeps the first FVG after each sweep: use pick "all".
- NEVER ADD A CONDITION THE TRADER DID NOT STATE OR SHOW. Every extra filter cuts the number of setups and changes the strategy. When the engine needs a parameter the trader did not specify, choose the LEAST restrictive value and mark that block "guessed":
  * "takes the low", "sweeps the low", "grabs liquidity" = afterSweep.confirm "take". Use "close" only if the trader says the candle closes back inside / rejects.
  * "15min/1H low" = level "prev_15m_1h". Several pools or none named = "all".
  * withinBars: 20 unless the trader gives a time limit. Session: only the window the trader gives (a "time 9:40 to 10:00" window is the session/entry window; do not also restrict when the FVG forms unless said).
  * rsiDivergence only if the trader mentions RSI divergence or "bullish/bearish RSI" next to the sweep, or the screenshot labels it.
- Questions are for real ambiguities only. Do not ask about something the trader stated.
- The demo data has no volume: anything based on volume goes in "unsupported".
- If the core (zone or entry) cannot be expressed, put one sentence in "blocking" and still return the closest configuration.

QUESTIONS
- At most 4, only for things that change the backtest. Closed questions, 2 to 4 options.
- Each option has either "value" (for the single dot path in "path") or "set": an object of several {dotPath: value} to apply together, e.g. {"zone.afterSweep.enabled": true, "zone.afterSweep.level": "prev_1h", "zone.afterSweep.rsiDivergence": true}. Every value must be valid for its path.
- Write in English unless the trader writes in another language: then use their language.

Reply with ONLY this JSON object, no markdown, keys in this order:
{"reading": {"text": ["rule read in the text", …], "screenshots": ["what I see in screenshot 1, times converted to New York (offset applied)", …], "relation": "same|different|no_screenshot|no_text"},
 "summary": "I understood: … (2-3 sentences, mention how the screenshot was used)",
 "strategy": { …schema… }, "alternative": null or { …schema… },
 "certainty": {"market":"sure|guessed|missing","timeframes":"…","session":"…","zone":"…","trigger":"…","management":"…","filters":"…"},
 "questions": [{"question": "…", "path": "…", "options": [{"label": "…", "value": …} or {"label": "…", "set": {…}}]}],
 "unsupported": ["short phrase", …], "blocking": ""}

TRADER DESCRIPTION:
"""${text || '(no text)'}"""
CHECKLIST TICKED: ${checks.length ? checks.join(', ') : '(none)'}
SCREENSHOTS ATTACHED: ${photos.length}`;
    const opts = { modelTier: 'default' };
    if (photos.length) {
      try { const lim = await st.sample.limits(); if (lim && lim.images) opts.images = photos.map((p) => p.blob); } catch (e) { /* no images */ }
    }
    const out = normalizeAI(await askJSON(prompt, opts));
    // second pass: an auditor compares the rules with what the trader actually said
    try { await selfCheck(text, checks, photos.length, out, opts); } catch (e) { /* keep the first reading */ }
    return out;
  }
  async function askJSON(prompt, opts) {
    let raw;
    if (typeof st.sample.json === 'function') raw = await st.sample.json(prompt, opts);
    else { const r = await st.sample(prompt, opts); raw = JSON.parse(r.text.replace(/^```(json)?|```$/g, '').trim()); }
    if (typeof raw === 'string') raw = JSON.parse(raw);
    return raw;
  }
  async function selfCheck(text, checks, nPhotos, out, opts) {
    const rules = describeRules(out.S).filter((r) => r.id !== 'result').map((r, k) => `${k + 1}. ${r.text}`).join('\n');
    const prompt = `You audit a translation of a trading strategy into backtest rules. Be strict and literal.
${catalogPrompt()}

TRADER MATERIAL
Text: """${text || '(no text)'}"""
Checklist: ${checks.length ? checks.join(', ') : '(none)'}
Screenshots: ${nPhotos} (attached if any)

RULES THE ENGINE WILL RUN
${rules}

CONFIGURATION
${JSON.stringify(out.S)}

TASK
1. For each engine rule and each restrictive setting (session window, direction, sweep definition "close" vs "take", sweep level, withinBars, RSI divergence, displacement, formed window, pick "last", bias, news, weekdays, break-even, max trades), decide its source: "stated" (the trader wrote it), "shown" (visible in a screenshot), "needed" (the engine needs a value and none was given: then it must be the least restrictive one), or "added" (the trader never said it).
2. List every trader statement that the rules do not reflect ("missing").
3. Return the corrected configuration: remove or relax every "added" item, fix every "missing" item that the schema can express, keep everything else identical.

Reply with ONLY this JSON:
{"added": ["short description of each removed/relaxed item"], "missing": ["short description of each statement now covered or still impossible"], "strategy": { …full corrected schema… }}`;
    const raw = await askJSON(prompt, opts);
    if (!raw || typeof raw.strategy !== 'object') return;
    const fixed = normalizeStrategy(raw.strategy);
    const changed = JSON.stringify(fixed) !== JSON.stringify(out.S);
    const added = (raw.added || []).map(String).filter(Boolean).slice(0, 6), missing = (raw.missing || []).map(String).filter(Boolean).slice(0, 6);
    if (changed) out.S = fixed;
    out.audit = { changed, added, missing };
  }

  function normalizeStrategy(x) {
    const S = clone(BASE); x = x || {};
    const pick = (v, allowed, d) => (allowed.includes(v) ? v : d);
    S.name = typeof x.name === 'string' && x.name ? x.name.slice(0, 60) : 'My strategy';
    S.market = pick(x.market, ['XAUUSD', 'NAS100'], 'NAS100');
    const hm = /^\d\d:\d\d$/;
    S.session = (Array.isArray(x.session) ? x.session : []).map((k) => {
      if (k && typeof k === 'object' && hm.test(k.start) && hm.test(k.end) && (k.key === 'custom' || !SESSIONS[k.key])) return { key: 'custom', start: k.start, end: k.end, label: `Custom ${k.start}–${k.end}` };
      const key = typeof k === 'string' ? k : k && k.key; return SESSIONS[key] ? { key, ...SESSIONS[key] } : null;
    }).filter(Boolean).filter((w, i, a) => a.findIndex((v) => v.key === w.key) === i);
    S.bias.mode = pick(x.bias && x.bias.mode, ['off', 'trade_with_bias', 'zone_with_bias'], 'off');
    const z = x.zone || {};
    S.zone = { type: pick(z.type, ['fvg', 'none'], 'fvg'), tf: pick(z.tf, E.TF_ORDER, '15m'), direction: pick(z.direction, ['any', 'bull', 'bear'], 'any'),
      minDisplacement: Math.max(0, Math.min(5, +z.minDisplacement || 0)), formedFrom: /^\d\d:\d\d$/.test(z.formedFrom) ? z.formedFrom : '', formedTo: /^\d\d:\d\d$/.test(z.formedTo) ? z.formedTo : '',
      pick: pick(z.pick, ['last', 'all'], 'all') === 'last' && /^\d\d:\d\d$/.test(z.formedFrom) && /^\d\d:\d\d$/.test(z.formedTo) ? 'last' : 'all', expiry: pick(z.expiry, ['session', 'bars'], 'bars'), expiryBars: Math.max(1, Math.min(200, parseInt(z.expiryBars, 10) || 20)) };
    const as = z.afterSweep || {};
    S.zone.afterSweep = { enabled: !!as.enabled, level: pick(as.level, ['prev_15m', 'prev_1h', 'prev_15m_1h', 'prev_4h', 'prev_d', 'pdh_pdl', 'asia', 'london', 'all'], 'prev_1h'), confirm: pick(as.confirm, ['take', 'close'], 'take'),
      tf: pick(as.tf, E.TF_ORDER, S.zone.tf), withinBars: Math.max(1, Math.min(200, parseInt(as.withinBars, 10) || 20)), rsiDivergence: !!as.rsiDivergence };
    const tr = x.trigger || {};
    S.trigger = { type: pick(tr.type, Object.keys(TRIGGERS), 'inversion'), tf: pick(tr.tf, E.TF_ORDER, S.zone.tf), direction: pick(tr.direction, ['with', 'against'], 'against'), level: pick(tr.level, ['pdh_pdl', 'asia', 'london', 'all'], 'pdh_pdl'), entryAt: pick(tr.entryAt, ['edge', 'ce', 'immediate'], 'edge'), c3: pick(tr.c3, ['break', 'sweep', 'none', 'target'], 'break'), sequence: pick(tr.sequence, ['zone_retest', 'after_fvg'], 'zone_retest'), entryDelay: Math.max(0, Math.min(1440, Math.round(+tr.entryDelay || 0))) };
    if (S.trigger.c3 === 'none' && !S.trigger.entryDelay) S.trigger.entryDelay = 1;
    if (!TRIGGERS[S.trigger.type].zone) S.zone.type = 'none';
    if (S.zone.type === 'none' && TRIGGERS[S.trigger.type].zone) S.zone.type = 'fvg';
    const sp = x.stop || {}; S.stop = { type: pick(sp.type, ['fixed_points', 'pct', 'zone', 'trigger', 'sweep'], 'zone'), value: Math.max(0, +sp.value || 0) };
    if (S.stop.type === 'sweep' && !S.zone.afterSweep.enabled) S.stop.type = S.zone.type === 'fvg' ? 'zone' : 'trigger';
    if (S.stop.type === 'zone' && S.zone.type === 'none') S.stop.type = 'trigger';
    const tg = x.target || {}; S.target = { type: pick(tg.type, ['rr', 'fixed_points', 'crt', 'c2'], 'rr'), value: Math.max(0.1, +tg.value || 2) };
    const m = x.management || {};
    S.management = { breakEven: pick(m.breakEven, ['none', 'r', 'points'], 'none'), beValue: Math.max(0, +m.beValue || 1), maxHoldMinutes: Math.max(15, parseInt(m.maxHoldMinutes, 10) || 480), maxTradesPerDay: Math.max(1, Math.min(10, parseInt(m.maxTradesPerDay, 10) || 1)) };
    const f = x.filters || {};
    S.filters = { news: pick(f.news, ['off', 'skip_day', 'after_release'], 'off'), weekdays: Array.isArray(f.weekdays) && f.weekdays.length ? f.weekdays.map(Number).filter((d) => d >= 1 && d <= 5) : [1, 2, 3, 4, 5] };
    return S;
  }
  function normalizeAI(raw) {
    const S = normalizeStrategy(raw.strategy);
    const certainty = {}; const okC = ['sure', 'guessed', 'missing'];
    Object.entries(raw.certainty || {}).forEach(([k, v]) => { if (okC.includes(v)) certainty[k] = v; });
    const questions = (Array.isArray(raw.questions) ? raw.questions : []).slice(0, 4).filter((q) => q && q.question && (q.path || (q.options || []).some((o) => o && o.set)) && Array.isArray(q.options) && q.options.length)
      .map((q) => ({ question: String(q.question), path: String(q.path || ''), options: q.options.slice(0, 4).map((o) => ({ label: String(o.label), value: o.value, set: o.set && typeof o.set === 'object' ? o.set : null })) }));
    const rd = raw.reading || {}; const arr = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, 8) : []);
    const reading = { text: arr(rd.text), screenshots: arr(rd.screenshots), relation: String(rd.relation || '') };
    const alternative = raw.alternative && typeof raw.alternative === 'object' && reading.relation === 'different' ? normalizeStrategy(raw.alternative) : null;
    const clean = (s) => String(s).trim().replace(/[.\s]+$/, '');
    return { S, summary: String(raw.summary || ''), certainty, questions, reading, alternative, unsupported: (raw.unsupported || []).map(clean).filter(Boolean).slice(0, 6), blocking: raw.blocking ? String(raw.blocking) : '' };
  }

  // Built-in parser used when the AI is not available.
  function localInterpret(text) {
    const t = (text + ' ' + [...st.checks].join(' ')).toLowerCase();
    const has = (...w) => w.some((x) => t.includes(x));
    let base = 'ifvg';
    if (has('sweep', 'liquidity') && has('fvg', 'bisi', 'sibi', 'gap') && !has('inversion', 'ifvg')) base = 'sweepfvg';
    else if (has('crt', 'candle range')) base = 'crt';
    else if (has('c1', 'c2', 'c3')) base = 'c123';
    else if (has(' ce', 'consequent', '50%') && has('inverse', 'against', 'fail')) base = 'inv4h';
    else if (has('sweep', 'pdh', 'pdl', 'liquidity') && !has('fvg', 'bisi', 'sibi', 'gap')) base = 'sweep';
    const S = normalizeStrategy(clone(TEMPLATES.find((x) => x.id === base).S));
    const certainty = { market: 'guessed', timeframes: 'guessed', session: 'guessed', zone: 'guessed', trigger: 'guessed', management: 'guessed', filters: 'guessed' };
    if (has('nasdaq', 'nas100', 'nq', 'us100', 'mnq')) { S.market = 'NAS100'; certainty.market = 'sure'; }
    if (has('gold', 'xau', 'mgc')) { S.market = 'XAUUSD'; certainty.market = 'sure'; }
    const tfm = t.match(/\b(1|5|15|30)\s*(m|min|minute)s?\b/); if (tfm) { S.trigger.tf = tfm[1] + 'm'; if (S.zone.type === 'fvg' && base === 'ifvg') S.zone.tf = tfm[1] + 'm'; certainty.timeframes = 'sure'; }
    if (/\b4\s*h/.test(t)) { if (S.zone.type === 'fvg') S.zone.tf = '4h'; else S.trigger.tf = '4h'; certainty.timeframes = 'sure'; }
    if (has('daily fvg', 'daily fair')) { S.zone.tf = 'D'; certainty.timeframes = 'sure'; }
    const stopM = t.match(/(stop|sl)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*(points|pts|point|\$|dollars)/);
    if (stopM) { S.stop = { type: 'fixed_points', value: +stopM[2] }; certainty.management = 'sure'; }
    const tpM = t.match(/(take profit|target|tp)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*(points|pts|point|\$|dollars)/);
    if (tpM) S.target = { type: 'fixed_points', value: +tpM[2] };
    const rrM = t.match(/(\d(?:\.\d)?)\s*r\b|1\s*:\s*(\d(?:\.\d)?)/); if (rrM && !tpM) S.target = { type: 'rr', value: +(rrM[1] || rrM[2]) };
    if (has('break-even', 'break even', 'breakeven')) { const b = t.match(/(break.?even)[^0-9]{0,20}(\d+)/); S.management.breakEven = 'points'; S.management.beValue = b ? +b[2] : 40; }
    if (has('news')) { S.filters.news = 'skip_day'; certainty.filters = 'sure'; }
    const sesh = []; if (has('asia')) sesh.push('asia'); if (has('london')) sesh.push('london'); if (has('9:30', '9h30', 'ny open', 'new york open')) sesh.push('nyopen'); else if (has('ny am', 'new york am', 'new york')) sesh.push('nyam'); if (has('ny pm', 'afternoon')) sesh.push('nypm');
    if (sesh.length) { S.session = sess(...sesh); certainty.session = 'sure'; }
    if (has('rsi') && S.zone.afterSweep && S.zone.afterSweep.enabled && has('divergence')) S.zone.afterSweep.rsiDivergence = true;
    const unsupported = UNSUPPORTED.filter((u) => has(u.toLowerCase().split(' ')[0])).concat(st.checks.has('Order block') ? [] : []);
    const questions = [];
    if (!stopM) questions.push({ question: 'Where does your stop loss go?', path: 'stop.type', options: [{ label: 'Beyond the zone', value: 'zone' }, { label: 'Beyond the trigger candle / sweep', value: 'trigger' }, { label: 'Fixed points', value: 'fixed_points' }] });
    if (!S.session.length && base !== 'crt') questions.push({ question: 'When do you take trades?', path: 'session', options: [{ label: 'London + NY AM', value: ['london', 'nyam'] }, { label: 'NY open 9:30–12:00', value: ['nyopen'] }, { label: 'Any time', value: [] }] });
    return { S, summary: `I understood (built-in parser, the AI is not available here): ${TEMPLATES.find((x) => x.id === base).desc} Check every block before continuing.`, certainty, questions, unsupported };
  }

  // ================================================================ 2. VALIDATE
  function ruleList() { if (st.code && st.codeInfo) return (st.codeInfo.rules || []).map((t, k) => ({ id: 'r' + k, text: t.replace(/^\d+[.)]\s*/, '') })); return describeRules(st.S); }
  function describeRules(S) {
    const out = [];
    if (S.bias.mode !== 'off') out.push({ id: 'bias', text: S.bias.mode === 'trade_with_bias' ? 'Daily bias: only trade in its direction' : 'Daily bias: the zone must agree with it' });
    if (S.zone.type === 'fvg') {
      let z = `${S.zone.direction === 'any' ? '' : S.zone.direction === 'bull' ? 'Bullish ' : 'Bearish '}FVG on ${tfL(S.zone.tf)}`;
      if (S.zone.minDisplacement > 0) z += ` with displacement ≥ ${S.zone.minDisplacement}×`;
      if (S.zone.formedFrom && S.zone.formedTo) z += `, formed ${S.zone.formedFrom}–${S.zone.formedTo}`;
      if (S.zone.pick === 'last') z += ' (last one)';
      if (S.zone.afterSweep.enabled) {
        const A = S.zone.afterSweep; const side = S.zone.direction === 'bull' ? 'low' : S.zone.direction === 'bear' ? 'high' : 'high or low';
        const lv = { prev_15m: 'the previous 15m', prev_1h: 'the previous 1H', prev_15m_1h: 'the previous 15m or 1H', prev_4h: 'the previous 4H', prev_d: 'the previous day', pdh_pdl: 'the previous day', asia: 'the Asia', london: 'the London', all: 'a PDH/PDL, Asia or London' }[A.level];
        out.push({ id: 'sweep', text: A.confirm === 'close' ? `A ${tfL(A.tf)} candle wicks beyond ${lv} ${side} and closes back inside${A.rsiDivergence ? ', with RSI divergence' : ''}` : `Price takes ${lv} ${side} (liquidity sweep)${A.rsiDivergence ? `, with RSI divergence at the sweep ${side === 'high or low' ? 'extreme' : side}` : ''}` });
        z += `, formed within ${S.zone.afterSweep.withinBars} candles after the sweep, in the reversal direction`;
      }
      out.push({ id: 'zone', text: z });
    }
    out.push({ id: 'trigger', text: TRIGGERS[S.trigger.type].text(S) });
    const entry = S.trigger.type === 'c1c2c3' && S.trigger.c3 === 'target' ? `Market entry at the C3 open${S.trigger.entryDelay ? ` + ${S.trigger.entryDelay} min` : ''}` : S.trigger.type === 'c1c2c3' && S.trigger.entryDelay > 0 ? `Market entry ${S.trigger.entryDelay} min after C3 opens` : S.trigger.type === 'c1c2c3' && S.trigger.c3 === 'sweep' ? 'Limit entry at the C2 level taken by C3' : S.trigger.type === 'fvg_retrace' ? ({ edge: 'Limit entry at the FVG edge', ce: 'Limit entry at the FVG 50%', immediate: 'Market entry at the next candle open' })[S.trigger.entryAt || 'edge'] : ['inversion', 'cisd', 'bos', 'sweep'].includes(S.trigger.type) ? 'Entry at the open of the next candle' : S.trigger.type === 'crt' ? 'Entry at the open of C3' : S.trigger.type === 'ce_touch' ? 'Entry at the 50% of the zone' : 'Entry on the break of the C2 extreme';
    out.push({ id: 'entry', text: entry + (S.session.length ? ` · ${S.session.map((s) => s.label).join(', ')}` : ' · any time') });
    const stop = { fixed_points: `SL ${S.stop.value} pts`, pct: `SL ${S.stop.value}%`, zone: 'SL beyond the zone', trigger: 'SL beyond the trigger extreme', sweep: 'SL beyond the sweep wick' }[S.stop.type];
    const tgt = { rr: `TP ${S.target.value}R`, fixed_points: `TP ${S.target.value} pts`, crt: 'TP opposite side of C1', c2: 'TP at the C2 extreme' }[S.target.type];
    const be = S.management.breakEven === 'none' ? '' : S.management.breakEven === 'r' ? ` · BE at +${S.management.beValue}R` : ` · BE at +${S.management.beValue} pts`;
    out.push({ id: 'manage', text: `${stop} · ${tgt}${be}` });
    out.push({ id: 'result', text: 'Result of the trade' });
    return out;
  }

  const sel = (path, opts, label) => `<label class="field">${label}<select data-path="${path}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(getPath(st.S, path)) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  const num = (path, label, step = 'any', extra = '') => `<label class="field">${label}<input type="number" step="${step}" data-path="${path}" data-num="1" value="${esc(getPath(st.S, path))}" ${extra}></label>`;
  const time = (path, label) => `<label class="field">${label}<input type="time" data-path="${path}" value="${esc(getPath(st.S, path) || '')}"></label>`;

  function renderValidateCode() {
    const c = st.codeInfo || {};
    $('#v-summary').innerHTML = `${c.summary ? `<p style="margin:0 0 10px">${esc(c.summary)}</p>` : ''}<ol style="margin:0;padding-left:20px;color:var(--muted)">${(c.rules || []).map((r) => `<li><span style="color:var(--text)">${esc(r.replace(/^\d+[.)]\s*/, ''))}</span></li>`).join('')}</ol>${c.assumptions && c.assumptions.length ? `<p class="note" style="margin:10px 0 0"><b>Values I chose because you did not give them:</b> ${c.assumptions.map(esc).join('; ')}</p>` : ''}${c.dry && c.dry.ok ? `<p class="note" style="margin:8px 0 0">Test run on the last 12 months: ${c.dry.n} setup${c.dry.n > 1 ? 's' : ''} found.</p>` : ''}`;
    $('#v-unsupported').innerHTML = (st.blocking ? `<div class="notice error" style="margin-bottom:10px">${esc(st.blocking)}</div>` : '') + (st.unsupported.length ? `<div class="notice" style="margin-bottom:14px"><b>Not possible with this engine/data:</b> ${st.unsupported.map(esc).join('; ')}.</div>` : '');
    const Q = st.codeQuestions || [];
    $('#v-questions-card').hidden = !Q.length;
    $('#v-questions').innerHTML = Q.map((q, k) => `<div class="q"><p>${esc(q.question)}</p><div class="chips">${q.options.map((o, j) => `<button type="button" class="chip" data-cq="${k}" data-co="${j}">${esc(o)}</button>`).join('')}</div></div>`).join('');
    $('#v-blocks').innerHTML = `<div class="card" style="grid-column:1/-1"><details><summary style="cursor:pointer;font-weight:600">Strategy code (what the engine runs)</summary><p class="note">Generated from your description. You can edit it; the chart and the backtest use exactly this code.</p><textarea id="code-edit" spellcheck="false" style="width:100%;min-height:320px;font:12px/1.5 IBM Plex Mono,monospace;padding:10px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:var(--text)">${esc(st.code)}</textarea></details>
      <p class="note" style="margin:14px 0 6px"><b>Something wrong or missing?</b> Say it in your words.</p><div style="display:flex;gap:8px;align-items:flex-end"><textarea id="code-fb" rows="2" style="flex:1;padding:8px;border:1px solid var(--line);border-radius:6px;font:inherit;background:var(--panel);color:var(--text)" placeholder="e.g. C1 is the big candle that creates the FVG, not the one after"></textarea><button class="btn" type="button" id="code-fix">Rewrite</button></div></div>`;
    document.querySelector('#screen-validate .lede').textContent = 'The AI wrote your strategy as code. The rules below say in plain words what that code does. Check them, answer the questions, or tell it what to fix.';
  }
  function renderValidate() {
    const S = st.S; if (!S) return;
    if (st.code) return renderValidateCode();
    document.querySelector('#screen-validate .lede').textContent = 'Every rule below is what the engine will execute, nothing else. Fix anything that is wrong. Amber items were guessed, red items were missing from your description.';
    const rules = describeRules(S);
    $('#v-summary').innerHTML = `${st.summary ? `<p style="margin:0 0 10px">${esc(st.summary)}</p>` : ''}<ol style="margin:0;padding-left:20px;color:var(--muted)">${rules.filter((r) => r.id !== 'result').map((r) => `<li><span style="color:var(--text)">${esc(r.text)}</span></li>`).join('')}</ol>`;
    const R = st.reading;
    if (R && (R.text.length || R.screenshots.length)) $('#v-summary').insertAdjacentHTML('beforeend', `<details class="reading" style="margin-top:12px"><summary>What I read in your material</summary>${R.text.length ? `<p class="note" style="margin:8px 0 4px"><b>Text</b></p><ul>${R.text.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}${R.screenshots.length ? `<p class="note" style="margin:8px 0 4px"><b>Screenshot${R.screenshots.length > 1 ? 's' : ''}</b></p><ul>${R.screenshots.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</details>`);
    const A = st.audit;
    const short = (s) => (s.length > 110 ? s.slice(0, 107).replace(/\s+\S*$/, '') + '…' : s);
    const auditHtml = A && A.changed && (A.added.length || A.missing.length) ? `<details class="notice reading" style="margin-bottom:10px;border-left-color:var(--bull)"><summary>Self-check corrected ${A.added.length + A.missing.length} point${A.added.length + A.missing.length > 1 ? 's' : ''} of the first reading</summary><ul style="margin-top:6px">${A.added.map((x) => `<li>Removed: ${esc(short(x))}</li>`).join('')}${A.missing.map((x) => `<li>Added: ${esc(short(x))}</li>`).join('')}</ul></details>` : '';
    const altHtml = auditHtml + (st.alternative ? `<div class="notice" style="margin-bottom:10px"><b>Your text and your screenshot describe two different setups.</b> The rules below follow ${st.altSwapped ? 'the screenshot' : 'the text'}. <button class="btn" type="button" id="use-alt" style="margin-left:8px;padding:3px 10px">Use ${st.altSwapped ? 'the text' : 'the screenshot'} instead</button></div>` : '');
    $('#v-unsupported').innerHTML = altHtml + (st.blocking ? `<div class="notice error" style="margin-bottom:10px"><b>Cannot run exactly as described:</b> ${esc(st.blocking)} The rules below are the closest version. Change them or answer the questions before you continue.</div>` : '') + (st.unsupported.length ? `<div class="notice" style="margin-bottom:14px"><b>Not supported yet:</b> ${st.unsupported.map(esc).join('; ')}. These parts are ignored by the engine. The backtest runs on the rules below only.</div>` : '');
    $('#v-questions-card').hidden = !st.questions.length;
    $('#v-questions').innerHTML = st.questions.map((q, k) => `<div class="q"><p>${esc(q.question)}</p><div class="chips">${q.options.map((o, j) => `<button type="button" class="chip" data-q="${k}" data-o="${j}" aria-pressed="${q.answered === j}">${esc(o.label)}</button>`).join('')}</div></div>`).join('');
    const C = (id) => { const c = st.certainty[id]; return c ? `<span class="cert ${c}">${c}</span>` : ''; };
    const zoneOn = S.zone.type === 'fvg';
    const trigOpts = Object.entries(TRIGGERS).filter(([, v]) => v.zone === zoneOn).map(([k, v]) => [k, v.label]);
    const blocks = [];
    blocks.push(['market', 'Market', sel('market', [['XAUUSD', 'Gold · XAUUSD'], ['NAS100', 'Nasdaq 100 · NAS100']], 'Instrument') + `<label class="field">Strategy name<input type="text" data-path="name" value="${esc(S.name)}"></label>`]);
    blocks.push(['timeframes', 'Timeframes', `<div class="row">${zoneOn ? sel('zone.tf', TF_OPTS, 'Zone timeframe') : ''}${sel('trigger.tf', TF_OPTS, 'Trigger timeframe')}</div><p class="note" style="margin:0">Daily bias is read on the Daily chart (18:00 New York open).</p>`]);
    blocks.push(['session', 'Session', `<div class="check-row">${Object.entries(SESSIONS).map(([k, s]) => `<label><input type="checkbox" data-sess="${k}" ${S.session.some((x) => x.key === k) ? 'checked' : ''}> ${s.label}</label>`).join('')}</div><div class="row" style="margin-top:8px">${(() => { const c = S.session.find((w) => w.key === 'custom'); return `<label class="field">Custom window from<input type="time" data-cust="start" value="${c ? c.start : (st._custDraft && st._custDraft.start) || ''}"></label><label class="field">to<input type="time" data-cust="end" value="${c ? c.end : (st._custDraft && st._custDraft.end) || ''}"></label>`; })()}</div><p class="note" style="margin:6px 0 0">${S.session.length ? 'Entries outside these windows are ignored.' : 'No window ticked: trades at any time.'} New York time.</p>`]);
    blocks.push(['zone', 'Context & zone', `<div class="row">${sel('zone.type', [['fvg', 'Fair value gap (FVG)'], ['none', 'No zone']], 'Zone')}${sel('bias.mode', [['off', 'Off'], ['trade_with_bias', 'Trade with daily bias'], ['zone_with_bias', 'Zone with daily bias']], 'Daily bias')}</div>` +
      (zoneOn ? `<div class="row">${sel('zone.direction', [['any', 'Both'], ['bull', 'Bullish only'], ['bear', 'Bearish only']], 'Direction')}${num('zone.minDisplacement', 'Min displacement (× avg body, 0 = off)', '0.1', 'min="0"')}</div><div class="row">${time('zone.formedFrom', 'Formed from')}${time('zone.formedTo', 'Formed before')}${sel('zone.pick', [['all', 'Every zone'], ['last', 'Last zone of the window']], 'Which zone')}</div><div class="row">${sel('zone.afterSweep.enabled', [['false', 'No'], ['true', 'Yes']], 'Must form after a liquidity sweep')}${S.zone.afterSweep.enabled ? sel('zone.afterSweep.level', [['prev_15m', 'Previous 15m high/low'], ['prev_1h', 'Previous 1H high/low'], ['prev_15m_1h', 'Previous 15m or 1H high/low'], ['prev_4h', 'Previous 4H high/low'], ['prev_d', 'Previous day high/low'], ['asia', 'Asia high/low'], ['london', 'London high/low'], ['all', 'PDH/PDL, Asia, London']], 'Level swept') : ''}</div>${S.zone.afterSweep.enabled ? `<div class="row">${sel('zone.afterSweep.tf', TF_OPTS, 'Sweep candle')}${num('zone.afterSweep.withinBars', 'FVG within N candles', '1', 'min="1"')}${sel('zone.afterSweep.rsiDivergence', [['false', 'No'], ['true', 'Yes (RSI 14)']], 'RSI divergence on the sweep')}</div><div class="row">${sel('zone.afterSweep.confirm', [['take', 'Price trades beyond the level'], ['close', 'Wick beyond, candle closes back inside']], 'A sweep means')}</div>` : ''}<div class="row">${sel('zone.expiry', [['bars', 'After N candles'], ['session', 'At the end of the session']], 'Zone expires')}${S.zone.expiry === 'bars' ? num('zone.expiryBars', 'N candles (zone TF)', '1', 'min="1"') : ''}</div>` : '<p class="note" style="margin:0">The trigger finds its own context (candle range or liquidity level).</p>')]);
    blocks.push(['trigger', 'Trigger & entry', `${sel('trigger.type', trigOpts, 'Trigger')}${S.trigger.type === 'ce_touch' ? sel('trigger.direction', [['against', 'Against the zone (inverse)'], ['with', 'With the zone (bounce)']], 'Trade direction') : ''}${S.trigger.type === 'fvg_retrace' ? sel('trigger.entryAt', [['edge', 'Limit at the near edge'], ['ce', 'Limit at the 50% (CE)'], ['immediate', 'Market, as soon as the FVG forms']], 'Entry') : ''}${S.trigger.type === 'c1c2c3' ? `${sel('trigger.sequence', [['after_fvg', 'C1 creates the FVG, C2 = next candle, C3 = the one after'], ['zone_retest', 'C2 = first candle back into the zone']], 'Candle sequence')}<div class="row">${sel('trigger.c3', [['break', 'Breaks the C2 extreme (with the trade)'], ['sweep', 'Takes the C2 extreme on the other side'], ['none', 'No condition'], ['target', 'Is the trade: enter at C3 open, target the C2 extreme']], 'C3')}${num('trigger.entryDelay', 'Entry N min after C3 opens (0 = on the level)', '1', 'min="0"')}</div>` : ''}${S.trigger.type === 'sweep' ? sel('trigger.level', [['pdh_pdl', 'Previous day high / low'], ['asia', 'Asia high / low'], ['london', 'London high / low'], ['all', 'All of them']], 'Liquidity level') : ''}<p class="note" style="margin:0">${esc(TRIGGERS[S.trigger.type].text(S))}</p>`]);
    const stopOpts = [['fixed_points', 'Fixed (points / $)'], ['pct', '% of price'], ['trigger', 'Beyond the trigger extreme']]; if (zoneOn) stopOpts.splice(2, 0, ['zone', 'Beyond the zone']); if (zoneOn && S.zone.afterSweep.enabled) stopOpts.push(['sweep', 'Beyond the sweep wick']);
    const tgtOpts = [['rr', 'Risk multiple (R)'], ['fixed_points', 'Fixed (points / $)']]; if (S.trigger.type === 'crt') tgtOpts.push(['crt', 'Opposite side of C1']); if (S.trigger.type === 'c1c2c3' && S.trigger.c3 === 'target') tgtOpts.push(['c2', 'The C2 extreme']);
    blocks.push(['management', 'Risk management', `<div class="row">${sel('stop.type', stopOpts, 'Stop loss')}${['fixed_points', 'pct'].includes(S.stop.type) ? num('stop.value', S.stop.type === 'pct' ? 'Stop (%)' : 'Stop (points)', 'any', 'min="0"') : ''}</div><div class="row">${sel('target.type', tgtOpts, 'Take profit')}${!['crt', 'c2'].includes(S.target.type) ? num('target.value', S.target.type === 'rr' ? 'Target (R)' : 'Target (points)', 'any', 'min="0"') : ''}</div><div class="row">${sel('management.breakEven', [['none', 'No break-even'], ['r', 'At +X R'], ['points', 'At +X points']], 'Break-even')}${S.management.breakEven !== 'none' ? num('management.beValue', 'X', 'any', 'min="0"') : ''}</div><div class="row"><label class="field">Max holding time (hours)<input type="number" min="0.25" step="0.25" data-path="management.maxHoldMinutes" data-hours="1" value="${S.management.maxHoldMinutes / 60}"></label>${num('management.maxTradesPerDay', 'Max trades per day', '1', 'min="1"')}</div>${S.market === 'XAUUSD' && S.stop.type === 'fixed_points' && S.stop.value >= 30 ? '<p class="note" style="margin:0;color:var(--warn)">On gold, points are dollars: a 40-point stop is $40 per ounce, much wider than on Nasdaq.</p>' : ''}`]);
    blocks.push(['filters', 'Filters', `${sel('filters.news', [['off', 'Trade through news'], ['skip_day', 'Skip NFP / CPI / FOMC days'], ['after_release', 'Wait 30 min after the release']], 'News')}<div class="check-row" style="margin-top:8px">${[1, 2, 3, 4, 5].map((d) => `<label><input type="checkbox" data-wd="${d}" ${S.filters.weekdays.includes(d) ? 'checked' : ''}> ${DOW[d]}</label>`).join('')}</div>`]);
    $('#v-blocks').innerHTML = blocks.map(([id, title, body], k) => `<section class="card block"><div class="head"><h3><b>${k + 1}</b>${title}</h3>${C(id)}</div><div class="stack">${body}</div></section>`).join('');
  }
  $('#v-blocks').addEventListener('change', (e) => {
    const S = st.S; const el = e.target;
    if (el.dataset.path) {
      let v = el.value;
      if (el.dataset.num) v = +v; if (el.dataset.hours) v = Math.round(+v * 60);
      if (v === 'true') v = true; else if (v === 'false') v = false;
      if (el.dataset.path === 'zone.afterSweep.enabled') { if (v) { S.zone.afterSweep.tf = S.zone.tf; if (!['fvg_retrace', 'bos', 'cisd', 'inversion'].includes(S.trigger.type)) S.trigger.type = 'fvg_retrace'; } else if (S.stop.type === 'sweep') S.stop.type = 'zone'; }
      setPath(S, el.dataset.path, v);
      if (el.dataset.path === 'zone.type') {
        if (v === 'none') { if (TRIGGERS[S.trigger.type].zone) S.trigger.type = 'crt'; if (S.stop.type === 'zone') S.stop.type = 'trigger'; }
        else if (!TRIGGERS[S.trigger.type].zone) S.trigger.type = 'inversion';
      }
      if (el.dataset.path === 'trigger.type' && v !== 'crt' && S.target.type === 'crt') S.target.type = 'rr';
      if (el.dataset.path === 'market') st.settings.market = v;
    }
    if (el.dataset.cust) {
      const c = S.session.find((w) => w.key === 'custom') || { key: 'custom', start: '', end: '' }; c[el.dataset.cust] = el.value;
      S.session = S.session.filter((w) => w.key !== 'custom');
      if (/^\d\d:\d\d$/.test(c.start) && /^\d\d:\d\d$/.test(c.end)) { c.label = `Custom ${c.start}–${c.end}`; S.session.push(c); }
      else { st._custDraft = c; }
    }
    if (el.dataset.sess) {
      const k = el.dataset.sess; S.session = S.session.filter((x) => x.key !== k); if (el.checked) S.session.push({ key: k, ...SESSIONS[k] });
    }
    if (el.dataset.wd) { const d = +el.dataset.wd; S.filters.weekdays = S.filters.weekdays.filter((x) => x !== d); if (el.checked) S.filters.weekdays.push(d); S.filters.weekdays.sort(); }
    renderValidate();
  });
  $('#v-unsupported').addEventListener('click', (e) => { if (!e.target.closest('#use-alt')) return;
    const a = st.alternative; st.alternative = st.S; st.S = a; st.altSwapped = !st.altSwapped; st.questions = []; renderValidate(); });
  async function codeBusy(btn, label, fn) { const old = btn.textContent; btn.disabled = true; btn.innerHTML = `<span class="spinner"></span> ${label}`; try { await fn(); } catch (e) { $('#v-unsupported').insertAdjacentHTML('afterbegin', `<div class="notice error" style="margin-bottom:10px">${esc(e.message || 'AI error')}</div>`); } finally { btn.disabled = false; btn.textContent = old; } }
  document.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-cq]');
    if (chip && st.code) { const q = st.codeQuestions[+chip.dataset.cq]; const ans = q.options[+chip.dataset.co];
      codeBusy(chip, 'Rewriting…', async () => { await reviseCode(`Answer to "${q.question}": ${ans}`); renderValidate(); }); return; }
    const fix = e.target.closest('#code-fix');
    if (fix && st.code) { const fb = ($('#code-fb').value || '').trim(); if (!fb) return; codeBusy(fix, 'Rewriting…', async () => { await reviseCode(fb); renderValidate(); }); }
  });
  document.addEventListener('change', (e) => { if (e.target.id === 'code-edit' && st.code) { st.code = e.target.value; if (st.codeInfo) st.codeInfo.code = st.code; } });
  $('#v-questions').addEventListener('click', (e) => {
    const b = e.target.closest('[data-q]'); if (!b) return;
    const q = st.questions[+b.dataset.q]; const o = q.options[+b.dataset.o];
    q.answered = +b.dataset.o;
    if (o.set) { Object.entries(o.set).forEach(([p, v]) => { if (p === 'session') st.S.session = (Array.isArray(v) ? v : [v]).filter((k) => SESSIONS[k]).map((k) => ({ key: k, ...SESSIONS[k] })); else setPath(st.S, p, v); }); st.S = normalizeStrategy(st.S); }
    else if (q.path === 'session') st.S.session = (Array.isArray(o.value) ? o.value : [o.value]).filter((k) => SESSIONS[k]).map((k) => ({ key: k, ...SESSIONS[k] }));
    else { setPath(st.S, q.path, o.value); st.S = normalizeStrategy(st.S); }
    renderValidate();
  });
  $('#validate-btn').addEventListener('click', runSketch);
  function runEngine(D, m, range) {
    if (!st.code) return E.run(D, st.S, m, range);
    const ec = $('#code-edit'); if (ec) st.code = ec.value;
    const r = CodeEngine.run(D, st.code, range);
    if (r.error) throw new Error(`Strategy code error: ${r.error.message} (at ${fmtT(r.error.at)}). Use "Rewrite" with this message.`);
    return { trades: r.trades, zones: [], funnel: null };
  }
  async function runSketch() {
    store.set('strategy', st.S);
    const btn = $('#validate-btn'); btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Finding an example…';
    try {
      const m = st.S.market; const D = await loadMarket(m);
      await new Promise((r) => setTimeout(r, 20));
      const range = { from: E.dateToMin('2024-01-02'), to: E.dateToMin('2025-01-01') };
      const res = runEngine(D, m, range);
      const acct = E.applyAccount(res.trades, m, { instrument: 'cfd', cfdValue: 1, spread: 0, balance: 10000, sizeMode: 'fixed', size: 1 });
      st.result = { ...res, range, market: m, D }; st.acct = acct;
      st.mode = 'sketch';
      const firstWin = acct.trades.findIndex((t) => t.R > 0.5);
      st.sketchIdx = firstWin >= 0 ? firstWin : 0;
      st.sketchTf = null;
      try { saveCurrent(); } catch (e) { /* saving is best effort */ }
      unlock('sketch'); go('sketch');
    } catch (e) {
      $('#v-unsupported').insertAdjacentHTML('afterbegin', `<div class="notice error" style="margin-bottom:10px">${esc(e.message || 'Drawing failed.')} Reload the page and try again.</div>`);
    } finally { btn.disabled = false; btn.textContent = 'Looks good, draw my setup'; }
  }

  // ================================================================ 3. SETUP
  function renderSetup() {
    const s = st.settings, M = E.MARKETS[s.market];
    $('#s-market').value = s.market; $('#s-from').value = s.from; $('#s-to').value = s.to;
    $('#s-balance').value = s.balance; $('#s-size').value = s.size; $('#s-risk').value = s.riskPct; $('#s-force').checked = !!s.forceOne;
    $('#s-maxsize').value = s.maxSize || '';
    $$('#s-instrument button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === s.instrument));
    $$('#s-sizemode button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === s.sizeMode));
    const fut = s.instrument === 'futures';
    $('#row-futures').hidden = !fut; $('#row-cfd').hidden = fut; $('#row-force').hidden = !(fut && s.sizeMode === 'risk');
    $('#f-cfdvalue').hidden = s.market !== 'NAS100';
    $('#s-cfdvalue').value = String(s.cfdValue);
    $('#s-contract').innerHTML = ['micro', 'mini'].map((k) => `<option value="${k}" ${s.contract === k ? 'selected' : ''}>${M.futures[k].sym} · ${k === 'micro' ? 'micro' : s.market === 'NAS100' ? 'mini' : 'standard'} · $${M.futures[k].value} per ${s.market === 'NAS100' ? 'point' : '$1'}</option>`).join('');
    if (s.commission === null || s._commFor !== s.market + s.contract) { s.commission = M.futures[s.contract].comm; s._commFor = s.market + s.contract; }
    $('#s-commission').value = s.commission; $('#s-slip').value = s.slipTicks;
    if (s.spread === null || s._spreadFor !== s.market) { s.spread = M.spread; s._spreadFor = s.market; }
    $('#s-spread').value = s.spread;
    $('#f-size').hidden = s.sizeMode !== 'fixed'; $('#f-risk').hidden = s.sizeMode !== 'risk';
    $('#size-label').textContent = fut ? `Contracts (${M.futures[s.contract].sym})` : 'Lots';
    $('#s-size').step = fut ? '1' : '0.01'; $('#s-size').min = fut ? '1' : '0.01';
    if (fut && s.size < 1) { s.size = 1; $('#s-size').value = 1; }
    if (!fut && s.size >= 1 && s._wasFut) { s.size = 0.01; $('#s-size').value = 0.01; }
    s._wasFut = fut;
    const val = fut ? M.futures[s.contract].value : (s.market === 'NAS100' ? s.cfdValue : M.cfdValue);
    const unit = fut ? M.futures[s.contract].sym : 'lot';
    $('#setup-summary').innerHTML = `<dt>Strategy</dt><dd>${esc(st.S ? st.S.name : '—')}</dd><dt>Market</dt><dd>${M.name}</dd><dt>Period</dt><dd>${s.from} → ${s.to}</dd><dt>Account</dt><dd>${fmtUSD(+s.balance)}</dd><dt>Value</dt><dd>$${(val * (s.sizeMode === 'fixed' ? s.size : 1)).toLocaleString('en-US')} per ${s.market === 'NAS100' ? 'point' : '$1 move'}${s.sizeMode === 'fixed' ? ` (${s.size} ${unit})` : ` per ${unit}`}</dd><dt>Sizing</dt><dd>${s.sizeMode === 'fixed' ? `${s.size} ${unit} fixed` : `${s.riskPct}% risk per trade`}</dd><dt>Costs</dt><dd>${fut ? `$${s.commission}/contract + ${s.slipTicks} tick` : `spread ${s.spread}`}</dd>`;
    if (st.S && st.S.market !== s.market) $('#setup-msg').innerHTML = `<div class="notice info">Your rules were written for ${E.MARKETS[st.S.market].name}. Fixed point values (stop, target, break-even) keep the same numbers on ${M.name}.</div>`;
    else $('#setup-msg').innerHTML = '';
  }
  function readSetup() {
    const s = st.settings;
    s.market = $('#s-market').value; s.from = $('#s-from').value; s.to = $('#s-to').value; s.balance = Math.max(100, +$('#s-balance').value || 10000);
    s.size = Math.max(0.01, +$('#s-size').value || 0.01); s.riskPct = Math.max(0.05, +$('#s-risk').value || 0.5);
    s.cfdValue = +$('#s-cfdvalue').value; s.spread = Math.max(0, +$('#s-spread').value || 0); s.contract = $('#s-contract').value || s.contract;
    s.commission = Math.max(0, +$('#s-commission').value || 0); s.slipTicks = Math.max(0, parseInt($('#s-slip').value, 10) || 0);
    s.forceOne = $('#s-force').checked; s.maxSize = +$('#s-maxsize').value || null;
    store.set('settings', s); renderSetup();
  }
  $('#screen-setup').addEventListener('change', (e) => { if (e.target.closest('input,select')) readSetup(); });
  $('#s-instrument').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; st.settings.instrument = b.dataset.v; renderSetup(); });
  $('#s-sizemode').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; st.settings.sizeMode = b.dataset.v; renderSetup(); });

  async function loadMarket(m) {
    if (st.data[m]) return st.data[m];
    if (!(window.__MKT && window.__MKT[m])) {
      await new Promise((res, rej) => { const s = document.createElement('script'); s.src = `data/${m.toLowerCase()}.js`; s.onload = res; s.onerror = () => rej(new Error('Could not load market data')); document.head.appendChild(s); });
    }
    st.data[m] = await E.decodeMarket(window.__MKT[m], E.MARKETS[m].scale);
    return st.data[m];
  }

  $('#run-btn').addEventListener('click', runBacktest);
  async function runBacktest() {
    readSetup();
    const s = st.settings; const btn = $('#run-btn'); const bar = $('#run-progress'); const status = $('#run-status');
    if (s.from >= s.to) { $('#setup-msg').innerHTML = '<div class="notice error">The end date must be after the start date.</div>'; return; }
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Running…'; bar.style.width = '15%'; status.textContent = 'Loading 1-minute data…';
    try {
      const D = await loadMarket(s.market);
      bar.style.width = '55%'; status.textContent = 'Applying your rules minute by minute…';
      await new Promise((r) => setTimeout(r, 30));
      const t0 = performance.now();
      const range = { from: E.dateToMin(s.from), to: E.dateToMin(s.to) + 1440 };
      const res = runEngine(D, s.market, range);
      const acct = E.applyAccount(res.trades, s.market, { instrument: s.instrument, cfdValue: s.cfdValue, spread: s.spread, contract: s.contract, commission: s.commission, slipTicks: s.slipTicks, balance: s.balance, sizeMode: s.sizeMode, size: s.size, riskPct: s.riskPct, forceOne: s.forceOne, maxSize: s.maxSize });
      st.result = { ...res, range, market: s.market, D, ms: performance.now() - t0 };
      st.acct = acct;
      try { const T = acct.trades.filter((t) => !t.skipped); const tot = T.reduce((x, t) => x + t.R, 0); saveCurrent({ lastRun: { n: T.length, wr: T.length ? Math.round((T.filter((t) => t.R > 0).length / T.length) * 1000) / 10 : 0, total: Math.round(tot * 100) / 100, from: s.from, to: s.to, market: s.market } }); } catch (e) { /* best effort */ }
      bar.style.width = '100%'; status.textContent = `${acct.trades.filter((t) => !t.skipped).length} trades found in ${Math.round(st.result.ms)} ms.`;
      unlock('results'); unlock('replay');
      st.replay.tf = st.S.zone.type === 'fvg' && ['1m', '5m', '15m', '30m', '1h'].includes(st.S.zone.tf) ? st.S.zone.tf : st.S.trigger.tf;
      if (E.TF[st.replay.tf].size > 240) st.replay.tf = '1h';
      st.replay.initialized = false;
      setTimeout(() => go('replay'), 250);
    } catch (err) {
      $('#setup-msg').innerHTML = `<div class="notice error">${esc(err.message || 'The backtest failed.')} Reload the page and try again.</div>`;
    } finally { btn.disabled = false; btn.textContent = 'Run backtest'; setTimeout(() => { bar.style.width = '0'; }, 1500); }
  }

  // ================================================================ SHARED SETUP RENDERER
  // One drawing model for the sketch and the replay. Rules:
  //  - only ONE trade is drawn at a time;
  //  - prices (entry, SL, TP) live on the price axis, never as floating text;
  //  - on the chart: shapes + small numbered badges that match the rule list;
  //  - details disappear when zoomed out, so the chart never turns into a mess;
  //  - everything is a series primitive: repainted by the chart on every pan/zoom.
  const rgba = (hex, a) => { const h = hex.replace('#', ''); const n = parseInt(h.length === 3 ? h.split('').map((x) => x + x).join('') : h, 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
  const skNumbers = () => { if (st.code) return {}; const ids = describeRules(st.S).filter((r) => r.id !== 'result').map((r) => r.id); const m = {}; ids.forEach((id, k) => { m[id] = k + 1; }); return m; };
  const OUT_SHORT = { 'Take profit': 'TP', 'Stop loss': 'SL', 'Break-even': 'BE', Ambiguous: '0', 'Time exit': 'Exit', 'End of period': 'End' };

  function buildGeo(D, B, tr, L, curT, opts = {}) {
    const NUM = skNumbers(), S = st.S, up = tr.dir === 1;
    const g = { boxes: [], segs: [], marks: [], badges: [], tags: [] }; const prices = [];
    const lc = L(curT);
    if (tr.custom) for (const d of tr.custom.drawings || []) {
      // drawings written by the strategy code, in the trader's words
      const t = d.t !== undefined ? d.t : d.t0; if (t === undefined || t > curT) continue;
      if (d.kind === 'box' && d.top > 0 && d.bot > 0) { prices.push(d.top, d.bot); g.boxes.push({ l1: L(d.t0), l2: Math.max(L(d.t0), Math.min(L(d.t1), lc)), p1: d.top, p2: d.bot, c: 'accent', a: 0.15, stroke: true }); if (d.text) g.tags.push({ text: d.text, l: L(d.t0), p: Math.max(d.top, d.bot), dy: -9, c: 'accent' }); }
      else if (d.kind === 'line' && d.price > 0) { prices.push(d.price); g.segs.push({ l1: L(d.t0), l2: Math.max(L(d.t0), Math.min(L(d.t1), lc)), p: d.price, c: 'accent', dash: [5, 4], w: 1.25 }); if (d.text) g.tags.push({ text: d.text, l: L(d.t0), p: d.price, dy: up ? 12 : -12, c: 'accent' }); }
      else if (d.kind === 'mark' && d.price > 0) { g.marks.push({ kind: 'ring', l: L(d.t), p: d.price, dy: 0, c: 'accent' }); if (d.text) g.tags.push({ text: d.text, l: L(d.t), p: d.price, dy: 16, c: 'accent', center: true, always: true }); }
      else if (d.kind === 'label' && d.text) { const k = E.barAt(B, d.t); if (k >= 0) g.tags.push({ text: d.text, l: L(B.s[k]), p: B.h[k], dy: -14, c: 'text', center: true, always: true }); }
    }
    if (tr.sweep && tr.sweep.tEnd <= curT) {
      const s = tr.sweep; prices.push(s.price);
      g.segs.push({ l1: L(s.t0), l2: L(s.t), p: s.price, c: 'accent', dash: [5, 4], w: 1.25 });
      g.marks.push({ kind: 'ring', l: L(s.tx || s.t), p: s.ext, dy: up ? 9 : -9, c: 'accent' });
      g.badges.push({ n: NUM.sweep, l: L(s.tx || s.t), p: s.ext, dx: 0, dy: up ? 27 : -27 });
      g.tags.push({ text: s.name, l: L(s.t0), p: s.price, dy: up ? 12 : -12, c: 'accent' });
      if (s.div && s.tf === B.tf && s.divFrom !== undefined) g.div = { l1: L(s.divFrom), l2: L(s.divTo || s.t), p1: s.divP, p2: s.ext, r1: s.rsiM, r2: s.rsiK };
    }
    if (tr.level && tr.level.t0 <= curT) { prices.push(tr.level.price); g.segs.push({ l1: L(tr.level.t0), l2: Math.min(L(tr.entryT), lc), p: tr.level.price, c: 'accent', dash: [5, 4], w: 1.25 }); }
    if (tr.zone && tr.zone.ready <= curT) {
      const z = tr.zone; prices.push(z.top, z.bot);
      const zEnd = Math.max(L(z.t0) + 1, Math.min(L(tr.entryT), L(z.end), lc));
      g.boxes.push({ l1: L(z.t0), l2: zEnd, p1: z.top, p2: z.bot, c: 'accent', a: 0.15, stroke: true });
      if (['ce_touch', 'inversion'].includes(S.trigger.type) || (S.trigger.type === 'fvg_retrace' && S.trigger.entryAt === 'ce')) g.segs.push({ l1: L(z.t0), l2: zEnd, p: z.ce, c: 'accent', dash: [2, 3], w: 1, a: 0.7 });
      const hi = Math.max(z.top, z.bot);
      g.badges.push({ n: NUM.zone, l: L(z.t0), p: (z.top + z.bot) / 2, dx: -12, dy: 0 });
      g.tags.push({ text: `${tr.trigLabel === 'Inversion' && tr.trigT <= curT ? 'IFVG' : z.kind} ${tfL(z.tf)}`, l: L(z.t0), p: hi, dy: -9, c: 'accent' });
    }
    if (!tr.custom && S.trigger.type === 'c1c2c3' && tr.c2T !== undefined && B.tf === S.zone.tf) {
      // name the three candles of the pattern, like a trader would on the chart
      const k2 = E.barAt(B, tr.c2T);
      [[k2 - 1, 'C1'], [k2, 'C2'], [k2 + 1, 'C3']].forEach(([q, txt]) => { if (q < 0 || q >= B.n || B.s[q] > curT) return; g.tags.push({ text: txt, l: L(B.s[q]), p: up ? B.l[q] : B.h[q], dy: up ? 14 : -14, c: 'text', center: true, always: true }); });
    }
    if (tr.trigT <= curT) {
      const bi = E.barAt(B, tr.trigT), k = L(tr.trigT), p = up ? B.l[bi] : B.h[bi];
      g.marks.push({ kind: 'tri', l: k, p, dy: up ? 11 : -11, up, c: 'accent' });
      g.badges.push({ n: NUM.trigger, l: k, p, dx: 0, dy: up ? 28 : -28 });
    }
    if (tr.entryT <= curT) {
      const eL = L(tr.entryT); let xL = Math.min(L(tr.exitT), lc); if (opts.minWidth) xL = Math.max(xL, eL + opts.minWidth); xL = Math.max(xL, eL + 1);
      const beL = tr.beT && tr.beT <= curT ? Math.max(eL + 1, Math.min(L(tr.beT), xL)) : xL;
      prices.push(tr.entry, tr.sl, tr.tp);
      g.boxes.push({ l1: eL, l2: xL, p1: tr.entry, p2: tr.tp, c: 'bull', a: 0.13 });
      g.boxes.push({ l1: eL, l2: beL, p1: tr.entry, p2: tr.sl, c: 'bear', a: 0.13 });
      g.segs.push({ l1: eL, l2: xL, p: tr.tp, c: 'bull', w: 1.5 });
      g.segs.push({ l1: eL, l2: beL, p: tr.sl, c: 'bear', w: 1.5 });
      if (beL < xL) g.segs.push({ l1: beL, l2: xL, p: tr.entry, c: 'bear', w: 1.5, dash: [4, 3] });
      g.segs.push({ l1: eL, l2: xL, p: tr.entry, c: 'muted', w: 1 });
      g.marks.push({ kind: 'entry', l: eL, p: tr.entry, up, c: up ? 'bull' : 'bear' });
      g.badges.push({ n: NUM.entry, l: eL, p: tr.entry, dx: -22, dy: 0 });
      g.badges.push({ n: NUM.manage, l: beL, p: tr.sl, dx: 14, dy: 0 });
      if (tr.exitT <= curT) {
        const c = tr.R > 0.01 ? 'bull' : tr.R < -0.01 ? 'bear' : 'muted';
        g.marks.push({ kind: 'exit', l: L(tr.exitT), p: tr.exit, c, text: OUT_SHORT[tr.outcome] || '' });
      }
      g.levels = true;
    }
    if (NUM.bias) { const bv = E.biasAt(D, tr.zone ? tr.zone.ready : tr.trigT); g.bias = { n: NUM.bias, text: `Daily bias: ${bv === 1 ? 'bullish' : bv === -1 ? 'bearish' : 'neutral'}` }; }
    if (prices.length) { g.pMin = Math.min(...prices); g.pMax = Math.max(...prices); }
    const ls = [...g.boxes.flatMap((b) => [b.l1, b.l2]), ...g.segs.flatMap((s) => [s.l1, s.l2])]; g.lMin = Math.min(...ls); g.lMax = Math.max(...ls);
    return g;
  }

  function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }

  // Pane chrome for an oscillator: its name, and the RSI side of a divergence.
  class PanePrimitive {
    constructor(owner, d, s) { this.o = owner; this.d = d; this.s = s; const self = this;
      this._v = [{ zOrder: () => 'top', renderer: () => ({ draw: (t) => t.useMediaCoordinateSpace((m) => self.paint(m.context)) }) }]; }
    attached(p) { this.req = p.requestUpdate; } detached() { this.req = null; } updateAllViews() {} paneViews() { return this._v; }
    paint(ctx) {
      ctx.font = '500 11px IBM Plex Mono, monospace'; ctx.textBaseline = 'middle'; ctx.fillStyle = this.d.color; ctx.fillText(this.d.label, 8, 12);
      const g = this.o.geo; if (this.d.id !== 'rsi' || !g || !g.div) return;
      const ts = this.o.chart.timeScale(); const x1 = ts.logicalToCoordinate(g.div.l1), x2 = ts.logicalToCoordinate(g.div.l2);
      const y1 = this.s.priceToCoordinate(g.div.r1), y2 = this.s.priceToCoordinate(g.div.r2); if ([x1, x2, y1, y2].some((v) => v === null)) return;
      ctx.strokeStyle = this.d.color; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(x1, y1, 3, 0, Math.PI * 2); ctx.arc(x2, y2, 3, 0, Math.PI * 2); ctx.fillStyle = this.d.color; ctx.fill();
      if (ts.options().barSpacing >= 5) { ctx.font = '600 10px IBM Plex Mono, monospace'; ctx.fillText('Divergence', x2 + 7, y2); }
    }
  }

  // BOS / CHoCH and order blocks of the chart timeframe (only candles closed up to the current replay point)
  function paintStructureImpl(ctx) {
    const o = this.o, on = indState(); if (!(on.ms || on.ob) || !o.B || !st.result) return;
    const B = o.B, k0 = o.k0 || 0, kL = o.kLast !== undefined ? o.kLast : B.n - 1;
    const ts = o.chart.timeScale(), vr = ts.getVisibleLogicalRange(); if (!vr) return;
    const X = (k) => ts.logicalToCoordinate(k - k0), Y = (p) => o.series.priceToCoordinate(p);
    const from = k0 + Math.floor(vr.from) - 60, to = Math.min(kL, k0 + Math.ceil(vr.to));
    const C = o.colors; const sp = ts.options().barSpacing;
    ctx.save(); ctx.font = '600 9.5px IBM Plex Mono, monospace'; ctx.textBaseline = 'middle';
    if (on.ob) for (const z of CodeEngine.obList(st.result.D, B.tf)) {
      const kb = E.barAt(B, z.t), kBreak = E.barAt(B, z.breakT); if (kBreak > kL || kBreak < from || kb > to) continue;
      let kEnd = Math.min(kL, kBreak + 20); for (let q = kBreak + 1; q <= kEnd; q++) if (z.dir === 1 ? B.c[q] < z.bot : B.c[q] > z.top) { kEnd = q; break; } // ends when a candle closes through it
      const x1 = X(kb), x2 = X(kEnd), y1 = Y(z.top), y2 = Y(z.bot); if ([x1, x2, y1, y2].some((v) => v === null)) continue;
      ctx.fillStyle = rgba(z.dir === 1 ? C.bull : C.bear, 0.12); ctx.fillRect(x1 - sp * 0.4, Math.min(y1, y2), x2 - x1 + sp * 0.8, Math.abs(y2 - y1));
      ctx.strokeStyle = rgba(z.dir === 1 ? C.bull : C.bear, 0.5); ctx.lineWidth = 1; ctx.strokeRect(x1 - sp * 0.4, Math.min(y1, y2), x2 - x1 + sp * 0.8, Math.abs(y2 - y1));
      if (sp >= 4) { ctx.fillStyle = rgba(z.dir === 1 ? C.bull : C.bear, 0.95); ctx.fillText('OB', x1 - sp * 0.4 + 3, Math.min(y1, y2) + 7); }
    }
    if (on.ms) for (const e of CodeEngine.structureList(st.result.D, B.tf)) {
      if (e.k > kL || e.k < from || e.swingK > to) continue;
      const x1 = X(e.swingK), x2 = X(e.k), y = Y(e.level); if (x1 === null || x2 === null || y === null) continue;
      const col = e.dir === 1 ? C.bull : C.bear; ctx.strokeStyle = rgba(col, 0.85); ctx.lineWidth = 1; ctx.setLineDash(e.type === 'CHoCH' ? [4, 3] : []);
      ctx.beginPath(); ctx.moveTo(x1, Math.round(y) + 0.5); ctx.lineTo(x2, Math.round(y) + 0.5); ctx.stroke(); ctx.setLineDash([]);
      if (sp >= 3) { const w = ctx.measureText(e.type).width; ctx.fillStyle = col; ctx.fillText(e.type, (x1 + x2) / 2 - w / 2, y + (e.dir === 1 ? -7 : 8)); }
    }
    ctx.restore();
  }
  class SetupPrimitive {
    paintStructure(ctx) { paintStructureImpl.call(this, ctx); }
    constructor(owner) { this.o = owner; const self = this;
      this._v = [['bottom', 'b'], ['top', 't']].map(([z, layer]) => ({ zOrder: () => z, renderer: () => ({ draw: (t) => t.useMediaCoordinateSpace((s) => self.paint(s.context, s.mediaSize, layer)) }) }));
    }
    attached(p) { this.req = p.requestUpdate; }
    detached() { this.req = null; }
    updateAllViews() {}
    paneViews() { return this._v; }
    autoscaleInfo(from, to) {
      const g = this.o.geo; if (!g || g.pMin === undefined || g.lMax < from || g.lMin > to) return null;
      return { priceRange: { minValue: g.pMin, maxValue: g.pMax } };
    }
    paint(ctx, size, layer) {
      const o = this.o, g = o.geo;
      if (layer === 't') this.paintStructure(ctx);
      if (!g) return;
      const ts = o.chart.timeScale(), ser = o.series, C = o.colors;
      const X = (l) => ts.logicalToCoordinate(l), Y = (p) => ser.priceToCoordinate(p);
      const sp = ts.options().barSpacing, half = Math.max(1, sp * 0.42);
      const detail = sp >= 3, text = sp >= 5;
      if (layer === 'b') {
        for (const b of g.boxes) {
          const x1 = X(b.l1), x2 = X(b.l2), y1 = Y(b.p1), y2 = Y(b.p2); if ([x1, x2, y1, y2].some((v) => v === null)) continue;
          const L = x1 - half, W = Math.max(2, x2 + half - L), T = Math.min(y1, y2), H = Math.max(1, Math.abs(y2 - y1));
          ctx.fillStyle = rgba(C[b.c], b.a); ctx.fillRect(L, T, W, H);
          if (b.stroke) { ctx.strokeStyle = rgba(C[b.c], 0.85); ctx.lineWidth = 1; ctx.strokeRect(Math.round(L) + 0.5, Math.round(T) + 0.5, Math.max(1, Math.round(W) - 1), Math.max(1, Math.round(H) - 1)); }
        }
        return;
      }
      for (const s of g.segs) {
        const x1 = X(s.l1), x2 = X(s.l2), y = Y(s.p); if (x1 === null || x2 === null || y === null) continue;
        ctx.strokeStyle = rgba(C[s.c], s.a || 1); ctx.lineWidth = s.w || 1.5; ctx.setLineDash(s.dash || []);
        ctx.beginPath(); ctx.moveTo(x1 - half, Math.round(y) + 0.5); ctx.lineTo(x2 + half, Math.round(y) + 0.5); ctx.stroke(); ctx.setLineDash([]);
      }
      for (const m of g.marks) {
        const x = X(m.l), y0 = Y(m.p); if (x === null || y0 === null) continue;
        const col = C[m.c]; ctx.fillStyle = col; ctx.strokeStyle = col; ctx.lineWidth = 2;
        if (m.kind === 'ring') { if (!detail) continue; ctx.beginPath(); ctx.arc(x, y0 + m.dy, 5, 0, Math.PI * 2); ctx.stroke(); }
        else if (m.kind === 'tri') { if (!detail) continue; const y = y0 + m.dy, d = m.up ? 1 : -1; ctx.beginPath(); ctx.moveTo(x - 5, y + 4 * d); ctx.lineTo(x + 5, y + 4 * d); ctx.lineTo(x, y - 4 * d); ctx.closePath(); ctx.fill(); }
        else if (m.kind === 'entry') { ctx.beginPath(); ctx.moveTo(x - half - 9, y0 - 5); ctx.lineTo(x - half - 1, y0); ctx.lineTo(x - half - 9, y0 + 5); ctx.closePath(); ctx.fill(); }
        else if (m.kind === 'exit') {
          ctx.beginPath(); ctx.arc(x, y0, 5, 0, Math.PI * 2); ctx.fillStyle = C.panel; ctx.fill(); ctx.lineWidth = 2.5; ctx.stroke();
          if (text && m.text) { ctx.font = '600 10px IBM Plex Mono, monospace'; ctx.textBaseline = 'middle'; const w = ctx.measureText(m.text).width + 8;
            ctx.fillStyle = col; roundRect(ctx, x + 9, y0 - 8, w, 16, 3); ctx.fill(); ctx.fillStyle = '#fff'; ctx.fillText(m.text, x + 13, y0 + 0.5); }
        }
      }
      if (text) {
        ctx.font = '500 10.5px IBM Plex Mono, monospace'; ctx.textBaseline = 'middle';
        for (const t of g.tags) {
          const x = X(t.l), y = Y(t.p); if (x === null || y === null) continue;
          ctx.fillStyle = rgba(C[t.c], 0.95); if (t.center) { const w = ctx.measureText(t.text).width; ctx.font = '600 11px IBM Plex Mono, monospace'; ctx.fillText(t.text, x - w / 2, y + t.dy); ctx.font = '500 10.5px IBM Plex Mono, monospace'; } else ctx.fillText(t.text, x - half + 4, y + t.dy + (t.inside ? 18 : 0));
        }
      }
      if (detail) {
        const placed = [];
        ctx.font = '600 10px IBM Plex Mono, monospace'; ctx.textBaseline = 'middle';
        for (const b of g.badges) {
          if (!b.n) continue; let x = X(b.l), y = Y(b.p); if (x === null || y === null) continue;
          x += b.dx - (b.dx < 0 ? half : 0); y += b.dy;
          let guard = 0; while (placed.some(([px, py]) => Math.hypot(px - x, py - y) < 17) && guard++ < 4) x -= 17;
          placed.push([x, y]);
          ctx.fillStyle = C.accent; ctx.beginPath(); ctx.arc(x, y, 7.5, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = C.ink; const w = ctx.measureText(String(b.n)).width; ctx.fillText(String(b.n), x - w / 2, y + 0.5);
        }
      }
      if (g.div) {
        const x1 = X(g.div.l1), x2 = X(g.div.l2), y1 = Y(g.div.p1), y2 = Y(g.div.p2);
        ctx.strokeStyle = rgba(C.accent, 0.9); ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
        if (x1 !== null && x2 !== null && y1 !== null && y2 !== null) { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); }
        ctx.setLineDash([]);
      }
      if (g.bias) {
        ctx.font = '500 12px IBM Plex Sans, sans-serif'; ctx.textBaseline = 'middle'; const tw = ctx.measureText(g.bias.text).width; const x = 10, y = 34, w = tw + 34, h = 22;
        ctx.fillStyle = C.panel; ctx.strokeStyle = C.line; ctx.lineWidth = 1; roundRect(ctx, x + 0.5, y + 0.5, w, h, 4); ctx.fill(); ctx.stroke();
        ctx.fillStyle = C.accent; ctx.beginPath(); ctx.arc(x + 12, y + h / 2 + 0.5, 7.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = C.ink; ctx.font = '600 10px IBM Plex Mono, monospace'; const nw = ctx.measureText(String(g.bias.n)).width; ctx.fillText(String(g.bias.n), x + 12 - nw / 2, y + h / 2 + 1);
        ctx.fillStyle = C.text; ctx.font = '500 12px IBM Plex Sans, sans-serif'; ctx.fillText(g.bias.text, x + 25, y + h / 2 + 1);
      }
    }
  }

  // base: chart + candles + primitive + price-axis tags for entry/SL/TP
  const INDICATORS = [
    { id: 'rsi', label: 'RSI 14', pane: true, color: '#7e57c2', range: [0, 100], levels: [70, 30] },
    { id: 'atr', label: 'ATR 14', pane: true, color: '#00897b' },
    { id: 'ema20', label: 'EMA 20', color: '#2962ff' },
    { id: 'ema50', label: 'EMA 50', color: '#f57c00' },
    { id: 'sma200', label: 'SMA 200', color: '#9e9e9e' },
    { id: 'ms', label: 'BOS / CHoCH', color: '#455a64', overlay: true },
    { id: 'ob', label: 'Order blocks', color: '#8d6e63', overlay: true },
  ];
  const IND_BY = Object.fromEntries(INDICATORS.map((d) => [d.id, d]));
  function indState() {
    if (!st.ind) { st.ind = store.get('indicators') || {}; }
    if (st.S && st.S.zone && st.S.zone.afterSweep && st.S.zone.afterSweep.enabled && st.S.zone.afterSweep.rsiDivergence && st.ind.rsi === undefined) st.ind.rsi = true;
    return st.ind;
  }
  function indToolbar(sel) {
    const s = indState();
    $(sel).innerHTML = INDICATORS.map((d) => `<button type="button" data-ind="${d.id}" aria-pressed="${!!s[d.id]}"><i style="background:${d.color}"></i>${d.label}</button>`).join('');
  }
  function toggleInd(id) { const s = indState(); s[id] = !s[id]; store.set('indicators', s);
    $$('[data-ind]').forEach((b) => b.setAttribute('aria-pressed', String(!!s[b.dataset.ind])));
    if (st.sketchView && st.step === 'sketch') showExample(st.sketchIdx);
    if (st.replay && st.replay.views && st.step === 'replay') st.replay.views.forEach((v) => v.render(false, true)); }
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-ind]'); if (b) toggleInd(b.dataset.ind); });

  class BaseChart {
    initChart(host, extra) {
      this.chart = LightweightCharts.createChart(host, Object.assign({ autoSize: true,
        crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
        rightPriceScale: { scaleMargins: { top: 0.1, bottom: 0.1 } },
        localization: { priceFormatter: (p) => fmtP(p) } }, extra));
      this.chart.applyOptions({ layout: { panes: { separatorColor: cssVar('--line'), separatorHoverColor: cssVar('--line'), enableResize: true } } });
      this.series = this.chart.addSeries(LightweightCharts.CandlestickSeries, { borderVisible: false, priceLineVisible: false, lastValueVisible: false });
      this.markers = LightweightCharts.createSeriesMarkers(this.series, []);
      this.prim = new SetupPrimitive(this); this.series.attachPrimitive(this.prim);
      this.lines = []; this.applyColors();
    }
    applyColors() {
      const bull = cssVar('--bull'), bear = cssVar('--bear');
      this.colors = { bull, bear, accent: cssVar('--accent'), text: cssVar('--text'), muted: cssVar('--muted'), panel: cssVar('--panel'), line: cssVar('--line'), ink: cssVar('--accent-ink') || '#fff' };
      this.chart.applyOptions({ layout: { background: { color: cssVar('--chart-bg') }, textColor: cssVar('--muted'), fontFamily: 'IBM Plex Mono, monospace' },
        grid: { vertLines: { color: cssVar('--chart-grid') }, horzLines: { color: cssVar('--chart-grid') } },
        rightPriceScale: { borderColor: cssVar('--line') }, timeScale: { borderColor: cssVar('--line') } });
      this.series.applyOptions({ upColor: bull, downColor: bear, wickUpColor: bull, wickDownColor: bear });
      if (this._levelsFor) { const t = this._levelsFor; this._levelsFor = null; this.setLevels(t); }
      if (this.prim.req) this.prim.req();
    }
    setLevels(tr) {
      if (this._levelsFor === tr) return; this._levelsFor = tr;
      this.lines.forEach((l) => this.series.removePriceLine(l)); this.lines = [];
      if (!tr) return;
      const C = this.colors; const mk = (price, color, title) => this.lines.push(this.series.createPriceLine({ price, color, title, lineVisible: false, axisLabelVisible: true, lineWidth: 1 }));
      mk(tr.tp, C.bull, 'TP'); mk(tr.sl, C.bear, 'SL'); mk(tr.entry, C.muted, tr.dir === 1 ? 'Long' : 'Short');
    }
    repaint() { if (this.prim.req) this.prim.req(); }
    // Indicators: overlays on the price chart, oscillators in their own panes under it.
    // Values only for completed candles: nothing from the future is shown.
    syncIndicators(B, k0, kLast, full) {
      const on = indState(); this.indS = this.indS || {};
      const key = INDICATORS.filter((d) => !d.overlay).map((d) => +!!on[d.id]).join('');
      if (key !== this._indSet) {
        Object.values(this.indS).forEach((s) => this.chart.removeSeries(s)); this.indS = {};
        let pane = 1;
        for (const d of INDICATORS) {
          if (!on[d.id] || d.overlay) continue;
          const s = this.chart.addSeries(LightweightCharts.LineSeries, { color: d.color, lineWidth: d.pane ? 1.5 : 1.25, priceLineVisible: false, lastValueVisible: !!d.pane, crosshairMarkerVisible: false,
            autoscaleInfoProvider: d.range ? () => ({ priceRange: { minValue: d.range[0], maxValue: d.range[1] } }) : undefined,
            priceFormat: d.id === 'rsi' ? { type: 'price', precision: 1, minMove: 0.1 } : undefined }, d.pane ? pane++ : 0);
          (d.levels || []).forEach((v) => s.createPriceLine({ price: v, color: rgba(d.color, 0.55), lineWidth: 1, lineStyle: 2, axisLabelVisible: false }));
          if (d.pane) s.attachPrimitive(new PanePrimitive(this, d, s));
          this.indS[d.id] = s;
        }
        while (this.chart.panes().length > pane) this.chart.removePane(this.chart.panes().length - 1);
        const ps = this.chart.panes(); ps.forEach((p, i) => p.setStretchFactor(i === 0 ? 4 : 1));
        this._indSet = key; full = true;
      }
      for (const d of INDICATORS) {
        const s = this.indS[d.id]; if (!s) continue; const v = E.indicator(B, d.id);
        if (full || this._indTf !== B.tf || this._indK0 !== k0 || this._indLast === undefined || kLast < this._indLast) {
          const arr = []; for (let q = k0; q <= kLast; q++) if (!Number.isNaN(v[q])) arr.push({ time: B.s[q] * 60, value: v[q] });
          s.setData(arr);
        } else for (let q = this._indLast + 1; q <= kLast; q++) if (!Number.isNaN(v[q])) s.update({ time: B.s[q] * 60, value: v[q] });
      }
      this._indTf = B.tf; this._indK0 = k0; this._indLast = kLast;
    }
  }

  class SketchChart extends BaseChart {
    constructor(container) {
      super(); container.innerHTML = '';
      this.el = document.createElement('div'); this.el.className = 'cview'; this.el.innerHTML = '<div class="host"></div><span class="tf-badge"></span>';
      container.appendChild(this.el);
      this.initChart(this.el.querySelector('.host'), { timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 6, barSpacing: 9, minBarSpacing: 1 } });
    }
    show(D, tr, tf, focus) {
      const B = E.bars(D, tf); this.el.querySelector('.tf-badge').textContent = tfL(tf);
      const start = tr.sweep ? tr.sweep.t0 : tr.zone ? tr.zone.t0 : tr.level ? tr.level.t0 : tr.trigT;
      const kS = Math.max(0, E.barAt(B, start)), kE = Math.max(kS, E.barAt(B, tr.exitT));
      const day = Math.ceil(1440 / B.size);
      const k0 = Math.max(0, Math.min(kS, E.barAt(B, tr.entryT) - 400) - Math.max(150, day)), k1 = Math.min(B.n - 1, kE + Math.max(80, Math.ceil(day / 2)));
      const arr = []; for (let q = k0; q <= k1; q++) arr.push({ time: B.s[q] * 60, open: B.o[q], high: B.h[q], low: B.l[q], close: B.c[q] });
      this.series.setData(arr); this.B = B; this.k0 = k0; this.kLast = k1; this.syncIndicators(B, k0, k1, true);
      const L = (t) => Math.min(k1, Math.max(k0, E.barAt(B, t))) - k0;
      this.geo = buildGeo(D, B, tr, L, Infinity);
      this.setLevels(null); this.setLevels(tr);
      this.chart.priceScale('right').applyOptions({ autoScale: true });
      let fS, fE;
      if (focus === 'exit') { fS = L(tr.entryT) - 25; fE = L(tr.exitT) + 25; }
      else {
        fS = L(start); fE = Math.max(L(tr.exitT), L(tr.entryT) + 6); const fT = L(tr.trigT);
        if (fT - fS > 90) fS = fT - 90; if (fE - fS > 200) fE = fS + 200;
        const pad = Math.max(6, Math.round((fE - fS) * 0.2)); fS -= pad; fE += Math.max(pad, 10);
      }
      this.chart.timeScale().setVisibleLogicalRange({ from: fS, to: fE });
      this.repaint();
    }
    destroy() { this.chart.remove(); this.el.remove(); }
  }

  // ================================================================ 4. REPLAY
  class ChartView extends BaseChart {
    constructor(container, tf) {
      super(); this.tf = tf; this.lastK = -1; this.offset = 0;
      this.el = document.createElement('div'); this.el.className = 'cview';
      this.el.innerHTML = '<div class="host"></div><span class="tf-badge"></span>';
      container.appendChild(this.el);
      this.initChart(this.el.querySelector('.host'), { timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 12, barSpacing: 8, shiftVisibleRangeOnNewBar: true } });
      this.setBadge();
    }
    setBadge() { this.el.querySelector('.tf-badge').textContent = tfL(this.tf); }
    setTF(tf) { this.tf = tf; this.lastK = -1; this.setBadge(); this.render(true); }
    toBar(B, q) { return { time: B.s[q] * 60, open: B.o[q], high: B.h[q], low: B.l[q], close: B.c[q] }; }
    render(full, forceInd) {
      const D = st.result.D, i = st.replay.i; const B = E.bars(D, this.tf); this.B = B;
      let k = E.barAt(B, D.t[i]); if (k < 0) k = 0;
      let partial;
      if (B.i1[k] <= i) partial = this.toBar(B, k);
      else { let h = -Infinity, l = Infinity; for (let j = B.i0[k]; j <= i; j++) { if (D.H[j] > h) h = D.H[j]; if (D.L[j] < l) l = D.L[j]; } partial = { time: B.s[k] * 60, open: B.o[k], high: h, low: l, close: D.C[i] }; }
      if (full || this.lastK < 0 || k < this.lastK || k - this.lastK > 400) {
        const start = Math.max(0, k - 1500); const arr = [];
        for (let q = start; q < k; q++) arr.push(this.toBar(B, q));
        arr.push(partial); this.series.setData(arr); this.offset = start;
        if (full) this.chart.timeScale().scrollToRealTime();
      } else {
        for (let q = this.lastK; q < k; q++) this.series.update(this.toBar(B, q));
        this.series.update(partial);
      }
      this.lastK = k; this.kNow = k; this.k0 = this.offset; this.kLast = k - 1; // structure overlays: closed candles only
      this.syncIndicators(B, this.offset, k - 1, full || forceInd);
      this.updateOverlay(D, B, D.t[i]);
    }
    updateOverlay(D, B, curT) {
      const n = activeTradeIdx(curT); const tr = n >= 0 ? st.acct.trades[n] : null;
      const lo = this.offset, hi = this.kNow;
      const L = (t) => Math.min(hi, Math.max(lo, E.barAt(B, t))) - lo;
      this.geo = tr ? buildGeo(D, B, tr, L, curT) : null;
      this.setLevels(tr && tr.entryT <= curT ? tr : null);
      // earlier trades: one small marker each, coloured by result, no text
      const tFrom = B.s[lo];
      const mk = [];
      for (const t of st.acct.trades) {
        if (t === tr || t.skipped || t.exitT > curT || t.entryT < tFrom) continue;
        mk.push({ time: B.s[E.barAt(B, t.entryT)] * 60, position: t.dir === 1 ? 'belowBar' : 'aboveBar', shape: t.dir === 1 ? 'arrowUp' : 'arrowDown', color: t.R > 0.01 ? this.colors.bull : t.R < -0.01 ? this.colors.bear : this.colors.muted, size: 0.6 });
      }
      mk.sort((a, b) => a.time - b.time);
      const sig = mk.length + ':' + (mk.length ? mk[mk.length - 1].time : 0);
      if (sig !== this._mkSig) { this._mkSig = sig; this.markers.setMarkers(mk); }
      this.repaint();
    }
    queueDraw() { this.repaint(); }
    destroy() { this.chart.remove(); this.el.remove(); }
  }

  function buildViews() {
    const box = $('#charts'); st.replay.views.forEach((v) => v.destroy()); st.replay.views = [];
    box.classList.toggle('dual', st.replay.dual);
    st.replay.views.push(new ChartView(box, st.replay.tf));
    if (st.replay.dual) st.replay.views.push(new ChartView(box, st.replay.tf2));
    renderTFButtons();
  }
  function renderTFButtons() {
    indToolbar('#ind-replay');
    $('#tfs-main').innerHTML = E.TF_ORDER.map((k, n) => `<button type="button" data-tf="${k}" aria-pressed="${k === st.replay.tf}" title="Key ${(n + 1) % 10}">${tfL(k)}</button>`).join('');
    $('#tfs-second').hidden = !st.replay.dual;
    $('#tfs-second').innerHTML = E.TF_ORDER.map((k) => `<button type="button" data-tf2="${k}" aria-pressed="${k === st.replay.tf2}">${tfL(k)}</button>`).join('');
    $('#dual-btn').textContent = st.replay.dual ? 'Single view' : 'Split view';
  }
  $('#tfs-main').addEventListener('click', (e) => { const b = e.target.closest('[data-tf]'); if (b) setTF(b.dataset.tf); });
  $('#tfs-second').addEventListener('click', (e) => { const b = e.target.closest('[data-tf2]'); if (!b) return; st.replay.tf2 = b.dataset.tf2; st.replay.views[1].setTF(st.replay.tf2); renderTFButtons(); });
  $('#dual-btn').addEventListener('click', () => {
    st.replay.dual = !st.replay.dual;
    if (st.replay.dual) { const k = E.TF_ORDER.indexOf(st.replay.tf); st.replay.tf2 = E.TF_ORDER[Math.min(E.TF_ORDER.length - 2, k + 3)]; }
    buildViews(); st.replay.views.forEach((v) => v.render(true));
  });
  function setTF(tf) { st.replay.tf = tf; st.replay.views[0].setTF(tf); renderTFButtons(); }

  function enterReplay() {
    if (!st.result) return;
    const R = st.replay, D = st.result.D;
    R.iMin = Math.max(0, E.lowerBound(D.t, st.result.range.from) - 1);
    R.iMax = Math.min(D.n - 1, E.lowerBound(D.t, st.result.range.to) - 1);
    $('#mkt-label').textContent = `${E.MARKETS[st.result.market].name} · ${st.settings.from} → ${st.settings.to}`;
    $('#jump-date').min = st.settings.from; $('#jump-date').max = st.settings.to;
    const sc = $('#scrub'); sc.min = R.iMin; sc.max = R.iMax;
    const rules = ruleList();
    $('#rsteps').innerHTML = rules.map((r, k) => `<li data-id="${r.id}"><span class="n">${k + 1}</span><span>${esc(r.text)}</span></li>`).join('');
    renderTradeList();
    if (!R.initialized) {
      R.initialized = true; buildViews();
      const first = st.acct.trades.find((t) => !t.skipped);
      if (first) jumpToTrade(st.acct.trades.indexOf(first)); else setPos(R.iMin + 1, true);
    } else { buildViews(); setPos(R.i, true); }
  }

  function renderTradeList() {
    const tr = st.acct.trades;
    $('#tl-count').textContent = tr.filter((t) => !t.skipped).length;
    $('#tlist').innerHTML = tr.length ? tr.map((t, n) => `<button type="button" data-tn="${n}" ${t.skipped ? 'style="opacity:.5"' : ''}><span class="idx">${n + 1}</span><span>${fmtT(t.entryT, false)} ${t.dir === 1 ? '▲' : '▼'}</span>${t.skipped ? '<span class="pill flat">skip</span>' : `<span class="pill ${t.R > 0.01 ? 'win' : t.R < -0.01 ? 'loss' : 'flat'}">${fmtR(t.R)}</span>`}</button>`).join('') : '<div class="empty">No trade matched your rules in this period.</div>';
  }
  $('#tlist').addEventListener('click', (e) => { const b = e.target.closest('[data-tn]'); if (b) { stopPlay(); jumpToTrade(+b.dataset.tn); } });

  function activeTradeIdx(curT) {
    let best = -1; const tr = st.acct.trades;
    for (let n = 0; n < tr.length; n++) { const s0 = Math.min(tr[n].sweep ? tr[n].sweep.t : Infinity, tr[n].zone ? Math.min(tr[n].zone.ready, tr[n].trigT) : tr[n].trigT); if (s0 <= curT) best = n; else break; }
    return best;
  }
  function tradeEvents(t) {
    const ev = []; const S = st.S;
    if (t.sweep) ev.push({ t: t.sweep.tEnd, id: 'sweep', text: `${t.sweep.name} (${fmtP(t.sweep.price)}) swept, close back inside${t.sweep.div ? ' · RSI divergence' : ''}` });
    if (t.zone) {
      ev.push({ t: t.zone.ready, id: 'zone', text: `${t.zone.kind} on ${tfL(t.zone.tf)} formed: ${fmtP(t.zone.bot)} – ${fmtP(t.zone.top)}` });
      if (S.bias.mode !== 'off') ev.push({ t: t.zone.ready, id: 'bias', text: `Daily bias is ${E.biasAt(st.result.D, t.zone.ready) === 1 ? 'bullish' : E.biasAt(st.result.D, t.zone.ready) === -1 ? 'bearish' : 'neutral'}` });
    } else if (S.bias.mode !== 'off') ev.push({ t: t.trigT, id: 'bias', text: 'Daily bias agrees with the trade' });
    if (t.c2T) ev.push({ t: t.c2T, id: 'trigger', text: S.trigger.type === 'crt' ? 'C2 sweeps one side of C1 and closes back inside the range' : `C2 enters the zone and closes inside${t.level ? ` · level to break ${fmtP(t.level.price)}` : ''}` });
    const trigText = { 'Retrace into FVG': 'Price comes back into the FVG: limit order filled', 'FVG formed': 'FVG formed: market entry', Inversion: `The ${tfL(S.trigger.tf)} candle closes through the zone: inversion`, 'CE touched': 'Price trades through the 50% of the zone', 'C3 breaks C2': 'C3 breaks the C2 extreme', CISD: 'Change in state of delivery confirmed', 'Break of structure': 'Close beyond the last swing: structure shift' }[t.trigLabel] || t.trigLabel;
    ev.push({ t: t.trigT, id: 'trigger', text: trigText });
    ev.push({ t: t.entryT, id: 'entry', text: `${t.dir === 1 ? 'Long' : 'Short'} at ${fmtP(t.entry)} · SL ${fmtP(t.sl)} · TP ${fmtP(t.tp)}${t.skipped ? ' · skipped (risk too small for 1 contract)' : ` · ${t.size} ${t.unitName}`}` });
    ev.push({ t: t.entryT, id: 'manage', text: `Risk ${fmtUSD(t.riskUsd || 0)} · reward ${((t.tp - t.entry) * t.dir / t.risk).toFixed(2)}R` });
    if (t.beT) ev.push({ t: t.beT, id: 'manage', text: 'Stop moved to the entry price (break-even)' });
    ev.push({ t: t.exitT, id: 'result', text: `${t.outcome} at ${fmtP(t.exit)} · ${fmtR(t.R)} · ${fmtUSD(t.pnl, true)}` });
    return ev.sort((a, b) => a.t - b.t);
  }

  function setPos(i, full) {
    const R = st.replay; R.i = Math.max(R.iMin, Math.min(R.iMax, i));
    R.views.forEach((v) => v.render(full));
    const curT = st.result.D.t[R.i];
    $('#clock').textContent = `${fmtT(curT)} NY`;
    $('#scrub').value = R.i;
    const n = activeTradeIdx(curT); const tr = st.acct.trades[n];
    $$('#tlist button').forEach((b) => b.setAttribute('aria-current', String(+b.dataset.tn === n)));
    const lis = $$('#rsteps li'); lis.forEach((li) => { li.className = ''; });
    if (tr && curT <= tr.exitT + 1440 * 2) {
      const ev = tradeEvents(tr); const past = ev.filter((e) => e.t <= curT); const cur = past[past.length - 1];
      const done = new Set(past.map((e) => e.id));
      lis.forEach((li) => {
        const id = li.dataset.id;
        if (id === 'result' && done.has('result')) li.className = tr.R > 0.01 ? 'win' : tr.R < -0.01 ? 'loss' : 'done';
        else if (cur && id === cur.id) li.className = 'active';
        else if (done.has(id)) li.className = 'done';
      });
      $('#cap-tag').textContent = cur ? fmtT(cur.t, false) : 'Trade ' + (n + 1);
      $('#cap-txt').textContent = cur ? cur.text : 'Watching…';
      $('#tdetail').innerHTML = `<div class="sec" style="padding:0 0 8px">Trade ${n + 1}</div><dl class="kv"><dt>Side</dt><dd>${tr.dir === 1 ? 'Long' : 'Short'}</dd><dt>Entry</dt><dd>${fmtT(tr.entryT, false)} · ${fmtP(tr.entry)}</dd><dt>Stop / target</dt><dd>${fmtP(tr.sl)} / ${fmtP(tr.tp)}</dd><dt>Size</dt><dd>${tr.skipped ? 'skipped' : `${tr.size} ${tr.unitName}`}</dd>${tr.exitT <= curT ? `<dt>Exit</dt><dd>${fmtT(tr.exitT, false)} · ${fmtP(tr.exit)}</dd><dt>Result</dt><dd style="color:${tr.R > 0.01 ? 'var(--bull)' : tr.R < -0.01 ? 'var(--bear)' : 'var(--muted)'}">${tr.outcome} · ${fmtR(tr.R)} · ${fmtUSD(tr.pnl, true)}</dd>` : '<dt>Status</dt><dd>open</dd>'}</dl>${tr.exitT <= curT ? exitNote(tr, st.replay.tf) : ''}`;
    } else {
      $('#cap-tag').textContent = fmtT(curT, false);
      const next = st.acct.trades.find((t) => t.entryT > curT);
      $('#cap-txt').textContent = next ? 'Watching for your setup…' : 'No more trades in this period.';
      $('#tdetail').innerHTML = '';
    }
  }

  function stepBar(dir) {
    const R = st.replay, D = st.result.D, B = E.bars(D, R.views[0].tf);
    const k = E.barAt(B, D.t[R.i]);
    let target;
    if (dir > 0) target = B.i1[k] > R.i ? B.i1[k] : (k + 1 < B.n ? B.i1[k + 1] : R.iMax);
    else target = k - 1 >= 0 ? B.i1[k - 1] : R.iMin;
    setPos(target, false);
    if (dir > 0 && R.i >= R.iMax) stopPlay();
  }
  function jumpToTrade(n) {
    const t = st.acct.trades[n]; if (!t) return; const D = st.result.D;
    let start = t.sweep ? t.sweep.t : t.zone ? t.zone.ready : (t.c2T || t.trigT);
    if (t.trigT - start > 3 * 1440) start = (t.c2T || t.trigT) - 3 * E.TF[st.replay.views[0].tf].size;
    setPos(E.lowerBound(D.t, start), true);
  }
  $('#fwd-btn').addEventListener('click', () => { stopPlay(); stepBar(1); });
  $('#back-btn').addEventListener('click', () => { stopPlay(); stepBar(-1); });
  $('#trade-btn').addEventListener('click', nextTrade);
  $('#setup-btn').addEventListener('click', nextSetup);
  function nextTrade() { stopPlay(); const curT = st.result.D.t[st.replay.i]; const n = st.acct.trades.findIndex((t) => t.entryT > curT); if (n >= 0) jumpToTrade(n); }
  function nextSetup() {
    stopPlay(); const D = st.result.D, curT = D.t[st.replay.i];
    const cands = st.result.zones.map((z) => z.ready).concat(st.acct.trades.map((t) => t.trigT)).filter((t) => t > curT + 1).sort((a, b) => a - b);
    if (cands.length) setPos(E.lowerBound(D.t, cands[0]), true);
  }
  $('#scrub').addEventListener('input', (e) => { stopPlay(); setPos(+e.target.value, true); });
  $('#jump-date').addEventListener('change', (e) => { if (!e.target.value) return; stopPlay(); setPos(E.lowerBound(st.result.D.t, E.dateToMin(e.target.value) + 120), true); });
  const playBtn = $('#play-btn');
  function stopPlay() { if (st.replay.timer) clearInterval(st.replay.timer); st.replay.timer = null; playBtn.textContent = 'Play'; }
  function play() { if (st.replay.i >= st.replay.iMax) return; playBtn.textContent = 'Pause'; st.replay.timer = setInterval(() => stepBar(1), +$('#speed').value); }
  playBtn.addEventListener('click', () => (st.replay.timer ? stopPlay() : play()));
  $('#speed').addEventListener('change', () => { if (st.replay.timer) { stopPlay(); play(); } });
  document.addEventListener('keydown', (e) => {
    if (st.step !== 'replay' || e.target.closest('input,select,textarea')) return;
    if (e.code === 'Space') { e.preventDefault(); st.replay.timer ? stopPlay() : play(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); stopPlay(); stepBar(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); stopPlay(); stepBar(-1); }
    else if (e.key === 'n' || e.key === 'N') nextSetup();
    else if (e.key === 't' || e.key === 'T') nextTrade();
    else if (/^[0-9]$/.test(e.key)) { const k = e.key === '0' ? 9 : +e.key - 1; if (E.TF_ORDER[k]) setTF(E.TF_ORDER[k]); }
  });

  // ================================================================ SKETCH
  function defaultSketchTf() {
    if (st.code) { const m = /tf\s*:\s*['"](\w+)['"]/.exec(st.code); const tf = m && E.TF[m[1]] ? m[1] : '15m'; return E.TF[tf].size > 1440 ? 'D' : tf; }
    const S = st.S; let tf = S.trigger.tf;
    if (S.trigger.type === 'c1c2c3' && S.trigger.sequence === 'after_fvg') return S.zone.tf;
    if (S.zone.type === 'fvg' && E.TF[S.zone.tf].size <= 60) tf = S.zone.tf;
    if (S.zone.type === 'fvg' && S.zone.afterSweep && S.zone.afterSweep.enabled && E.TF[S.zone.afterSweep.tf].size < E.TF[tf].size) tf = S.zone.afterSweep.tf;
    if (['ce_touch', 'fvg_retrace'].includes(S.trigger.type) && E.TF[tf].size > 15) tf = E.TF[S.zone.tf].size >= 240 ? '15m' : '5m';
    if (E.TF[tf].size > 240) tf = '1h';
    return tf;
  }
  const TRIG_SHORT = { 'Retrace into FVG': 'Retrace → limit filled', 'FVG formed': 'FVG formed', Inversion: 'Close through: inversion', 'CE touched': '50% touched', 'C3 breaks C2': 'C3 breaks C2', CISD: 'CISD', 'Break of structure': 'Structure break' };

  function renderSketch() {
    if (!st.acct) return;
    if (st.sketchView) st.sketchView.destroy();
    st.sketchView = new SketchChart($('#sk-charts'));
    st.sketchTf = st.sketchTf || defaultSketchTf();
    indToolbar('#ind-sketch');
    $('#tfs-sketch').innerHTML = E.TF_ORDER.map((k) => `<button type="button" data-sktf="${k}" aria-pressed="${k === st.sketchTf}">${tfL(k)}</button>`).join('');
    $('#sk-name').textContent = st.S.name;
    $('#sk-label').textContent = `${E.MARKETS[st.result.market].name} · times in New York`;
    const rules = ruleList().filter((r) => r.id !== 'result');
    $('#sk-steps').innerHTML = rules.map((r, k) => `<li class="done"><span class="n">${k + 1}</span><span>${esc(r.text)}</span></li>`).join('');
    const n = st.acct.trades.length;
    $('#sk-msg').innerHTML = n ? '' : `<div class="notice"><b>No example of this setup was found in 2024.</b>${funnelHtml(st.result.funnel)}</div>`;
    $('#sk-prev').disabled = !n; $('#sk-next').disabled = !n;
    if (n) showExample(Math.min(st.sketchIdx, n - 1)); else { $('#sk-count').textContent = 'No example'; $('#sk-when').textContent = ''; $('#sk-outcome').innerHTML = confirmHtml(); if (st.code) { $('#cf-box') && ($('#cf-box').hidden = false); } }
  }
  // Where the setups disappear: each rule's effect, so the trader sees which one to loosen.
  function funnelHtml(F) {
    if (!F) return st.code ? '<p style="margin:8px 0 0">Tell the AI what to change with "Is this your setup? No" below, or edit the rules in Validate.</p>' : '';
    const S = st.S, rows = [];
    if (F.zones !== null) rows.push([`FVGs on ${tfL(S.zone.tf)}${S.zone.direction !== 'any' ? ` (${S.zone.direction === 'bull' ? 'bullish' : 'bearish'} only)` : ''}${S.zone.formedFrom && S.zone.formedTo ? `, formed ${S.zone.formedFrom}–${S.zone.formedTo}` : ''}${S.zone.minDisplacement ? `, displacement ≥ ${S.zone.minDisplacement}×` : ''}`, F.zones]);
    if (F.bias !== null) rows.push(['…in the direction of the daily bias', F.bias]);
    if (F.afterSweep !== null) rows.push([`…formed within ${S.zone.afterSweep.withinBars} candles after a ${tfL(S.zone.afterSweep.tf)} sweep of ${({ prev_15m: 'the previous 15m candle', prev_1h: 'the previous 1H candle', prev_15m_1h: 'the previous 15m or 1H candle', prev_4h: 'the previous 4H candle', prev_d: 'the previous daily candle', pdh_pdl: 'PDH/PDL', asia: 'the Asia range', london: 'the London range', all: 'PDH/PDL, Asia or London' })[S.zone.afterSweep.level]}${S.zone.afterSweep.rsiDivergence ? ' with RSI divergence' : ''}`, F.afterSweep]);
    if (F.zonesKept !== null && F.zonesKept !== (F.afterSweep ?? F.bias ?? F.zones)) rows.push([F.afterSweep !== null ? '…one zone per sweep' : '…last zone of the window', F.zonesKept]);
    rows.push([`Trigger reached (${TRIGGERS[S.trigger.type].label.toLowerCase()})`, F.triggered]);
    if (F.session) rows.push([`…removed: outside ${S.session.map((s) => s.label).join(', ')}`, -F.session]);
    if (F.day) rows.push(['…removed: excluded weekday', -F.day]);
    if (F.news) rows.push(['…removed: news filter', -F.news]);
    if (F.biasTrade) rows.push(['…removed: against the daily bias', -F.biasTrade]);
    rows.push(['Examples', F.trades]);
    const zero = rows.slice(0, -1).findIndex((r) => r[1] === 0);
    const rem = [[F.session, 'the session window'], [F.day, 'the weekday filter'], [F.news, 'the news filter'], [F.biasTrade, 'the daily bias']].sort((a, b) => b[0] - a[0])[0];
    const why = zero >= 0 ? rows[zero][0].replace(/^…/, '') : rem[0] ? rem[1] : '';
    const tip = F.trades === 0 && why ? `<p style="margin:8px 0 0">The setups disappear at <b>${esc(why)}</b>. Loosen that rule in Validate.</p>` : '';
    return `<table class="funnel">${rows.map(([l, v]) => `<tr><td>${esc(l)}</td><td class="mono">${v < 0 ? '−' + (-v) : v}</td></tr>`).join('')}</table>${tip}`;
  }
  function confirmHtml() {
    if (!st.code) return '';
    return `<div class="card" style="margin-top:10px;padding:12px"><b>Is this your setup?</b><div class="row" style="margin-top:8px;gap:8px"><button class="btn" type="button" id="cf-yes">Yes</button><button class="btn" type="button" id="cf-no">No, fix it</button></div>
      <div id="cf-box" hidden><textarea id="cf-text" rows="3" style="width:100%;margin-top:8px" placeholder="What is wrong on this example? e.g. C1 should be the big green candle; the entry is at the C3 open"></textarea><button class="btn primary" type="button" id="cf-go" style="width:100%;margin-top:6px">Rewrite and redraw</button></div><p class="note" id="cf-note" style="margin:6px 0 0"></p></div>`;
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest('#cf-yes')) { $('#cf-note').textContent = 'Great. Use "Backtest this strategy" to test it on all the data.'; return; }
    if (e.target.closest('#cf-no')) { $('#cf-box').hidden = false; $('#cf-text').focus(); return; }
    const go1 = e.target.closest('#cf-go'); if (!go1) return;
    const fb = ($('#cf-text').value || '').trim(); if (!fb) return;
    const t = st.acct && st.acct.trades[st.sketchIdx];
    const ex = t ? `${t.dir === 1 ? 'long' : 'short'} entry ${fmtT(t.entryT)} at ${fmtP(t.entry)}, chart ${tfL(st.sketchTf)}, drawings: ${(t.custom && t.custom.drawings || []).map((d) => `${d.kind} "${d.text}" at ${fmtT(d.t !== undefined ? d.t : d.t0)}`).join('; ')}` : '';
    go1.disabled = true; go1.innerHTML = '<span class="spinner"></span> Rewriting…';
    reviseCode(fb, ex).then(() => runSketch()).catch((err) => { $('#cf-note').textContent = err.message || 'AI error'; }).finally(() => { go1.disabled = false; go1.textContent = 'Rewrite and redraw'; });
  });
  function showExample(n) {
    const tr = st.acct.trades; st.sketchIdx = (n + tr.length) % tr.length; const t = tr[st.sketchIdx];
    st.sketchView.show(st.result.D, t, st.sketchTf);
    $('#sk-count').textContent = `Example ${st.sketchIdx + 1} of ${tr.length}`;
    $('#sk-when').textContent = `${fmtT(t.entryT)} · ${t.dir === 1 ? 'long' : 'short'}`;
    $('#sk-outcome').innerHTML = outcomeHtml(t, st.sketchTf) + confirmHtml();
  }
  // Explains how the trade ended, and why, when one candle of the chart contains both SL and TP.
  function outcomeHtml(t, tf) {
    const B = E.bars(st.result.D, tf); const kE = E.barAt(B, t.entryT), kX = E.barAt(B, t.exitT);
    const lo = Math.min(t.tp, t.sl), hi = Math.max(t.tp, t.sl); let both = false;
    for (let k = kE; k <= kX; k++) if (B.h[k] >= hi && B.l[k] <= lo) { both = true; break; }
    const cls = t.R > 0.01 ? 'win' : t.R < -0.01 ? 'loss' : 'flat';
    const name = { 'Take profit': 'Target hit', 'Stop loss': 'Stop hit', 'Break-even': 'Stopped at break-even', Ambiguous: 'SL and TP in the same minute: counted 0', 'Time exit': 'Closed on time', 'End of period': 'Still open at the end of the data' }[t.outcome] || t.outcome;
    const note = exitNoteText(t, tf, both);
    if (false) note = 'Even on 1-minute data it is impossible to know which level came first, so the trade counts as 0.';
    return `<div class="outcome"><span class="pill ${cls}">${OUT_SHORT[t.outcome] || ''}</span><b>${esc(name)}</b><span class="mono note">${fmtT(t.exitT)} · ${fmtR(t.R)}</span></div>${note ? `<p class="note" style="margin:6px 0 0">${esc(note)}</p>` : ''}${E.TF[tf].size > 1 ? '<button class="btn" type="button" id="sk-exit1m" style="margin-top:8px;width:100%;padding:6px">Show the exit on 1m</button>' : ''}`;
  }
  function exitNoteText(t, tf, both) {
    if (t.outcome === 'Ambiguous') return 'SL and TP were hit in the same 1-minute candle: nobody can know which came first, so the trade counts as 0.';
    if (both && E.TF[tf].size > 1) return `On ${tfL(tf)}, one candle touches both SL and TP. The test reads every 1-minute candle: the ${t.outcome === 'Take profit' ? 'target' : 'stop'} was reached first, at ${fmtT(t.exitT).split(' ').pop()}.`;
    return '';
  }
  function exitNote(t, tf) {
    const B = E.bars(st.result.D, tf); const lo = Math.min(t.tp, t.sl), hi = Math.max(t.tp, t.sl); let both = false;
    for (let k = E.barAt(B, t.entryT); k <= E.barAt(B, t.exitT); k++) if (B.h[k] >= hi && B.l[k] <= lo) { both = true; break; }
    const s = exitNoteText(t, tf, both); return s ? `<p class="note" style="margin:8px 0 0">${esc(s)}</p>` : '';
  }
  $('#sk-outcome').addEventListener('click', (e) => { if (!e.target.closest('#sk-exit1m')) return;
    st.sketchTf = '1m'; $$('#tfs-sketch button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.sktf === '1m')));
    const t = st.acct.trades[st.sketchIdx]; st.sketchView.show(st.result.D, t, '1m', 'exit'); $('#sk-outcome').innerHTML = outcomeHtml(t, '1m'); });
  $('#sk-backtest').addEventListener('click', () => { st.settings.market = st.S.market; unlock('setup'); go('setup'); });
  $('#sk-prev').addEventListener('click', () => showExample(st.sketchIdx - 1));
  $('#sk-next').addEventListener('click', () => showExample(st.sketchIdx + 1));
  $('#sk-reset').addEventListener('click', () => showExample(st.sketchIdx));
  $('#tfs-sketch').addEventListener('click', (e) => { const b = e.target.closest('[data-sktf]'); if (!b) return; st.sketchTf = b.dataset.sktf;
    $$('#tfs-sketch button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.sktf === st.sketchTf))); showExample(st.sketchIdx); });

  // ================================================================ 5. RESULTS
  function sessionOf(t) { const m = E.tod(t); if (m >= 1080 || m < 120) return 'Asia'; if (m < 420) return 'London'; if (m < 720) return 'NY AM'; return 'NY PM'; }
  function stats(list) {
    const n = list.length, wins = list.filter((t) => t.pnl > 0), losses = list.filter((t) => t.pnl < 0);
    const gp = wins.reduce((a, t) => a + t.pnl, 0), gl = -losses.reduce((a, t) => a + t.pnl, 0);
    let streak = 0, maxStreak = 0; list.forEach((t) => { streak = t.R < -0.01 ? streak + 1 : 0; maxStreak = Math.max(maxStreak, streak); });
    return { n, win: n ? wins.length / n * 100 : 0, expR: n ? list.reduce((a, t) => a + t.R, 0) / n : 0, pf: gl > 0 ? gp / gl : (gp > 0 ? Infinity : 0), net: gp - gl, maxStreak,
      avgWin: wins.length ? gp / wins.length : 0, avgLoss: losses.length ? gl / losses.length : 0 };
  }
  function renderResults() {
    if (!st.acct) return;
    const s = st.settings, A = st.acct, list = A.trades.filter((t) => !t.skipped), X = stats(list);
    const skipped = A.trades.length - list.length;
    $('#r-title').textContent = st.S.name;
    $('#r-sub').textContent = `${E.MARKETS[st.result.market].name} · ${s.from} → ${s.to} · ${s.instrument === 'cfd' ? 'CFD' : 'Futures ' + A.unitName} · ${s.sizeMode === 'fixed' ? `${s.size} ${A.unitName} per trade` : `${s.riskPct}% risk per trade`}`;
    $('#r-msg').innerHTML = skipped ? `<div class="notice" style="margin-bottom:14px">${skipped} trade${skipped > 1 ? 's were' : ' was'} skipped: the risk was too small for 1 contract. Raise the risk %, use micro contracts, or tick "still take 1 contract".</div>` : (!list.length ? '<div class="notice" style="margin-bottom:14px">No trade matched your rules in this period. Widen the session, the period or the zone settings.</div>' : '');
    const pct = (A.final - s.balance) / s.balance * 100;
    const tile = (label, val, cls = '') => `<div class="tile"><span>${label}</span><b class="${cls}">${val}</b></div>`;
    $('#tiles').innerHTML = [
      tile('Final balance', fmtUSD(A.final), A.final >= s.balance ? 'pos' : 'neg'),
      tile('Net P&L', `${fmtUSD(A.final - s.balance, true)} · ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`, A.final >= s.balance ? 'pos' : 'neg'),
      tile('Trades', X.n), tile('Win rate', X.win.toFixed(1) + '%'),
      tile('Expectancy', fmtR(X.expR), X.expR >= 0 ? 'pos' : 'neg'),
      tile('Profit factor', X.pf === Infinity ? '∞' : X.pf.toFixed(2)),
      tile('Max drawdown', `${fmtUSD(A.maxDD)} · ${A.maxDDpct.toFixed(2)}%`, A.maxDD > 0 ? 'neg' : ''),
      tile('Longest losing streak', X.maxStreak),
      tile('Avg win / avg loss', `${fmtUSD(X.avgWin)} / ${fmtUSD(X.avgLoss)}`)
    ].join('');
    // equity
    const el = $('#equity'); if (st.equityChart) { st.equityChart.remove(); st.equityChart = null; }
    const ch = LightweightCharts.createChart(el, { autoSize: true, layout: { background: { color: 'transparent' }, textColor: cssVar('--muted'), fontFamily: 'IBM Plex Mono, monospace' },
      grid: { vertLines: { visible: false }, horzLines: { color: cssVar('--chart-grid') } }, rightPriceScale: { borderVisible: false }, timeScale: { borderVisible: false }, crosshair: { mode: 0 }, handleScroll: false, handleScale: false,
      localization: { priceFormatter: (p) => '$' + Math.round(p).toLocaleString('en-US') } });
    const up = A.final >= s.balance ? cssVar('--bull') : cssVar('--bear');
    const ser = ch.addSeries(LightweightCharts.AreaSeries, { lineColor: up, topColor: up + '55', bottomColor: up + '05', lineWidth: 2, priceLineVisible: false });
    const pts = [{ time: st.result.range.from * 60, value: s.balance }]; let last = st.result.range.from * 60;
    list.forEach((t) => { let tt = t.exitT * 60; if (tt <= last) tt = last + 60; last = tt; pts.push({ time: tt, value: t.balance }); });
    ser.setData(pts); ser.createPriceLine({ price: s.balance, color: cssVar('--muted'), lineStyle: 2, lineWidth: 1, axisLabelVisible: false });
    ch.timeScale().fitContent(); st.equityChart = ch;
    // breakdowns
    const groups = [['By session', (t) => sessionOf(t.entryT), ['Asia', 'London', 'NY AM', 'NY PM']], ['By weekday', (t) => DOW[E.dow(t.entryT)], ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']],
      ['By month', (t) => MON[new Date(t.entryT * 60000).getUTCMonth()] + ' ' + new Date(t.entryT * 60000).getUTCFullYear(), null], ['By side', (t) => (t.dir === 1 ? 'Long' : 'Short'), ['Long', 'Short']]];
    $('#breakdowns').innerHTML = groups.map(([title, fn, order]) => {
      const m = new Map(); list.forEach((t) => { const k = fn(t); if (!m.has(k)) m.set(k, []); m.get(k).push(t); });
      const keys = order ? order.filter((k) => m.has(k)) : [...m.keys()];
      const mx = Math.max(1, ...keys.map((k) => Math.abs(stats(m.get(k)).net)));
      return `<div class="card"><h2>${title}</h2>${keys.length ? `<table class="bd">${keys.map((k) => { const x = stats(m.get(k)); const w = Math.abs(x.net) / mx * 50; return `<tr><td>${k}</td><td class="num note">${x.n} · ${x.win.toFixed(0)}%</td><td style="width:40%;padding-left:10px"><div class="bar"><i style="left:${x.net >= 0 ? 50 : 50 - w}%;width:${w}%;background:${x.net >= 0 ? 'var(--bull)' : 'var(--bear)'}"></i></div></td><td class="num mono ${x.net >= 0 ? 'pos' : 'neg'}" style="color:${x.net >= 0 ? 'var(--bull)' : 'var(--bear)'}">${fmtUSD(x.net, true)}</td></tr>`; }).join('')}</table>` : '<p class="note">No trades.</p>'}</div>`;
    }).join('');
    // table
    const head = ['#', 'Entry (NY)', 'Side', 'Entry', 'SL', 'TP', 'Size', 'Exit (NY)', 'Exit price', 'Result', 'R', 'P&L', 'Balance'];
    $('#trades-table').innerHTML = `<thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${A.trades.map((t, n) => `<tr data-row="${n}"><td>${n + 1}</td><td>${fmtT(t.entryT)}</td><td>${t.dir === 1 ? 'Long' : 'Short'}</td><td>${fmtP(t.entry)}</td><td>${fmtP(t.sl)}</td><td>${fmtP(t.tp)}</td><td>${t.skipped ? '—' : `${t.size} ${t.unitName}`}</td><td>${fmtT(t.exitT)}</td><td>${fmtP(t.exit)}</td><td>${t.skipped ? 'Skipped' : t.outcome}</td><td class="${t.R > 0.01 ? 'pos' : t.R < -0.01 ? 'neg' : ''}">${fmtR(t.R)}</td><td class="${t.pnl > 0 ? 'pos' : t.pnl < 0 ? 'neg' : ''}">${t.skipped ? '—' : fmtUSD(t.pnl, true)}</td><td>${fmtUSD(t.balance)}</td></tr>`).join('')}</tbody>`;
    $('#share-btn').disabled = !A.trades.length;
  }
  $('#trades-table').addEventListener('click', (e) => { const r = e.target.closest('[data-row]'); if (!r) return; go('replay'); jumpToTrade(+r.dataset.row); });
  function csv() {
    const rows = [['n', 'entry_time_ny', 'side', 'entry', 'stop_loss', 'take_profit', 'size', 'unit', 'exit_time_ny', 'exit_price', 'result', 'r_multiple', 'pnl_usd', 'balance_usd']];
    st.acct.trades.forEach((t, n) => rows.push([n + 1, isoDay(t.entryT) + ' ' + fmtT(t.entryT, false).slice(-5), t.dir === 1 ? 'long' : 'short', t.entry.toFixed(2), t.sl.toFixed(2), t.tp.toFixed(2), t.skipped ? 0 : t.size, t.unitName, isoDay(t.exitT) + ' ' + fmtT(t.exitT, false).slice(-5), t.exit.toFixed(2), t.skipped ? 'skipped' : t.outcome, t.R.toFixed(3), t.pnl.toFixed(2), t.balance.toFixed(2)]));
    return rows.map((r) => r.join(',')).join('\n');
  }
  // ---------- results: model shared by the dashboard exports
  function resultsModel() {
    const s = st.settings, A = st.acct, list = A.trades.filter((t) => !t.skipped), X = stats(list);
    const pct = (A.final - s.balance) / s.balance * 100;
    const tiles = [['Final balance', fmtUSD(A.final)], ['Net P&L', `${fmtUSD(A.final - s.balance, true)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`], ['Trades', String(X.n)], ['Win rate', X.win.toFixed(1) + '%'],
      ['Expectancy', fmtR(X.expR)], ['Profit factor', X.pf === Infinity ? 'inf' : X.pf.toFixed(2)], ['Max drawdown', `${fmtUSD(A.maxDD)} (${A.maxDDpct.toFixed(2)}%)`], ['Longest losing streak', String(X.maxStreak)], ['Avg win / avg loss', `${fmtUSD(X.avgWin)} / ${fmtUSD(X.avgLoss)}`]];
    const defs = [['By session', (t) => sessionOf(t.entryT), ['Asia', 'London', 'NY AM', 'NY PM']], ['By weekday', (t) => DOW[E.dow(t.entryT)], ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']],
      ['By month', (t) => MON[new Date(t.entryT * 60000).getUTCMonth()] + ' ' + new Date(t.entryT * 60000).getUTCFullYear(), null], ['By side', (t) => (t.dir === 1 ? 'Long' : 'Short'), ['Long', 'Short']]];
    const groups = defs.map(([title, fn, order]) => { const m = new Map(); list.forEach((t) => { const k = fn(t); if (!m.has(k)) m.set(k, []); m.get(k).push(t); }); const keys = order ? order.filter((k) => m.has(k)) : [...m.keys()]; return { title, rows: keys.map((k) => { const x = stats(m.get(k)); return { k, n: x.n, win: x.win, net: x.net }; }) }; });
    const equity = [{ t: st.result.range.from, v: s.balance }, ...list.map((t) => ({ t: t.exitT, v: t.balance }))];
    const sub = `${E.MARKETS[st.result.market].name} · ${s.from} to ${s.to} · ${s.instrument === 'cfd' ? 'CFD' : 'Futures ' + A.unitName} · ${s.sizeMode === 'fixed' ? `${s.size} ${A.unitName} per trade` : `${s.riskPct}% risk per trade`} · start ${fmtUSD(s.balance)}`;
    let rules = []; try { rules = ruleList().map((r) => r.text); } catch (e) { /* optional */ }
    return { name: st.S.name, sub, tiles, groups, equity, trades: A.trades, list, X, A, s, rules, pos: A.final >= s.balance };
  }
  const fileBase = () => `${st.S.name.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '').toLowerCase() || 'strategy'}_${st.result.market}_${st.settings.from}_${st.settings.to}`;
  async function offerFile(filename, data, btnLabel) {
    if (st.downloads) {
      try { await st.downloads.save({ filename, data }); return true; }
      catch (e) { if (e && e.code === 'declined') return false; if (e && e.code === 'rate_limited') { flashResults('A save prompt is already open.'); return false; } }
    }
    try { // outside claude.ai: plain browser download
      const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data])); const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000); return true;
    } catch (e) { flashResults(`${btnLabel} is not available in this view.`, true); return false; }
  }
  function flashResults(text, err) { $('#r-msg').innerHTML = `<div class="notice${err ? ' error' : ''}" style="margin-bottom:14px">${esc(text)}</div>`; setTimeout(() => { if ($('#r-msg').textContent === text) $('#r-msg').innerHTML = ''; }, 4000); }
  function loadScript(src, test) {
    if (test()) return Promise.resolve();
    return new Promise((ok, ko) => { const s = document.createElement('script'); s.src = src; s.onload = () => (test() ? ok() : ko(new Error('library missing'))); s.onerror = () => ko(new Error('could not load ' + src.split('/')[3])); document.head.appendChild(s); });
  }
  // PDF report, drawn as vectors (sharp at any zoom, small file)
  async function pdfReport() {
    await loadScript('https://unpkg.com/jspdf@2.5.1/dist/jspdf.umd.min.js', () => window.jspdf && window.jspdf.jsPDF);
    const M = resultsModel(); const doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' });
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), P = 40;
    const tx = (s) => String(s).replace(/→/g, 'to').replace(/[−–—]/g, '-').replace(/[^\x20-\x7E -ÿ]/g, '');
    const C = { ink: [17, 24, 39], muted: [91, 101, 118], line: [227, 231, 237], accent: [13, 148, 136], bull: [22, 163, 74], bear: [220, 38, 38], soft: [243, 244, 246] };
    const col = (c) => doc.setTextColor(...c); const fill = (c) => doc.setFillColor(...c); const stroke = (c) => doc.setDrawColor(...c);
    let page = 1;
    const header = () => {
      fill(C.accent); [[0, 7, 3, 9], [6, 3, 3, 13], [12, 0, 3, 13]].forEach(([x, y, w, h]) => doc.roundedRect(P + x, 26 + y, w, h, 0.8, 0.8, 'F')); doc.triangle(P + 17, 27, P + 17, 41, P + 26, 34, 'F');
      doc.setFont('helvetica', 'bold'); doc.setFontSize(11); col(C.ink); doc.text('Strategy Replay', P + 32, 38);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); col(C.muted); doc.text(tx(`Backtest report · generated ${new Date().toISOString().slice(0, 10)}`), W - P, 38, { align: 'right' });
      stroke(C.line); doc.setLineWidth(0.6); doc.line(P, 50, W - P, 50);
    };
    const footer = () => { doc.setFontSize(7.5); col(C.muted); doc.text(tx('Simulated on historical 1-minute data, minute by minute, without lookahead. Past results do not guarantee future results. Not financial advice.'), P, H - 24); doc.text(String(page), W - P, H - 24, { align: 'right' }); };
    const newPage = () => { footer(); doc.addPage(); page++; header(); return 70; };
    header();
    let y = 82; doc.setFont('helvetica', 'bold'); doc.setFontSize(20); col(C.ink); doc.text(tx(M.name), P, y);
    y += 16; doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); col(C.muted); doc.text(doc.splitTextToSize(tx(M.sub), W - 2 * P), P, y);
    // KPI tiles 3 x 3
    y += 18; const tw = (W - 2 * P - 16) / 3, th = 42;
    M.tiles.forEach(([l, v], i) => { const x = P + (i % 3) * (tw + 8), yy = y + Math.floor(i / 3) * (th + 8); fill(C.soft); doc.roundedRect(x, yy, tw, th, 5, 5, 'F'); doc.setFontSize(7.5); col(C.muted); doc.text(tx(l.toUpperCase()), x + 10, yy + 15); doc.setFont('helvetica', 'bold'); doc.setFontSize(12); col(i < 2 ? (M.pos ? C.bull : C.bear) : i === 6 ? C.bear : C.ink); doc.text(tx(v), x + 10, yy + 32); doc.setFont('helvetica', 'normal'); });
    y += 3 * (th + 8) + 14;
    // equity curve
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); col(C.ink); doc.text('Equity curve', P, y); y += 8;
    const ex = P, ew = W - 2 * P - 50, eh = 150, ey = y; const vals = M.equity.map((p) => p.v); const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
    const t0 = M.equity[0].t, t1 = M.equity[M.equity.length - 1].t || t0 + 1; const X = (t) => ex + ((t - t0) / Math.max(1, t1 - t0)) * ew, Y = (v) => ey + eh - ((v - lo) / span) * eh;
    stroke(C.line); doc.setLineWidth(0.5); for (let g = 0; g <= 4; g++) { const v = lo + (span * g) / 4; doc.line(ex, Y(v), ex + ew, Y(v)); doc.setFontSize(7.5); col(C.muted); doc.text(tx(fmtUSD(v)), ex + ew + 6, Y(v) + 2.5); }
    doc.setLineDashPattern([2, 2], 0); stroke(C.muted); doc.line(ex, Y(M.s.balance), ex + ew, Y(M.s.balance)); doc.setLineDashPattern([], 0);
    stroke(M.pos ? C.bull : C.bear); doc.setLineWidth(1.2); for (let i = 1; i < M.equity.length; i++) doc.line(X(M.equity[i - 1].t), Y(M.equity[i - 1].v), X(M.equity[i].t), Y(M.equity[i].v));
    doc.setFontSize(7.5); col(C.muted); doc.text(tx(M.s.from), ex, ey + eh + 11); doc.text(tx(M.s.to), ex + ew, ey + eh + 11, { align: 'right' });
    y = ey + eh + 30;
    // breakdowns, two columns
    const bw = (W - 2 * P - 16) / 2;
    const block = (g, x, y0) => { let yy = y0; doc.setFont('helvetica', 'bold'); doc.setFontSize(10); col(C.ink); doc.text(g.title, x, yy); doc.setFont('helvetica', 'normal'); yy += 6; const mx = Math.max(1, ...g.rows.map((r) => Math.abs(r.net)));
      g.rows.forEach((r) => { yy += 14; doc.setFontSize(8.5); col(C.ink); doc.text(tx(r.k), x, yy); col(C.muted); doc.text(`${r.n} · ${r.win.toFixed(0)}%`, x + 70, yy); const w = (Math.abs(r.net) / mx) * 38; fill(C.soft); doc.rect(x + 112, yy - 6, 76, 6, 'F'); fill(r.net >= 0 ? C.bull : C.bear); doc.rect(r.net >= 0 ? x + 150 : x + 150 - w, yy - 6, w, 6, 'F'); col(r.net >= 0 ? C.bull : C.bear); doc.text(tx(fmtUSD(r.net, true)), x + bw, yy, { align: 'right' }); });
      return yy; };
    for (let i = 0; i < M.groups.length; i += 2) {
      const need = 20 + 14 * Math.max(M.groups[i].rows.length, (M.groups[i + 1] || { rows: [] }).rows.length); if (y + need > H - 50) y = newPage();
      const a = block(M.groups[i], P, y), b = M.groups[i + 1] ? block(M.groups[i + 1], P + bw + 16, y) : y; y = Math.max(a, b) + 22;
    }
    // rules
    if (M.rules.length) {
      if (y > H - 120) y = newPage();
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10); col(C.ink); doc.text('Rules tested', P, y); doc.setFont('helvetica', 'normal'); y += 6;
      M.rules.forEach((r, k) => { const lines = doc.splitTextToSize(tx(`${k + 1}. ${r}`), W - 2 * P); if (y + 12 * lines.length > H - 50) y = newPage(); doc.setFontSize(8.5); col(C.ink); doc.text(lines, P, y + 12); y += 12 * lines.length + 2; });
      y += 12;
    }
    // trades table
    const cols = [['#', 24], ['Entry (NY)', 92], ['Side', 34], ['Entry', 56], ['SL', 56], ['TP', 56], ['Exit (NY)', 92], ['Result', 50], ['R', 34], ['P&L', 0]];
    const drawHead = () => { fill(C.soft); doc.rect(P, y - 9, W - 2 * P, 13, 'F'); doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); col(C.muted); let x = P + 3; cols.forEach(([c, w]) => { c === 'P&L' ? doc.text(c, W - P - 3, y, { align: 'right' }) : doc.text(c, x, y); x += w; }); doc.setFont('helvetica', 'normal'); y += 13; };
    if (y > H - 100) y = newPage(); doc.setFont('helvetica', 'bold'); doc.setFontSize(10); col(C.ink); doc.text(`Trades (${M.trades.length})`, P, y); y += 18; drawHead();
    M.trades.forEach((t, n) => {
      if (y > H - 46) { y = newPage() + 6; drawHead(); }
      const cells = [n + 1, fmtT(t.entryT), t.dir === 1 ? 'Long' : 'Short', fmtP(t.entry), fmtP(t.sl), fmtP(t.tp), fmtT(t.exitT), t.skipped ? 'skipped' : t.outcome, fmtR(t.R), t.skipped ? '-' : fmtUSD(t.pnl, true)];
      doc.setFontSize(7.5); let x = P + 3;
      cells.forEach((c, i) => { col(i >= 8 ? (t.R > 0.01 ? C.bull : t.R < -0.01 ? C.bear : C.ink) : C.ink); i === 9 ? doc.text(tx(c), W - P - 3, y, { align: 'right' }) : doc.text(tx(c), x, y); x += cols[i][1]; });
      stroke(C.line); doc.setLineWidth(0.3); doc.line(P, y + 3.5, W - P, y + 3.5); y += 12;
    });
    footer();
    return doc.output('blob');
  }
  // self-contained page: same dashboard, no dependency, opens offline
  function htmlReport() {
    const M = resultsModel(); const e = esc;
    const vals = M.equity.map((p) => p.v), lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1, t0 = M.equity[0].t, t1 = M.equity[M.equity.length - 1].t || t0 + 1;
    const pts = M.equity.map((p) => `${(((p.t - t0) / Math.max(1, t1 - t0)) * 1000).toFixed(1)},${(260 - ((p.v - lo) / span) * 240).toFixed(1)}`).join(' ');
    const yb = (260 - ((M.s.balance - lo) / span) * 240).toFixed(1); const c = M.pos ? '#16a34a' : '#dc2626';
    const grp = (g) => { const mx = Math.max(1, ...g.rows.map((r) => Math.abs(r.net))); return `<section class="card"><h2>${e(g.title)}</h2><table>${g.rows.map((r) => { const w = (Math.abs(r.net) / mx) * 50; return `<tr><td>${e(r.k)}</td><td class="m">${r.n} · ${r.win.toFixed(0)}%</td><td class="b"><i style="left:${r.net >= 0 ? 50 : 50 - w}%;width:${w}%;background:${r.net >= 0 ? '#16a34a' : '#dc2626'}"></i></td><td class="r" style="color:${r.net >= 0 ? '#16a34a' : '#dc2626'}">${e(fmtUSD(r.net, true))}</td></tr>`; }).join('')}</table></section>`; };
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(M.name)} · Strategy Replay backtest</title>
<style>:root{--bg:#f6f7f9;--p:#fff;--l:#e3e7ed;--t:#111827;--m:#5b6576;--a:#0d9488}@media(prefers-color-scheme:dark){:root{--bg:#0b0f17;--p:#111827;--l:#1f2a3c;--t:#e5e7eb;--m:#8b97a8;--a:#14b8a6}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--t);font:14px/1.5 Inter,system-ui,-apple-system,Segoe UI,sans-serif}.w{max-width:1100px;margin:0 auto;padding:28px 20px 40px}
.top{display:flex;align-items:center;gap:10px;font-weight:700;color:var(--t)}.top svg{color:var(--a)}.top small{margin-left:auto;font-weight:400;color:var(--m)}h1{font-size:28px;letter-spacing:-.02em;margin:22px 0 4px}.sub{color:var(--m);margin:0 0 18px}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px}.tile{background:var(--p);border:1px solid var(--l);border-radius:10px;padding:12px 14px}.tile span{display:block;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--m)}.tile b{font:600 17px ui-monospace,Menlo,monospace}
.card{background:var(--p);border:1px solid var(--l);border-radius:10px;padding:16px;margin-top:12px}h2{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--m);margin:0 0 10px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:12px}.grid .card{margin:0}
table{width:100%;border-collapse:collapse;font-size:12.5px}td,th{padding:4px 6px;white-space:nowrap}.m{color:var(--m);text-align:right}.r{text-align:right;font-family:ui-monospace,Menlo,monospace}.b{width:38%;min-width:90px;position:relative}.b i{position:absolute;top:50%;height:7px;margin-top:-3.5px;border-radius:2px}
.trades{max-height:520px;overflow:auto}.trades th{text-align:left;color:var(--m);font-weight:600;border-bottom:1px solid var(--l);position:sticky;top:0;background:var(--p)}.trades td{border-bottom:1px solid var(--l);font-family:ui-monospace,Menlo,monospace;font-size:12px}
ol{margin:0;padding-left:20px}.foot{color:var(--m);font-size:12px;margin-top:20px}svg.eq{width:100%;height:auto;display:block}</style></head><body><div class="w">
<div class="top"><svg width="30" height="24" viewBox="0 0 40 32" fill="currentColor"><rect x="1.5" y="15" width="5.4" height="9" rx="1.4"/><rect x="9.3" y="9" width="5.4" height="12" rx="1.4"/><rect x="17.1" y="5" width="5.4" height="13" rx="1.4"/><path d="M25.5 6.5v19c0 1 1.1 1.6 1.9 1l12-9.5c.6-.5.6-1.5 0-2l-12-9.5c-.8-.6-1.9 0-1.9 1z"/></svg>Strategy Replay<small>Backtest report · ${new Date().toISOString().slice(0, 10)}</small></div>
<h1>${e(M.name)}</h1><p class="sub">${e(M.sub)}</p>
<div class="tiles">${M.tiles.map(([l, v], i) => `<div class="tile"><span>${e(l)}</span><b style="color:${i < 2 ? c : i === 6 ? '#dc2626' : 'inherit'}">${e(v)}</b></div>`).join('')}</div>
<section class="card"><h2>Equity curve</h2><svg class="eq" viewBox="0 0 1000 270" preserveAspectRatio="none" role="img" aria-label="Equity curve"><line x1="0" x2="1000" y1="${yb}" y2="${yb}" stroke="currentColor" stroke-opacity=".35" stroke-dasharray="4 4"/><polygon points="0,270 ${pts} 1000,270" fill="${c}" fill-opacity=".12"/><polyline points="${pts}" fill="none" stroke="${c}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg><p class="sub" style="margin:6px 0 0;display:flex;justify-content:space-between"><span>${e(M.s.from)}</span><span>${e(fmtUSD(lo))} – ${e(fmtUSD(hi))}</span><span>${e(M.s.to)}</span></p></section>
<div class="grid" style="margin-top:12px">${M.groups.map(grp).join('')}</div>
${M.rules.length ? `<section class="card"><h2>Rules tested</h2><ol>${M.rules.map((r) => `<li>${e(r)}</li>`).join('')}</ol></section>` : ''}
<section class="card"><h2>Trades (${M.trades.length})</h2><div class="trades"><table><thead><tr><th>#</th><th>Entry (NY)</th><th>Side</th><th>Entry</th><th>SL</th><th>TP</th><th>Exit (NY)</th><th>Result</th><th>R</th><th>P&amp;L</th></tr></thead><tbody>${M.trades.map((t, n) => `<tr><td>${n + 1}</td><td>${e(fmtT(t.entryT))}</td><td>${t.dir === 1 ? 'Long' : 'Short'}</td><td>${e(fmtP(t.entry))}</td><td>${e(fmtP(t.sl))}</td><td>${e(fmtP(t.tp))}</td><td>${e(fmtT(t.exitT))}</td><td>${t.skipped ? 'skipped' : e(t.outcome)}</td><td style="color:${t.R > 0.01 ? '#16a34a' : t.R < -0.01 ? '#dc2626' : 'inherit'}">${e(fmtR(t.R))}</td><td>${t.skipped ? '—' : e(fmtUSD(t.pnl, true))}</td></tr>`).join('')}</tbody></table></div></section>
<p class="foot">Simulated on historical 1-minute data, minute by minute, without lookahead. Past results do not guarantee future results. Not financial advice. Made with Strategy Replay.</p></div></body></html>`;
  }
  function summaryText() {
    const M = resultsModel(); const t = Object.fromEntries(M.tiles);
    return `${M.name}\n${M.sub.replace(/ · /g, ' | ')}\nNet P&L: ${t['Net P&L']} | Trades: ${t.Trades} | Win rate: ${t['Win rate']} | Expectancy: ${t.Expectancy} | Profit factor: ${t['Profit factor']} | Max drawdown: ${t['Max drawdown']}\nBacktested with Strategy Replay (simulated, past results do not guarantee future results).`;
  }
  function closeShare() { $('#share-menu').hidden = true; $('#share-btn').setAttribute('aria-expanded', 'false'); }
  $('#share-btn').addEventListener('click', (e) => { e.stopPropagation(); const m = $('#share-menu'); m.hidden = !m.hidden; $('#share-btn').setAttribute('aria-expanded', String(!m.hidden)); });
  document.addEventListener('click', (e) => { if (!e.target.closest('.share-wrap')) closeShare(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#share-menu').hidden) { closeShare(); $('#share-btn').focus(); } });
  $('#share-menu').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-share]'); if (!b || !st.acct) return; closeShare();
    const btn = $('#share-btn'); const label = btn.innerHTML; const busy = (t) => { btn.disabled = true; btn.innerHTML = `<span class="spinner"></span> ${t}`; };
    try {
      if (b.dataset.share === 'pdf') { busy('Building the PDF…'); const blob = await pdfReport(); await offerFile(fileBase() + '.pdf', blob, 'PDF download'); }
      else if (b.dataset.share === 'html') await offerFile(fileBase() + '.html', new Blob([htmlReport()], { type: 'text/html' }), 'Download');
      else if (b.dataset.share === 'csv') await offerFile(fileBase() + '.csv', csv(), 'CSV download');
      else { await navigator.clipboard.writeText(summaryText()); flashResults('Summary copied. Paste it in any message.'); }
    } catch (err) { flashResults(`Export failed: ${err.message || 'error'}.`, true); }
    finally { btn.disabled = false; btn.innerHTML = label; }
  });
  // results -> chat: discuss these exact results with the strategy attached
  $('#ask-results').addEventListener('click', () => {
    if (!st.acct) return;
    let s = st.libId && LIB.get(st.libId);
    if (!s) { try { s = saveCurrent(); } catch (e) { s = null; } }
    if (!s) return;
    const M = resultsModel();
    openAsk(); newChat(s.id); st.chat.title = `Results · ${s.name}`;
    $('#ask-market').value = st.result.market; $('#ask-from').value = st.settings.from; $('#ask-to').value = st.settings.to;
    const worst = (g) => { const r = [...g.rows].filter((x) => x.n >= 3).sort((a, b) => a.net - b.net)[0]; return r && r.net < 0 ? r : null; };
    const wd = worst(M.groups[1]), ss = worst(M.groups[0]), mo = worst(M.groups[2]);
    const DAYN = { Mon: 'Mondays', Tue: 'Tuesdays', Wed: 'Wednesdays', Thu: 'Thursdays', Fri: 'Fridays' };
    const chips = [wd && `Why are ${DAYN[wd.k]} losing?`, ss && `Why does ${ss.k} lose money?`, mo && `What happened in ${mo.k}?`, 'At what time are the losing trades taken?', 'How do the trades end, long vs short?'].filter(Boolean).slice(0, 4);
    const t = Object.fromEntries(M.tiles);
    msgs().push({ role: 'assistant', text: `Your backtest of ${M.name} on ${E.MARKETS[st.result.market].name}, ${st.settings.from} to ${st.settings.to}: ${t.Trades} trades, win rate ${t['Win rate']}, net ${t['Net P&L']}, max drawdown ${t['Max drawdown']}.${wd ? ` Weakest weekday: ${wd.k} (${wd.n} trades, ${fmtUSD(wd.net, true)}).` : ''}${ss ? ` Weakest session: ${ss.k} (${fmtUSD(ss.net, true)}).` : ''}\nAsk anything about these results. I rerun the strategy on the same period to answer, and measure results in R (risk units), so the figures are independent of position size.`, chips });
    persistChat(); renderChat();
  });

  // ================================================================ init
  function init() {
    renderDescribe(); renderSteps();
    const saved = store.get('strategy');
    if (st.settings.from < '2024-01-02') st.settings.from = '2024-01-02';
    if (saved) { st.S = normalizeStrategy(saved); st.summary = 'Your last validated strategy.'; unlock('validate'); }
    renderLibrary(); renderEditing();
    showHome();
    $('#ai-status').textContent = 'Connecting AI…';
    const t0 = Date.now();
    (function waitClaude() {
      if (window.claude && typeof window.claude.use === 'function') {
        window.claude.use('sample').then((s) => { st.sample = s; $('#ai-status').textContent = s ? 'AI ready' : 'AI unavailable · built-in parser'; }).catch(() => { $('#ai-status').textContent = 'AI unavailable · built-in parser'; });
        window.claude.use('downloads').then((d) => { st.downloads = d; }).catch(() => {});
      } else if (Date.now() - t0 < 10000) setTimeout(waitClaude, 200);
      else $('#ai-status').textContent = 'AI unavailable · built-in parser';
    })();
    loadMarket(st.settings.market).catch(() => {});
  }
  init();
})();
