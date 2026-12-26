import { OB } from "./ob.js";
import {
  $, esc, S, LS, RK, CR, TREND, XI, DAY, FUTM, SPOT_WS, STABLES, SECTOR_OF, CR_TFS, TFMS2, REPORT_MODES, beep,
  baseOf, px, pct, cls, usd, hms, dmh, tzOff, tzLbl, pctl, cssv, toast, hooks
} from "./state.js";
import { spot, fut, mkStream, parseK, spotWS, exInfo, loadTrend, resolveSym } from "./net.js";
import { riskCheck, riskHTML, trendTag } from "./risk.js";
import { detail } from "./detail.js";
import { CH, chartOpts, bindChartRedraw, bindCrosshairHUD, drawOBOverlay, chartToolsHTML } from "./chart.js";
import { buTone } from "./scanner.js";

import { closedBars, candleStats, countdown, levelHits } from "./report-insights.js";
import { reportControls, trendStrip, pulseHTML, activityHTML, checklistHTML, historyHTML } from "./report-panel.js";

const TIP = {
  delta: "Taker buy minus taker sell volume in $. Takers are the people who cross the spread with market orders, so this shows who is pushing harder.",
  oi: "Open interest: the total size of open futures positions. Rising OI means new money is entering positions.",
  funding: "Perpetual funding intervals vary. Positive = longs pay shorts. Negative = shorts pay longs.",
  ls: "Long/short account ratio: how many futures accounts are net long vs net short. Above 1 = more accounts long.",
  taker: "Futures taker buy/sell ratio over the last hour. Above 1 = aggressive buyers dominate.",
  buildup: "Price change vs open-interest change. Price up + OI up = long build-up; price down + OI up = short build-up; price up + OI down = short covering; price down + OI down = long unwinding.",
  depth: "Resting limit orders in the order book within that distance of the price. More bids = more buyers waiting below.",
  imb: "Order-book imbalance: (bids − asks) ÷ (bids + asks). Positive = more buy orders resting nearby.",
  wall: "The largest cluster of resting orders (grouped in 0.1% price buckets). Big walls can slow price, but they can also be pulled.",
  spread: "Gap between the best ask and the best bid. A wide spread means a higher hidden cost to trade.",
  stops: "Estimate only. Many traders put stops just beyond recent swing highs/lows, especially 'equal' highs/lows. Price often sweeps these.",
  ob: "Order block: the last opposite candle before a strong move that broke structure, using the same rules as the scanner. Fresh = price hasn't come back to it.",
  bos: "Break of structure: price closed beyond the last swing point in the same direction as the trend (continuation).",
  choch: "Change of character: the first break of structure against the previous direction, an early sign of a possible reversal.",
  ema: "Trend = price vs the 20 and 50 period exponential moving averages, plus the direction of the latest break of structure.",
  rsi: "Relative Strength Index (14). Above 70 = stretched up (overbought), below 30 = stretched down (oversold).",
  vwap: "Volume-weighted average price since 00:00 UTC. Above it = buyers in control today.",
  sma50: "50-day simple moving average of daily closes. The research found 'above the 50-day' was the only filter that helped.",
  pivots: "Classic floor pivots from the previous UTC day's high, low and close. Common support/resistance reference points.",
  atr: "Average True Range (14 days): the typical daily range in price terms.",
  corr: "Correlation of returns with BTC. 1 = moves exactly with BTC, 0 = unrelated.",
  bias: "A simple points score from −100 (strongly bearish) to +100 (strongly bullish). It is a summary of the reasons listed, not a prediction.",
};
const tip = (txt, k) => `<span class="tip" title="${esc(TIP[k] || k)}">${txt}</span>`;

/* ---------- indicators ---------- */
export function emaArr(v, n) { const k = 2 / (n + 1), o = []; let e = v[0]; for (let i = 0; i < v.length; i++) { e = i ? v[i] * k + e * (1 - k) : v[0]; o.push(e); } return o; }
export function smaArr(v, n) { const o = []; let s = 0; for (let i = 0; i < v.length; i++) { s += v[i]; if (i >= n) s -= v[i - n]; o.push(i >= n - 1 ? s / n : null); } return o; }
export function rsi14(v, n = 14) { if (v.length < n + 2) return null; let g = 0, l = 0; for (let i = 1; i <= n; i++) { const d = v[i] - v[i - 1]; if (d > 0) g += d; else l -= d; } g /= n; l /= n; for (let i = n + 1; i < v.length; i++) { const d = v[i] - v[i - 1]; g = (g * (n - 1) + Math.max(0, d)) / n; l = (l * (n - 1) + Math.max(0, -d)) / n; } return l === 0 ? 100 : 100 - 100 / (1 + g / l); }
export function fractals(c, p = 3) { const out = []; for (let j = p; j < c.length - p; j++) { let isH = true, isL = true; for (let x = j - p; x <= j + p; x++) { if (c[x][2] > c[j][2]) isH = false; if (c[x][3] < c[j][3]) isL = false; } if (isH) out.push({ type: "H", j, t: c[j][0], px: c[j][2] }); if (isL) out.push({ type: "L", j, t: c[j][0], px: c[j][3] }); } return out; }
export function structureOf(c, p = 3) {
  let dir = null, sh = null, sl = null; const ev = [];
  for (let i = 0; i < c.length; i++) {
    const j = i - p;
    if (j - p >= 0) { let isH = true, isL = true; for (let x = j - p; x <= j + p; x++) { if (c[x][2] > c[j][2]) isH = false; if (c[x][3] < c[j][3]) isL = false; } if (isH) sh = { px: c[j][2], used: false }; if (isL) sl = { px: c[j][3], used: false }; }
    const cl = c[i][4];
    if (sh && !sh.used && cl > sh.px) { ev.push({ type: dir === "down" ? "CHoCH" : "BOS", side: "bull", px: sh.px, t: c[i][0], i }); dir = "up"; sh.used = true; }
    if (sl && !sl.used && cl < sl.px) { ev.push({ type: dir === "up" ? "CHoCH" : "BOS", side: "bear", px: sl.px, t: c[i][0], i }); dir = "down"; sl.used = true; }
  }
  return { dir, ev, last: ev[ev.length - 1] || null };
}
export function trendOf(c) {
  if (!c || c.length < 60) return null; const cl = c.map(k => k[4]), e20 = emaArr(cl, 20), e50 = emaArr(cl, 50), n = cl.length - 1, st = structureOf(c), r = rsi14(cl);
  const up = cl[n] > e20[n] && e20[n] > e50[n], dn = cl[n] < e20[n] && e20[n] < e50[n];
  let label, s; if (up && st.dir !== "down") { label = "Uptrend"; s = 1; } else if (dn && st.dir !== "up") { label = "Downtrend"; s = -1; } else if (cl[n] > e50[n]) { label = "Mixed, leaning up"; s = 0.3; } else { label = "Mixed, leaning down"; s = -0.3; }
  return { label, s, e20: e20[n], e50: e50[n], rsi: r, st, close: cl[n] };
}
export function corr(a, b) { const n = Math.min(a.length, b.length); if (n < 10) return null; let ma = 0, mb = 0; for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n; let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; } return saa && sbb ? sab / Math.sqrt(saa * sbb) : null; }
export function alignedReturns(c1, c2, n) { const m = new Map(c2.map(k => [k[0], k[4]])); const a = [], b = []; for (let i = 1; i < c1.length; i++) { const p0 = m.get(c1[i - 1][0]), p1 = m.get(c1[i][0]); if (p0 && p1) { a.push(c1[i][4] / c1[i - 1][4] - 1); b.push(p1 / p0 - 1); } } return [a.slice(-n), b.slice(-n)]; }

/* ---------- data ---------- */
const coinMeta = sym => { const i = S.info.get(sym) || {}; return S.coins.get(sym) || { sym, base: baseOf(sym), dec: i.dec, tick: i.tick, sector: SECTOR_OF[baseOf(sym)] || "Other" }; };
const kl = async (sym, tf, lim) => (await spot(`/api/v3/klines?symbol=${sym}&interval=${tf}&limit=${lim}`)).map(parseK);
async function minuteHistory(sym) {
  // Always include today's UTC open for VWAP. Spot limits each page to 1,000.
  if (FUTM) return kl(sym, "1m", 1500);
  const latest = await kl(sym, "1m", 1000);
  if (latest.length < 1000) return latest;
  const earlier = await spot(`/api/v3/klines?symbol=${sym}&interval=1m&limit=500&endTime=${latest[0][0] - 1}`);
  return earlier.map(parseK).concat(latest);
}
const hasFut = sym => S.fut.size ? S.fut.has(sym) : null;

