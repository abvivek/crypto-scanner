import { OB } from "./ob.js";
import {
  $, esc, S, LS, RK, XI, DAY, TOP, UNIVERSE_N, SECTOR_ORDER, FUTM,
  SPOT_REST, FUT_REST, SPOT_WS, FUND, TFMS,
  tzNow, hms, dmh, tzLbl, pct, cls, usd, px, baseOf, cssv, toast, beep, demoBtn, hooks
} from "./state.js";
import { spotWS, pool, loadScanTF, loadCandles, candleSeries, setCandleSeries, fetchMissingCandles, contiguousTail } from "./net.js";
import { riskCheck, againstTrend, trendTag, trendKnown } from "./risk.js";
import { detail } from "./detail.js";

function scanSeries(c) {
  return candleSeries(c, S.scanTf);
}

export function tradeCheck(c) {
  const ev = c && c.ev; if (!ev || !ev.plan || ev.state === "Waiting") return null;
  const p = ev.plan, side = ev.want, tg = side === "bull" ? p.entry + RK.tgt * p.risk : p.entry - RK.tgt * p.risk;
  const rc = riskCheck(side, p.entry, p.stop, tg, XI.get(c.sym), c.sym);
  const unverified = !trendKnown() || rc.verdict === "Unverified" || c.gaps?.has(S.scanTf) || c.gaps?.has("5m") ||
    (S.ready && (!seriesCurrent(c, S.scanTf) || !seriesCurrent(c, "5m")));
  if (unverified && rc.verdict === "OK") {
    rc.verdict = "Unverified"; rc.reasons.push("BTC trend or current candle data is unavailable.");
  }
  const ok = rc.verdict === "OK" && !againstTrend(side) && rc.stopPct >= 0.4;
  return { ok, rc };
}

let scanChange = 0;
export async function switchScanTf(tf) {
  if (!["5m", "15m", "1h"].includes(tf)) return;
  const generation = ++scanChange; S.scanTf = tf; LS.set("scanTf", tf);
  for (const c of S.coins.values()) c.ev = null;
  if (tf !== "5m" && S.uni.length) {
    const syms = S.uni.map(s => S.coins.get(s)).filter(Boolean);
    toast(`Loading ${tf} candles for ${syms.length} coins…`);
    await pool(syms, 6, c => loadScanTF(c, tf));
  }
  if (generation !== scanChange) return;
  if (S.ready) spotWS.restart();
  liveEvalAt = 0; recompute(); render.scanner();
}
const seriesCurrent = (c, tf, now = Date.now()) => {
  const {k} = candleSeries(c, tf), step = TFMS[tf];
  return step && k.length >= 60 && k.at(-1)[0] + step * 2 + 10000 >= now;
};

/* ---------------- computation ---------------- */
export function todayCandles(c) {
  const t0 = Math.floor(Date.now() / DAY) * DAY;
  const a = c.k5.filter(k => k[0] >= t0);
  if (c.live && c.live[0] >= t0) a.push(c.live);
  return a;
}

export function metrics(c) {
  const td = todayCandles(c); if (!td.length) return false;
  const vw = OB.sessionVwap(td); c.vwap = vw[vw.length - 1]; c.dayOpen = td[0][1];
  c.intra = (c.last / c.dayOpen - 1) * 100; c.vwapDist = (c.last / c.vwap - 1) * 100;
  c.volRatio = c.avgQv ? c.qv24 / c.avgQv : 1;
  c.deltaToday = td.reduce((a, k) => a + (2 * k[6] - k[5]), 0);
  const h1 = [...c.k5.slice(-11), ...(c.live ? [c.live] : [])]; c.delta1h = h1.reduce((a, k) => a + (2 * k[6] - k[5]), 0);
  c.buildup = OB.buildup(c.chg24, c.oiChg);
  return true;
}

export function evalCoin(c, closedNow) {
  const { k, live } = scanSeries(c);
  if (k.length < 60 || c.gaps?.has(S.scanTf)) { c.ev = null; return; }
  const want = (c.score ?? 0) >= 0 ? "bull" : "bear";
  const prev = c.ev; c.ev = OB.evaluate(k, want, live);
  if (!closedNow || !S.ready) return;
  const inTop = (want === "bull" ? S.bull : S.bear).slice(0, TOP).includes(c.sym);
  const ev = c.ev;
  const tc = tradeCheck(c);
  const allowAlert = inTop && (!S.alertTradeable || (tc && tc.ok));
  if (ev.confirmedNow) {
    const key = `${c.sym}|${S.scanTf}|${ev.confirmedNow.t}|${ev.want}`;
    if (!S.alerted.has(key)) { S.alerted.add(key); LS.set("alerted", [...S.alerted].slice(-300)); addLog(c, ev.state, ev.detail, allowAlert ? "alert" : "info", ev.plan); }
  } else if (ev.pinWarn) {
    const key = `${c.sym}|${S.scanTf}|pin|${k[k.length - 1][0]}`;
    if (!S.alerted.has(key)) { S.alerted.add(key); LS.set("alerted", [...S.alerted].slice(-300)); addLog(c, ev.state, ev.detail, allowAlert ? "alert" : "info"); }
  } else if (ev.state.startsWith("In zone") && (!prev || !prev.state.startsWith("In zone")) && inTop) {
    addLog(c, ev.state, ev.detail, "zone");
  }
}

