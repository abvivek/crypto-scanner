import { OB } from "./ob.js";
import {
  $, esc, S, RK, DM, dmSave, FUTM, SPOT_WS, XI, FUND,
  baseOf, px, pct, cls, hms, hm, dmh, tzOff, tzLbl, tzDay,
  cssv, fR, money, toast, beep, DEMO_TAG, hooks
} from "./state.js";
import { spot, fut, mkStream, parseK, exInfo } from "./net.js";
import { execRates, levOf, riskCheck } from "./risk.js";
import { detail } from "./detail.js";
import { setRecentRange } from "./chart.js";

const dmInfo = sym => S.coins.get(sym) || S.info.get(sym) || null;
export const dmLive = {};
let dmStream = null, dmKey = "", dmSheet = null, dmCharts = new Map(), dmBusy = new Set();
const queuedTicks = new Map(), fundingJobs = new WeakMap(), finishing = new WeakMap();
const ratesFor = t => t.rates ||= { ...execRates(t.exec || "taker") };
export const initializeDemoRates = () => { for (const t of DM.open) ratesFor(t); dmSave(); };

export const getDmStream = () => dmStream;
export const dmCanEditStop = t => !t.pendingExit && !t.dataPending && !dmBusy.has(t.id);
export const getDmSheet = () => dmSheet;
export const setDmSheet = v => { dmSheet = v; };

function dmNotify(title, body, sound) {
  toast(`<b>🧪 ${esc(title)}</b><br><span class="mut">${esc(body)}</span>`);
  if (S.notify && typeof Notification !== "undefined" && Notification.permission === "granted") { try { new Notification("DEMO · " + title, { body, tag: "demo" + title }); } catch { } }
  if (S.sound && sound !== false) beep();
}

export function dmCalc(t, p, why) {
  const dir = t.side === "bull" ? 1 : -1, rt = ratesFor(t), qty0 = t.qty0 || t.qty, risk0 = Math.abs(t.entry - t.stop0) * qty0;
  const outR = why === "Target hit" ? rt.tgtRate : rt.stopRate;
  const gross = (p - t.entry) * dir * t.qty, feeIn = t.qty * t.entry * rt.inRate, feeOut = t.qty * p * outR, fund = t.fund || 0;
  const net = (t.realized || 0) + gross - feeIn - feeOut - fund, totalFees = (t.realizedFees || 0) + feeIn + feeOut;
  return { gross, feeIn, feeOut, totalFees, fund, net, R: risk0 ? net / risk0 : 0, pctMove: (p / t.entry - 1) * dir * 100, toStop: (t.stop / p - 1) * 100, toTgt: (t.target / p - 1) * 100, risk0 };
}

async function dmPrice(sym) {
  const j = await spot(`/api/v3/ticker/price?symbol=${sym}`); return +j.price;
}

/* ---------- confirm sheet ---------- */
export async function openDemo(o) {
  const sym = (o.sym || "").toUpperCase();
  if (sym && !/^[\p{L}\p{N}]{1,45}$/u.test(sym)) { toast("Invalid coin symbol."); return; }
  if (sym && !S.info.has(sym) && S.info.size) { toast(`${esc(sym)} isn't a Binance ${FUTM ? "USDT-M perpetual" : "USDT spot pair"}.`); return; }
  dmSheet = { sym, side: o.side || "bull", sigEntry: o.entry ? +o.entry : null, stop: o.stop ? +o.stop : null, src: o.src || "manual", tmode: o.tmode || (+RK.tgt === 4.6 ? "4.6" : "2"), custom: o.target ? +o.target : null, useSig: !!o.useSig, live: null, manual: !sym, lev: levOf() };
  dmRenderSheet(); if (sym) await dmSheetSym(sym);
}

export async function dmSheetSym(sym) {
  const s = dmSheet; if (!s) return; if (s.sym !== sym) { s.stop = null; s.sigEntry = null; s.useSig = false; } s.sym = sym; s.live = null; s.err = null; dmRenderSheet();
  try {
    const [p] = await Promise.all([dmPrice(sym), exInfo([sym])]); if (dmSheet !== s || s.sym !== sym) return; s.live = p;
    if (!s.stop) { const c = S.coins.get(sym), pl = c && c.ev && c.ev.plan && c.ev.want === s.side ? c.ev.plan : null; s.stop = pl ? pl.stop : +(p * (s.side === "bull" ? 0.99 : 1.01)).toPrecision(6); if (pl && !s.sigEntry) s.sigEntry = pl.entry; }
  } catch (e) { s.err = "Couldn't load the live price: " + e.message; }
  dmRenderSheet();
}

const t0sym = sym => dmInfo(sym) || {};
const dmRound = (i, x) => i.tick ? +(Math.round(x / i.tick) * i.tick).toFixed(i.dec ?? 8) : +x.toPrecision(8);

function dmSheetVals() {
  const s = dmSheet, entry = s.useSig && s.sigEntry ? s.sigEntry : s.live, stop = +s.stop, risk = Math.abs(entry - stop), dir = s.side === "bull" ? 1 : -1;
  const target = dmRound(t0sym(s.sym), s.tmode === "custom" ? +s.custom : entry + dir * (+s.tmode) * risk);
  const errs = [];
  if (!(entry > 0)) errs.push("Waiting for a price.");
  else if (!(stop > 0) || (stop - entry) * dir >= 0) errs.push(`The stop must be ${dir > 0 ? "below" : "above"} the entry.`);
  else if (!(target > 0) || (target - entry) * dir <= 0) errs.push(`The target must be ${dir > 0 ? "above" : "below"} the entry.`);
  if (!errs.length && s.useSig && s.live && ((s.live - stop) * dir <= 0)) errs.push("The live price is already past the stop, so this signal is dead.");
  if (!errs.length && s.useSig && s.live && ((s.live - target) * dir >= 0)) errs.push("The live price is already past the target.");
  const rc = entry > 0 && stop > 0 ? riskCheck(s.side, entry, stop, target, XI.get(s.sym), s.sym, { lev: s.lev }) : null;
  return { entry, stop, target, risk, rc, errs };
}

