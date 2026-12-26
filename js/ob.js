/* Order-block + scoring logic, a line-by-line port of order-block detection & scoring rules.
   Candle format: [open_time_ms, open, high, low, close, quote_volume, taker_buy_quote]. */
export const DISPLACEMENT_ATR = 1.5;
export const IMPULSE_BARS = 3;
export const PIVOT = 3;
export const VALID = 288;
export const DAY = 86400000;

let _env = { feeRate: null, tzOff: null, tzLbl: null };
export function setOBEnv(env) { _env = Object.assign({}, _env, env); }

export function atr(c, n = 14) {
  const out = new Array(c.length).fill(0); if (!c.length) return out;
  let a = c[0][2] - c[0][3];
  for (let i = 0; i < c.length; i++) {
    const h = c[i][2], l = c[i][3], pc = i ? c[i - 1][4] : c[i][1];
    const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    a = i === 0 ? tr : (a * (n - 1) + tr) / n; out[i] = a;
  }
  return out;
}

export function sessionVwap(c) {
  const out = []; let day = null, pv = 0, vv = 0;
  for (const k of c) {
    const d = Math.floor(k[0] / DAY); if (d !== day) { day = d; pv = 0; vv = 0; }
    const tp = (k[2] + k[3] + k[4]) / 3, w = tp ? k[5] / tp : 0;
    pv += tp * w; vv += w; out.push(vv ? pv / vv : k[4]);
  }
  return out;
}

export function dayOpen(c) {
  const out = []; let day = null, op = null;
  for (const k of c) { const d = Math.floor(k[0] / DAY); if (d !== day) { day = d; op = k[1]; } out.push(op); }
  return out;
}

export function swings(c, p = PIVOT) {
  const n = c.length, sh = new Array(n).fill(null), sl = new Array(n).fill(null);
  let ch = null, cl = null;
  for (let i = 0; i < n; i++) {
    const j = i - p;
    if (j - p >= 0) {
      let mh = -Infinity, ml = Infinity;
      for (let x = j - p; x <= j + p; x++) { if (c[x][2] > mh) mh = c[x][2]; if (c[x][3] < ml) ml = c[x][3]; }
      if (c[j][2] === mh) ch = c[j][2];
      if (c[j][3] === ml) cl = c[j][3];
    }
    sh[i] = ch; sl[i] = cl;
  }
  return [sh, sl];
}

export function findOrderBlocks(c, a) {
  a = a || atr(c); const [sh, sl] = swings(c); const obs = []; const n = c.length;
  for (let j = 20; j < n - 1; j++) {
    const [, o, h, l, cl] = c[j]; const nx = c[j + 1];
    if (cl < o && nx[4] > nx[1] && sh[j] !== null) {
      for (let k = j + 1; k < Math.min(j + 1 + IMPULSE_BARS, n); k++)
        if (c[k][4] - cl >= DISPLACEMENT_ATR * a[j] && c[k][4] > sh[j]) { obs.push({ side: "bull", j, k, top: h, bot: l, t: c[j][0] }); break; }
    }
    if (cl > o && nx[4] < nx[1] && sl[j] !== null) {
      for (let k = j + 1; k < Math.min(j + 1 + IMPULSE_BARS, n); k++)
        if (cl - c[k][4] >= DISPLACEMENT_ATR * a[j] && c[k][4] < sl[j]) { obs.push({ side: "bear", j, k, top: h, bot: l, t: c[j][0] }); break; }
    }
  }
  return obs;
}

export function obStatus(c, ob) {
  let st = "fresh", touch = null;
  for (let i = ob.k + 1; i < c.length; i++) {
    const h = c[i][2], l = c[i][3], cl = c[i][4];
    if (ob.side === "bull") { if (cl < ob.bot) return ["broken", touch, i]; if (l <= ob.top && touch === null) { touch = i; st = "tested"; } }
    else { if (cl > ob.top) return ["broken", touch, i]; if (h >= ob.bot && touch === null) { touch = i; st = "tested"; } }
  }
  return [st, touch, null];
}