let liveEvalAt = 0;
export function recompute() {
  const rows = []; for (const s of S.uni) { const c = S.coins.get(s); if (c && !c.gaps?.has("5m") && seriesCurrent(c,"5m") && metrics(c)) rows.push(c); }
  OB.score(rows);
  rows.sort((a, b) => b.score - a.score);
  rows.forEach((c, i) => { c.rank = i + 1; c.rankBear = rows.length - i; c.bias = c.score >= 0 ? "bull" : "bear"; });
  S.rows = rows; S.N = rows.length;
  S.bull = rows.filter(c => c.score > 0 && c.vwapDist > 0).map(c => c.sym);
  S.bear = rows.filter(c => c.score < 0 && c.vwapDist < 0).sort((a, b) => a.score - b.score).map(c => c.sym);
  const sec = {}; for (const c of rows) { const s = sec[c.sector] ||= { n: 0, delta: 0, qv: 0, score: 0, intra: 0 }; s.n++; s.delta += c.deltaToday; s.qv += c.qv24; s.score += c.score; s.intra += c.intra; }
  S.sectors = SECTOR_ORDER.filter(k => sec[k]).map(k => ({ name: k, ...sec[k], score: sec[k].score / sec[k].n, intra: sec[k].intra / sec[k].n }));
  S.netDelta = rows.reduce((a, c) => a + c.deltaToday, 0); S.netDelta1h = rows.reduce((a, c) => a + c.delta1h, 0);
  if (Date.now() - liveEvalAt > 15000) { liveEvalAt = Date.now(); for (const c of rows) { const { k, live } = scanSeries(c); if (k.length >= 60 && !c.gaps?.has(S.scanTf) && seriesCurrent(c,S.scanTf)) c.ev = OB.evaluate(k, c.bias, live); else c.ev = null; } }
  S.lastUpd = Date.now();
}

export let liqDirty = false;
export function clearLiqDirty() { liqDirty = false; }

// Only one repair per symbol/timeframe; retain the latest closed/live messages while repairing.
const repairing = new Map();
const repairAfter = new Map();
const gapQueue = [];
let activeRepairs = 0;
function limitedRepair(fn) {
  return new Promise((resolve,reject) => {
    gapQueue.push(async () => { try { resolve(await fn()); } catch (e) { reject(e); } finally { activeRepairs--; drainRepairs(); } });
    drainRepairs();
  });
}
function drainRepairs() { while (activeRepairs < 4 && gapQueue.length) { activeRepairs++; gapQueue.shift()(); } }
export async function ingestScannerKline(c, tf, row, closed, io = {}) {
  const step = TFMS[tf]; if (!step) return;
  const id = `${c.sym}|${tf}`, pending = repairing.get(id);
  if (pending) {
    if (closed) pending.closed.set(row[0], row);
    else if (!pending.live || row[0] >= pending.live[0]) pending.live = row;
    return pending.done;
  }
  const { k, live } = candleSeries(c,tf), last = k.at(-1)?.[0];
  if (last !== undefined && row[0] <= last) return;
  if (last === undefined || row[0] > last + step) {
    c.gaps ||= new Set(); c.gaps.add(tf); if (tf === S.scanTf || tf === "5m") c.ev = null;
    if (Date.now() < (repairAfter.get(id) || 0)) return;
    const p = { closed: new Map(closed ? [[row[0],row]] : []), live: closed ? null : row };
    repairing.set(id,p);
    p.done = limitedRepair(async () => {
      try {
        if (last === undefined || row[0]-last > (tf === "5m" ? 900 : 300)*step) await (tf === "5m" ? (io.load5 || loadCandles)(c) : (io.loadTF || loadScanTF)(c,tf));
        let series = candleSeries(c,tf);
        if (!series.k.length || row[0]-series.k.at(-1)[0] > (tf === "5m" ? 900 : 300)*step) throw new Error("No recent candle history");
        const rows = new Map(series.k.map(x => [x[0],x]));
        // Recheck buffered events after each REST request. No gap is appended to the series.
        for (;;) {
          const latest = Math.max(...rows.keys()), end = Math.max(latest, ...p.closed.keys(), p.live?.[0] ?? latest);
          if (end <= latest) break;
          let from = latest + step;
          if (from < end) {
            const missing = await (io.fetchMissing || fetchMissingCandles)(c.sym,tf,from,end);
            for (const x of missing) { if (x[0] !== from) throw new Error("Non-contiguous candle history"); rows.set(x[0],p.closed.get(x[0]) || x); from += step; }
            if (from !== end) throw new Error("Incomplete candle repair");
          }
          if (p.closed.has(end)) rows.set(end,p.closed.get(end));
          else if (Math.max(...p.closed.keys(),p.live?.[0] ?? end) === end) break;
        }
        const next = contiguousTail([...rows.values()].sort((a,b)=>a[0]-b[0]),step).slice(-(tf === "5m" ? 900 : 300));
        const latest = next.at(-1)[0], nextLive = [series.live,p.live].filter(x=>x && x[0]===latest+step).at(-1) || null;
        setCandleSeries(c,tf,next,nextLive); c.gaps.delete(tf); repairAfter.delete(id);
        // Emit only a recent closed signal, not a burst of obsolete alerts after a long outage.
        if (tf === S.scanTf && latest > (last ?? -Infinity) && Date.now() - (latest+step) <= step) { recompute(); evalCoin(c,true); }
        if (S.sel === c.sym && S.tf === tf) detail.load();
      } catch (e) { repairAfter.set(id,Date.now()+5000); console.warn("Scanner candle repair", id, e.message); }
      finally { repairing.delete(id); }
    });
    return p.done;
  }
  if (c.gaps?.has(tf)) c.gaps.delete(tf);
  if (closed) { k.push(row); if (k.length > (tf === "5m" ? 900 : 300)) k.shift(); setCandleSeries(c,tf,k,live && live[0]>row[0] ? live : null); }
  else if (!live || row[0] >= live[0]) setCandleSeries(c,tf,k,row);
  if (closed && tf === S.scanTf) { recompute(); evalCoin(c,true); }
  if (S.sel === c.sym && S.tf === tf && tf === "5m") detail.onKline(row,closed);
}
export function onSpot(d) {
  if (Array.isArray(d)) {
    for (const t of d) {
      const c = S.coins.get(t.s);
      if (c) { c.last = +t.c; c.open24 = +t.o; c.chg24 = c.open24 ? (c.last / c.open24 - 1) * 100 : 0; c.qv24 = +t.q; }
      if (t.s === "BTCUSDT" || t.s === "ETHUSDT") S["t" + t.s] = { last: +t.c, chg: +t.o ? (+t.c / +t.o - 1) * 100 : 0 };
    }
    return;
  }
  if (d?.e === "kline") {
    const c = S.coins.get(d.s); if (!c) return; const k = d.k, tf = k.i || "5m";
    if (tf !== "5m" && tf !== S.scanTf) return;
    if (k.t >= (candleSeries(c,tf).k.at(-1)?.[0] ?? 0)) c.last = +k.c;
    return ingestScannerKline(c,tf,[k.t,+k.o,+k.h,+k.l,+k.c,+k.q,+k.Q],!!k.x);
  }
}