export function dmRenderSheet() {
  let el = $("#dmsheet"); const s = dmSheet;
  if (!s) { if (el) el.remove(); if (typeof document !== "undefined") document.body.classList.remove("sheet-open"); return; }
  if (!el) { el = document.createElement("div"); el.id = "dmsheet"; el.className = "sheetbg"; document.body.appendChild(el); document.body.classList.add("sheet-open"); }
  const info = dmInfo(s.sym), v = s.sym && s.live ? dmSheetVals() : null, rc = v && v.rc;
  const opts = [...S.info.keys()].sort();
  const R2 = v ? v.entry + (s.side === "bull" ? 1 : -1) * 2 * v.risk : null, R46 = v ? v.entry + (s.side === "bull" ? 1 : -1) * 4.6 * v.risk : null;
  const focusId = document.activeElement && document.activeElement.closest && document.activeElement.closest("#dmsheet") ? document.activeElement.id : null;
  el.innerHTML = `<div class="sheet" role="dialog" aria-label="Demo entry">
    <div class="grab"></div>
    <div class="shead"><b>▶ Demo entry</b>${DEMO_TAG}<button class="iconbtn" id="dm-x" aria-label="Close">✕</button></div>
    <div class="form f2">
      <label>Coin<input id="dm-sym" list="dm-list" value="${esc(s.sym ? baseOf(s.sym) : "")}" placeholder="e.g. NIL" autocomplete="off" ${s.manual ? "" : "readonly"}><datalist id="dm-list">${s.manual ? opts.map(x => `<option value="${esc(baseOf(x))}">`).join("") : ""}</datalist></label>
      <label>Side<select id="dm-side"><option value="bull" ${s.side === "bull" ? "selected" : ""}>Long</option><option value="bear" ${s.side === "bear" ? "selected" : ""}>Short${FUTM ? "" : " (futures-style demo)"}</option></select></label>
    </div>
    ${s.side === "bear" && !FUTM ? `<div class="callout w" style="margin:8px 0">Spot mode: shorts can't be done on Binance spot. Switch to Futures in Risk → Settings.</div>` : ""}
    ${!s.sym ? `<p class="note">Type a coin and press Load.</p><button class="btn" id="dm-load" style="width:100%">Load price</button>` : !s.live ? `<p class="note">${s.err ? esc(s.err) : "Loading live price…"}</p>` : `
    <div class="seg full" style="margin:8px 0">${s.sigEntry ? `<button data-dmentry="sig" class="${s.useSig ? "on" : ""}">Signal entry ${px(info, s.sigEntry)}</button>` : ""}<button data-dmentry="live" class="${s.useSig && s.sigEntry ? "" : "on"}">Live price ${px(info, s.live)}</button></div>
    <div class="form f2">
      <label>Stop<input id="dm-stop" type="number" inputmode="decimal" step="any" value="${+(+s.stop).toPrecision(8)}"></label>
      <label>Target<select id="dm-tmode"><option value="2" ${s.tmode === "2" ? "selected" : ""}>2R · ${px(info, R2)}</option><option value="4.6" ${s.tmode === "4.6" ? "selected" : ""}>4.6R · ${px(info, R46)}</option><option value="custom" ${s.tmode === "custom" ? "selected" : ""}>Custom</option></select></label>
      ${FUTM ? `<label>Leverage (x)<input id="dm-lev" type="number" inputmode="numeric" min="1" max="${+RK.maxLev || 20}" step="1" value="${s.lev}"></label><label>Margin mode<input value="${RK.mmode}" readonly></label>` : ""}
      ${s.tmode === "custom" ? `<label style="grid-column:1/-1">Custom target<input id="dm-custom" type="number" inputmode="decimal" step="any" value="${s.custom ? +(+s.custom).toPrecision(8) : +(R2).toPrecision(8)}"></label>` : ""}
    </div>
    ${v.errs.length ? `<div class="callout" style="margin-top:8px">${esc(v.errs[0])}</div>` : `<div class="plan" style="margin-top:10px">
      <span>Entry</span><b class="num">${px(info, v.entry)} <span class="mut">${s.useSig && s.sigEntry ? "signal price" : "live"}</span></b>
      <span>Stop</span><b class="num dn">${px(info, v.stop)} <span class="mut">${(v.risk / v.entry * 100).toFixed(2)}%</span></b>
      <span>Target</span><b class="num up">${px(info, v.target)} <span class="mut">${(Math.abs(v.target - v.entry) / v.risk).toFixed(2)}R</span></b>
      <span>Size (Risk tab: ${RK.riskPct}% of ${money(+RK.acct, 0)})</span><b class="num">${+(+rc.qty).toPrecision(8)} ${baseOf(s.sym)} · ${money(rc.notional)}</b>
      <span>Loss at stop / gain at target, after fees</span><b class="num"><span class="dn">${money(-rc.lossAtStop)}</span> / <span class="up">${money(rc.gainAtTgt)}</span></b>
      <span>Fees ${rc.isMaker ? `maker ${RK.maker}% / stop ${RK.fee}%+${RK.slip}%` : `${RK.fee}% + slip ${RK.slip}%`}</span><b class="num">${money(rc.feesStop, 3)} · ${rc.feeR.toFixed(2)}R</b>
      ${rc.fut ? `<span>Leverage · margin</span><b class="num">${rc.lev}x ${RK.mmode} · ${money(rc.margin)}</b>
      <span>Est. liquidation</span><b class="num ${rc.liqBuf < (+RK.liqBuf || 1.5) ? "dn" : ""}">${rc.liq > 0 ? px(info, rc.liq) : "none"} <span class="mut">${isFinite(rc.liqBuf) ? rc.liqBuf.toFixed(1) + "× stop dist." : ""}</span></b>
      <span>Funding now</span><b class="num ${rc.fund && rc.fund.against ? "dn" : ""}">${rc.fund ? `${(rc.fund.rate * 100).toFixed(4)}%` : "–"}</b>` : ""}
    </div>
    ${rc.verdict !== "OK" ? `<p class="note warn-t">Real-money check: ${rc.verdict}. ${esc(rc.reasons[0] || "")} The demo still runs so you can watch it.</p>` : `<p class="note">Real-money check: OK, fits your Risk rules.</p>`}`}
    <div class="sbtns"><button class="btn ghost" id="dm-cancel">Cancel</button><button class="btn" id="dm-go" ${v.errs.length || !(rc && rc.qty > 0) ? "disabled" : ""}>▶ Start demo trade</button></div>`}
  </div>`;
  if (focusId && $("#" + focusId)) { const f = $("#" + focusId); f.focus(); if (f.setSelectionRange && f.type !== "number") { const n = f.value.length; f.setSelectionRange(n, n); } }
}

export function dmStart() {
  const s = dmSheet; if (!s) return; const v = dmSheetVals(); if (v.errs.length || !(v.rc && v.rc.qty > 0)) return;
  const now = Date.now();
  const t = {
    id: DM.seq++, sym: s.sym, side: s.side, entry: v.entry, stop: v.stop, stop0: v.stop, target: dmRound(t0sym(s.sym), v.target),
    rr: +(Math.abs(v.target - v.entry) / v.risk).toFixed(2), qty: v.rc.qty, qty0: v.rc.qty, notional: v.rc.qty * v.entry, exec: RK.exec || "taker", rates: { ...execRates(RK.exec) },
    ...(v.rc.fut ? { fut: true, lev: v.rc.lev, margin: v.rc.margin, liq: v.rc.liq, mmr: v.rc.mmr, mmode: RK.mmode, acct: +RK.acct, fund: 0, fundN: 0, fundAt: now, fundEvents: [] } : {}),
    t0: now, lastEventAt: now, src: s.src, fill: s.useSig && s.sigEntry ? "signal" : "live", hi: v.entry, lo: v.entry, last: s.live, chk: now, be: false, tp1: false, realized: 0, realizedFees: 0, pinAt: 0, realCheck: v.rc.verdict
  };
  DM.open.push(t); dmSave(); dmSheet = null; dmRenderSheet(); dmSync();
  dmNotify(`${baseOf(t.sym)} ${t.side === "bull" ? "long" : "short"} opened`, `Entry ${px(dmInfo(t.sym), t.entry)} · stop ${px(dmInfo(t.sym), t.stop)} · target ${px(dmInfo(t.sym), t.target)} (${t.rr}R)`);
  hooks.setTab("demo");
}

/* ---------- live tracking ---------- */
export function dmSync() {
  const syms = [...new Set(DM.open.map(t => t.sym.toLowerCase()))].sort(), key = syms.join(",");
  dmTick();
  if (key === dmKey && dmStream) return; dmKey = key;
  if (dmStream) { dmStream.stop(); dmStream = null; }
  if (!syms.length) { S.conn.demo = "off"; return; }
  dmStream = mkStream("demo", SPOT_WS, () => "/stream?streams=" + syms.flatMap(s => [`${s}@aggTrade`, `${s}@kline_1m`, `${s}@kline_5m`]).join("/"), dmMsg);
  dmStream.open();
}

export function dmMsg(d) {
  if (!d || !d.s) return; const sym = d.s;
  if (d.e === "aggTrade") {
    const p = +d.p; dmLive[sym] = p;
    for (const t of DM.open.filter(x => x.sym === sym)) {
      dmLiveTick(t, p, +d.T || Date.now());
      const ch = dmCharts.get(t.id);
      if (ch && ch.lastBar) {
        ch.lastBar.close = p;
        ch.lastBar.high = Math.max(ch.lastBar.high, p);
        ch.lastBar.low = Math.min(ch.lastBar.low, p);
        try { ch.s.update(ch.lastBar); } catch { }
      }
    }
    return;
  }
  if (d.e === "kline") {
    const k = d.k, h = +k.h, l = +k.l, c = +k.c; dmLive[sym] = c;
    for (const t of DM.open.filter(x => x.sym === sym)) {
      if (k.i === "1m") {
        // A kline update is cumulative: its earlier high/low must never
        // trigger a stop that was moved during this candle.
        if (k.x) { dmLiveTick(t,c,Math.min(+k.T,Date.now())); if (!dmBusy.has(t.id) && !t.dataPending) t.chk=Math.max(t.chk || t.t0,+k.T+1); }
        const ch = dmCharts.get(t.id);
        if (ch) { ch.lastBar = { time: (k.t + tzOff(k.t)) / 1000, open: +k.o, high: h, low: l, close: c }; ch.s.update(ch.lastBar); }
      }
      if (k.i === "5m" && k.x && DM.pin && k.t >= t.t0 - 300000) {
        const kk = [k.t, +k.o, h, l, c]; const pin = t.side === "bull" ? OB.isBearPin(kk) && c > t.entry : OB.isBullPin(kk) && c < t.entry;
        if (pin && t.pinAt !== k.t) { t.pinAt = k.t; dmNotify(`${baseOf(sym)}: pin-bar exit warning`, `A ${t.side === "bull" ? "bearish" : "bullish"} pin bar closed on 5m while the demo is in profit (${fR(dmCalc(t, c).R)}). The reel's exit cue: consider Close.`); dmSave(); }
      }
    }
  }
}