async function crLoadFut(sym, g) {
  if (hasFut(sym) === false) { CR.fut = { none: true }; return; }
  const q = p => fut(p).catch(() => null);
  const [oiNow, oiH, pi, gls, tlr] = await Promise.all([q(`/fapi/v1/openInterest?symbol=${sym}`), q(`/futures/data/openInterestHist?symbol=${sym}&period=5m&limit=289`), q(`/fapi/v1/premiumIndex?symbol=${sym}`), q(`/futures/data/globalLongShortAccountRatio?symbol=${sym}&period=5m&limit=96`), q(`/futures/data/takerlongshortRatio?symbol=${sym}&period=5m&limit=96`)]);
  if (g !== CR.gen) return;
  if (!oiNow && !oiH && !pi) { CR.fut = { none: true, unreachable: hasFut(sym) !== false }; return; }
  const h = oiH ? oiH.map(x => ({ t: +x.timestamp, v: +x.sumOpenInterestValue, q: +x.sumOpenInterest })) : [];
  const ago = n => h.length > n ? h[h.length - 1 - n] : null, L = h[h.length - 1];
  const ch = n => { const a = ago(n); return a && L && a.q ? (L.q / a.q - 1) * 100 : null; };
  CR.fut = {
    oiQty: oiNow ? +oiNow.openInterest : L ? L.q : null, oiUsd: L ? L.v : null, ch1: ch(12), ch4: ch(48), ch24: ch(288), hist: h,
    funding: pi ? +pi.lastFundingRate * 100 : null, mark: pi ? +pi.markPrice : null, nextFund: pi ? +pi.nextFundingTime : null,
    ls: gls && gls.length ? +gls[gls.length - 1].longShortRatio : null, longPct: gls && gls.length ? +gls[gls.length - 1].longAccount * 100 : null, lsH: gls ? gls.map(x => +x.longShortRatio) : [],
    tk1h: tlr && tlr.length ? (() => { const x = tlr.slice(-12); const b = x.reduce((a, y) => a + +y.buyVol, 0), s = x.reduce((a, y) => a + +y.sellVol, 0); return s ? b / s : null; })() : null, at: Date.now()
  };
}

async function crLoadDepth(sym, g) { try { const d = await spot(`/api/v3/depth?symbol=${sym}&limit=${FUTM ? 1000 : 5000}`); if (g === CR.gen) { CR.depth = { bids: d.bids.map(x => [+x[0], +x[1]]), asks: d.asks.map(x => [+x[0], +x[1]]), at: Date.now() }; } } catch { } }
async function crLoadTicker(sym, g) {
  try {
    const t = await spot(`/api/v3/ticker/24hr?symbol=${sym}`); if (g !== CR.gen) return;
    CR.t24 = { last: +t.lastPrice, chg: +t.priceChangePercent, qv: +t.quoteVolume, hi: +t.highPrice, lo: +t.lowPrice, n: +t.count };
    if (!CR.allT || Date.now() - CR.rankAt > 300000) { const all = await spot("/api/v3/ticker/24hr"); if (g !== CR.gen) return; CR.allT = all; CR.rankAt = Date.now(); }
    const us = CR.allT.filter(x => x.symbol.endsWith("USDT") && (!S.info.size || S.info.has(x.symbol)) && !STABLES.has(baseOf(x.symbol))).sort((a, b) => b.quoteVolume - a.quoteVolume);
    CR.rank = us.findIndex(x => x.symbol === sym) + 1; CR.nUsdt = us.length; const b = CR.allT.find(x => x.symbol === "BTCUSDT"); if (b) CR.btc.chg24 = +b.priceChangePercent;
  } catch { }
}

export function resetReportData() {
  CR.closedAt = {}; CR.watch = null; CR.alertText = ""; CR.prints = []; CR.replay = null; CR.lastTrade = 0;
  CR.k = {}; CR.depth = CR.book = CR.fut = CR.t24 = null; CR.tape = []; CR.livePx = null;
  CR.A = null; CR.rank = null; CR.nUsdt = 0; CR.asOf = 0; CR.zonesTF = [];
  CR.err = null; CR.loading = true; CR.last = {};
}
export async function crLoad(sym) {
  const g = ++CR.gen; crStopStreams(); CR.sym = sym; CR.loadedSym = sym; LS.set("crSym", sym);
  resetReportData();
  renderReport();
  try {
    const isB = sym === "BTCUSDT", btcFresh = !isB && CR.btc.k1h && CR.btc.k1d && (Date.now() - (CR.btc.at || 0) < 120000);
    const [k1, k5, k15, k1h, k4h, k1d, b1h, b1d] = await Promise.all([
      minuteHistory(sym), kl(sym, "5m", 1000), kl(sym, "15m", 500), kl(sym, "1h", 500), kl(sym, "4h", 500), kl(sym, "1d", 400),
      isB || btcFresh ? null : kl("BTCUSDT", "1h", 200), isB || btcFresh ? null : kl("BTCUSDT", "1d", 60)
    ]);
    if (g !== CR.gen) return;
    CR.k = { "1m": k1, "5m": k5, "15m": k15, "1h": k1h, "4h": k4h, "1d": k1d };
    if (isB) { CR.btc.k1h = k1h; CR.btc.k1d = k1d; CR.btc.at = Date.now(); }
    else if (!btcFresh) { CR.btc.k1h = b1h; CR.btc.k1d = b1d; CR.btc.at = Date.now(); }
    await Promise.all([crLoadFut(sym, g), crLoadDepth(sym, g), crLoadTicker(sym, g), exInfo([sym]).catch(() => { }), TREND.hist.size ? null : loadTrend()]);
    if (g !== CR.gen) return;
  } catch (e) { if (g === CR.gen) { CR.err = e.message || String(e); CR.loading = false; renderReport(); } return; }
  CR.loading = false; CR.asOf = Date.now(); renderReport(); crOpenStreams(g);
  crStartPolling(sym,g);
}

function crStartPolling(sym,g) {
  CR.timers.push(setInterval(() => { if (!document.hidden && g === CR.gen) crLoadDepth(sym, g); }, 20000));
  CR.timers.push(setInterval(() => { if (!document.hidden && g === CR.gen) { crLoadFut(sym, g); crLoadTicker(sym, g); } }, 60000));
  CR.timers.push(setInterval(async () => {
    if (document.hidden || g !== CR.gen) return;
    for (const tf of CR_TFS) {
      if (g !== CR.gen) return;
      try {
        const limit = tf === "1d" ? 400 : ["1m", "5m"].includes(tf) ? 1000 : 500;
        const rows = await kl(sym, tf, limit);
        if (g !== CR.gen) return;
        const merged = new Map(rows.map(row => [row[0], row]));
        for (const row of CR.k[tf] || []) {
          const snapshot = merged.get(row[0]);
          // A current WebSocket candle may be newer than the REST response.
          if (!snapshot || (row[0] === rows.at(-1)?.[0] && row[5] >= snapshot[5])) merged.set(row[0], row);
        }
        CR.k[tf] = [...merged.values()].sort((a, b) => a[0] - b[0]).slice(-1500);
      } catch { /* Keep the stream data and retry at the next poll. */ }
    }
    if (g === CR.gen) { CR.replay = null; crSetMainData(); }
  }, 120000));
  CR.timers.push(setInterval(() => { if (!document.hidden && g === CR.gen) crClocks(); }, 1000));
  CR.timers.push(setInterval(() => { if (!document.hidden && g === CR.gen) crRefresh(); }, 2000));
}

export function crStopStreams() { if (CR.ws) { CR.ws.stop(); CR.ws = null; } for (const t of CR.timers) clearInterval(t); CR.timers = []; }
export function crStop() { $("#cr-view")?.close?.(); crStopStreams(); CR.gen++; for (const k of Object.keys(CR.charts)) { try { CR.charts[k].chart.remove(); } catch { } } CR.charts = {}; CR.loading = false; if (CR._ro) CR._ro.disconnect(); if (CR._ac) { CR._ac.abort(); CR._ac = null; } }
function upsertK(arr, row) { if (!arr) return; const L = arr[arr.length - 1]; if (L && L[0] === row[0]) arr[arr.length - 1] = row; else if (!L || row[0] > L[0]) { arr.push(row); if (arr.length > 1500) arr.shift(); } }

export function reportStreamNames(sym) {
  const s=sym.toLowerCase();
  return [`${s}@aggTrade`,`${s}@bookTicker`,...CR_TFS.map(tf=>`${s}@kline_${tf}`)];
}
export function crSelectMode(mode) {
  if (!Object.hasOwn(REPORT_MODES, mode)) return false;
  CR.mode = mode;
  LS.set("crMode", mode);
  return crSelectTimeframe(REPORT_MODES[mode].start);
}

export function crSelectTimeframe(tf) {
  if (!CR_TFS.includes(tf)) return false;
  CR.tf = tf; LS.set("crTf", tf);
  if ($("#cr-stage")) {
    for (const button of document.querySelectorAll("[data-crtf], [data-crmode]")) {
      const on = button.dataset.crtf === tf || button.dataset.crmode === CR.mode;
      button.classList.toggle("on", on);
      button.setAttribute("aria-pressed", String(on));
    }
  }
  crDrawChart(false);
  crRefresh();
  return true;
}

function crClocks() {
  const now = Date.now(), bar = crChartData().at(-1);
  const clock = $("#cr-clock"), fund = $("#cr-fund");
  if (clock) clock.textContent = countdown(bar?.[0] + TFMS2[CR.tf] - now);
  if (fund) fund.textContent = countdown(CR.fut?.nextFund - now);
}