export function onFut(d) {
  if (Array.isArray(d)) {
    for (const x of d) {
      FUND.set(x.s, { r: +x.r, T: +x.T, mark: +x.p });
      const c = S.coins.get(x.s); if (c) { c.funding = +x.r * 100; c.mark = +x.p; }
    }
    return;
  }
  if (d.e === "forceOrder") {
    const o = d.o; const usdv = (+o.ap || +o.p) * (+o.z || +o.q);
    S.liq.unshift({ t: o.T, s: o.s, side: o.S === "SELL" ? "Long" : "Short", px: +o.ap || +o.p, usd: usdv, inUni: S.coins.has(o.s) });
    if (S.liq.length > 400) S.liq.length = 400;
    liqDirty = true;
  }
}

/* ---------------- webhooks & signals log ---------------- */
export function formatWebhookText(sym, state, detailTxt, price, plan) {
  const mode = FUTM ? "Futures" : "Spot";
  const pTxt = plan ? `\nEntry: ${px(null, plan.entry)} · Stop: ${px(null, plan.stop)} · 2R: ${px(null, plan.t2)}` : "";
  return `[OB Scanner · ${mode} · ${S.scanTf}] ${baseOf(sym)} — ${state}\nPrice: ${px(null, price)}${pTxt}\n${detailTxt}`;
}

export function validDiscordWebhook(url) {
  try {
    const u=new URL(url);
    return u.protocol==="https:" && ["discord.com","discordapp.com","canary.discord.com","ptb.discord.com"].includes(u.hostname)
      && !u.username && !u.password && !u.port && /^\/api(?:\/v\d+)?\/webhooks\/\d+\/[A-Za-z0-9_-]+$/.test(u.pathname);
  } catch { return false; }
}
export async function sendWebhook(text) {
  const wh = S.webhook || {};
  const tasks = [];
  if (wh.url && validDiscordWebhook(wh.url.trim())) {
    tasks.push(fetch(wh.url.trim(), { method: "POST", redirect: "error", referrerPolicy: "no-referrer", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: text }) }));
  }
  if (wh.tgToken && /^\d+:[A-Za-z0-9_-]+$/.test(wh.tgToken.trim()) && /^(-?\d+|@[A-Za-z0-9_]+)$/.test((wh.tgChat || "").trim())) {
    tasks.push(fetch(`https://api.telegram.org/bot${encodeURIComponent(wh.tgToken.trim())}/sendMessage`, { method: "POST", redirect: "error", referrerPolicy: "no-referrer", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: wh.tgChat.trim(), text }) }));
  }
  if (!tasks.length) return { sent: 0 };
  const res = await Promise.allSettled(tasks);
  const ok = res.filter(r => r.status === "fulfilled" && r.value.ok).length;
  return { sent: tasks.length, ok };
}

export async function testWebhook() {
  const text = formatWebhookText("BTCUSDT", "Test alert", "Webhook connection test from Order Block Scanner.", S.tBTCUSDT?.last || 0, null);
  const r = await sendWebhook(text);
  if (!r.sent) toast("Enter a valid HTTPS Discord webhook URL or Telegram bot token + chat ID first.");
  else if (r.ok === r.sent) toast("Webhook test sent!");
  else toast("Webhook failed (check URL/token or CORS). Discord & Telegram bot APIs allow browser POSTs.");
}

export function addLog(c, state, detailTxt, level, plan) {
  if (level === "info" && !S.logInfo) return;
  const e = { t: Date.now(), sym: c.sym, tf: S.scanTf, side: c.ev?.want, state, detail: detailTxt, level, px: c.last, plan: plan ? { entry: plan.entry, stop: plan.stop, t2: plan.t2, t46: plan.t46 } : null };
  S.log.unshift(e); if (S.log.length > 200) S.log.length = 200; LS.set("log", S.log);
  render.badge();
  if (level === "alert") {
    toast(`<b>${esc(c.base)}</b> · ${esc(state)}<br><span class="mut">${esc(detailTxt)}</span>`);
    if (S.notify && typeof Notification !== "undefined" && Notification.permission === "granted") { try { new Notification(`${c.base}: ${state}`, { body: detailTxt, tag: c.sym }); } catch { } }
    if (S.sound) beep();
    sendWebhook(formatWebhookText(c.sym, state, detailTxt, c.last, plan)).catch(() => { });
    const el = typeof document !== "undefined" ? document.querySelector(`.coin[data-s="${c.sym}"]`) : null; if (el) el.classList.add("flash");
  }
  if (S.tab === "signals") render.signals();
}