function dmLiveTick(t,p,at) {
  if (t.pendingExit || !Number.isFinite(p) || p<=0 || !Number.isFinite(at)) return;
  if (!dmBusy.has(t.id) && (t.dataPending || at - (t.lastEventAt || t.chk || t.t0) > 90000)) dmBackfill(t,"catchup");
  if (dmBusy.has(t.id)) {
    const q=queuedTicks.get(t.id) || []; q.push({p,at}); queuedTicks.set(t.id,q); return;
  }
  dmPx(t,p,p,p,at,"live");
}
export function dmStep(t, last, hi, lo, at, firstPrice) {
  if (!DM.open.includes(t) || t.pendingExit || (t.lastEventAt != null && at < t.lastEventAt) || at < t.t0 ||
      ![last,hi,lo,at].every(Number.isFinite)) return null;
  t.lastEventAt = at;
  if (firstPrice === undefined && hi === lo) firstPrice = last;
  const bull = t.side === "bull";
  t.last = last; t.hi = Math.max(t.hi, hi); t.lo = Math.min(t.lo, lo);
  const hitStop = bull ? lo <= t.stop : hi >= t.stop, hitTgt = bull ? hi >= t.target : lo <= t.target;
  if (t.fut && t.liq > 0 && (bull ? lo <= t.liq : hi >= t.liq) && (!hitStop || (bull ? t.liq >= t.stop : t.liq <= t.stop))) return { exitPx: t.liq, why: "Liquidated", at };
  if (hitStop) return { exitPx: Number.isFinite(firstPrice) ? (bull ? Math.min(t.stop,firstPrice) : Math.max(t.stop,firstPrice)) : t.stop, why: t.be && Math.abs(t.stop - t.entry) < 1e-12 ? "Breakeven stop" : "Stop hit", at };
  if (hitTgt) return { exitPx: t.target, why: "Target hit", at };
  const r0 = Math.abs(t.entry - t.stop0);
  if (DM.partial && !t.tp1 && t.qty > 0 && r0 > 0) {
    const tp1Px = t.entry + (bull ? 1 : -1) * 2 * r0;
    if (bull ? hi >= tp1Px : lo <= tp1Px) {
      const rt = ratesFor(t), half = t.qty / 2, dir = bull ? 1 : -1;
      const g1 = (tp1Px - t.entry) * dir * half, fIn = half * t.entry * rt.inRate, fOut = half * tp1Px * rt.tgtRate;
      t.realized = (t.realized || 0) + g1 - fIn - fOut;
      t.realizedFees = (t.realizedFees || 0) + fIn + fOut;
      t.qty -= half; t.notional = t.qty * t.entry; t.tp1 = true; t.tp1Px = tp1Px; t.tp1At = at; t.be = true; t.stop = t.entry;
      return { tp1Moved: true, tp1Px };
    }
  }
  if (DM.be && !t.be && (bull ? t.hi >= t.entry + r0 : t.lo <= t.entry - r0)) { t.be = true; t.stop = t.entry; return { beMoved: true }; }
  return null;
}