export function crWatchLevels() {
  const a = CR.A;
  if (!a) return;
  CR.watch = CR.watch ? null : { support: a.sup[0]?.px, resistance: a.res[0]?.px };
  CR.alertText = "";
  showWatch(a);
}

function showWatch(a) {
  const button = $("#cr-watch"), w = CR.watch;
  if (!button) return;
  const support = w ? w.support : a.sup[0]?.px, resistance = w ? w.resistance : a.res[0]?.px;
  button.disabled = !support && !resistance;
  button.textContent = w ? "Stop alerts" : "Watch levels";
  button.setAttribute("aria-pressed", String(!!w));
  setHTML("cr-levels", `Support <b>${px(a.c, support)}</b> · Resistance <b>${px(a.c, resistance)}</b>`);
  setHTML("cr-watch-status", esc(CR.alertText || (w ? "Watching fixed levels while this report is open." : "Get one alert per level while this report stays open.")));
}

function checkLevels(price) {
  if (!CR.watch || !CR.A) return;
  for (const level of levelHits(CR.watch, price)) {
    const msg = `${CR.sym} reached ${level} at ${px(CR.A.c, CR.watch[level])}`;
    delete CR.watch[level];
    if (!CR.watch.support && !CR.watch.resistance) CR.watch = null;
    CR.alertText = msg;
    showWatch(CR.A);
    toast(esc(msg));
    if (S.sound) beep();
    if (S.notify && typeof Notification !== "undefined" && Notification.permission === "granted") {
      try { new Notification(msg); } catch { }
    }
  }
}

export function recordReportTrade(d) {
  const t = +d.T, price = +d.p, amount = price * +d.q;
  if (!(t >= CR.lastTrade && price > 0 && amount > 0 && Number.isFinite(amount))) return;
  CR.livePx = price; CR.lastTrade = t;
  const sec = Math.floor(t / 1000);
  let bucket = CR.tape.at(-1);
  if (bucket?.s !== sec) {
    bucket = { s: sec, buy: 0, sell: 0, n: 0, big: 0 };
    CR.tape.push(bucket);
    while (CR.tape[0].s < sec - 60) CR.tape.shift();
    CR.prints = CR.prints.filter(x => x.t > t - 60000);
  }
  bucket[d.m ? "sell" : "buy"] += amount;
  bucket.n++;
  bucket.big = Math.max(bucket.big, amount);
  // Three per second suffice for the top three over the rolling minute.
  const same = CR.prints.slice(-3).filter(x => Math.floor(x.t / 1000) === sec);
  const smallest = same.length === 3 ? same.reduce((a,b) => a.usd < b.usd ? a : b) : null;
  if (!smallest || amount > smallest.usd) {
    if (smallest) CR.prints.splice(CR.prints.indexOf(smallest), 1);
    CR.prints.push({ t, price, usd: amount, sell: !!d.m });
  }
  checkLevels(price);
}

function crOpenStreams(g) {
  const streams=reportStreamNames(CR.sym);
  const bi = spotWS.bi % SPOT_WS.length, bases = SPOT_WS.slice(bi).concat(SPOT_WS.slice(0, bi));
  CR.ws = mkStream("report", bases, () => "/stream?streams=" + streams.join("/"), d => {
    if (g !== CR.gen) return; CR.asOf = Date.now();
    if (d.e === "aggTrade") recordReportTrade(d);
    else if (d.e === "kline") {
      const k = d.k, row = [k.t, +k.o, +k.h, +k.l, +k.c, +k.q, +k.Q];
      if (k.x) CR.closedAt[k.i] = k.t;
      upsertK(CR.k[k.i], row);
      if (k.i === CR.tf) crChartTick(row, k.x);
    }
    else if (d.b !== undefined && d.a !== undefined && d.u !== undefined) CR.book = { b: +d.b, a: +d.a, bq: +d.B, aq: +d.A };
  }); CR.ws.open();
}