/* ---------------- rendering ---------------- */
export function spark(vals, w = 220, h = 30, color) {
  const v = vals.filter(x => x !== null && x !== undefined && isFinite(x)); if (v.length < 2) return `<svg class="spark" viewBox="0 0 ${w} ${h}"></svg>`;
  let lo = Infinity, hi = -Infinity; for (const x of v) { if (x < lo) lo = x; if (x > hi) hi = x; } const r = hi - lo || 1;
  const pts = v.map((x, i) => `${(i / (v.length - 1) * w).toFixed(1)},${(h - 2 - (x - lo) / r * (h - 4)).toFixed(1)}`).join(" ");
  const col = color || (v[v.length - 1] >= v[0] ? "var(--bull)" : "var(--bear)");
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline fill="none" stroke="${col}" stroke-width="1.6" points="${pts}" vector-effect="non-scaling-stroke"/></svg>`;
}
export const buTone = b => b === "Long build-up" || b === "Short covering" ? "bull" : b === "n/a" || !b ? "" : "bear";
export const stTone = ev => !ev || ev.tone === "neutral" ? "" : ev.tone;
export const scoreOf = c => c.bias === "bull" ? c.score100 : 100 - c.score100;
export const shortState = s => s.replace(" – waiting for confirmation", " · waiting");

export const render = {
  status() {
    const el = $("#st"); if (!el) return; const m = { ok: "ok", bad: "bad", wait: "wait", off: "" };
    el.innerHTML = (FUTM ? [["spot", "Prices"], ["fut", "Funding"], ["rest", "REST"]] : [["spot", "Spot"], ["fut", "Futures"], ["rest", "REST"]]).map(([k, l]) => `<span title="${l} connection: ${S.conn[k] === "off" ? "unavailable" : S.conn[k]}"><span class="dot ${m[S.conn[k]] || ""}"></span> <span class="txt">${l}</span></span>`).join("");
  },
  header() {
    $("#clock").textContent = tzNow();
    const t = (n, sym) => { const c = S.coins.get(sym), x = S["t" + sym]; if (!x && !c) return `<span class="mut">${n}</span>`; const last = c ? c.last : x.last, chg = c ? c.chg24 : x.chg; return `<span class="mut">${n}</span> <b class="num">${px(c || null, last)}</b> <span class="num ${cls(chg)}">${pct(chg)}</span>`; };
    $("#tbtc").innerHTML = t("BTC", "BTCUSDT"); $("#teth").innerHTML = t("ETH", "ETHUSDT");
    const age = S.lastMsg ? Math.round((Date.now() - S.lastMsg) / 1000) : null;
    $("#upd").textContent = S.lastUpd ? `Updated ${hms(S.lastUpd)} ${tzLbl()}${age !== null && age > 15 ? ` · no data for ${age}s` : ""}` : "Loading…";
  },
  badge() { const n = S.log.filter(x => x.t > Date.now() - DAY && x.level === "alert").length; const b = $("#sigbadge"); if (!b) return; b.textContent = n || ""; b.style.display = n ? "" : "none"; },
  bias() {
    const nb = S.bull.length, ns = S.bear.length, nn = S.N - nb - ns, N = S.N || 1;
    const flowIn = S.netDelta >= 0;
    const el = $("#bias"), h = `
      <h3>Market bias <span class="r mut">${S.N} coins · top USDT pairs by volume</span></h3>
      <div class="bias">
        <div><div class="lbl up">Bullish</div><div class="big up num">${nb}</div></div>
        <div><div class="lbl dn">Bearish</div><div class="big dn num">${ns}</div></div>
        <div><div class="lbl">Neutral</div><div class="big mut num">${nn}</div></div>
        <div style="margin-left:auto;text-align:right"><div class="lbl">Liquidity</div><div class="big ${flowIn ? "up" : "dn"}" style="font-size:20px">${flowIn ? "▲ Flowing in" : "▼ Flowing out"}</div></div>
      </div>
      <div class="split"><i style="width:${nb / N * 100}%;background:var(--bull)"></i><i style="width:${nn / N * 100}%;background:var(--dim);opacity:.4"></i><i style="width:${ns / N * 100}%;background:var(--bear)"></i></div>
      <div class="kv">
        <div><span>Net taker flow today</span><b class="num ${cls(S.netDelta)}">${usd(S.netDelta)}</b></div>
        <div><span>Net taker flow, 1h</span><b class="num ${cls(S.netDelta1h)}">${usd(S.netDelta1h)}</b></div>
        <div><span>Above VWAP</span><b class="num">${S.rows.filter(c => c.vwapDist > 0).length} / ${S.N}</b></div>
        <div><span>Long build-up</span><b class="num up">${S.rows.filter(c => c.buildup === "Long build-up").length}</b></div>
        <div><span>Short build-up</span><b class="num dn">${S.rows.filter(c => c.buildup === "Short build-up").length}</b></div>
        <div><span>Liquidations 1h · longs / shorts</span><b class="num" id="liqmini">–</b></div>
      </div>`;
    if (el._h !== h) { el._h = h; el.innerHTML = h; }
    render.liqMini();
  },
  liqMini() { const el = $("#liqmini"); if (!el) return; const t = Date.now() - 3600000; let L = 0, Sh = 0; for (const x of S.liq) if (x.t > t) { if (x.side === "Long") L += x.usd; else Sh += x.usd; } const h = `<i class="dn" style="font-style:normal">${usd(L)}</i> / <i class="up" style="font-style:normal">${usd(Sh)}</i>`; if (el._h !== h) { el._h = h; el.innerHTML = h; } },
  sectors() {
    const mx = Math.max(1, ...S.sectors.map(s => Math.abs(s.delta)));
    const el = $("#sectors"), h = `<h3>Sector liquidity flow <span class="r mut">net taker buy − sell since 00:00 UTC</span></h3>` +
      S.sectors.map(s => `<div class="sec"><div><b>${s.name}</b> <span class="dim">${s.n}</span></div>
      <div class="l">${s.delta < 0 ? `<i style="width:${Math.abs(s.delta) / mx * 100}%"></i>` : ""}</div>
      <div class="rt">${s.delta >= 0 ? `<i style="width:${s.delta / mx * 100}%"></i>` : ""}</div>
      <div class="num ${cls(s.delta)}" style="text-align:right">${usd(s.delta)}</div></div>`).join("") +
      `<div class="note" style="margin-top:6px">◀ Selling pressure │ Buying pressure ▶ · Average score: ${S.sectors.map(s => `${s.name} <span class="${cls(s.score)}">${s.score > 0 ? "+" : ""}${s.score.toFixed(2)}</span>`).join(" · ")}</div>`;
    if (el._h !== h) { el._h = h; el.innerHTML = h; }
  },
  lists() {
    const tbl = (list, side) => `<div class="tw"><table><thead><tr><th>#</th><th>Coin</th><th class="r">Price</th><th class="r">24h</th><th class="r">vs VWAP</th><th class="r">Score</th><th>Build-up</th><th>Signal</th></tr></thead><tbody>` +
      (list.length ? list.slice(0, TOP).map((s, i) => { const c = S.coins.get(s); return `<tr class="click" data-open="${s}"><td class="mut">${i + 1}</td><td><b>${c.base}</b> <span class="dim">${c.sector}</span></td><td class="r num">${px(c, c.last)}</td><td class="r num ${cls(c.chg24)}">${pct(c.chg24)}</td><td class="r num ${cls(c.vwapDist)}">${pct(c.vwapDist)}</td><td class="r num"><b class="${side === "bull" ? "up" : "dn"}">${scoreOf(c)}</b></td><td><span class="pill ${buTone(c.buildup)}">${c.buildup}</span></td><td>${c.ev ? `<span class="pill ${stTone(c.ev)}">${shortState(c.ev.state)}</span>` : ""} <button class="tmbtn sm" data-tm="${s}" data-side="${side}" title="Time Machine replay">⏱</button><button class="tmbtn sm" data-cr="${s}" title="Coin report">📊</button><button class="tmbtn sm demob" data-demo="${s}" data-side="${side}"${c.ev && c.ev.plan && c.ev.want === side ? ` data-entry="${c.ev.plan.entry}" data-stop="${c.ev.plan.stop}"` : ""} data-src="top list" title="Demo entry (no real money)">▶</button></td></tr>`; }).join("") : `<tr><td colspan="8" class="empty">No coins qualify right now</td></tr>`) + `</tbody></table></div>`;
    const bh = `<h3><span class="up">▲ Top ${TOP} bullish</span><span class="r mut">${S.bull.length} qualify · score > 0, above VWAP</span></h3>` + tbl(S.bull, "bull");
    const sh = `<h3><span class="dn">▼ Top ${TOP} bearish</span><span class="r mut">${S.bear.length} qualify · score < 0, below VWAP</span></h3>` + tbl(S.bear, "bear");
    if ($("#lbull")._h !== bh) { $("#lbull")._h = bh; $("#lbull").innerHTML = bh; }
    if ($("#lbear")._h !== sh) { $("#lbear")._h = sh; $("#lbear").innerHTML = sh; }
  },
  cards() {
    let rows = [...S.rows]; const q = S.q.trim().toUpperCase();
    if (q) rows = rows.filter(c => c.base.includes(q) || c.sector.toUpperCase().includes(q));
    if (S.filter === "bull") rows = rows.filter(c => S.bull.includes(c.sym)); else if (S.filter === "bear") rows = rows.filter(c => S.bear.includes(c.sym));
    else if (S.filter === "watch") rows = rows.filter(c => S.watch.has(c.sym)); else if (S.filter === "setup") rows = rows.filter(c => c.ev && c.ev.state !== "Waiting");
    else if (S.filter === "tradeable") rows = rows.filter(c => { const tc = tradeCheck(c); return tc && tc.ok; });
    const key = { score: c => -Math.abs(c.score), chg: c => -c.chg24, vol: c => -c.volRatio, vwap: c => -Math.abs(c.vwapDist), flow: c => -Math.abs(c.deltaToday), name: c => c.base }[S.sort] || (c => -Math.abs(c.score));
    rows.sort((a, b) => { const x = key(a), y = key(b); return x < y ? -1 : x > y ? 1 : 0; });
    $("#ccount").textContent = `${rows.length} coins`;
    const box = $("#cards");
    if (!rows.length) { box._key = ""; box.innerHTML = `<div class="empty">No coins match.</div>`; return; }
    const inner = c => {
      const sc = scoreOf(c), bull = c.bias === "bull", ev = c.ev;
      const closes = [...c.k5.slice(-47).map(k => k[4]), c.last];
      return `<div class="h"><button class="star ${S.watch.has(c.sym) ? "on" : ""}" data-star="${c.sym}" title="Add to watchlist">${S.watch.has(c.sym) ? "★" : "☆"}</button><span class="sym">${c.base}</span><span class="pill">${c.sector}</span><span class="rank">${bull ? "Bull" : "Bear"} #${bull ? c.rank : c.rankBear} / ${S.N}</span></div>
        <div class="p"><b class="num">${px(c, c.last)}</b><span class="num ${cls(c.chg24)}">${pct(c.chg24)}</span><span class="num dim" title="Since 00:00 UTC">today ${pct(c.intra)}</span></div>
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;gap:6px"><span class="${bull ? "up" : "dn"}"><b>${bull ? "Bullish" : "Bearish"} ${sc}</b>/100</span><span class="pill ${buTone(c.buildup)}">${c.buildup}</span></div>
        <div class="meter"><i style="width:${sc}%;background:${bull ? "var(--bull)" : "var(--bear)"}"></i></div>
        <div class="facts">
          <span>VWAP</span><b class="num ${cls(c.vwapDist)}">${Math.abs(c.vwapDist).toFixed(2)}% ${c.vwapDist >= 0 ? "above" : "below"}</b>
          <span>Volume vs 7d avg</span><b class="num ${c.volRatio >= 1.5 ? "up" : ""}">${c.volRatio.toFixed(2)}×${c.volRatio >= 2 ? " 🔥" : ""}</b>
          <span>Open interest 24h</span><b class="num ${cls(c.oiChg)}">${c.oiChg === null ? "–" : pct(c.oiChg, 1)}</b>
          <span>Funding</span><b class="num ${c.funding == null ? "" : c.funding > 0.03 ? "dn" : c.funding < 0 ? "up" : ""}">${c.funding == null ? "–" : c.funding.toFixed(4) + "%"}</b>
          <span>Taker flow 1h</span><b class="num ${cls(c.delta1h)}">${usd(c.delta1h)}</b>
        </div>
        ${spark(closes)}
        <div class="f">${ev ? `<span class="pill ${stTone(ev)}">${shortState(ev.state)}</span>` : ""}${(() => { const tc = tradeCheck(c); return tc ? `<span class="pill ${tc.ok ? "bull" : ["OK","Unverified"].includes(tc.rc.verdict) ? "warn" : "bear"}" title="${esc(tc.rc.reasons[0] || (tc.ok ? "Passes Risk rules, with BTC trend, stop ≥ 0.4%" : "Against BTC trend or tight stop < 0.4%"))}">${tc.ok ? "✓ OK" : tc.rc.verdict === "OK" ? "⚠ filter" : tc.rc.verdict === "Unverified" ? "⚠ Unverified" : "⛔ " + tc.rc.verdict}</span>` : ""; })()}${ev && ev.state !== "Waiting" ? trendTag(ev.want, true) : ""}<button class="tmbtn" data-tm="${c.sym}" data-side="${ev ? ev.want : c.bias}" data-tf="${S.scanTf}" title="Time Machine: replay this setup on ${c.base}'s past candles">⏱ Replay</button><button class="tmbtn" style="margin-left:0" data-cr="${c.sym}" title="Full live report for ${c.base}">📊 Report</button>${demoBtn(c.sym, ev ? ev.want : c.bias, ev && ev.state !== "Waiting" ? ev.plan : null, "scanner card")}</div>`;
    };
    const orderKey = rows.map(c => c.sym).join(",");
    if (box._key !== orderKey) {
      box._key = orderKey;
      const htmls = rows.map(c => inner(c));
      box.innerHTML = rows.map((c, i) => `<div class="coin ${c.bias === "bull" ? "bull" : "bear"}" data-open="${c.sym}" data-s="${c.sym}">${htmls[i]}</div>`).join("");
      rows.forEach((c, i) => { const el = box.children[i]; if (el) el._h = htmls[i]; });
      return;
    }
    for (let i = 0; i < rows.length; i++) {
      const c = rows[i], el = box.children[i];
      if (!el || el.dataset.s !== c.sym) { box._key = ""; return render.cards(); }
      const h = inner(c);
      if (el._h !== h) { el._h = h; const flash = el.classList.contains("flash"); el.className = `coin ${c.bias === "bull" ? "bull" : "bear"}${flash ? " flash" : ""}`; el.innerHTML = h; }
    }
  },
  scanner() { if (!S.rows) return; render.bias(); render.sectors(); render.lists(); render.cards(); },
  signals() {
    const L = S.log, wh = S.webhook || {};
    $("#v-signals").innerHTML = `<div class="card"><h3>Signals log <span class="r" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><label class="mut"><input type="checkbox" id="alerttradeable" ${S.alertTradeable ? "checked" : ""}> alert only on ✓ Tradeable setups</label><label class="mut"><input type="checkbox" id="loginfo" ${S.logInfo ? "checked" : ""}> also log coins outside the top lists</label><button class="iconbtn" id="clearlog">Clear</button></span></h3>
    <p class="note">Logged in this browser while the page is open and saved in localStorage. <b>Alert</b> rows come from top-${TOP} coins: either a confirmed reversal off a fresh ${S.scanTf} order block on the right side of VWAP, or a pin-bar exit warning on an open setup. Alert rows trigger a notification, sound, and optional webhook if configured. <b>Zone</b> rows mean a top coin's price entered a zone. <b>Info</b> rows are the same signals on other coins.</p>
    <details class="manual" style="margin-bottom:12px" ${(wh.url || wh.tgToken) ? "open" : ""}><summary>Phone / Webhook alerts (Discord or Telegram, session only; re-enter after reload)</summary>
      <div class="form">
        <label style="grid-column:span 2">Discord Webhook URL<input id="wh-url" type="password" autocomplete="off" placeholder="https://discord.com/api/webhooks/..." value="${esc(wh.url || "")}"></label>
        <label>Telegram Bot Token<input id="wh-tgtok" type="password" autocomplete="off" placeholder="123456:ABC..." value="${esc(wh.tgToken || "")}"></label>
        <label>Telegram Chat ID<input id="wh-tgchat" placeholder="-100123456789" value="${esc(wh.tgChat || "")}"></label>
        <div style="align-self:end"><button class="btn sm" id="wh-test">Send test alert</button></div>
      </div>
    </details>
    ${L.length ? `<div class="tw"><table><thead><tr><th>Time (${tzLbl()})</th><th>Coin</th><th>Type</th><th>State</th><th class="r">Price</th><th class="r">Entry</th><th class="r">Stop</th><th class="r">1:2</th><th class="r">1:4.6</th><th>Detail</th><th></th></tr></thead><tbody>${L.map(e => { const c = S.coins.get(e.sym); const p = e.plan; return `<tr class="click" data-open="${e.sym}"><td class="num">${dmh(e.t)}</td><td><b>${baseOf(e.sym)}</b></td><td><span class="pill ${e.level === "alert" ? "acc" : e.level === "zone" ? "warn" : ""}">${e.level}</span></td><td>${esc(e.state)}</td><td class="r num">${px(c, e.px)}</td><td class="r num">${p ? px(c, p.entry) : "–"}</td><td class="r num">${p ? px(c, p.stop) : "–"}</td><td class="r num">${p ? px(c, p.t2) : "–"}</td><td class="r num">${p ? px(c, p.t46) : "–"}</td><td style="white-space:normal;min-width:260px" class="mut">${esc(e.detail)}</td><td><button class="tmbtn" data-tm="${e.sym}" data-tf="${esc(e.tf || "5m")}" data-side="${e.side || (/bullish|long/i.test(e.state + " " + e.detail) ? "bull" : "bear")}" title="Time Machine: replay this setup">⏱</button>${demoBtn(e.sym, e.side || (/bullish|long/i.test(e.state + " " + e.detail) ? "bull" : "bear"), p, "signal " + dmh(e.t), "sm")}</td></tr>`; }).join("")}</tbody></table></div>` : `<div class="empty">No signals yet. They appear here when a ${S.scanTf} candle closes with a setup.</div>`}</div>`;
  },
  liq() {
    const t = Date.now() - 3600000; let L = 0, Sh = 0; for (const x of S.liq) if (x.t > t) { if (x.side === "Long") L += x.usd; else Sh += x.usd; }
    const by = {}; for (const x of S.liq) { const b = by[x.s] ||= { L: 0, S: 0 }; b[x.side === "Long" ? "L" : "S"] += x.usd; }
    const topL = Object.entries(by).sort((a, b) => (b[1].L + b[1].S) - (a[1].L + a[1].S)).slice(0, 12);
    $("#v-liq").innerHTML = `<div class="grid g3"><div class="card"><h3>Liquidations, last hour</h3>
      <div class="bias"><div><div class="lbl dn">Longs liquidated</div><div class="big dn num">${usd(L)}</div></div><div><div class="lbl up">Shorts liquidated</div><div class="big up num">${usd(Sh)}</div></div></div>
      <div class="split"><i style="width:${L + Sh ? L / (L + Sh) * 100 : 50}%;background:var(--bear)"></i><i style="width:${L + Sh ? Sh / (L + Sh) * 100 : 50}%;background:var(--bull)"></i></div>
      <p class="note">From Binance USDT-M futures (<code>!forceOrder@arr</code>), counted since this page was opened. Binance pushes at most the largest liquidation per symbol per second, so totals are a floor, not the full amount. A long liquidation is a forced sell (bearish pressure); a short liquidation is a forced buy.</p>
      <h3 style="margin-top:14px">Most liquidated</h3><table><thead><tr><th>Coin</th><th class="r">Longs</th><th class="r">Shorts</th></tr></thead><tbody>${topL.map(([s, v]) => `<tr ${S.coins.has(s) ? `class="click" data-open="${s}"` : ""}><td><b>${baseOf(s)}</b></td><td class="r num dn">${usd(v.L)}</td><td class="r num up">${usd(v.S)}</td></tr>`).join("") || `<tr><td colspan=3 class="empty">Waiting for liquidations…</td></tr>`}</tbody></table></div>
      <div class="card"><h3>Live feed <span class="r mut">${S.conn.fut === "ok" ? "connected" : "connecting…"} · ${S.liq.length} events</span></h3><div class="liq">${S.liq.slice(0, 150).map(x => `<div class="liqrow ${x.usd >= 100000 ? "big" : ""}" ${x.inUni ? `data-open="${x.s}" style="cursor:pointer"` : ""}><span class="num mut">${hms(x.t)}</span><span><b>${baseOf(x.s)}</b> <span class="dim">${px(null, x.px)}</span></span><span class="${x.side === "Long" ? "dn" : "up"}">${x.side} liq.</span><span class="num" style="text-align:right">${usd(x.usd)}</span></div>`).join("") || `<div class="empty">Waiting for the first liquidation…</div>`}</div></div></div>`;
  },
};