export function dmPx(t, last, hi, lo, at, how) {
  const res = dmStep(t, last, hi, lo, at);
  if (!res) return;
  if (res.tp1Moved) { dmSave(); dmNotify(`${baseOf(t.sym)}: +2R partial TP taken`, `Took 50% at ${px(dmInfo(t.sym), res.tp1Px)} and moved stop to breakeven (${px(dmInfo(t.sym), t.entry)}).`, false); dmChartLines(t); return; }
  if (res.beMoved) { dmSave(); dmNotify(`${baseOf(t.sym)}: stop moved to breakeven`, `Price reached +1R, so the demo stop is now the entry ${px(dmInfo(t.sym), t.entry)}.`, false); dmChartLines(t); return; }
  return dmFinish(t, res.exitPx, res.why, res.at, how);
}

// Freeze the exit before awaiting funding, so later market events cannot
// change the trade. Funding failures remain explicit and retryable.
export function dmFinish(t, exitPx, why, at, how, io = {}) {
  if (finishing.has(t)) return finishing.get(t);
  if (!DM.open.includes(t)) return Promise.resolve();
  const exit=t.pendingExit ||= {exitPx,why,at:at || Date.now(),how}; dmSave();
  const job=(async()=>{
    try {
      const ok=!t.fut || await dmFunding(t,exit.at,true,io);
      t.fundingPending=!ok;
      dmClose(t,exit.exitPx,exit.why,exit.at,exit.how);
    } finally { finishing.delete(t); }
  })();
  finishing.set(t,job); return job;
}

export function dmClose(t, exitPx, why, at, how) {
  const i = DM.open.indexOf(t); if (i < 0) return; DM.open.splice(i, 1);
  const k = dmCalc(t, exitPx, why), r0 = Math.abs(t.entry - t.stop0), dir = t.side === "bull" ? 1 : -1;
  if (why === "Liquidated" && t.margin) { k.net = t.mmode === "cross" ? -(t.acct || t.margin) : -t.margin - k.feeIn - (t.fund || 0); k.R = k.risk0 ? k.net / k.risk0 : 0; }
  const done = { ...t, exit: exitPx, t1: at || Date.now(), why, how: how || "live", net: k.net, R: k.R, fees: k.totalFees, mfe: (dir > 0 ? t.hi - t.entry : t.entry - t.lo) / r0, mae: (dir > 0 ? t.lo - t.entry : t.entry - t.hi) / r0 };
  delete done.pendingExit; DM.closed.unshift(done); dmSave();
  dmNotify(`${baseOf(t.sym)} demo closed: ${why}`, `${fR(k.R)} · ${money(k.net)} after fees${done.fundingPending ? " (funding pending)" : ""}${how === "reopen" ? " (resolved on reopen)" : how === "catchup" ? " (found by catch-up check)" : ""}`);
  const ch = dmCharts.get(t.id); if (ch) { ch.chart.remove(); dmCharts.delete(t.id); }
  dmSync(); if (S.tab === "demo") renderDemo();
}

