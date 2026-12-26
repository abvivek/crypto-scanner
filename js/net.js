import { DAY, pivots } from "./ob.js";
import {
  S, FUTM, SPOT_REST, FUT_REST, SPOT_WS, FUT_WS, FUT_WS_MKT, FUT_WS_PUB,
  STABLES, WRAPPED, NON_CRYPTO, SECTOR_OF, UNIVERSE_N, TFMS,
  XI, FUND, FINT, TREND, baseOf, hooks
} from "./state.js";

const restCooldown = new Map();
export async function fetchJ(url, ms = 12000, tries = 1) {
  const host=new URL(url).origin;
  if (Date.now() < (restCooldown.get(host)||0)) { const e=new Error("REST rate limit cooldown"); e.status=429; throw e; }
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { signal: ac.signal });
    if (r.status===429 || r.status===418) {
      const retry=r.headers.get("Retry-After"), seconds=Number(retry);
      const wait=retry && Number.isFinite(seconds) ? seconds*1000 : retry && Number.isFinite(Date.parse(retry)) ? Date.parse(retry)-Date.now() : r.status===418 ? 120000 : 5000;
      const delay=Math.max(1000,wait);
      restCooldown.set(host,Math.max(restCooldown.get(host)||0,Date.now()+delay));
      if (tries>0 && r.status===429 && delay<=10000) { clearTimeout(t); await new Promise(res=>setTimeout(res,delay)); return fetchJ(url,ms,tries-1); }
    }
    if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; throw e; }
    return await r.json();
  } finally { clearTimeout(t); }
}

export let spotRestIdx = 0;
let FX_MEMO = null;

export const toFapi = path => path
  .replace(/^\/api\/v3\/exchangeInfo.*$/, "/fapi/v1/exchangeInfo")
  .replace(/^\/api\/v3\//, "/fapi/v1/")
  .replace(/([?&]limit=)(\d+)/, (m, a, n) => a + (/depth/.test(path) ? Math.min(1000, +n) : Math.min(1500, +n)));

export async function spot(path) {
  if (FUTM) {
    const fp = toFapi(path);
    if (fp === "/fapi/v1/exchangeInfo") {
      if (!FX_MEMO) FX_MEMO = fetchJ(FUT_REST[0] + fp, 20000).catch(e => { FX_MEMO = null; throw e; });
      const j = await FX_MEMO; S.conn.rest = "ok";
      if (/[?&]symbols?=/.test(path)) {
        const want = new Set(path.match(/symbols=([^&]+)/) ? JSON.parse(decodeURIComponent(path.match(/symbols=([^&]+)/)[1])) : [path.match(/symbol=([^&]+)/)[1]]);
        return { ...j, symbols: j.symbols.filter(x => want.has(x.symbol)) };
      }
      return j;
    }
    try { const j = await fetchJ(FUT_REST[0] + fp); S.conn.rest = "ok"; return j; }
    catch (e) { if (e.status !== 400) S.conn.rest = "bad"; throw e; }
  }
  let err;
  for (let n = 0; n < SPOT_REST.length; n++) {
    const i = (spotRestIdx + n) % SPOT_REST.length;
    try { const j = await fetchJ(SPOT_REST[i] + path); spotRestIdx = i; S.conn.rest = "ok"; return j; }
    catch (e) { err = e; if (e.status === 400) throw e; }
  }
  S.conn.rest = "bad"; throw err;
}

export async function fut(path) { return fetchJ(FUT_REST[0] + path); }

export async function pool(items, n, fn) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k]); } catch { out[k] = null; } }
  }));
  return out;
}