/* ---------- analysis ---------- */
export function crAnalyze() {
  const K = CR.k, k5 = K["5m"]; if (!k5 || !k5.length) return null;
  const now = Date.now(), live5 = k5[k5.length - 1], last = (now - CR.lastTrade < 60000 && CR.livePx) || live5[4], c = coinMeta(CR.sym), A = {};
  A.px = last; A.c = c;
  const win = n => { const x = k5.slice(-n); const buy = x.reduce((a, k) => a + k[6], 0), tot = x.reduce((a, k) => a + k[5], 0); return { buy, sell: tot - buy, tot, delta: 2 * buy - tot, share: tot ? buy / tot * 100 : 50 }; };
  A.flow = { "5m": win(1), "1h": win(12), "4h": win(48), "24h": win(288) };
  const t60 = Math.floor(now / 1000) - 60, tp = CR.tape.filter(x => x.s > t60); A.tape = { buy: tp.reduce((a, x) => a + x.buy, 0), sell: tp.reduce((a, x) => a + x.sell, 0), n: tp.reduce((a, x) => a + x.n, 0), big: Math.max(0, ...tp.map(x => x.big)) };
  const pxAgo = n => k5.length > n ? k5[k5.length - 1 - n][4] : k5[0][1];
  A.pchg = { "1h": (last / pxAgo(12) - 1) * 100, "4h": (last / pxAgo(48) - 1) * 100, "24h": CR.t24 ? CR.t24.chg : (last / pxAgo(288) - 1) * 100 };
  const F = CR.fut; A.fut = F;
  if (F && !F.none) { A.bu4 = OB.buildup(A.pchg["4h"], F.ch4); A.bu24 = OB.buildup(A.pchg["24h"], F.ch24); A.bu1 = OB.buildup(A.pchg["1h"], F.ch1); }
  const sig = w => Math.abs(w.delta) < 0.02 * w.tot ? 0 : Math.sign(w.delta);
  let fp = sig(A.flow["1h"]) + sig(A.flow["4h"]) + sig(A.flow["24h"]);
  if (A.bu4 === "Long build-up") fp += 1; else if (A.bu4 === "Short build-up") fp -= 1; else if (A.bu4 === "Long unwinding") fp -= 0.5; else if (A.bu4 === "Short covering") fp += 0.5;
  A.flowVerdict = fp >= 2 ? "IN" : fp <= -2 ? "OUT" : "MIXED"; A.flowPts = fp;
  A.tr = {};
  for (const tf of CR_TFS) {
    const bars = closedBars(K[tf] || [], TFMS2[tf], now);
    const expected = Math.floor(now / TFMS2[tf]) * TFMS2[tf] - TFMS2[tf];
    const fresh = bars.at(-1)?.[0] === expected &&
      (K[tf].at(-1)[0] > expected || CR.closedAt?.[tf] === expected);
    A.tr[tf] = fresh ? trendOf(bars) : null;
    if (tf === CR.tf) {
      A.bars = bars;
      A.fresh = fresh;
      A.stats = fresh ? candleStats(bars) : null;
    }
  }
  const today0 = Math.floor(now / DAY) * DAY, td = k5.filter(k => k[0] >= today0); const vw = td.length ? OB.sessionVwap(td) : null; A.vwap = vw ? vw[vw.length - 1] : null;
  const d1 = K["1d"] || [], d1c = d1.filter(k => k[0] + DAY <= now), dcl = d1c.map(k => k[4]), sm = smaArr(dcl, 50); A.sma50 = sm[sm.length - 1];
  const prev = d1.find(k => k[0] === today0 - DAY); A.piv = prev ? OB.pivots(prev[2], prev[3], prev[4]) : null; A.prevHL = prev ? { h: prev[2], l: prev[3] } : null;
  const a1d = OB.atr(d1c); A.atrD = a1d[a1d.length - 1]; const rng = d1c.slice(-30).map(k => (k[2] - k[3]) / k[1] * 100).sort((a, b) => a - b); A.typMove = pctl(rng, 0.5);
  const a1h = OB.atr(K["1h"] || []); A.atr1h = a1h[a1h.length - 1] || A.atrD / 5;
  A.zones = [];
  for (const tf of new Set(["5m", "1h", "4h", CR.tf])) {
    const k = (K[tf] || []).filter(x => x[0] + TFMS2[tf] <= now); if (k.length < 60) continue; const obs = OB.findOrderBlocks(k);
    for (const ob of obs.slice(-40)) { const [st] = OB.obStatus(k, ob); if (st === "broken") continue; A.zones.push({ tf, side: ob.side, top: ob.top, bot: ob.bot, t: ob.t, status: st }); }
  }
  A.zones = A.zones.filter(z => Math.abs((z.side === "bull" ? z.top : z.bot) / last - 1) < 0.15);
  const clusters = [];
  for (const tf of ["15m", "1h"]) {
    const k = K[tf] || []; const fr = fractals(k.slice(-300)); const off = Math.max(0, k.length - 300), tol = Math.max(last * 0.001, 0.1 * (tf === "1h" ? A.atr1h : A.atr1h / 2));
    for (const f of fr) {
      const later = k.slice(off + f.j + 1); const swept = f.type === "H" ? later.some(x => x[2] > f.px) : later.some(x => x[3] < f.px); if (swept) continue;
      const ex = clusters.find(c2 => c2.type === f.type && Math.abs(c2.px - f.px) <= tol); if (ex) { ex.n++; ex.tfs.add(tf); ex.px = (ex.px + f.px) / 2; } else clusters.push({ type: f.type, px: f.px, n: 1, tfs: new Set([tf]), t: f.t });
    }
  }
  A.above = clusters.filter(x => x.type === "H" && x.px > last).sort((a, b) => a.px - b.px).slice(0, 4);
  A.below = clusters.filter(x => x.type === "L" && x.px < last).sort((a, b) => b.px - a.px).slice(0, 4);
  if (CR.depth) {
    const D = CR.depth, mid = CR.book ? (CR.book.b + CR.book.a) / 2 : (D.bids[0][0] + D.asks[0][0]) / 2;
    const covB = D.bids.length ? (1 - D.bids[D.bids.length - 1][0] / mid) * 100 : 0, covA = D.asks.length ? (D.asks[D.asks.length - 1][0] / mid - 1) * 100 : 0;
    A.bands = [0.5, 1, 2].map(x => { let b = 0, a = 0; for (const [p, q] of D.bids) { if (p < mid * (1 - x / 100)) break; b += p * q; } for (const [p, q] of D.asks) { if (p > mid * (1 + x / 100)) break; a += p * q; } return { x, b, a, imb: (b - a) / ((b + a) || 1) * 100, partial: covB < x || covA < x }; });
    const bucket = (side) => { const m = new Map(); for (const [p, q] of side) { const d = Math.abs(p / mid - 1) * 100; if (d > 2) break; const key = Math.floor(d * 10); const e = m.get(key) || { usd: 0, top: null, topUsd: 0 }; e.usd += p * q; if (p * q > e.topUsd) { e.topUsd = p * q; e.top = p; } m.set(key, e); } let best = null; for (const [k2, e] of m) if (!best || e.usd > best.usd) best = { ...e, d: k2 / 10 }; return best; };
    A.wallB = bucket(D.bids); A.wallA = bucket(D.asks); A.cov = Math.min(covA, covB);
    const bb = CR.book ? CR.book.b : D.bids[0][0], ba = CR.book ? CR.book.a : D.asks[0][0]; A.spread = { b: bb, a: ba, pct: (ba - bb) / mid * 100 };
  }
  const L = [];
  if (A.piv) for (const k of ["R2", "R1", "P", "S1", "S2"]) L.push({ px: A.piv[k], label: `Pivot ${k}`, kind: "pivot" });
  if (A.prevHL) { L.push({ px: A.prevHL.h, label: "Yesterday's high", kind: "day" }); L.push({ px: A.prevHL.l, label: "Yesterday's low", kind: "day" }); }
  if (A.sma50) L.push({ px: A.sma50, label: "50-day SMA", kind: "sma" });
  if (A.vwap) L.push({ px: A.vwap, label: "Session VWAP", kind: "vwap" });
  for (const z of A.zones) if (z.tf !== "5m") L.push({ px: z.side === "bull" ? z.top : z.bot, label: `${z.tf} ${z.side === "bull" ? "bullish" : "bearish"} OB`, kind: "ob", side: z.side });
  for (const x of [...A.above, ...A.below]) L.push({ px: x.px, label: `${[...x.tfs].join("/")} swing ${x.type === "H" ? "high" : "low"}${x.n > 1 ? ` ×${x.n}` : ""}`, kind: "swing" });
  A.res = L.filter(x => x.px > last * 1.0005).sort((a, b) => a.px - b.px).slice(0, 3);
  A.sup = L.filter(x => x.px < last * 0.9995).sort((a, b) => b.px - a.px).slice(0, 3);
  A.bos = { "15m": A.tr["15m"] && A.tr["15m"].st.last, "1h": A.tr["1h"] && A.tr["1h"].st.last, "4h": A.tr["4h"] && A.tr["4h"].st.last };
  const R = []; const add = (pts, txt) => { if (pts) R.push({ pts: Math.round(pts), txt }); };
  for (const [tf, w] of [["15m", 10], ["1h", 15], ["4h", 15], ["1d", 10]]) { const t = A.tr[tf]; if (t) add(t.s * w, `${tf} trend: ${t.label.toLowerCase()}`); }
  if (A.vwap) add(last > A.vwap ? 8 : -8, `Price ${last > A.vwap ? "above" : "below"} today's VWAP`);
  if (A.sma50) add(last > A.sma50 ? 8 : -8, `Price ${last > A.sma50 ? "above" : "below"} the 50-day SMA`);
  add(sig(A.flow["1h"]) * 6, `Taker flow last 1h: ${A.flow["1h"].delta >= 0 ? "net buying" : "net selling"} ${usd(A.flow["1h"].delta)}`);
  add(sig(A.flow["4h"]) * 8, `Taker flow last 4h: ${A.flow["4h"].delta >= 0 ? "net buying" : "net selling"} ${usd(A.flow["4h"].delta)}`);
  if (A.bu4) add({ "Long build-up": 8, "Short covering": 4, "Long unwinding": -4, "Short build-up": -8 }[A.bu4] || 0, `4h futures: ${A.bu4.toLowerCase()}`);
  const b1 = A.bos["1h"]; if (b1 && (K["1h"].length - 1 - b1.i) <= 48) add(b1.side === "bull" ? 6 : -6, `1h ${b1.type === "CHoCH" ? "change of character" : "break of structure"} ${b1.side === "bull" ? "up" : "down"} at ${px(c, b1.px)}`);
  if (A.bands) { const im = A.bands[1].imb; if (Math.abs(im) > 20) add(im > 0 ? 3 : -3, `Order book ±1% is ${im > 0 ? "bid" : "ask"}-heavy (${Math.abs(im).toFixed(0)}%)`); }
  if (F && !F.none && F.funding !== null) { if (F.funding > 0.05) add(-3, `Funding high (${F.funding.toFixed(3)}%): longs crowded`); else if (F.funding < -0.03) add(3, `Funding negative (${F.funding.toFixed(3)}%): shorts crowded`); }
  A.reasons = R.sort((a, b) => Math.abs(b.pts) - Math.abs(a.pts)); A.score = Math.max(-100, Math.min(100, R.reduce((a, x) => a + x.pts, 0)));
  const base = A.score >= 30 ? "Bullish" : A.score >= 12 ? "Leaning bullish" : A.score <= -30 ? "Bearish" : A.score <= -12 ? "Leaning bearish" : "Neutral, ranging";
  const r1 = A.tr["1h"] && A.tr["1h"].rsi, nearS = A.sup[0] && (last - A.sup[0].px) < 0.4 * A.atr1h, nearR = A.res[0] && (A.res[0].px - last) < 0.4 * A.atr1h;
  let mod = "";
  if (r1 !== null && r1 > 70) mod = A.score > 0 ? " but extended" : ", bouncing hard"; else if (r1 !== null && r1 < 30) mod = A.score < 0 ? " but oversold" : ", after a sharp dip";
  else if (nearR) mod = ", testing resistance"; else if (nearS) mod = ", testing support";
  A.verdict = base + mod; A.tone = A.score >= 12 ? "bull" : A.score <= -12 ? "bear" : "neutral";
  A.setups = [];
  if (A.fresh && A.bars.length >= 60) {
    const tf = CR.tf, closed = A.bars, liveK = K[tf].find(x => x[0] + TFMS2[tf] > now);
    for (const side of ["bull", "bear"]) {
      const ev = OB.evaluate(closed, side, liveK, { targetR: +RK.tgt, checkLive: true }); if (!ev || !ev.plan || ev.state === "Waiting") continue;
      const p = ev.plan, dir = side === "bull" ? 1 : -1, t2 = p.entry + dir * RK.tgt * p.risk;
      const nxt = side === "bull" ? L.filter(x => x.px > p.entry + 0.5 * p.risk).sort((a, b) => a.px - b.px)[0] : L.filter(x => x.px < p.entry - 0.5 * p.risk).sort((a, b) => b.px - a.px)[0];
      A.setups.push({ tf, side, ev, p, t2, next: nxt || null });
    }
  }
  const b1d = CR.btc.k1d || [], k1d = d1, ch7 = (k) => k.length > 8 ? (k[k.length - 1][4] / k[k.length - 8][4] - 1) * 100 : null;
  A.perf = { c24: A.pchg["24h"], b24: CR.btc.chg24 ?? (S.tBTCUSDT && S.tBTCUSDT.chg), c7: ch7(k1d), b7: ch7(b1d) };
  const [ra, rb] = alignedReturns(K["1h"] || [], CR.btc.k1h || [], 168); A.corr1h = CR.sym === "BTCUSDT" ? 1 : corr(ra, rb);
  const [da, db] = alignedReturns(k1d.slice(-61), b1d, 30); A.corrD = CR.sym === "BTCUSDT" ? 1 : corr(da, db);
  return A;
}