export function isBullConfirm(c, i) {
  const [, o, h, l, cl] = c[i]; const r = h - l; if (r <= 0 || cl <= o) return false;
  return cl > c[i - 1][2] || Math.min(o, cl) - l >= 0.5 * r;
}

export function isBearConfirm(c, i) {
  const [, o, h, l, cl] = c[i]; const r = h - l; if (r <= 0 || cl >= o) return false;
  return cl < c[i - 1][3] || h - Math.max(o, cl) >= 0.5 * r;
}

export function isBearPin(k) { const [, o, h, l, cl] = k; const r = h - l, b = Math.abs(cl - o), up = h - Math.max(o, cl); return r > 0 && up >= 2 * b && up >= 0.6 * r; }
export function isBullPin(k) { const [, o, h, l, cl] = k; const r = h - l, b = Math.abs(cl - o), dn = Math.min(o, cl) - l; return r > 0 && dn >= 2 * b && dn >= 0.6 * r; }
export function pivots(H, L, C) { const P = (H + L + C) / 3; return { P, R1: 2 * P - L, S1: 2 * P - H, R2: P + (H - L), S2: P - (H - L) }; }

export function ema(v, n) {
  const k = 2 / (n + 1), o = new Array(v.length);
  let e = v[0] ?? 0;
  for (let i = 0; i < v.length; i++) { e = i ? v[i] * k + e * (1 - k) : v[i]; o[i] = e; }
  return o;
}

export function entrySignals(c, a, vw, dop, obs, opts = {}) {
  const out = [];
  const needEma = !!opts.emaAlign && c.length >= 50;
  const clsArr = needEma ? c.map(k => k[4]) : null;
  const e20 = needEma ? ema(clsArr, 20) : null, e50 = needEma ? ema(clsArr, 50) : null;
  const minStopPct = +opts.minStopPct || 0;
  for (const ob of obs) {
    const bull = ob.side === "bull", top = ob.top, bot = ob.bot, k = ob.k;
    let touch = null;
    for (let i = k + 1; i < Math.min(k + 1 + VALID, c.length); i++) {
      if ((bull && c[i][4] < bot) || (!bull && c[i][4] > top)) break;
      if ((bull && c[i][3] <= top) || (!bull && c[i][2] >= bot)) { touch = i; break; }
    }
    if (touch === null) continue;
    let found = false;
    for (let m = touch; m < Math.min(touch + 3, c.length); m++) {
      const cl = c[m][4];
      if ((bull && cl < bot) || (!bull && cl > top)) break;
      const conf = bull ? isBullConfirm(c, m) : isBearConfirm(c, m);
      const bias = bull ? (cl > vw[m] && cl > dop[m]) : (cl < vw[m] && cl < dop[m]);
      const deltaOk = !opts.deltaConfirm || (bull ? (2 * c[m][6] - c[m][5] > 0) : (2 * c[m][6] - c[m][5] < 0));
      const emaOk = !needEma || (bull ? (cl > e20[m] && e20[m] > e50[m]) : (cl < e20[m] && e20[m] < e50[m]));
      if (conf && bias && deltaOk && emaOk) {
        const stop = bull ? bot - 0.1 * a[m] : top + 0.1 * a[m]; const risk = Math.abs(cl - stop);
        if (risk > 0 && (!minStopPct || (risk / cl) * 100 >= minStopPct)) {
          out.push({ side: ob.side, m, t: c[m][0], entry: cl, stop, risk, top, bot, obT: ob.t, touch });
          found = true;
        }
        break;
      }
    }
    if (!found) ob.pendingTouch = touch;
  }
  return out.sort((x, y) => x.m - y.m);
}

export function tradeState(c, s, rr) {
  const bull = s.side === "bull", tgt = bull ? s.entry + rr * s.risk : s.entry - rr * s.risk;
  for (let n = s.m + 1; n < Math.min(s.m + 1 + VALID, c.length); n++) {
    const [, , h, l] = c[n];
    if ((bull && l <= s.stop) || (!bull && h >= s.stop)) return { open: false, why: "stop", n };
    if ((bull && h >= tgt) || (!bull && l <= tgt)) return { open: false, why: "target", n };
  }
  if (c.length - 1 - s.m >= VALID) return { open: false, why: "24h time stop", n: s.m + VALID };
  return { open: true };
}