export class Stream {
  constructor(name, bases, pathFn, onMsg, maxFail = 0) {
    this.name = name; this.bases = bases; this.pathFn = pathFn; this.onMsg = onMsg;
    this.maxFail = maxFail; this.bi = 0; this.ws = null; this.tries = 0; this.last = 0;
    this.closed = false; this.timer = null; this.url = "";
  }
  open() {
    if (this.closed) return; const path = this.pathFn(); if (!path) return;
    const url = this.url = this.bases[this.bi % this.bases.length] + path; let opened = false;
    try { this.ws = new WebSocket(url); } catch { this.bi++; return this.retry(); }
    S.conn[this.name] = "wait"; hooks.renderStatus();
    const ws = this.ws;
    const to = setTimeout(() => { if (!opened) { try { ws.close(); } catch { } } }, 9000);
    ws.onopen = () => { if (this.closed || ws !== this.ws) return; opened = true; clearTimeout(to); this.tries = 0; this.last = Date.now(); S.conn[this.name] = "ok"; hooks.renderStatus(); };
    ws.onmessage = ev => { if (this.closed || ws !== this.ws) return; this.last = Date.now(); S.lastMsg = this.last; let m; try { m = JSON.parse(ev.data); } catch { return; } this.onMsg(m.data || m, m.stream); };
    ws.onerror = () => { };
    ws.onclose = () => {
      clearTimeout(to); if (this.closed || ws !== this.ws) return;
      if (!opened) this.bi++;
      if (this.maxFail && !opened && this.tries + 1 >= this.maxFail) { this.stop(); S.conn[this.name] = "off"; hooks.renderStatus(); return; }
      S.conn[this.name] = "bad"; hooks.renderStatus(); this.retry();
    };
  }
  retry() { clearTimeout(this.timer); const d = Math.min(30000, 1000 * 2 ** Math.min(this.tries++, 5)); this.timer = setTimeout(() => this.open(), d); }
  restart() { this.stop(); this.closed = false; this.tries = 0; this.open(); }
  stop() { this.closed = true; clearTimeout(this.timer); const ws = this.ws; this.ws = null; if (ws) { try { ws.close(); } catch { } } }
  watchdog(ms) { if (this.ws && this.ws.readyState === 1 && Date.now() - this.last > ms) { try { this.ws.close(); } catch { } } }
}

export class DualStream {
  constructor(name, pathFn, onMsg) {
    const split = () => {
      const p = pathFn(); if (!p) return [[], []];
      const all = p.replace(/^\/stream\?streams=/, "").split("/").filter(Boolean).map(x => x.replace(/@depth(\d+)@1000ms$/, "@depth$1@500ms"));
      return [all.filter(x => !/@(depth|bookTicker)/.test(x)), all.filter(x => /@(depth|bookTicker)/.test(x))];
    };
    const norm = (d, st) => { if (d && d.e === "depthUpdate" && Array.isArray(d.b)) { d.bids = d.b; d.asks = d.a; } onMsg(d, st); };
    this.name = name;
    this.m = new Stream(name, FUT_WS_MKT, () => { const a = split()[0]; return a.length ? "/stream?streams=" + a.join("/") : null; }, norm);
    this.b = new Stream(name + "Book", FUT_WS_PUB, () => { const a = split()[1]; return a.length ? "/stream?streams=" + a.join("/") : null; }, norm);
  }
  open() { this.m.open(); this.b.open(); }
  stop() { this.m.stop(); this.b.stop(); }
  restart() { this.m.restart(); this.b.restart(); }
  watchdog(ms) { this.m.watchdog(ms); this.b.watchdog(ms); }
  get ws() { return this.m.ws || this.b.ws; }
  get bi() { return this.m.bi; }
  get last() { return Math.max(this.m.last, this.b.last); }
  get url() { return this.m.url || this.b.url; }
  get closed() { return this.m.closed; }
}

export const mkStream = (name, bases, pathFn, onMsg) => FUTM ? new DualStream(name, pathFn, onMsg) : new Stream(name, bases, pathFn, onMsg);

export const resolveSym = v => {
  v = String(v || "").trim().toUpperCase().replace(/[\/ ]/g, "").replace(/USDT$/, "");
  if (!v || !/^[\p{L}\p{N}]{1,40}$/u.test(v)) return null;
  const cand = [v + "USDT", "1000" + v + "USDT", "1000000" + v + "USDT", "1M" + v + "USDT"];
  return !S.info.size ? cand[0] : cand.find(x => S.info.has(x)) || null;
};