/* ---------- rendering ---------- */
const sideWord = s => s === "bull" ? "Bullish" : "Bearish";
const dist = (p, last) => pct((p / last - 1) * 100);
function crShell() {
  const opts = [...S.info.keys()].filter(s => !STABLES.has(baseOf(s))).sort();
  return `<div class="card crhead"><div class="crpick"><input class="search" id="cr-sym" list="cr-list" placeholder="Type a coin, e.g. SOL" value="${esc(baseOf(CR.sym))}" autocomplete="off"><datalist id="cr-list">${opts.map(s => `<option value="${baseOf(s)}">`).join("")}</datalist><button class="btn" id="cr-go">Show report</button>
    <span class="chips">${["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE"].map(b => `<button class="chip" data-crq="${b}USDT">${b}</button>`).join("")}</span></div><div id="cr-top"></div></div>
  <div id="cr-body"></div>`;
}
export function renderReport() {
  const el = $("#v-report"); if (!el) return;
  if (!$("#cr-body")) { el.innerHTML = crShell(); }
  const inp = $("#cr-sym"); if (inp && document.activeElement !== inp) inp.value = baseOf(CR.sym);
  if (CR.err) { $("#cr-top").innerHTML = ""; $("#cr-body").innerHTML = `<div class="card" style="margin-top:14px"><div class="empty">Couldn't load ${esc(baseOf(CR.sym))}: ${esc(CR.err)}. It must be a Binance ${FUTM ? "USDT-M perpetual" : "spot USDT pair"}.</div></div>`; return; }
  if (CR.loading || !CR.k["5m"]) { $("#cr-top").innerHTML = ""; $("#cr-body").innerHTML = `<div class="card" style="margin-top:14px"><div class="loading"><div class="spin"></div>Loading ${esc(baseOf(CR.sym))} from Binance…</div></div>`; return; }
  $("#cr-body").innerHTML = `
  <div class="grid crg" style="margin-top:14px"><div class="card" id="cr-sit"></div><div class="card" id="cr-flow"></div></div>
  <div class="card cr-chart-card" style="margin-top:14px">
    ${reportControls()}
    <div id="cr-home">
      <div id="cr-stage">
        <div class="cr-bar">
          <h3 title="${esc(CR.sym)}">${esc(baseOf(CR.sym))} chart</h3>
          <div class="seg" id="cr-tfseg" role="group" aria-label="Chart timeframe">${CR_TFS.map(t => `<button data-crtf="${t}" aria-pressed="${CR.tf === t}" class="${CR.tf === t ? "on" : ""}">${t}</button>`).join("")}</div>
          <div class="cr-actions">
            <button class="chbtn" data-crzoom="out" aria-label="Zoom out">−</button>
            <button class="chbtn" data-crzoom="in" aria-label="Zoom in">+</button>
            <button class="chbtn" data-chfit="cr" title="Reset zoom to latest candles">Fit</button>
            <button class="chbtn on" id="cr-expand" aria-haspopup="dialog" aria-controls="cr-view">Expand</button>
          </div>
        </div>
        <div class="cr-timing"><span>Closes in <b id="cr-clock">–</b></span><span>Next funding <b id="cr-fund">–</b></span></div>
        <div class="chud" id="cr-hud"></div>
        <div class="chartwrap crchart"><div id="cr-chart" style="position:absolute;inset:0"></div><canvas id="cr-ovl" style="position:absolute;inset:0;pointer-events:none;z-index:2"></canvas></div>
      </div>
      <dialog id="cr-view" aria-label="${esc(CR.sym)} price chart"></dialog>
    </div>
    ${chartToolsHTML("cr", { struct: true, fit: false })}
    <div id="cr-pulse"></div>
    <div class="cr-line cr-watch"><span id="cr-levels"></span><button class="chbtn" id="cr-watch">Watch levels</button></div>
    <div class="note" id="cr-watch-status" role="status"></div>
    <details class="cr-more"><summary>Large trades, fair value gaps &amp; volume profile</summary><div id="cr-activity"></div></details>
    <details class="cr-more"><summary>Order-block history &amp; drawdown</summary><div id="cr-history"></div></details>
    <div class="legend"><span><i style="background:var(--bull-s);border:1px solid var(--bull)"></i>Bullish OB</span><span><i style="background:var(--bear-s);border:1px solid var(--bear)"></i>Bearish OB</span><span><i style="background:var(--acc);height:3px"></i>Session VWAP</span><span><i style="background:var(--warn);height:3px"></i>SMA 50 (this timeframe)</span><span><i style="background:var(--bull);height:2px"></i>Support</span><span><i style="background:var(--bear);height:2px"></i>Resistance</span><span>Volume bars · times ${tzLbl()}</span></div>
    <div class="grid g2" style="margin-top:12px"><div><div class="lbl">${tip("Cumulative buy − sell delta, 5m, last 24h", "delta")}</div><div class="minichart" id="cr-cd"></div></div><div><div class="lbl">${tip("Open interest, 5m, last 24h", "oi")}</div><div class="minichart" id="cr-oi"></div><div class="note" id="cr-oinote"></div></div></div></div>
  <div class="card cr-plans" style="margin-top:14px" id="cr-setup"></div>
  <div class="grid g2" style="margin-top:14px"><div class="card" id="cr-liq"></div><div class="card" id="cr-form"></div></div>
  <div class="card" style="margin-top:14px" id="cr-extra"></div>
  <p class="note" style="margin-top:12px">Educational, not financial advice. Signals only; nothing here places a trade. Stop clusters and liquidity levels are estimates from price structure, not real stop orders.</p>`;
  bindReportView();
  CR.last = {}; crDrawChart(false); crRefresh();
}
function setHTML(id, html) { if (CR.last[id] === html) return; CR.last[id] = html; const e = $("#" + id); if (e) e.innerHTML = html; }