hooks.renderStatus = render.status;
hooks.onSpot = onSpot;
hooks.onFut = onFut;

export function renderBacktest() {
  const B = (FUTM && window.BTF) || window.BT; if (!B) { $("#v-bt").innerHTML = `<div class="empty">Backtest data not embedded.</div>`; return; }
  const V = B.variants, v = V[S.btv], o = v.overall, names = Object.keys(V);
  const feeTxt = B.futures ? "futures fees (0.05% taker + 0.02% slippage per side)" : "0.1% spot fees per side"; const R = x => `${x > 0 ? "+" : ""}${x.toFixed(2)}R`; const anyEdge = names.some(k => V[k].overall.avg_net > 0);
  $("#v-bt").innerHTML = `<div class="callout"><b>${anyEdge ? "The edge in testing was thin." : "These rules lost money after fees in testing."}</b> From ${B.from} to ${B.to}, on ${B.futures ? "USDT-M perpetual 5m candles of" : "spot 5m candles of"} the ${B.symbols.length} highest-volume coins, ${anyEdge ? "only some variants were positive after " + feeTxt : "every variant had negative expectancy after " + feeTxt + ". Before fees the rules were roughly break-even"}. Fees cost about ${o.avg_fee_r.toFixed(2)}R per trade, because 5m stops average only ${o.avg_risk_pct.toFixed(2)}% of price. <b>This is educational, not financial advice.</b></div>
  <div class="card"><h3>30-day backtest <span class="r"><span class="seg" id="btseg">${names.map(k => `<button data-bt="${k}" class="${k === S.btv ? "on" : ""}">${k === "pin 1:4.6" ? "1:4.6 + pin exit" : k}</button>`).join("")}</span></span></h3>
  <div class="kv"><div><span>Trades</span><b>${o.trades}</b></div><div><span>Win rate</span><b>${o.win_rate.toFixed(1)}%</b></div><div><span>Expectancy after fees</span><b class="${cls(o.avg_net)}">${R(o.avg_net)}</b></div><div><span>Before fees</span><b class="${cls(o.avg_gross)}">${R(o.avg_gross)}</b></div><div><span>Total</span><b class="${cls(o.total_net)}">${o.total_net.toFixed(0)}R</b></div><div><span>Max drawdown</span><b>${o.max_dd.toFixed(0)}R</b></div><div><span>Profit factor</span><b>${o.pf ? o.pf.toFixed(2) : "–"}</b></div><div><span>Exits</span><b style="font-size:12px">${Object.entries(o.exits).filter(([, n]) => n).map(([w, n]) => `${n} ${w}`).join(", ")}</b></div></div>
  <div style="height:280px;margin-top:14px;position:relative" id="btchart"></div><div class="legend"><span><i style="background:var(--acc)"></i>1:2</span><span><i style="background:var(--warn)"></i>1:4.6</span><span><i style="background:var(--info)"></i>1:4.6 + pin exit</span><span>Cumulative R after fees, by day</span></div></div>
  <div class="grid g2" style="margin-top:14px"><div class="card"><h3>By slice</h3><div class="tw"><table><thead><tr><th>Variant</th><th>Slice</th><th class="r">Trades</th><th class="r">Win</th><th class="r">Before fees</th><th class="r">After fees</th><th class="r">Total</th></tr></thead><tbody>${names.flatMap(k => ["overall", "long", "short", "wide"].map(p => { const x = V[k][p]; return `<tr><td>${k}</td><td>${p === "wide" ? "stops ≥ 0.5%" : p}</td><td class="r">${x.trades}</td><td class="r">${x.win_rate.toFixed(1)}%</td><td class="r ${cls(x.avg_gross)}">${R(x.avg_gross)}</td><td class="r ${cls(x.avg_net)}">${R(x.avg_net)}</td><td class="r">${x.total_net.toFixed(0)}R</td></tr>`; })).join("")}</tbody></table></div></div>
  <div class="card"><h3>Per coin · ${S.btv}</h3><div class="tw"><table><thead><tr><th>Coin</th><th class="r">Trades</th><th class="r">Win</th><th class="r">Avg R</th><th class="r">Total</th></tr></thead><tbody>${[...v.per].sort((a, b) => b[5] - a[5]).map(r => `<tr><td><b>${baseOf(r[0])}</b></td><td class="r">${r[1]}</td><td class="r">${r[2] == null ? "–" : r[2].toFixed(0) + "%"}</td><td class="r ${cls(r[3])}">${R(r[3])}</td><td class="r ${cls(r[5])}">${r[5].toFixed(1)}R</td></tr>`).join("")}</tbody></table></div></div></div>
  <p class="note">Rules: the first retest of a 5m order block within 24h; a confirming candle within 3 candles, on the right side of session VWAP and the day open; stop at the zone edge ± 0.1 ATR; 24h time stop; if one candle hits both stop and target, the stop counts; one trade per coin at a time; fills at the candle close with no slippage. These are the same rules the live signals use. Results are fixed historical snapshots; they don't update live. Funding and liquidation are not modelled; at 1% risk per trade with the Risk tab's leverage check the stop is hit long before liquidation.</p>`;
  const el = $("#btchart"); if (S._btc) { S._btc.remove(); S._btc = null; }
  const ch = S._btc = LightweightCharts.createChart(el, { autoSize: true, layout: { background: { type: "solid", color: cssv("--card") }, textColor: cssv("--mut") }, grid: { vertLines: { visible: false }, horzLines: { color: cssv("--line") } }, rightPriceScale: { borderColor: cssv("--line") }, timeScale: { borderColor: cssv("--line") }, handleScroll: false, handleScale: false });
  [["1:2", "--acc"], ["1:4.6", "--warn"], ["pin 1:4.6", "--info"]].forEach(([k, cc]) => { if (!V[k]) return; const s = ch.addLineSeries({ color: cssv(cc), lineWidth: k === S.btv ? 3 : 1, priceLineVisible: false, lastValueVisible: k === S.btv }); s.setData(V[k].curve.map((y, i) => ({ time: Math.floor((B.t0 + i * DAY) / 1000), value: y }))); if (k === S.btv) s.createPriceLine({ price: 0, color: cssv("--dim"), lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: "0R" }); });
  ch.timeScale().fitContent();
}