export const secOf = b => SECTOR_OF[b] || SECTOR_OF[b.replace(/^(1000000|1000|1M)(?=[A-Z])/, "")] || "Other";
export const parseK = k => [k[0], +k[1], +k[2], +k[3], +k[4], +k[7], +k[10]];

export function parseFilters(s) {
  const f = t => (s.filters || []).find(x => x.filterType === t) || {};
  const lot = f("LOT_SIZE"), mlot = f("MARKET_LOT_SIZE"), mn = f("MIN_NOTIONAL"), nt = f("NOTIONAL");
  const step = Math.max(+lot.stepSize || 0, +mlot.stepSize || 0);
  const minQty = Math.max(+lot.minQty || 0, +mlot.minQty || 0);
  const maxQty = Math.min(+lot.maxQty || Infinity, +mlot.maxQty || Infinity);
  return { sym: s.symbol, step, minQty, maxQty, minNotional: Math.max(+(nt.minNotional || 0), +(mn.minNotional || 0), +(mn.notional || 0)), maxNotional: +nt.maxNotional || Infinity, fut: !!s.contractType };
}

export async function loadUniverse() {
  if (!S.info.size && FUTM) {
    const fx = await spot("/api/v3/exchangeInfo");
    for (const s of fx.symbols) if (s.contractType === "PERPETUAL" && s.status === "TRADING" && s.quoteAsset === "USDT" && (!s.underlyingType || s.underlyingType === "COIN")) {
      const pf = (s.filters || []).find(f => f.filterType === "PRICE_FILTER"); const tick = pf ? +pf.tickSize : 0.0001;
      S.info.set(s.symbol, { tick, dec: Math.max(0, Math.round(-Math.log10(tick))) }); S.fut.add(s.symbol); XI.set(s.symbol, parseFilters(s));
    }
    S.conn.futRest = "ok";
  }
  if (!S.info.size) {
    const ex = await spot("/api/v3/exchangeInfo?permissions=SPOT");
    for (const s of ex.symbols) if (s.status === "TRADING" && s.quoteAsset === "USDT") {
      const pf = (s.filters || []).find(f => f.filterType === "PRICE_FILTER"); const tick = pf ? +pf.tickSize : 0.0001;
      S.info.set(s.symbol, { tick, dec: Math.max(0, Math.round(-Math.log10(tick))) }); XI.set(s.symbol,parseFilters(s));
    }
    try { const fx = await fut("/fapi/v1/exchangeInfo"); for (const s of fx.symbols) if (s.contractType === "PERPETUAL" && s.status === "TRADING") S.fut.add(s.symbol); S.conn.futRest = "ok"; }
    catch (e) { S.conn.futRest = "bad"; console.warn("futures exchangeInfo unavailable", e.message); }
  }
  const tk = await spot("/api/v3/ticker/24hr");
  for (const t of tk) if (t.symbol === "BTCUSDT" || t.symbol === "ETHUSDT") S["t" + t.symbol] = { last: +t.lastPrice, chg: +t.priceChangePercent };
  const rows = tk.filter(t => {
    const s = t.symbol; if (!s.endsWith("USDT") || !S.info.has(s)) return false; const b = baseOf(s);
    if (STABLES.has(b) || WRAPPED.has(b) || NON_CRYPTO.has(b)) return false;
    if (b.length >= 5 && b.endsWith("B") && !S.fut.has(s)) return false;
    if (b.length > 4 && /(UP|DOWN|BULL|BEAR)$/.test(b)) return false;
    return +t.lastPrice > 0 && +t.count > 0;
  }).sort((a, b) => b.quoteVolume - a.quoteVolume).slice(0, UNIVERSE_N);
  const fresh = [], previous = new Set(S.uni);
  for (const t of rows) {
    let c = S.coins.get(t.symbol);
    if (!c) { c = { sym: t.symbol, base: baseOf(t.symbol), sector: secOf(baseOf(t.symbol)), k5: [], live: null, oiChg: null, funding: null, ...S.info.get(t.symbol) }; S.coins.set(t.symbol, c); }
    if (!previous.has(t.symbol)) fresh.push(c);
    c.last = +t.lastPrice; c.open24 = +t.openPrice; c.chg24 = +t.priceChangePercent; c.qv24 = +t.quoteVolume;
  }
  const next = rows.map(r => r.symbol); const changed = next.join() !== S.uni.join();
  S.uni = next;
  return { fresh, changed };
}