export async function dmBackfill(t, how, io = {}) {
  const spotFn=io.spotFn || spot;
  if (dmBusy.has(t.id)) return;
  if (t.pendingExit) return dmFinish(t,t.pendingExit.exitPx,t.pendingExit.why,t.pendingExit.at,t.pendingExit.how,io);
  dmBusy.add(t.id);
  try {
    const cutoff=Date.now(), cursor=Math.max(t.t0,t.chk || t.t0,t.lastEventAt || t.t0);
    t.dataPending=false;
    // Start at the candle containing the cursor; only its close is usable
    // because its earlier high/low may precede entry or a stop modification.
    let from=Math.floor(cursor/60000)*60000;
    while (DM.open.includes(t) && !t.pendingExit && from+60000<=cutoff) {
      const k=(await spotFn(`/api/v3/klines?symbol=${encodeURIComponent(t.sym)}&interval=1m&startTime=${from}&endTime=${cutoff-1}&limit=1000`)).map(parseK);
      if (!k.length) { t.dataPending=true; break; }
      let expected=from;
      for (const c of k) {
        if (!DM.open.includes(t) || t.pendingExit) break;
        const end=c[0]+60000;
        if (c[0]<expected && end<=cursor) continue;
        if (c[0]!==expected) throw new Error("Missing one-minute candles"); expected=end;
        if (end<=cursor || end>cutoff || end<=(t.chk||0)) continue;
        const full=c[0]>=cursor, at=end-1;
        const res=full ? dmStep(t,c[4],c[2],c[3],at,c[1]) : dmStep(t,c[4],c[4],c[4],at,c[4]);
        t.chk=Math.max(t.chk||0,end);
        if (res && (res.beMoved || res.tp1Moved)) { dmSave(); dmChartLines(t); }
        else if (res) { await dmFinish(t,res.exitPx,res.why,res.at,how,io); break; }
      }
      const next=k.at(-1)[0]+60000;
      if (next<=from) { t.dataPending=true; break; }
      if (k.length<1000) { if (DM.open.includes(t) && !t.pendingExit && next+60000<=cutoff) t.dataPending=true; break; }
      from=next;
    }
  } catch (e) { t.dataPending=true; console.warn("demo backfill",e.message); }
  finally {
    dmBusy.delete(t.id); dmSave();
    const q=queuedTicks.get(t.id) || []; queuedTicks.delete(t.id);
    for (const x of q.sort((a,b)=>a.at-b.at)) { if (!DM.open.includes(t) || t.pendingExit || t.dataPending) break; dmPx(t,x.p,x.p,x.p,x.at,"live"); }
  }
}

export function fundingQtyAt(t,at) {
  if (t.tp1 && t.tp1At != null && at<=t.tp1At) return t.qty0 || t.qty;
  return t.qty;
}
export function dmFunding(t,upto,force,io={}) {
  if (!t.fut) return Promise.resolve(true);
  const previous=fundingJobs.get(t) || Promise.resolve(true);
  const job=previous.catch(()=>false).then(()=>settleFunding(t,upto,force,io));
  fundingJobs.set(t,job); return job;
}
async function settleFunding(t,upto,force,io) {
  const futFn=io.futFn || fut;
  const end=Math.min(upto || Date.now(),t.pendingExit?.at || t.t1 || Infinity);
  if (!force && (dmBusy.has(t.id) || t.dataPending || end<(t.nextF||0))) return true;
  try {
    t.fundEvents ||= [];
    t.fundBase ??= t.fund || 0; t.fundBaseN ??= t.fundN || 0;
    const dir=t.side==="bull" ? 1 : -1;
    // Previously saved aggregate funding is preserved for old trades.
    let from=(t.fundAt || t.t0)+1;
    while (from<=end) {
      const j=await futFn(`/fapi/v1/fundingRate?symbol=${encodeURIComponent(t.sym)}&startTime=${from}&endTime=${end}&limit=100`);
      if (!Array.isArray(j)) throw new Error("Invalid funding history");
      if (!j.length) break;
      const cap=Math.min(end,t.pendingExit?.at || t.t1 || Infinity);
      for (const x of [...j].sort((a,b)=>+a.fundingTime-+b.fundingTime)) {
        const ft=+x.fundingTime, rate=+x.fundingRate, mp=+x.markPrice || t.last || t.entry;
        if (!Number.isFinite(ft) || !Number.isFinite(rate) || ft<from || ft>cap || t.fundEvents.some(e=>e.at===ft)) continue;
        t.fundEvents.push({at:ft,mark:mp,rate,amount:fundingQtyAt(t,ft)*mp*rate*dir}); t.fundAt=ft; t.fundN=(t.fundN||0)+1;
      }
      const next=Math.max(...j.map(x=>+x.fundingTime))+1;
      if (j.length<100 || next>end) break;
      if (next<=from) throw new Error("Funding history did not advance");
      from=next;
    }
    const cap=Math.min(end,t.pendingExit?.at || t.t1 || Infinity);
    const settled=t.fundEvents.filter(x=>x.at<=cap);
    t.fund=t.fundBase+settled.reduce((sum,x)=>sum+(Number.isFinite(x.mark) && Number.isFinite(x.rate) ? fundingQtyAt(t,x.at)*x.mark*x.rate*dir : x.amount),0);
    t.fundN=t.fundBaseN+settled.length;
    const F=FUND.get(t.sym); t.nextF=F && F.T>end ? F.T+20000 : end+300000; dmSave(); return true;
  } catch (e) { console.warn("Demo funding",e.message); t.nextF=Date.now()+120000; return false; }
}
export async function dmRetryFunding(io={}) {
  for (const t of DM.closed.filter(t=>t.fundingPending && Date.now()>=(t.nextF||0))) {
    if (!(await dmFunding(t,t.t1,true,io))) continue;
    const k=dmCalc(t,t.exit,t.why);
    t.net=t.why==="Liquidated" && t.margin ? (t.mmode==="cross" ? -(t.acct||t.margin) : -t.margin-k.feeIn-(t.fund||0)) : k.net;
    t.R=k.risk0 ? t.net/k.risk0 : 0; t.fees=k.totalFees; t.fundingPending=false; dmSave();
  }
}
export async function dmCatchUp(how, io={}) {
  for (const t of [...DM.open]) {
    await dmBackfill(t,how,io);
    if (t.fut && DM.open.includes(t) && !t.pendingExit && !t.dataPending && !dmBusy.has(t.id)) await dmFunding(t,Date.now(),true,io);
  }
  await dmRetryFunding(io); dmTick(); if (S.tab==="demo") renderDemo();
}