export function crRefresh() {
  if (S.tab !== "report" || !$("#cr-sit")) return; const A = crAnalyze(); if (!A) return; CR.A = A; const c = A.c, F = A.fut;
  crClocks();
  showWatch(A);
  setHTML("cr-trends", trendStrip(A));
  setHTML("cr-pulse", pulseHTML(A));
  setHTML("cr-activity", activityHTML(A));
  setHTML("cr-history", historyHTML(A));
  const tr = TREND.on === null ? "" : `<span class="pill ${TREND.on ? "bull" : "bear"}" title="${esc($("#btctrend") ? $("#btctrend").title : "")}">BTC trend ${TREND.on ? "ON" : "OFF"}</span>`;
  setHTML("cr-top", `<div class="crtitle"><div><span class="crsym">${c.base}<span class="dim">${FUTM ? " USDT perp" : "/USDT"}</span></span> <span class="pill">${c.sector || "Other"}</span> ${FUTM ? "" : hasFut(CR.sym) === false || (F && F.none) ? `<span class="pill" title="No Binance USDT perpetual futures for this coin">spot only</span>` : `<span class="pill info">futures ✓</span>`} ${tr}</div>
    <div class="crpx"><b class="num">${px(c, A.px)}</b> <span class="num ${cls(A.pchg["24h"])}">${pct(A.pchg["24h"])} 24h</span></div>
    <div class="spacer"></div><div class="note">Data as of <b class="num">${hms(CR.asOf || Date.now())} ${tzLbl()}</b> · live via WebSocket <span class="dot ${CR.ws && CR.ws.ws && CR.ws.ws.readyState === 1 ? "ok" : "wait"}"></span></div></div>
    <div class="crverdict ${A.tone}"><div><span class="lbl">Overall market context</span><b>${esc(A.verdict)}</b></div><div class="scorebox" title="${esc(TIP.bias)}"><span class="lbl">Bias score</span><b class="num ${A.score > 0 ? "up" : A.score < 0 ? "dn" : ""}">${A.score > 0 ? "+" : ""}${A.score}</b><div class="biasbar"><i style="left:${50 + A.score / 2}%"></i></div></div><div><span class="lbl">Money flow</span><b class="${A.flowVerdict === "IN" ? "up" : A.flowVerdict === "OUT" ? "dn" : ""}">${A.flowVerdict === "IN" ? "▲ Flowing IN" : A.flowVerdict === "OUT" ? "▼ Flowing OUT" : "◆ Mixed"}</b></div></div>`);
  const lv = (x, up) => `<tr><td>${esc(x.label)}</td><td class="r num">${px(c, x.px)}</td><td class="r num ${up ? "dn" : "up"}">${dist(x.px, A.px)}</td></tr>`;
  setHTML("cr-sit", `<h3>${tip("Why this read", "bias")} <span class="r mut">score ${A.score > 0 ? "+" : ""}${A.score} of ±100</span></h3>
    <ul class="reasonsl">${A.reasons.map(r => `<li><b class="num ${r.pts > 0 ? "up" : "dn"}">${r.pts > 0 ? "+" : ""}${r.pts}</b> ${esc(r.txt)}</li>`).join("") || "<li>No strong signals either way.</li>"}</ul>
    <div class="grid g2" style="gap:10px;margin-top:10px"><div><div class="lbl dn">Nearest resistance</div><table><tbody>${A.res.map(x => lv(x, true)).join("") || `<tr><td class="mut">None found nearby</td></tr>`}</tbody></table></div>
    <div><div class="lbl up">Nearest support</div><table><tbody>${A.sup.map(x => lv(x, false)).join("") || `<tr><td class="mut">None found nearby</td></tr>`}</tbody></table></div></div>`);
  const fr = (k, w) => `<tr><td>${k}</td><td class="r num up">${usd(w.buy)}</td><td class="r num dn">${usd(w.sell)}</td><td class="r num ${cls(w.delta)}"><b>${usd(w.delta)}</b></td><td><div class="gauge sm" title="${w.share.toFixed(0)}% of taker volume was buying"><i style="width:${w.share}%"></i></div></td></tr>`;
  const futHTML = !F ? `<p class="note">Loading futures…</p>` : F.none ? `<div class="callout w" style="margin:10px 0 0"><b>${F.unreachable ? "Futures data unavailable right now." : `${c.base} has no Binance USDT perpetual.`}</b> Open interest, funding and long/short data don't exist for it, so the money-flow read uses spot taker volume only.</div>` :
    `<div class="kv"><div><span>${tip("Open interest", "oi")}</span><b class="num">${usd(F.oiUsd)}</b></div><div><span>OI 1h / 4h / 24h</span><b class="num" style="font-size:13px"><span class="${cls(F.ch1)}">${pct(F.ch1, 1)}</span> · <span class="${cls(F.ch4)}">${pct(F.ch4, 1)}</span> · <span class="${cls(F.ch24)}">${pct(F.ch24, 1)}</span></b></div>
    <div><span>${tip("Funding", "funding")}</span><b class="num ${F.funding > 0.03 ? "dn" : F.funding < 0 ? "up" : ""}">${F.funding === null ? "–" : F.funding.toFixed(4) + "%"}</b></div><div><span>${tip("Long/short accounts", "ls")}</span><b class="num">${F.ls === null ? "–" : F.ls.toFixed(2)} <span class="mut" style="font-size:12px">${F.longPct ? F.longPct.toFixed(0) + "% long" : ""}</span></b></div>
    <div><span>${tip("Futures taker buy/sell 1h", "taker")}</span><b class="num ${F.tk1h > 1 ? "up" : "dn"}">${F.tk1h ? F.tk1h.toFixed(2) : "–"}</b></div><div><span>${tip("Build-up 4h / 24h", "buildup")}</span><b style="font-size:12px"><span class="pill ${buTone(A.bu4)}">${A.bu4}</span> <span class="pill ${buTone(A.bu24)}">${A.bu24}</span></b></div></div>`;
  setHTML("cr-flow", `<h3>${tip("Money flow", "delta")} <span class="r mut">${FUTM ? "perp" : "spot"} taker volume</span></h3>
    <div class="tw"><table><thead><tr><th>Window</th><th class="r">Bought</th><th class="r">Sold</th><th class="r">Net</th><th style="width:30%">Buy share</th></tr></thead><tbody>${["5m", "1h", "4h", "24h"].map(k => fr(k, A.flow[k])).join("")}</tbody></table></div>
    <div class="note" style="margin-top:6px">Live tape, last 60s: <b class="up">${usd(A.tape.buy)}</b> bought · <b class="dn">${usd(A.tape.sell)}</b> sold · ${A.tape.n} trades · largest ${usd(A.tape.big)}</div>${futHTML}
    <p class="note" style="margin-top:8px">Verdict: <b class="${A.flowVerdict === "IN" ? "up" : A.flowVerdict === "OUT" ? "dn" : ""}">money flowing ${A.flowVerdict === "MIXED" ? "both ways (mixed)" : A.flowVerdict}</b>, from the 1h, 4h and 24h net taker flow${A.bu4 ? " and the 4h futures build-up" : ""}.</p>`);
  const wl = (w, side) => w ? `<b class="num ${side === "b" ? "up" : "dn"}">${usd(w.usd)}</b> around ${px(c, w.top)} <span class="mut">(${side === "b" ? "−" : "+"}${w.d.toFixed(1)}–${(w.d + 0.1).toFixed(1)}%)</span>` : "–";
  const cl = (x, up) => `<tr><td>${x.n > 1 ? `<b>Equal ${x.type === "H" ? "highs" : "lows"} ×${x.n}</b>` : `Swing ${x.type === "H" ? "high" : "low"}`} <span class="dim">${[...x.tfs].join("/")}</span></td><td class="r num">${px(c, x.px)}</td><td class="r num ${up ? "dn" : "up"}">${dist(x.px, A.px)}</td></tr>`;
  setHTML("cr-liq", `<h3>Liquidity <span class="r mut">order book ${CR.depth ? "as of " + hms(CR.depth.at) : "loading"}</span></h3>
    ${A.bands ? `<div class="tw"><table><thead><tr><th>${tip("Depth", "depth")}</th><th class="r">Bids $</th><th class="r">Asks $</th><th class="r">${tip("Imbalance", "imb")}</th></tr></thead><tbody>${A.bands.map(b => `<tr><td>±${b.x}%${b.partial ? ` <span class="dim" title="Binance returns at most 5,000 price levels, which don't reach this far for this coin, so this is a floor">≥</span>` : ""}</td><td class="r num up">${usd(b.b)}</td><td class="r num dn">${usd(b.a)}</td><td class="r num ${cls(b.imb)}"><b>${b.imb >= 0 ? "+" : ""}${b.imb.toFixed(0)}%</b></td></tr>`).join("")}</tbody></table></div>
    <div class="plan" style="margin-top:8px"><span>${tip("Biggest bid wall", "wall")}</span><b>${wl(A.wallB, "b")}</b><span>${tip("Biggest ask wall", "wall")}</span><b>${wl(A.wallA, "a")}</b><span>${tip("Spread", "spread")}</span><b class="num">${A.spread.pct.toFixed(4)}% <span class="mut">(${px(c, A.spread.b)} / ${px(c, A.spread.a)})</span></b></div>` : `<p class="note">Loading order book…</p>`}
    <div class="lbl" style="margin-top:12px">${tip("Estimated stop / liquidity clusters", "stops")} <span class="pill warn" style="text-transform:none;letter-spacing:0">estimate</span></div>
    <div class="grid g2" style="gap:10px"><div><div class="note">Above price (buy stops)</div><table><tbody>${A.above.map(x => cl(x, true)).join("") || `<tr><td class="mut">None unswept</td></tr>`}</tbody></table></div><div><div class="note">Below price (sell stops)</div><table><tbody>${A.below.map(x => cl(x, false)).join("") || `<tr><td class="mut">None unswept</td></tr>`}</tbody></table></div></div>`);
  const trRow = tf => { const t = A.tr[tf]; if (!t) return `<tr><td>${tf}</td><td colspan="4" class="mut">not enough data</td></tr>`; const b = t.st.last; return `<tr><td><b>${tf}</b></td><td><span class="pill ${t.s > 0.5 ? "bull" : t.s < -0.5 ? "bear" : ""}">${t.label}</span></td><td class="r num ${t.rsi > 70 ? "dn" : t.rsi < 30 ? "up" : ""}">${t.rsi === null ? "–" : t.rsi.toFixed(0)}</td><td class="num">${b ? `<span class="${b.side === "bull" ? "up" : "dn"}" title="${esc(TIP[b.type === "BOS" ? "bos" : "choch"])}">${b.type} ${b.side === "bull" ? "↑" : "↓"}</span> <span class="dim">${dmh(b.t)}</span>` : "–"}</td></tr>`; };
  const zn = A.zones.slice().sort((a, b) => Math.abs((a.side === "bull" ? a.top : a.bot) - A.px) - Math.abs((b.side === "bull" ? b.top : b.bot) - A.px)).slice(0, 6);
  setHTML("cr-form", `<h3>What's forming</h3>
    <div class="tw"><table><thead><tr><th>TF</th><th>${tip("Trend", "ema")}</th><th class="r">${tip("RSI", "rsi")}</th><th>${tip("Last BOS / CHoCH", "bos")}</th></tr></thead><tbody>${CR_TFS.map(trRow).join("")}</tbody></table></div>
    <div class="plan" style="margin-top:10px"><span>${tip("Session VWAP", "vwap")}</span><b class="num">${px(c, A.vwap)} <span class="${A.px > A.vwap ? "up" : "dn"}">${A.px > A.vwap ? "price above" : "price below"} (${dist(A.vwap, A.px)})</span></b>
    <span>${tip("50-day SMA", "sma50")}</span><b class="num">${px(c, A.sma50)} <span class="${A.px > A.sma50 ? "up" : "dn"}">${A.px > A.sma50 ? "price above" : "price below"}</span></b>
    ${A.piv ? `<span>${tip("Pivots (yesterday)", "pivots")}</span><b class="num" style="white-space:normal;text-align:right">S2 ${px(c, A.piv.S2)} · S1 ${px(c, A.piv.S1)} · P ${px(c, A.piv.P)} · R1 ${px(c, A.piv.R1)} · R2 ${px(c, A.piv.R2)}</b>` : ""}</div>
    <div class="lbl" style="margin-top:12px">${tip("Unbroken order blocks nearby", "ob")}</div><table><tbody>${zn.map(z => `<tr><td><span class="pill ${z.side}">${z.tf} ${sideWord(z.side)}</span></td><td class="num">${px(c, z.bot)} – ${px(c, z.top)}</td><td class="r num">${dist(z.side === "bull" ? z.top : z.bot, A.px)}</td><td class="mut">${z.status === "tested" ? "mitigated" : "fresh"}</td></tr>`).join("") || `<tr><td class="mut">No unbroken zones within 15%</td></tr>`}</tbody></table>`);
  const info = XI.get(CR.sym);
  setHTML("cr-setup", `<h3>${CR.tf} setup checks <span class="r mut">same rules as the scanner · risk check uses your Risk tab settings</span></h3>` + (A.setups.length ? `<div class="grid g2">${A.setups.map((s, i) => {
    const rc = riskCheck(s.side, s.p.entry, s.p.stop, s.t2, info, CR.sym);
    return `<div class="setup ${s.side}"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="pill ${s.side}">${s.side === "bull" ? "Long" : "Short"} · ${s.tf}</span><b>${esc(s.ev.state)}</b>${s.side === "bear" && !FUTM ? `<span class="pill warn" title="Binance spot can't short">futures only · reference on spot</span>` : ""}${trendTag(s.side, true)}</div>
      <p class="note" style="margin:6px 0 8px">${esc(s.ev.detail)}</p>
      ${checklistHTML(A, s, rc)}
      <div class="plan"><span>Entry</span><b class="num">${px(c, s.p.entry)}</b><span>Stop</span><b class="num dn">${px(c, s.p.stop)} <span class="mut">(${s.p.riskPct.toFixed(2)}%)</span></b><span>Target ${(+RK.tgt)}R</span><b class="num up">${px(c, s.t2)}</b><span>Next level</span><b class="num">${s.next ? `${px(c, s.next.px)} <span class="mut">${esc(s.next.label)} · ${(Math.abs(s.next.px - s.p.entry) / s.p.risk).toFixed(1)}R</span>` : "–"}</b></div>
      <div style="margin-top:10px">${riskHTML(c, s.side, s.p, s.t2, rc, true)}</div>
      <div class="sbtns"><button class="btn demo-btn" data-crdemo="${i}">▶ Demo entry <span class="mut">no real money</span></button><button class="btn" style="flex:1" data-crtm="${i}">⏱ Replay this setup on past ${s.tf} candles</button></div></div>`;
  }).join("")}</div>` :
    `<div class="empty" style="padding:16px">${!A.fresh || A.bars.length < 60 ? "Waiting for current, consecutive closed candles." : "No nearby " + CR.tf + " order-block setup. Try a different timeframe."} ${A.zones.length ? `Nearest zone: ${zn[0] ? `${zn[0].tf} ${sideWord(zn[0].side).toLowerCase()} at ${px(c, zn[0].side === "bull" ? zn[0].top : zn[0].bot)} (${dist(zn[0].side === "bull" ? zn[0].top : zn[0].bot, A.px)})` : ""}.` : ""}</div>`));
  const P = A.perf, rel = (a, b) => a === null || b === null || b === undefined ? null : a - b;
  setHTML("cr-extra", `<h3>Extras</h3><div class="kv">
    <div><span>24h: coin vs BTC</span><b class="num"><span class="${cls(P.c24)}">${pct(P.c24, 1)}</span> vs <span class="${cls(P.b24)}">${pct(P.b24, 1)}</span></b></div>
    <div><span>7d: coin vs BTC</span><b class="num"><span class="${cls(P.c7)}">${pct(P.c7, 1)}</span> vs <span class="${cls(P.b7)}">${pct(P.b7, 1)}</span></b></div>
    <div><span>Beat BTC by (24h / 7d)</span><b class="num"><span class="${cls(rel(P.c24, P.b24))}">${pct(rel(P.c24, P.b24), 1)}</span> · <span class="${cls(rel(P.c7, P.b7))}">${pct(rel(P.c7, P.b7), 1)}</span></b></div>
    <div><span>${tip("Correlation with BTC", "corr")}</span><b class="num">${A.corr1h === null ? "–" : A.corr1h.toFixed(2)} <span class="mut" style="font-size:12px">1h·7d</span> · ${A.corrD === null ? "–" : A.corrD.toFixed(2)} <span class="mut" style="font-size:12px">1d·30d</span></b></div>
    <div><span>${tip("ATR (14 days)", "atr")}</span><b class="num">${px(c, A.atrD)} <span class="mut">(${(A.atrD / A.px * 100).toFixed(2)}%)</span></b></div>
    <div><span>Typical daily range</span><b class="num">${isFinite(A.typMove) ? A.typMove.toFixed(2) + "%" : "–"} <span class="mut" style="font-size:12px">median, 30d</span></b></div>
    <div><span>24h volume</span><b class="num">${CR.t24 ? usd(CR.t24.qv) : "–"}${CR.rank ? ` <span class="mut" style="font-size:12px">#${CR.rank} of ${CR.nUsdt} USDT pairs</span>` : ""}</b></div>
    <div><span>24h range</span><b class="num" style="font-size:13px">${CR.t24 ? `${px(c, CR.t24.lo)} – ${px(c, CR.t24.hi)}` : "–"}</b></div>
    <div><span>BTC trend filter</span><b class="${TREND.on ? "up" : TREND.on === false ? "dn" : ""}">${TREND.on === null ? "–" : TREND.on ? "ON" : "OFF"}</b></div></div>`);
  crMiniCharts(A);
  crOverlay();
  if (CR._srAt === undefined || Date.now() - CR._srAt > 15000) { CR._srAt = Date.now(); crPriceLines(A); }
}

/* ---------- charts ---------- */
function crChartData() { return CR.k[CR.tf] || []; }
// Move the same chart into the top layer so its zoom and live feed survive expansion.
function bindReportView() {
  const home = $("#cr-home"), stage = $("#cr-stage"), view = $("#cr-view"), button = $("#cr-expand");
  if (!view.showModal) { button.hidden = true; return; }
  button.onclick = () => {
    if (view.open) { view.close(); return; }
    home.style.height = home.offsetHeight + "px";
    view.append(stage);
    button.textContent = "Close";
    view.showModal();
    button.focus({ preventScroll: true });
  };
  view.onclose = () => {
    home.prepend(stage);
    home.style.height = "";
    button.textContent = "Expand";
    button.focus({ preventScroll: true });
  };
}

export function reportRange(count, width) {
  // Reserve the price axis and leave room to the right of the newest candle.
  const narrow = width <= 900;
  const bars = narrow ? Math.max(20, Math.floor((width - 68) / 9)) : 160;
  return { from: Math.max(0, count - bars), to: count + (narrow ? 2 : 5) };
}

export function crZoomChart(direction) {
  const chart = CR.charts.main?.chart, count = crChartData().length;
  const scale = chart?.timeScale(), range = scale?.getVisibleLogicalRange();
  if (!range || !count) return;
  const span = range.to - range.from;
  const next = direction === "in" ? Math.max(10, span * 0.75) : Math.min(count + 6, span / 0.75);
  if (direction === "in" ? next >= span : next <= span) return;
  // Keep the rightmost visible candle in place, including when browsing history.
  const to = Math.min(count + Math.min(5, next * 0.2), Math.max(range.to, next - 1));
  scale.setVisibleLogicalRange({ from: to - next, to });
  requestAnimationFrame(crOverlay);
}

export function crFitChart() {
  const M = CR.charts.main, d = crChartData(); if (!M || !d.length) return;
  M.chart.timeScale().setVisibleLogicalRange(reportRange(d.length, $("#cr-chart").clientWidth));
  M.chart.priceScale("right").applyOptions({ autoScale: true });
  requestAnimationFrame(crOverlay);
}
export function crDrawChart(keepRange) {
  const el = $("#cr-chart"); if (!el) return; const old = CR.charts.main; let range = null;
  if (old) { if (keepRange) try { range = old.chart.timeScale().getVisibleLogicalRange(); } catch { } try { old.chart.remove(); } catch { } }
  const c = coinMeta(CR.sym), d = crChartData(); if (!d.length) return;
  const chart = LightweightCharts.createChart(el, { autoSize: true, ...chartOpts(), crosshair: { mode: 0 } });
  const pf = { type: "price", precision: Math.min(c.dec ?? 4, 8), minMove: c.tick || 0.0001 };
  const cs = chart.addCandlestickSeries({ upColor: cssv("--bull"), downColor: cssv("--bear"), borderVisible: false, wickUpColor: cssv("--bull"), wickDownColor: cssv("--bear"), priceFormat: pf });
  const vw = chart.addLineSeries({ color: cssv("--acc"), lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat: pf });
  const sm = chart.addLineSeries({ color: cssv("--warn"), lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat: pf });
  const vol = chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
  chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } }); cs.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.2 } });
  CR.charts.main = { chart, cs, vw, sm, vol, lines: [], compact: el.clientWidth < 540 };
  crSetMainData();
  chart.timeScale().setVisibleLogicalRange(range || reportRange(d.length, el.clientWidth));
  if (CR._ro) CR._ro.disconnect();
  if (CR._ac) CR._ac.abort(); CR._ac = new AbortController();
  CR._ro = bindChartRedraw(chart, el, CR._ac, crOverlay);
  CR.charts.main.updateHUD = bindCrosshairHUD(chart, $("#cr-hud"), crChartData, () => coinMeta(CR.sym));
  setTimeout(crOverlay, 100); setTimeout(crOverlay, 500);
  CR._srAt = undefined;
}
export function crUpdateMarkers() {
  const M = CR.charts.main; if (!M) return;
  if (!CH.showStruct) { M.cs.setMarkers([]); return; }
  const d = crChartData(), closed = d.filter(k => k[0] + TFMS2[CR.tf] <= Date.now());
  if (closed.length < 30) { M.cs.setMarkers([]); return; }
  const first = d[Math.max(0, d.length - 500)][0];
  const st = structureOf(closed).ev.filter(e => e.t >= first).slice(-8).map(e => ({
    time: (e.t + tzOff(e.t)) / 1000, position: e.side === "bull" ? "aboveBar" : "belowBar",
    color: cssv(e.side === "bull" ? "--bull" : "--bear"), shape: "circle", text: M.compact ? "" : e.type
  }));
  const a = OB.atr(closed), obs = closed.length > 60 ? OB.findOrderBlocks(closed, a) : [];
  const sigs = OB.entrySignals(closed, a, OB.sessionVwap(closed), OB.dayOpen(closed), obs).filter(s => s.t >= first).slice(-10).map(s => ({
    time: (s.t + tzOff(s.t)) / 1000, position: s.side === "bull" ? "belowBar" : "aboveBar",
    color: cssv(s.side === "bull" ? "--bull" : "--bear"), shape: s.side === "bull" ? "arrowUp" : "arrowDown", text: M.compact ? "" : s.side === "bull" ? "OB Long" : "OB Short"
  }));
  M.cs.setMarkers([...st, ...sigs].sort((x, y) => x.time - y.time));
}
export function crSetMainData() {
  const M = CR.charts.main; if (!M) return; const d = crChartData(), T = k => (k[0] + tzOff(k[0])) / 1000;
  M.cs.setData(d.map(k => ({ time: T(k), open: k[1], high: k[2], low: k[3], close: k[4] })));
  M.vol.setData(d.map(k => ({ time: T(k), value: k[5], color: k[4] >= k[1] ? "rgba(34,197,94,.45)" : "rgba(244,63,94,.45)" })));
  if (["1m", "5m", "15m", "1h"].includes(CR.tf)) { const v = OB.sessionVwap(d); M.vw.setData(d.map((k, i) => ({ time: T(k), value: v[i] }))); } else M.vw.setData([]);
  const s = smaArr(d.map(k => k[4]), 50); M.sm.setData(d.map((k, i) => s[i] === null ? null : { time: T(k), value: s[i] }).filter(Boolean));
  const closed = d.filter(k => k[0] + TFMS2[CR.tf] <= Date.now()); const obs = closed.length > 60 ? OB.findOrderBlocks(closed) : [];
  const first = d[Math.max(0, d.length - 500)][0];
  CR.zonesTF = obs.map(ob => { const [st, , br] = OB.obStatus(closed, ob); return { side: ob.side, t: ob.t, top: ob.top, bot: ob.bot, status: st, end: br !== null ? closed[br][0] : null }; }).filter(z => z.end === null || z.end >= first).slice(-14);
  crUpdateMarkers();
}
function crChartTick(row, closed) {
  const M = CR.charts.main; if (!M) return; const T = (row[0] + tzOff(row[0])) / 1000;
  try {
    M.cs.update({ time: T, open: row[1], high: row[2], low: row[3], close: row[4] });
    M.vol.update({ time: T, value: row[5], color: row[4] >= row[1] ? "rgba(34,197,94,.45)" : "rgba(244,63,94,.45)" });
    if (["1m", "5m", "15m", "1h"].includes(CR.tf)) { const d = crChartData(); if (d.length) { const v = OB.sessionVwap(d); M.vw.update({ time: T, value: v[v.length - 1] }); } }
  } catch { }
  M.updateHUD?.();
  if (closed) crSetMainData();
  crOverlay();
}
function crPriceLines(A) {
  const M = CR.charts.main; if (!M) return; for (const l of M.lines) try { M.cs.removePriceLine(l); } catch { } M.lines = [];
  for (const x of A.res) M.lines.push(M.cs.createPriceLine({ price: x.px, color: cssv("--bear"), lineWidth: 1, lineStyle: 2, axisLabelVisible: !M.compact, title: M.compact ? "" : x.label }));
  for (const x of A.sup) M.lines.push(M.cs.createPriceLine({ price: x.px, color: cssv("--bull"), lineWidth: 1, lineStyle: 2, axisLabelVisible: !M.compact, title: M.compact ? "" : x.label }));
}
export function crOverlay() {
  const M = CR.charts.main, d = crChartData(); if (!M || !d.length) return;
  const setups = CR.A && CR.A.setups;
  const s = setups?.find(x => x.tf === CR.tf);
  const plan = s ? { ...s.p, side: s.side } : null;
  const el = $("#cr-chart"); if (!el) return;
  const compact = el.clientWidth < 540;
  if (M.compact !== compact) {
    M.compact = compact;
    crUpdateMarkers();
    if (CR.A) crPriceLines(CR.A);
  }
  drawOBOverlay($("#cr-ovl"), el, M.chart, M.cs, d, TFMS2[CR.tf], CR.zonesTF, plan, coinMeta(CR.sym), { showBroken: CH.showBroken, compact });
}
function crMini(id, data, color) {
  const el = $("#" + id); if (!el) return; let m = CR.charts[id];
  if (!m) { const chart = LightweightCharts.createChart(el, { autoSize: true, layout: { background: { type: "solid", color: cssv("--card") }, textColor: cssv("--mut") }, grid: { vertLines: { visible: false }, horzLines: { color: cssv("--line") } }, rightPriceScale: { borderColor: cssv("--line") }, timeScale: { borderColor: cssv("--line"), timeVisible: true }, handleScroll: false, handleScale: false, crosshair: { mode: 0 } });
    const s = chart.addAreaSeries({ lineColor: color, topColor: color.replace(")", ",.25)").replace("rgb", "rgba"), bottomColor: "rgba(0,0,0,0)", lineWidth: 2, priceFormat: { type: "volume" }, priceLineVisible: false }); m = CR.charts[id] = { chart, s, n: -1 }; }
  const key = data.length + ":" + (data.length ? data[data.length - 1].value : 0); if (m.key === key) return; m.key = key; m.s.setData(data); m.chart.timeScale().fitContent();
}
function crMiniCharts(A) {
  const k5 = CR.k["5m"].slice(-288); let cum = 0; crMini("cr-cd", k5.map(k => ({ time: (k[0] + tzOff(k[0])) / 1000, value: (cum += 2 * k[6] - k[5]) })), "rgb(124,140,255)");
  const F = A.fut, oiEl = $("#cr-oi");
  if (F && !F.none && F.hist.length) { crMini("cr-oi", F.hist.map(x => ({ time: (x.t + tzOff(x.t)) / 1000, value: x.v })), "rgb(56,189,248)"); setHTML("cr-oinote", `Now ${usd(F.oiUsd)} · 24h ${pct(F.ch24, 1)}`); }
  else if (oiEl && !CR.charts["cr-oi"]) { oiEl.innerHTML = `<div class="empty" style="padding:30px 10px">${F ? "No futures, so no open interest." : "Loading…"}</div>`; }
}

export function openCR(sym) { if (S.sel) detail.close(); if (sym && sym !== CR.sym) { crStop(); CR.sym = sym; } hooks.setTab("report"); window.scrollTo(0, 0); }
export function crGo() { const v = ($("#cr-sym").value || "").trim().toUpperCase().replace(/[\/ ]/g, "").replace(/USDT$/, ""); if (!v) return; const sym = resolveSym(v); if (!sym) { toast(`${esc(v)} isn't a Binance ${FUTM ? "USDT-M perpetual" : "spot USDT pair"}.`); return; } crStop(); $("#v-report").innerHTML = ""; crLoad(sym); }
export function renderReportTab() { if (!$("#cr-body") || !CR.k["5m"] || CR.charts.main === undefined || CR.loadedSym !== CR.sym) { crStop(); $("#v-report").innerHTML = ""; CR.loadedSym = CR.sym; crLoad(CR.sym); } }
export function crReopen() {
  // Timeframe changes no longer stop subscriptions or polling. If explicitly
  // reopening a stopped report, restart the same complete polling schedule.
  if (CR.ws) return;
  const g = CR.gen; crOpenStreams(g); crStartPolling(CR.sym,g);
}