export async function loadCandles(c) {
  const today0 = Math.floor(Date.now() / DAY) * DAY;
  const [k5, d1] = await Promise.all([spot(`/api/v3/klines?symbol=${c.sym}&interval=5m&startTime=${today0 - 2 * DAY}&limit=1000`), spot(`/api/v3/klines?symbol=${c.sym}&interval=1d&limit=9`)]);
  const now = Date.now(); const ks = k5.map(parseK);
  mergeSnapshot(c, "5m", ks, now);
  const d = d1.map(parseK);
  const past = d.filter(k => k[0] < today0).slice(-7).map(k => k[5]);
  c.avgQv = past.length ? past.reduce((a, b) => a + b, 0) / past.length : c.qv24;
  const prev = d.find(k => k[0] === today0 - DAY); c.piv = prev ? pivots(prev[2], prev[3], prev[4]) : null; c.pivDay = today0;
}

export function candleSeries(c, tf) {
  return tf === "5m" ? { k: c.k5 ||= [], live: c.live || null } :
    { k: (c.tfK ||= {})[tf] ||= [], live: (c.tfLive ||= {})[tf] || null };
}
export function setCandleSeries(c, tf, k, live) {
  if (tf === "5m") { c.k5 = k; c.live = live; }
  else { (c.tfK ||= {})[tf] = k; (c.tfLive ||= {})[tf] = live; }
}
export function contiguousTail(k, step) {
  let start = k.length - 1;
  while (start > 0 && k[start][0] - k[start - 1][0] === step) start--;
  return k.slice(Math.max(0, start));
}
function mergeSnapshot(c, tf, rows, now) {
  const step = TFMS[tf], { k, live } = candleSeries(c, tf), snapshot = new Map(rows.filter(x => x[0] + step <= now).map(x => [x[0], x]));
  // Existing closed WebSocket events are authoritative over older REST snapshots.
  for (const x of k) snapshot.set(x[0], x);
  const merged = contiguousTail([...snapshot.values()].sort((a,b) => a[0]-b[0]), step).slice(-(tf === "5m" ? 900 : 300));
  const candidates = [rows.find(x => x[0] + step > now), live].filter(x => x && (!merged.length || x[0] > merged.at(-1)[0]));
  candidates.sort((a,b) => a[0]-b[0]);
  setCandleSeries(c, tf, merged, candidates.at(-1) || null);
}
export async function fetchMissingCandles(sym, tf, from, until, request = spot) {
  const step = TFMS[tf], out = [];
  if (!step || from >= until) return out;
  while (from < until) {
    const limit = Math.min(1000, Math.ceil((until-from)/step));
    const rows = (await request(`/api/v3/klines?symbol=${encodeURIComponent(sym)}&interval=${tf}&startTime=${from}&endTime=${until-1}&limit=${limit}`)).map(parseK);
    for (const row of rows) {
      if (row[0] !== from || row[0] >= until) throw new Error("Non-contiguous candle history");
      out.push(row); from += step;
    }
    if (!rows.length) throw new Error("Missing candle history");
  }
  return out;
}
export const scannerStreams = () => ["!miniTicker@arr", ...S.uni.flatMap(sym =>
  [...new Set(["5m", S.scanTf])].map(tf => sym.toLowerCase() + "@kline_" + tf))];

export async function loadScanTF(c, tf) {
  if (!c || tf === "5m") return;
  const ms = TFMS[tf] || 900000;
  const ks = (await spot(`/api/v3/klines?symbol=${c.sym}&interval=${tf}&limit=300`)).map(parseK);
  const now = Date.now();
  mergeSnapshot(c, tf, ks, now);
}