export function renderAbout() {
  $("#v-about").innerHTML = `<div class="grid g2"><div class="card"><h3>How the scanner works</h3><ol style="padding-left:18px;margin:0;line-height:1.7">
  <li><b>Mode: ${FUTM ? "USDT-M perpetual futures" : "Spot"}</b> (change it in Risk → Settings). ${FUTM ? "Longs and shorts are both normal trades here. Prices, candles, the Coin report, Time Machine and Demo all use Binance futures data." : "Spot can only buy, so a short signal means \"don't buy\"."}</li>
  <li><b>Universe:</b> the top ${UNIVERSE_N} ${FUTM ? "USDT-M perpetual contracts that are trading (from <code>fapi/v1/exchangeInfo</code>)" : "Binance spot USDT pairs"} by 24h volume. Stablecoins, wrapped coins, leveraged tokens, gold tokens and tokenized stocks are left out. The list refreshes every 10 minutes.</li>
  <li><b>Score:</b> 0.35 × today's move, 0.30 × distance from session VWAP, 0.15 × 24h change and 0.20 × the open-interest read. Each is a winsorized z-score across the universe. The sum is multiplied by √(volume ÷ 7-day average, clipped to 0.5–2) and shown on a 0–100 scale, where 50 is neutral.</li>
  <li><b>Lists:</b> bullish coins need score > 0 and price above session VWAP; bearish coins need score < 0 and price below it. This is the reel's VWAP filter.</li>
  <li><b>Build-up</b> (24h price change vs open-interest change): price up + OI up = long build-up; price down + OI up = short build-up; price up + OI down = short covering; price down + OI down = long unwinding.</li>
  <li><b>Order block:</b> the last opposite candle before a move of ≥ 1.5 × ATR within 3 candles that breaks the latest swing (fractal, 3 candles each side). Fresh = price hasn't come back to it; mitigated = price came back into the zone; broken = a candle closed through it.</li>
  <li><b>Signal:</b> the first retest of a fresh 5m zone within 24h, then a confirming candle within 3 candles. A confirming candle breaks the prior high or low, or has a wick of at least 50% of its range. For longs it must close above VWAP and the day open (below both for shorts). Stop = zone edge ± 0.1 ATR; targets at 2R and 4.6R; exit early on the first opposite pin bar while in profit.</li>
  <li>The session, VWAP and day open reset at 00:00 UTC (5:30 AM IST). Pivots are classic floor pivots from the previous UTC day.</li></ol></div>
  <div class="card"><h3>Data and limits</h3><ul style="padding-left:18px;margin:0;line-height:1.7">
  <li>Everything runs in your browser on Binance's free public market data. No account, API key, server or AI is involved.</li>
  <li>${FUTM ? "Futures prices: REST via " + FUT_REST[0] + "; WebSocket" : "Spot: REST via " + SPOT_REST[0] + "; WebSocket"} <code>${esc(spotWS.url.split("/stream")[0] || SPOT_WS[0])}</code> carries <code>!miniTicker@arr</code> plus 5m candles for all ${UNIVERSE_N} coins. The open coin also gets depth20 and its chart candles${FUTM ? " (book streams use <code>fstream…/public</code>)" : ""}.</li>
  <li>Futures: <code>!markPrice@arr@1s</code> (funding) and <code>!forceOrder@arr</code> (liquidations) over WebSocket. Open interest is polled every 5 minutes; long/short and taker ratios for the open coin every 2 minutes.</li>
  ${FUTM ? `<li><b>Leverage and liquidation:</b> the Risk check sizes each trade so the planned stop loss including estimated execution costs stays within the configured risk budget, then shows margin, an <i>estimated</i> isolated liquidation price and funding. Binance's real maintenance-margin brackets need a signed API call, so the MMR is a conservative estimate (BTC 0.4%, ETH 0.5%, large caps 1%, others 2%). Your real liquidation can be closer, especially with bigger size or cross margin. Leverage makes losses arrive faster; a gap through your stop can cost more than planned.</li><li>Fees: taker 0.05% plus 0.02% slippage per side by default (maker 0.02% if you switch Order type to Limit entry & TP). Funding is paid between longs and shorts every 8h on most coins (some every 4h or 1h).</li><li>Where Binance futures is blocked (for example the US or UK), switch to Spot mode.</li>` : "<li>Where Binance is blocked (for example the US), spot falls back to data-api.binance.vision, but the futures data (OI, funding, liquidations) will be missing.</li>"}
  <li>Browser alerts only work while this tab is open.</li>
  <li><b>Educational, not advice.</b> The 30-day backtest of these rules lost money after fees.</li></ul>
  <h3 style="margin-top:16px">Settings</h3><button class="iconbtn" id="resetall">Reset watchlist, log and settings</button></div></div>`;
}