export function evaluate(c, want, live, opts) {
  const n = c.length; if (n < 60) return null;
  const a = atr(c), vw = sessionVwap(c), dop = dayOpen(c), obs = findOrderBlocks(c, a);
  const sigs = entrySignals(c, a, vw, dop, obs);
  const i = n - 1, A = a[i], last = live || c[i], px = last[4];
  const step = n > 1 ? Math.max(60000, c[1][0] - c[0][0]) : 300000, winMs = Math.max(DAY, step * VALID);
  const tWin = c[i][0] - winMs, winLbl = winMs <= DAY ? "24 hours" : `${Math.round(winMs / DAY)} days`;
  const zones = [];
  for (const ob of obs) {
    const [st, , br] = obStatus(c, ob);
    if (ob.t < tWin) continue;
    zones.push({ side: ob.side, t: ob.t, tk: c[ob.k][0], top: ob.top, bot: ob.bot, status: st, end: br !== null ? c[br][0] : null, pendingTouch: ob.pendingTouch ?? null });
  }
  const bull = want === "bull", label = bull ? "bullish" : "bearish";
  const res = { want, atr: A, vwap: vw[i], dayOpen: dop[i], zones, signals: sigs.filter(s => s.t >= tWin), state: "Waiting", tone: "neutral", detail: "", plan: null, confirmedNow: null, pinWarn: false };
  const mine = sigs.filter(s => s.side === want && s.t >= tWin);
  const lastSig = mine[mine.length - 1];
  const feeRate = (opts && opts.feeRate) ?? (_env.feeRate ? _env.feeRate() : 0.002);
  const mkPlan = (entry, stop, src) => { const r = Math.abs(entry - stop); return { entry, stop, risk: r, riskPct: r / entry * 100, t2: bull ? entry + 2 * r : entry - 2 * r, t46: bull ? entry + 4.6 * r : entry - 4.6 * r, feeR: feeRate * entry / r, src }; };
  if (lastSig) {
    const targetR = opts?.targetR ?? 4.6;
    const ts = tradeState(c, lastSig, targetR);
    if (opts?.checkLive && live && ts.open) {
      const target = lastSig.entry + (bull ? 1 : -1) * targetR * lastSig.risk;
      if (bull ? live[3] <= lastSig.stop || live[2] >= target : live[2] >= lastSig.stop || live[3] <= target) {
        res.detail = "The current candle reached the stop or target.";
        return res;
      }
    }
    if (lastSig.m === i) {
      res.state = `Confirmed ${label} reversal`; res.tone = bull ? "bull" : "bear"; res.confirmedNow = lastSig;
      res.detail = `The last closed candle confirmed a ${bull ? "long" : "short"} off the zone ${fmt(lastSig.bot)}–${fmt(lastSig.top)}, on the right side of VWAP and the day open.`;
      res.plan = mkPlan(lastSig.entry, lastSig.stop, "signal"); return res;
    }
    if (ts.open) {
      const pin = bull ? isBearPin(c[i]) && c[i][4] > lastSig.entry : isBullPin(c[i]) && c[i][4] < lastSig.entry;
      res.plan = mkPlan(lastSig.entry, lastSig.stop, "signal");
      if (pin) { res.state = "Pin-bar exit warning"; res.tone = "warn"; res.pinWarn = true; res.detail = `A ${bull ? "bearish" : "bullish"} pin bar just closed while the ${bull ? "long" : "short"} from ${hm(lastSig.t)} is in profit: the reel's exit cue.`; return res; }
      res.state = `Active ${bull ? "long" : "short"} setup`; res.tone = bull ? "bull" : "bear";
      res.detail = `Signal from ${hm(lastSig.t)} ${tzLabel()} is still open (stop and ${targetR}R target not hit).`; return res;
    }
  }
  const live_ = zones.filter(z => z.side === want && z.status !== "broken");
  const pend = live_.filter(z => z.pendingTouch !== null && z.pendingTouch >= i - 2 && z.status === "tested");
  if (pend.length) {
    const z = pend[pend.length - 1];
    res.state = "In zone – waiting for confirmation"; res.tone = "warn";
    res.detail = `Price retested the ${label} zone ${fmt(z.bot)}–${fmt(z.top)} for the first time. Needs a ${bull ? "bullish" : "bearish"} confirming candle ${bull ? "above" : "below"} VWAP (${fmt(vw[i])}) and the day open (${fmt(dop[i])}).`;
    res.plan = mkPlan(bull ? z.top : z.bot, bull ? z.bot - 0.1 * A : z.top + 0.1 * A, "zone"); res.zone = z; return res;
  }
  const fresh = live_.filter(z => z.status === "fresh");
  const inside = fresh.filter(z => bull ? (last[3] <= z.top && px >= z.bot) : (last[2] >= z.bot && px <= z.top));
  if (inside.length) {
    const z = inside[inside.length - 1];
    res.state = "In zone"; res.tone = "warn"; res.zone = z;
    res.detail = `The live candle is inside the fresh ${label} zone ${fmt(z.bot)}–${fmt(z.top)}. A confirmation needs the candle to close as a ${bull ? "bullish" : "bearish"} reversal.`;
    res.plan = mkPlan(bull ? z.top : z.bot, bull ? z.bot - 0.1 * A : z.top + 0.1 * A, "zone"); return res;
  }
  if (fresh.length) {
    const z = fresh.reduce((b, z) => Math.abs(px - (bull ? z.top : z.bot)) < Math.abs(px - (bull ? b.top : b.bot)) ? z : b);
    const edge = bull ? z.top : z.bot, dist = (px / edge - 1) * 100, datr = Math.abs(px - edge) / A;
    res.zone = z; res.plan = mkPlan(edge, bull ? z.bot - 0.1 * A : z.top + 0.1 * A, "zone");
    if (datr <= 1.5) { res.state = "Approaching zone"; res.tone = "info"; }
    res.detail = `Nearest fresh ${label} zone ${fmt(z.bot)}–${fmt(z.top)} is ${Math.abs(dist).toFixed(2)}% ${dist > 0 ? "below" : "above"} price (${datr.toFixed(1)} ATR). Wait for price to come back to it.`;
    return res;
  }
  res.detail = `No fresh ${label} order block in the last ${winLbl}.`;
  return res;
}