/* ---------- UI ---------- */
export function dmTick() {
  const n = DM.open.length, el = $("#demotick"), b = $("#demobadge");
  if (b) { b.textContent = n || ""; b.style.display = n ? "" : "none"; }
  if (el) { if (!n) { el.style.display = "none"; } else { const R = DM.open.reduce((a, t) => a + dmCalc(t, t.last || t.entry).R, 0); el.style.display = ""; el.innerHTML = `<span class="mut">🧪 Demo</span> <b>${n} open</b> <b class="num ${cls(R)}">${fR(R)}</b>`; } }
  if (S.tab === "demo") dmUpdateOpen();
}

const dur = ms => { const m = Math.floor(ms / 60000); return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor(m % 1440 / 60)}h`; };
function dmStats() {
  const C = DM.closed.slice().reverse(), n = C.length, wins = C.filter(t => t.net > 0).length, totR = C.reduce((a, t) => a + t.R, 0), pnl = C.reduce((a, t) => a + t.net, 0);
  let eq = DM.start, peak = eq, dd = 0; const curve = [eq]; for (const t of C) { eq += t.net; curve.push(eq); peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak); }
  const openPnl = DM.open.reduce((a, t) => a + dmCalc(t, t.last || t.entry).net, 0);
  const longs = C.filter(t => t.side === "bull"), shorts = C.filter(t => t.side === "bear");
  const srcMap = new Map(); for (const t of C) { const k = t.src || "manual"; const v = srcMap.get(k) || { n: 0, R: 0 }; v.n++; v.R += t.R; srcMap.set(k, v); }
  return { n, wins, totR, pnl, eq, curve, dd, avgR: n ? totR / n : 0, openPnl, longs, shorts, bySrc: [...srcMap.entries()].sort((a, b) => b[1].n - a[1].n) };
}
function eqSVG(curve) {
  if (curve.length < 2) return `<div class="empty" style="padding:14px">The equity curve appears after the first closed demo trade.</div>`;
  const W = 600, H = 140, mn = Math.min(...curve), mx = Math.max(...curve), sp = mx - mn || 1, x = i => i / (curve.length - 1) * W, y = v => H - 8 - (v - mn) / sp * (H - 16);
  const pts = curve.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" "), up = curve[curve.length - 1] >= curve[0];
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:140px"><line x1="0" x2="${W}" y1="${y(curve[0])}" y2="${y(curve[0])}" stroke="var(--line)" stroke-dasharray="4 4"/><polyline fill="none" stroke="var(${up ? "--bull" : "--bear"})" stroke-width="2" points="${pts}"/></svg>`;
}
function dmOpenCard(t) {
  return `<div class="card dmcard ${t.side}" id="dmc-${t.id}">
    <div class="dmh"><b class="big2">${baseOf(t.sym)}</b><span class="pill ${t.side}">${t.side === "bull" ? "Long" : "Short"}${t.fut ? ` · ${t.lev}x` : ""}</span>${DEMO_TAG}<span class="r" style="display:flex;gap:6px"><button class="btn sm ghost" data-dmedit="${t.id}" title="Edit stop price">Stop</button><button class="btn sm ghost" data-dmfit="${t.id}" title="Reset chart zoom">Fit</button><button class="btn sm danger" data-dmclose="${t.id}">Close</button></span></div>
    <div id="dms-${t.id}"></div>
    <div class="dmchart" id="dmch-${t.id}"></div>
    <p class="note" style="margin:6px 0 0">Opened ${dmh(t.t0)} ${tzLbl()} · ${t.fill === "signal" ? "filled at the signal price" : "filled at the live price"} · from ${esc(t.src)} · real-money check at entry: ${esc(t.realCheck || "–")}</p>
  </div>`;
}
function dmStatsHTML(t) {
  const info = dmInfo(t.sym), p = t.last || t.entry, k = dmCalc(t, p), r0 = Math.abs(t.entry - t.stop0), dir = t.side === "bull" ? 1 : -1;
  const mfe = (dir > 0 ? t.hi - t.entry : t.entry - t.lo) / r0, mae = (dir > 0 ? t.lo - t.entry : t.entry - t.hi) / r0;
  const prog = Math.max(0, Math.min(100, ((p - t.stop) / (t.target - t.stop)) * 100));
  return `${t.dataPending ? '<p class="note warn-t">Price history unavailable — catch-up pending.</p>' : t.pendingExit ? '<p class="note warn-t">Settling exit funding…</p>' : ""}<div class="dmlive"><div><span class="mut">Live</span><b class="num xl">${px(info, p)}</b></div><div class="r"><b class="num xl ${cls(k.net)}">${money(k.net)}</b><span class="num ${cls(k.R)}">${fR(k.R)} · ${pct(k.pctMove)}</span></div></div>
    <div class="dmbar" title="Where price sits between stop and target"><i style="left:${prog}%"></i><span class="dn">Stop ${px(info, t.stop)}</span><span class="mut">Entry ${px(info, t.entry)}</span><span class="up">Target ${px(info, t.target)}</span></div>
    <div class="kv dmkv">
      <div><span>To stop</span><b class="num dn">${pct(k.toStop)}</b></div><div><span>To target</span><b class="num up">${pct(k.toTgt)}</b></div>
      <div><span>Time in trade</span><b>${dur(Date.now() - t.t0)}</b></div><div><span>Size</span><b class="num">${+t.qty.toPrecision(6)} · ${money(t.notional)}</b></div>
      <div><span>Best so far (MFE)</span><b class="num up">${fR(mfe)}</b></div><div><span>Worst so far (MAE)</span><b class="num dn">${fR(mae)}</b></div>
      <div><span>Fees in / out (est.)</span><b class="num">${money(k.feeIn, 3)} / ${money(k.feeOut, 3)}</b></div>
      ${t.fut ? `<div><span>Leverage · margin</span><b class="num">${t.lev}x ${t.mmode || "isolated"} · ${money(t.margin)}</b></div><div><span>Est. liquidation</span><b class="num dn">${t.liq > 0 ? px(info, t.liq) : "none"} <span class="mut">${t.liq > 0 ? pct((t.liq / p - 1) * 100) : ""}</span></b></div>
      <div><span>Funding so far</span><b class="num ${cls(-k.fund)}">${k.fund ? money(-k.fund, 3) : "$0.000"} <span class="mut">${t.fundN || 0} event${t.fundN == 1 ? "" : "s"}</span></b></div><div><span>Next funding</span><b class="num">${FUND.get(t.sym) && FUND.get(t.sym).T ? hm(FUND.get(t.sym).T) + " " + tzLbl() + " · " + (FUND.get(t.sym).r * 100).toFixed(4) + "%" : "–"}</b></div>` : ""}<div><span>Stop</span><b>${t.tp1 ? "BE · 50% banked @ +2R" : t.be ? "moved to breakeven" : t.editedStop ? "edited" : "original"}${t.pinAt ? ` · <span class="warn-t">pin-bar warning ${hms(t.pinAt + 300000).slice(0, 5)}</span>` : ""}</b></div>
    </div>`;
}
function dmUpdateOpen() { for (const t of DM.open) { const e = $("#dms-" + t.id); if (e) { const h = dmStatsHTML(t); if (e._h !== h) { e._h = h; e.innerHTML = h; } } } const st = $("#dm-sum"); if (st) { const h = dmSumHTML(); if (st._h !== h) { st._h = h; st.innerHTML = h; } } }
function dmSumHTML() {
  const s = dmStats();
  const lr = s.longs.reduce((a, t) => a + t.R, 0), sr = s.shorts.reduce((a, t) => a + t.R, 0);
  const split = s.n ? `<p class="note" style="margin-top:8px">Longs: <b>${s.longs.length}</b> (<span class="${cls(lr)}">${fR(lr)}</span>) · Shorts: <b>${s.shorts.length}</b> (<span class="${cls(sr)}">${fR(sr)}</span>)${s.bySrc.length ? " · Sources: " + s.bySrc.slice(0, 3).map(([k, v]) => `${esc(k)} ${v.n} (${fR(v.R)})`).join(", ") : ""}</p>` : "";
  return `<div class="kv"><div><span>Demo balance (start ${money(DM.start, 0)})</span><b class="num ${cls(s.eq - DM.start)}">${money(s.eq)}</b></div><div><span>Open P/L</span><b class="num ${cls(s.openPnl)}">${money(s.openPnl)}</b></div><div><span>Closed trades</span><b>${s.n}</b></div><div><span>Win rate</span><b>${s.n ? (s.wins / s.n * 100).toFixed(0) + "%" : "–"}</b></div><div><span>Total R</span><b class="num ${cls(s.totR)}">${fR(s.totR)}</b></div><div><span>Avg R / trade</span><b class="num ${cls(s.avgR)}">${s.n ? fR(s.avgR) : "–"}</b></div><div><span>Max drawdown</span><b class="num dn">${money(s.dd)}</b></div></div>${split}`;
}
export function renderDemo() {
  const el = $("#v-demo"); if (!el) return;
  for (const [, ch] of dmCharts) ch.chart.remove(); dmCharts.clear();
  const s = dmStats(), J = DM.closed;
  el.innerHTML = `<div class="callout demo-c"><b>🧪 DEMO · no real money.</b> Paper trades run only in this browser, using live Binance prices. Nothing is sent to Binance. New trades use the current fees; open trades retain their entry fee settings. Fees (${RK.exec === "maker" ? `limit entry/TP ${FUTM ? RK.maker : RK.fee}% maker, market stop ${RK.fee}% + ${RK.slip}% slip` : `${RK.fee}%${FUTM ? " taker" : ""} + ${RK.slip}% slippage per side`}) are counted on entry and exit. During historical catch-up, if a full candle touches both stop and target, the stop counts; gaps through a stop use the candle open or first observed trade price. Partial entry-minute history uses the close only.${FUTM ? " Futures demos also track leverage, margin and an estimated liquidation price (touching it closes the trade as \"Liquidated\" and loses the margin, or account balance in cross mode), and settle funding at each funding time from Binance's public funding history." : ""}</div>
  <div class="dmtools"><button class="btn" data-demo-new>＋ Manual demo trade</button><label class="chk">Start $ <input id="dm-start" type="number" min="1" step="10" value="${DM.start}" style="width:76px;padding:3px 6px"></label><label class="chk"><input type="checkbox" id="dm-be" ${DM.be ? "checked" : ""}> Move stop to breakeven at +1R</label><label class="chk"><input type="checkbox" id="dm-partial" ${DM.partial ? "checked" : ""}> Take 50% at +2R (then BE)</label><label class="chk"><input type="checkbox" id="dm-pin" ${DM.pin ? "checked" : ""}> Pin-bar exit warning (5m)</label></div>
  <h3 class="dmsec">Open demo trades (${DM.open.length}) <span class="mut">live over WebSocket</span></h3>
  ${DM.open.length ? `<div class="grid g2">${DM.open.map(dmOpenCard).join("")}</div>` : `<div class="card"><div class="empty">No open demo trade. Press <b>▶ Demo</b> on a signal, a coin report setup, a coin's detail panel or a Time Machine result, or start a manual one.</div></div>`}
  <div class="card" style="margin-top:14px"><h3>Summary ${DEMO_TAG}</h3><div id="dm-sum">${dmSumHTML()}</div>${eqSVG(s.curve)}</div>
  <div class="card" style="margin-top:14px"><h3>Journal (${J.length}) <span class="r"><button class="btn sm ghost" id="dm-csv" ${J.length ? "" : "disabled"}>⬇ CSV</button> <button class="btn sm ghost danger" id="dm-reset">Reset demo</button></span></h3>
  ${J.length ? `<div class="tw"><table><thead><tr><th>Closed (${tzLbl()})</th><th>Coin</th><th>Side</th><th class="r">Entry</th><th class="r">Exit</th><th>Result</th><th class="r">R</th><th class="r">P/L</th><th class="r">MFE / MAE</th><th>Held</th><th>Exit reason</th></tr></thead><tbody>${J.map(t => { const i = dmInfo(t.sym); return `<tr><td class="num">${dmh(t.t1)}</td><td><b>${baseOf(t.sym)}</b></td><td><span class="pill ${t.side}">${t.side === "bull" ? "Long" : "Short"}</span></td><td class="r num">${px(i, t.entry)}</td><td class="r num">${px(i, t.exit)}</td><td><span class="pill ${t.net > 0 ? "bull" : "bear"}">${t.why === "Liquidated" ? "Liquidated" : t.net > 0 ? "Win" : "Loss"}</span></td><td class="r num ${cls(t.R)}">${fR(t.R)}</td><td class="r num ${cls(t.net)}">${money(t.net)}</td><td class="r num mut">${fR(t.mfe, 1)} / ${fR(t.mae, 1)}</td><td>${dur(t.t1 - t.t0)}</td><td>${esc(t.why)}${t.fundingPending ? ' <span class="pill warn">Funding pending</span>' : ""}${t.how === "reopen" ? ` <span class="pill warn">resolved on reopen</span>` : t.how === "catchup" ? ` <span class="pill">catch-up</span>` : ""}</td></tr>`; }).join("")}</tbody></table></div>` : `<div class="empty">Closed demo trades will show here.</div>`}</div>`;
  for (const t of DM.open) dmChart(t);
  dmUpdateOpen();
}
export function dmFitChart(id) {
  const ch = dmCharts.get(id); if (!ch) return;
  setRecentRange(ch.chart, ch.barCount, $("#dmch-" + id), 180);
  ch.s.priceScale().applyOptions({ autoScale: true });
}
async function dmChart(t) {
  const el = $("#dmch-" + t.id); if (!el || dmCharts.has(t.id)) return;
  const chart = LightweightCharts.createChart(el, { autoSize: true, ...detail.chartOpts(), crosshair: { mode: 0 } });
  const includeTarget = Math.abs(t.target - t.entry) <= 2.5 * Math.abs(t.entry - t.stop0);
  const s = chart.addCandlestickSeries({
    upColor: cssv("--bull"), downColor: cssv("--bear"), borderVisible: false,
    wickUpColor: cssv("--bull"), wickDownColor: cssv("--bear"),
    priceFormat: { type: "price", precision: (dmInfo(t.sym) || {}).dec ?? 6, minMove: (dmInfo(t.sym) || {}).tick || 0.000001 },
    autoscaleInfoProvider: orig => {
      const r = orig(); if (!r || !r.priceRange) return r;
      const lv = includeTarget ? [t.stop, t.target, t.entry] : [t.stop, t.entry];
      return { ...r, priceRange: { minValue: Math.min(r.priceRange.minValue, ...lv), maxValue: Math.max(r.priceRange.maxValue, ...lv) } };
    }
  });
  const ch = { chart, s, lines: [], lastBar: null }; dmCharts.set(t.id, ch); dmChartLines(t);
  try {
    const start = Math.max(t.t0 - 45 * 60000, Date.now() - 990 * 60000);
    const k = (await spot(`/api/v3/klines?symbol=${t.sym}&interval=1m&startTime=${start}&limit=1000`)).map(parseK);
    if (dmCharts.get(t.id) !== ch || !k.length) return;
    const bars = k.map(c => ({ time: (c[0] + tzOff(c[0])) / 1000, open: c[1], high: c[2], low: c[3], close: c[4] }));
    s.setData(bars); ch.lastBar = bars[bars.length - 1]; ch.barCount = bars.length;
    const et = Math.floor(t.t0 / 60000) * 60000;
    if (et >= k[0][0]) s.setMarkers([{ time: (et + tzOff(et)) / 1000, position: t.side === "bull" ? "belowBar" : "aboveBar", color: cssv("--info"), shape: t.side === "bull" ? "arrowUp" : "arrowDown", text: "Demo entry" }]);
    setRecentRange(chart, bars.length, el, 180);
  } catch (e) { console.warn("demo chart", e.message); }
}
export function dmChartLines(t) {
  const ch = dmCharts.get(t.id); if (!ch) return; for (const l of ch.lines) ch.s.removePriceLine(l);
  const sLbl = t.be ? "Stop (BE)" : t.editedStop ? "Stop (edited)" : "Stop";
  const spec = [[t.entry, "--info", "Entry", 0], [t.stop, "--bear", sLbl, 2], [t.target, "--bull", `Target ${t.rr}R`, 2]];
  if (t.fut && t.liq > 0 && Math.abs(t.liq - t.entry) <= 3 * Math.abs(t.entry - t.stop0)) spec.push([t.liq, "--warn", "Liq (est.)", 3]);
  ch.lines = spec.map(([price, c, title, ls]) => ch.s.createPriceLine({ price, color: cssv(c), lineWidth: 1, lineStyle: ls, axisLabelVisible: true, title }));
}
export function dmCSV() {
  const head = ["closed_ist", "opened_ist", "coin", "side", "entry", "stop", "target", "exit", "qty", "result", "R", "pnl_usd", "fees_usd", "mfe_R", "mae_R", "held_min", "exit_reason", "resolved", "source", "leverage", "margin_usd", "liq_est", "funding_usd"];
  const rows = DM.closed.map(t => [dmh(t.t1), dmh(t.t0), t.sym, t.side === "bull" ? "long" : "short", t.entry, t.stop0, t.target, t.exit, t.qty, t.net > 0 ? "win" : "loss", t.R.toFixed(3), t.net.toFixed(4), t.fees.toFixed(4), t.mfe.toFixed(2), t.mae.toFixed(2), Math.round((t.t1 - t.t0) / 60000), t.why, t.how, t.src, t.lev || "", t.margin ? t.margin.toFixed(4) : "", t.liq ? t.liq : "", t.fund ? t.fund.toFixed(4) : ""]);
  const csv = [head, ...rows].map(r => r.map(x => /[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : x).join(",")).join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = `demo-trades-${tzDay()}.csv`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