export async function loadOI(c) {
  if (!S.fut.has(c.sym)) { c.oiChg = null; return; }
  const h = await fut(`/futures/data/openInterestHist?symbol=${c.sym}&period=1h&limit=25`);
  if (h && h.length >= 2) { const a = +h[0].sumOpenInterest, b = +h[h.length - 1].sumOpenInterest; c.oiChg = a ? (b / a - 1) * 100 : 0; c.oiUsd = +h[h.length - 1].sumOpenInterestValue; }
}

export async function loadFunding() {
  try {
    const p = await fut("/fapi/v1/premiumIndex");
    for (const x of p) {
      FUND.set(x.symbol, { r: +x.lastFundingRate, T: +x.nextFundingTime, mark: +x.markPrice });
      const c = S.coins.get(x.symbol); if (c) { c.funding = +x.lastFundingRate * 100; c.mark = +x.markPrice; }
    }
  } catch { }
}

export async function loadFundInfo() {
  if (!FUTM) return;
  try { const j = await fut("/fapi/v1/fundingInfo"); for (const x of j) if (+x.fundingIntervalHours) FINT.set(x.symbol, +x.fundingIntervalHours); } catch { }
}

export async function ensureFund(sym) {
  if (!FUTM || !sym || FUND.has(sym)) return;
  try { const x = await fut(`/fapi/v1/premiumIndex?symbol=${sym}`); FUND.set(sym, { r: +x.lastFundingRate, T: +x.nextFundingTime, mark: +x.markPrice }); } catch { }
}

export async function exInfo(syms) {
  const need = syms.filter(s => !XI.has(s));
  for (let i = 0; i < need.length; i += 60) {
    const part = need.slice(i, i + 60);
    try { const j = await spot(`/api/v3/exchangeInfo?symbols=${encodeURIComponent(JSON.stringify(part))}`); for (const s of j.symbols) XI.set(s.symbol, parseFilters(s)); }
    catch { for (const s of part) { try { const j = await spot(`/api/v3/exchangeInfo?symbol=${s}`); XI.set(s, parseFilters(j.symbols[0])); } catch { } } }
  }
  if (FUTM) await Promise.all(syms.map(ensureFund));
  return syms.map(s => XI.get(s));
}

export async function loadTrend() {
  try {
    const d = (await spot("/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=1000")).map(parseK).filter(k => k[0] + DAY <= Date.now());
    const hist = new Map(); let sum = 0;
    for (let i = 0; i < d.length; i++) { sum += d[i][4]; if (i >= 50) sum -= d[i - 50][4]; if (i >= 49) hist.set(d[i][0] + DAY, { on: d[i][4] > sum / 50, close: d[i][4], sma: sum / 50 }); }
    const L = hist.get(d[d.length - 1][0] + DAY);
    Object.assign(TREND, { on: L.on, close: L.close, sma: L.sma, day: d[d.length - 1][0], hist });
  } catch (e) { console.warn("BTC trend unavailable", e.message); }
  if (hooks.renderTrend) hooks.renderTrend();
}

const HC = new Map();
export async function fetchHist(sym, tf, n) {
  const key = `${sym}|${tf}|${n}`, hit = HC.get(key); if (hit && Date.now() - hit.at < 120000) return hit.k;
  let out = [], end = null;
  while (out.length < n + 1) {
    const lim = Math.min(1000, n + 1 - out.length);
    const k = (await spot(`/api/v3/klines?symbol=${sym}&interval=${tf}&limit=${lim}${end ? `&endTime=${end}` : ""}`)).map(parseK);
    if (!k.length) break; out = k.concat(out); end = k[0][0] - 1; if (k.length < lim) break;
  }
  const ms = TFMS[tf], now = Date.now(); out = out.filter(k => k[0] + ms <= now).slice(-n);
  if (HC.size >= 20) HC.delete(HC.keys().next().value);
  HC.set(key, { at: Date.now(), k: out }); return out;
}

export const spotWS = mkStream("spot", SPOT_WS, () => S.uni.length ? "/stream?streams=" + scannerStreams().join("/") : null, (d, st) => hooks.onSpot(d, st));
export const futWS = new Stream("fut", FUT_WS, () => "/stream?streams=!markPrice@arr@1s/!forceOrder@arr", (d, st) => hooks.onFut(d, st), FUTM ? 0 : 2);