const BU = { "Long build-up": 1, "Short covering": 0.5, "Long unwinding": -0.5, "Short build-up": -1, "n/a": 0 };
export function buildup(px, oi) { if (oi === null || oi === undefined) return "n/a"; if (px >= 0 && oi >= 0) return "Long build-up"; if (px < 0 && oi >= 0) return "Short build-up"; if (px >= 0 && oi < 0) return "Short covering"; return "Long unwinding"; }
export function zs(v) { const m = v.reduce((a, b) => a + b, 0) / v.length; const s = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1; return v.map(x => Math.max(-2.5, Math.min(2.5, (x - m) / s))); }
export function score(rows) {
  if (!rows.length) return;
  const a = zs(rows.map(r => r.intra)), b = zs(rows.map(r => r.vwapDist)), d = zs(rows.map(r => r.chg24));
  rows.forEach((r, i) => { const liq = Math.min(2, Math.max(0.5, r.volRatio)); r.score = (0.35 * a[i] + 0.3 * b[i] + 0.15 * d[i] + 0.2 * BU[r.buildup]) * Math.sqrt(liq); r.score100 = Math.round(100 / (1 + Math.exp(-2 * r.score))); });
}

export function fmt(v) { if (v === null || v === undefined || !isFinite(v)) return "–"; const a = Math.abs(v); return a >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : a >= 1 ? +v.toFixed(4) + "" : +v.toPrecision(4) + ""; }
export function hm(ms) { const off = _env.tzOff ? _env.tzOff(ms) : 19800000; return new Date(ms + off).toISOString().slice(11, 16); }
function tzLabel() { return _env.tzLbl ? _env.tzLbl() : "IST"; }

export const OB = { atr, sessionVwap, dayOpen, swings, findOrderBlocks, obStatus, isBullConfirm, isBearConfirm, isBullPin, isBearPin, pivots, ema, entrySignals, tradeState, evaluate, buildup, zs, score, fmt, hm, DAY, setOBEnv };
