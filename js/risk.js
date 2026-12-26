import { DAY, setOBEnv } from "./ob.js";
import {
  $, esc, S, RK, FUTM, FUND, FINT, XI, TREND,
  baseOf, px, pct, hm, hms, dmh, money, tzLbl, hooks, rollRiskDay
} from "./state.js";
import { exInfo } from "./net.js";

export function execRates(mode) {
  const isMaker = (mode || RK.exec) === "maker";
  const taker = ((+RK.fee || 0) + (+RK.slip || 0)) / 100;
  const maker = (FUTM && RK.maker !== undefined ? +RK.maker : +RK.fee || 0) / 100;
  return { isMaker, inRate: isMaker ? maker : taker, stopRate: taker, tgtRate: isMaker ? maker : taker };
}

setOBEnv({ feeRate: () => { const r = execRates(); return r.inRate + r.stopRate; } });

const MMR_TIER = { BTCUSDT: 0.004, ETHUSDT: 0.005 };
const MMR_MAJOR = new Set("BNB SOL XRP DOGE ADA LINK AVAX LTC BCH TRX DOT SUI TON NEAR UNI ETC XLM AAVE".split(" "));
export const mmrOf = sym => MMR_TIER[sym] || (sym && MMR_MAJOR.has(baseOf(sym)) ? 0.01 : 0.02);
export const levOf = o => Math.max(1, Math.min((o && +o.lev) || +RK.lev || 5, +RK.maxLev || 20, 125));

export function liqPrice(side, entry, L, mmr, qty, acct) {
  if (RK.mmode === "cross" && qty > 0) {
    const v = side === "bull" ? (entry * qty - acct) / (qty * (1 - mmr)) : (entry * qty + acct) / (qty * (1 + mmr));
    return v > 0 ? v : 0;
  }
  return side === "bull" ? entry * (1 - 1 / L) / (1 - mmr) : entry * (1 + 1 / L) / (1 + mmr);
}

export const safeLevFor = (side, entry, dist, mmr, buf) => {
  const s = dist / entry;
  return Math.max(1, Math.floor(1 / (buf * s * (side === "bull" ? 1 - mmr : 1 + mmr) + mmr)));
};

export function floorStep(q, step) {
  if (!step) return q;
  const [mantissa, exponent = "0"] = String(step).toLowerCase().split("e");
  const d = Math.max(0, Math.min(15, (mantissa.split(".")[1] || "").length - Number(exponent)));
  return +(Math.floor(q / step + 1e-9) * step).toFixed(d);
}

export const trendAt = t => { const x = TREND.hist.get(Math.floor(t / DAY) * DAY); return x ? x.on : null; };
export const trendKnown = () => typeof TREND.on === "boolean" && TREND.day === Math.floor(Date.now() / DAY) * DAY - DAY;
export const againstTrend = side => !trendKnown() ? false : (side === "bull" ? !TREND.on : TREND.on);

export function trendTag(side, small) {
  if (!trendKnown() || !side) return `<span class="pill warn">BTC trend unverified</span>`;
  return againstTrend(side)
    ? `<span class="pill warn" title="BTC daily close is ${TREND.on ? "above" : "below"} its 50-day average, so this ${side === "bull" ? "long" : "short"} goes against the BTC trend filter">${small ? "⚠ vs BTC" : "⚠ Against BTC trend"}</span>`
    : (small ? "" : `<span class="pill bull" title="With the BTC trend filter">✓ With BTC trend</span>`);
}

export function renderTrend() {
  const el = $("#btctrend"); if (!el) return;
  if (!trendKnown()) { el.innerHTML = `<span class="mut">BTC trend</span> <b>–</b>`; return; }
  const gap = (TREND.close / TREND.sma - 1) * 100;
  el.className = "tick trend " + (TREND.on ? "on" : "off");
  el.title = `BTC daily close ${px(null, TREND.close)} vs 50-day SMA ${px(null, TREND.sma)} (${pct(gap)}), last daily close at ${dmh(TREND.day + DAY)} ${tzLbl()}. From the strategy research: hold BTC only while this is ON. Updates after 00:00 UTC.`;
  el.innerHTML = `<span class="mut">BTC trend</span> <b class="${TREND.on ? "up" : "dn"}">${TREND.on ? "ON" : "OFF"}</b> <span class="num dim">${pct(gap, 1)} vs 50d</span>`;
}
hooks.renderTrend = renderTrend;

function validLevels(side, entry, stop, target) {
  return ["bull", "bear"].includes(side) && [entry, stop, target].every(x => Number.isFinite(x) && x > 0)
    && (side === "bull" ? stop < entry && target > entry : stop > entry && target < entry);
}
function validRiskConfig(rt, futures) {
  const positive = ["acct", "riskPct", "maxPosPct", "dailyLossPct"];
  return positive.every(k => Number.isFinite(+RK[k]) && +RK[k] > 0)
    && ["riskPct", "maxPosPct", "dailyLossPct"].every(k => +RK[k] <= 100)
    && ["maxOpen", "openNow", "minRR", "maxFeeShare"].every(k => Number.isFinite(+RK[k]) && +RK[k] >= 0)
    && Number.isFinite(+RK.todayPnl)
    && [RK.fee, RK.slip, ...(futures ? [RK.maker] : [])].every(x => Number.isFinite(+x) && +x >= 0)
    && [rt.inRate, rt.stopRate, rt.tgtRate].every(x => Number.isFinite(x) && x >= 0 && x < 1)
    && (!futures || (Number.isFinite(+RK.liqBuf) && +RK.liqBuf > 0));
}
const verifiedFilters = info => !!info && Number.isFinite(info.step) && info.step > 0 &&
  Number.isFinite(info.minQty) && info.minQty >= 0 && Number.isFinite(info.minNotional) && info.minNotional >= 0 &&
  (info.maxQty === undefined || info.maxQty > 0) && (info.maxNotional === undefined || info.maxNotional > 0);
function invalidRisk(out, reason) {
  return Object.assign(out, { verdict: "Blocked", qty: 0, notional: 0, margin: 0,
    stopPct: NaN, feeR: NaN, rrNet: NaN, liqBuf: NaN, reasons: [reason] });
}

export function riskCheck(side, entry, stop, target, info, sym, opt) {
  return FUTM ? riskCheckF(side, entry, stop, target, info, sym || (info && info.sym), opt) : riskCheckSpot(side, entry, stop, target, info, opt);
}

export function riskCheckF(side, entry, stop, target, info, sym, opt) {
  rollRiskDay();
  const rt = execRates(opt && opt.exec), A = +RK.acct, riskUsd = A * RK.riskPct / 100, dist = Math.abs(entry - stop), L = levOf(opt), mmr = mmrOf(sym);
  const out = { fut: true, lev: L, mmr, riskUsd, dist, isMaker: rt.isMaker, reasons: [], notes: [], warns: [] };
  if (!validLevels(side, entry, stop, target)) return invalidRisk(out, "Invalid trade levels: enter positive prices with the stop and target on opposite, correct sides of entry.");
  if (!validRiskConfig(rt, true)) return invalidRisk(out, "Invalid risk settings. Check account, percentages, fees and liquidation buffer.");
  if (!verifiedFilters(info)) info = null;
  let qty = riskUsd / (dist + entry * rt.inRate + stop * rt.stopRate), capped = false; const maxMargin = A * RK.maxPosPct / 100;
  if (qty * entry / L > maxMargin) { qty = maxMargin * L / entry; capped = true; }
  let qtyR = info ? floorStep(Math.min(qty, info.maxQty ?? Infinity, (info.maxNotional ?? Infinity) / entry), info.step) : qty;
  const notional = qtyR * entry, margin = notional / L, actRisk = qtyR * dist;
  const feesStop = qtyR * (entry * rt.inRate + stop * rt.stopRate), feesTgt = qtyR * (entry * rt.inRate + target * rt.tgtRate), reward = qtyR * Math.abs(target - entry);
  const liq = liqPrice(side, entry, L, mmr, qtyR, A), liqDist = liq > 0 ? Math.abs(entry - liq) : Infinity, liqBuf = liqDist / dist;
  const beyond = liq > 0 && (side === "bull" ? stop <= liq : stop >= liq), safeLev = safeLevFor(side, entry, dist, mmr, +RK.liqBuf || 1.5);
  const F = FUND.get(sym), hrs = FINT.get(sym) || 8;
  const fund = F ? { rate: F.r, next: F.T, hrs, pay8: notional * F.r * (8 / hrs) * (side === "bull" ? 1 : -1) } : null; if (fund) fund.against = fund.pay8 > 0;
  Object.assign(out, {
    qty: qtyR, qtyRaw: qty, capped, notional, margin, marginPct: margin / A * 100, liq, liqDist,
    liqPct: liq > 0 ? liqDist / entry * 100 : Infinity, liqBuf, safeLev, fund, actRisk, feesStop, feesTgt, reward,
    lossAtStop: actRisk + feesStop, gainAtTgt: reward - feesTgt, feeR: actRisk ? feesStop / actRisk : NaN,
    rrGross: Math.abs(target - entry) / dist, rrNet: (actRisk + feesStop) ? (reward - feesTgt) / (actRisk + feesStop) : NaN,
    feeShare: reward ? feesTgt / reward * 100 : NaN, stopPct: dist / entry * 100, posPct: notional / A * 100
  });
  const dl = A * RK.dailyLossPct / 100, lossToday = Math.max(0, -RK.todayPnl);
  if (beyond) out.reasons.push(`The stop is beyond the estimated liquidation price (${px(info && S.info.get(sym), liq)}) at ${L}x, so you would be liquidated first. Use ${safeLev}x or less.`);
  else if (liqBuf < (+RK.liqBuf || 1.5)) out.reasons.push(`Estimated liquidation is only ${liqBuf.toFixed(2)}× the stop distance from entry (need ${RK.liqBuf}×). Use ${safeLev}x or less.`);
  if (+RK.openNow >= +RK.maxOpen) out.reasons.push(`You already have ${RK.openNow} open trade${RK.openNow == 1 ? "" : "s"} (max ${RK.maxOpen}).`);
  if (lossToday >= dl) out.reasons.push(`Today's loss limit is used up (${money(-lossToday)} of ${money(-dl)}).`);
  else if (lossToday + out.lossAtStop > dl) out.reasons.push(`A stop-out (${money(-out.lossAtStop)}) would break today's ${RK.dailyLossPct}% loss limit (${money(dl - lossToday)} left).`);
  if (out.feeShare > RK.maxFeeShare) out.reasons.push(`Fees and slippage eat ${out.feeShare.toFixed(0)}% of the target profit (limit ${RK.maxFeeShare}%).`);
  if (out.rrNet < RK.minRR) out.reasons.push(`Reward:risk after fees is 1:${out.rrNet.toFixed(2)}, below your minimum 1:${RK.minRR}.`);
  if (fund && fund.against && Math.abs(fund.rate) >= 0.0003) out.warns.push(`Funding is against this ${side === "bull" ? "long" : "short"}: ${(fund.rate * 100).toFixed(4)}% every ${hrs}h, about ${money(fund.pay8, 3)} per 8h at this size.`);
  else if (fund && fund.against && fund.pay8 > 0.1 * actRisk) out.warns.push(`Funding costs about ${money(fund.pay8, 3)} per 8h, more than 10% of your risk.`);
  const small = qtyR <= 0 || (info && (qtyR < info.minQty || notional < info.minNotional));
  if (capped) out.notes.push(`Margin capped at ${RK.maxPosPct}% of the account (${money(maxMargin)}) at ${L}x, so the position is ${money(notional)} and you'd risk ${money(actRisk)} instead of ${money(riskUsd)}.`);
  if (info) out.notes.push(`Binance futures filters: lot step ${info.step}, min qty ${info.minQty}, min order ${money(info.minNotional)}.`);
  else out.notes.push("Exchange filters not loaded yet; quantity is unrounded.");
  out.verdict = out.reasons.length ? "Blocked" : small ? "Too small" : !info ? "Unverified" : "OK";
  if (out.verdict === "Unverified") out.reasons.push("Exchange quantity and order filters are unavailable.");
  if (small && !out.reasons.length) out.reasons.push(`Order of ${money(notional)} is below Binance's futures minimum ${money(info?.minNotional)}; a wider stop, more leverage or a bigger risk % would be needed.`);
  return out;
}

export function riskCheckSpot(side, entry, stop, target, info, opt) {
  rollRiskDay();
  const rt = execRates(opt && opt.exec), A = +RK.acct, riskUsd = A * RK.riskPct / 100, dist = Math.abs(entry - stop);
  const out = { riskUsd, dist, isMaker: rt.isMaker, reasons: [], notes: [] };
  if (!validLevels(side, entry, stop, target)) return invalidRisk(out, "Invalid trade levels: enter positive prices with the stop and target on opposite, correct sides of entry.");
  if (!validRiskConfig(rt, false)) return invalidRisk(out, "Invalid risk settings. Check account, percentages and fees.");
  if (!verifiedFilters(info)) info = null;
  let qty = riskUsd / (dist + entry * rt.inRate + stop * rt.stopRate), capped = false; const maxNot = A * RK.maxPosPct / 100;
  if (qty * entry > maxNot) { qty = maxNot / entry; capped = true; }
  const qtyR = info ? floorStep(Math.min(qty, info.maxQty ?? Infinity, (info.maxNotional ?? Infinity) / entry), info.step) : qty;
  const notional = qtyR * entry, actRisk = qtyR * dist;
  const feesStop = qtyR * (entry * rt.inRate + stop * rt.stopRate), feesTgt = qtyR * (entry * rt.inRate + target * rt.tgtRate), reward = qtyR * Math.abs(target - entry);
  Object.assign(out, {
    qty: qtyR, qtyRaw: qty, capped, notional, actRisk, feesStop, feesTgt, reward,
    lossAtStop: actRisk + feesStop, gainAtTgt: reward - feesTgt, feeR: actRisk ? feesStop / actRisk : NaN,
    rrGross: Math.abs(target - entry) / dist, rrNet: (actRisk + feesStop) ? (reward - feesTgt) / (actRisk + feesStop) : NaN,
    feeShare: reward ? feesTgt / reward * 100 : NaN, stopPct: dist / entry * 100, posPct: notional / A * 100
  });
  const dl = A * RK.dailyLossPct / 100, lossToday = Math.max(0, -RK.todayPnl);
  if (side === "bear") out.reasons.push("Spot can't short. Read this as \"don't buy\", or switch to Futures in Risk → Market mode.");
  if (+RK.openNow >= +RK.maxOpen) out.reasons.push(`You already have ${RK.openNow} open trade${RK.openNow == 1 ? "" : "s"} (max ${RK.maxOpen}).`);
  if (lossToday >= dl) out.reasons.push(`Today's loss limit is used up (${money(-lossToday)} of ${money(-dl)}).`);
  else if (lossToday + out.lossAtStop > dl) out.reasons.push(`A stop-out (${money(-out.lossAtStop)}) would break today's ${RK.dailyLossPct}% loss limit (${money(dl - lossToday)} left).`);
  if (out.feeShare > RK.maxFeeShare) out.reasons.push(`Fees and slippage eat ${out.feeShare.toFixed(0)}% of the target profit (limit ${RK.maxFeeShare}%).`);
  if (out.rrNet < RK.minRR) out.reasons.push(`Reward:risk after fees is 1:${out.rrNet.toFixed(2)}, below your minimum 1:${RK.minRR}.`);
  const small = qtyR <= 0 || (info && (qtyR < info.minQty || notional < info.minNotional));
  if (capped) out.notes.push(`Position capped at ${RK.maxPosPct}% of the account (${money(maxNot)}), so you'd risk ${money(actRisk)} instead of ${money(riskUsd)}.`);
  if (info) out.notes.push(`Binance filters: lot step ${info.step}, min qty ${info.minQty}, min order ${money(info.minNotional)}.`);
  else out.notes.push("Exchange filters not loaded yet; quantity is unrounded.");
  out.verdict = out.reasons.length ? "Blocked" : small ? "Too small" : !info ? "Unverified" : "OK";
  if (out.verdict === "Unverified") out.reasons.push("Exchange quantity and order filters are unavailable.");
  if (small && !out.reasons.length) out.reasons.push(`Order of ${money(notional)} is below Binance's minimum ${money(info?.minNotional)}${capped ? "" : `; a wider stop or a bigger risk % would be needed`}.`);
  return out;
}

export const verdictTone = v => v === "OK" ? "bull" : v === "Too small" || v === "Unverified" ? "warn" : "bear";
export function fundTxt(f, short) {
  if (!f) return "–"; const r = `${f.rate >= 0 ? "+" : ""}${(f.rate * 100).toFixed(4)}%`;
  return `${r}/${f.hrs}h · ${f.pay8 >= 0 ? "pay" : "get"} ${money(Math.abs(f.pay8), 3)}/8h${short ? "" : ` · next ${f.next ? hm(f.next) + " " + tzLbl() : "–"}`}`;
}

export function riskHTMLF(c, side, p, target, rc, compact) {
  const q = rc.qty !== undefined ? `${+rc.qty.toPrecision(8)} ${c ? c.base : ""}` : "–", buf = +RK.liqBuf || 1.5;
  return `<div class="verdict ${verdictTone(rc.verdict)}"><b>${rc.verdict === "OK" ? "✓ OK" : rc.verdict === "Too small" ? "▽ Too small" : rc.verdict === "Unverified" ? "⚠ Unverified" : "⛔ Blocked"}</b><span>${rc.verdict === "OK" ? `Fits your rules as a ${rc.lev}x ${side === "bull" ? "long" : "short"}.` : esc(rc.reasons[0] || "")}</span></div>
  <div class="plan">
    <span>Side · leverage</span><b><span class="pill ${side}">${side === "bull" ? "Long" : "Short"}</span> ${rc.lev}x ${RK.mmode}</b>
    <span>Risk budget (${RK.riskPct}% of ${money(+RK.acct, 0)})</span><b class="num">${money(rc.riskUsd)}</b>
    <span>Entry → stop</span><b class="num">${px(c, p.entry)} → <span class="dn">${px(c, p.stop)}</span> <span class="mut">(${rc.stopPct ? rc.stopPct.toFixed(2) : "–"}%)</span></b>
    <span>Target (${(+RK.tgt).toFixed(1)}R)</span><b class="num up">${px(c, target)}</b>
    <span>Quantity</span><b class="num">${q}</b>
    <span>Position notional</span><b class="num">${money(rc.notional)}</b>
    <span>Margin required</span><b class="num">${money(rc.margin)} <span class="mut">(${isFinite(rc.marginPct) ? rc.marginPct.toFixed(0) : "–"}% of account)</span></b>
    <span>Est. liquidation <span class="mut">(MMR ~${(rc.mmr * 100).toFixed(1)}%)</span></span><b class="num ${rc.liqBuf < buf ? "dn" : ""}">${rc.liq > 0 ? px(c, rc.liq) : "none"} <span class="mut">${isFinite(rc.liqPct) ? rc.liqPct.toFixed(1) + "% away" : ""}</span></b>
    <span>Stop → liquidation buffer</span><b class="num ${rc.liqBuf < buf ? "dn" : "up"}">${isFinite(rc.liqBuf) ? rc.liqBuf.toFixed(1) + "× the stop distance" : "–"} <span class="mut">(max safe ~${rc.safeLev}x)</span></b>
    <span>Loss if stopped, incl. fees</span><b class="num dn">${money(-rc.lossAtStop)}</b>
    <span>Gain at target, after fees</span><b class="num up">${money(rc.gainAtTgt)}</b>
    <span>Fees + slippage, round trip</span><b class="num ${rc.feeR > 0.3 ? "dn" : ""}">${money(rc.feesStop, 3)} · ${isFinite(rc.feeR) ? rc.feeR.toFixed(2) : "–"}R</b>
    <span>Funding now</span><b class="num ${rc.fund && rc.fund.against ? "dn" : rc.fund ? "up" : ""}">${fundTxt(rc.fund)}</b>
    <span>Reward:risk before → after fees</span><b class="num ${rc.rrNet < RK.minRR ? "dn" : "up"}">1:${isFinite(rc.rrGross) ? rc.rrGross.toFixed(2) : "–"} → 1:${isFinite(rc.rrNet) ? rc.rrNet.toFixed(2) : "–"}</b>
  </div>
  ${rc.reasons.length > 1 || rc.warns.length ? `<ul class="reasons">${rc.reasons.slice(1).map(r => `<li>${esc(r)}</li>`).join("")}${rc.warns.map(r => `<li class="warnli">⚠ ${esc(r)}</li>`).join("")}</ul>` : ""}
  ${compact ? "" : `<p class="note">${rc.notes.map(esc).join(" ")} ${rc.isMaker ? `Limit entry & TP (${RK.maker}% maker, 0% slip); stop is market (${RK.fee}% + ${RK.slip}% slip)` : `Taker ${RK.fee}% + slippage ${RK.slip}% per side`}. Liquidation is an estimate (Binance's exact maintenance-margin tiers aren't public without an API key); keep the stop well inside it. Change leverage and rules in the Risk tab.</p>`}`;
}

export function riskHTML(c, side, p, target, rc, compact) {
  if (rc && rc.fut) return riskHTMLF(c, side, p, target, rc, compact);
  const q = rc.qty !== undefined ? `${+rc.qty.toPrecision(8)} ${c ? c.base : ""}` : "–";
  return `<div class="verdict ${verdictTone(rc.verdict)}"><b>${rc.verdict === "OK" ? "✓ OK" : rc.verdict === "Too small" ? "▽ Too small" : rc.verdict === "Unverified" ? "⚠ Unverified" : "⛔ Blocked"}</b><span>${rc.verdict === "OK" ? "Fits your rules." : esc(rc.reasons[0] || "")}</span></div>
  <div class="plan">
    <span>Risk budget (${RK.riskPct}% of ${money(+RK.acct, 0)})</span><b class="num">${money(rc.riskUsd)}</b>
    <span>Entry → stop</span><b class="num">${px(c, p.entry)} → <span class="dn">${px(c, p.stop)}</span> <span class="mut">(${rc.stopPct ? rc.stopPct.toFixed(2) : "–"}%)</span></b>
    <span>Target (${(+RK.tgt).toFixed(1)}R)</span><b class="num up">${px(c, target)}</b>
    <span>Quantity</span><b class="num">${q}</b>
    <span>Position size</span><b class="num">${money(rc.notional)} <span class="mut">(${rc.posPct ? rc.posPct.toFixed(0) : "–"}% of account)</span></b>
    <span>Loss if stopped, incl. fees</span><b class="num dn">${money(-rc.lossAtStop)}</b>
    <span>Gain at target, after fees</span><b class="num up">${money(rc.gainAtTgt)}</b>
    <span>Fees + slippage, round trip</span><b class="num ${rc.feeR > 0.3 ? "dn" : ""}">${money(rc.feesStop, 3)} · ${isFinite(rc.feeR) ? rc.feeR.toFixed(2) : "–"}R</b>
    <span>Reward:risk before → after fees</span><b class="num ${rc.rrNet < RK.minRR ? "dn" : "up"}">1:${isFinite(rc.rrGross) ? rc.rrGross.toFixed(2) : "–"} → 1:${isFinite(rc.rrNet) ? rc.rrNet.toFixed(2) : "–"}</b>
  </div>
  ${rc.reasons.length > 1 ? `<ul class="reasons">${rc.reasons.slice(1).map(r => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
  ${compact ? "" : `<p class="note">${rc.notes.map(esc).join(" ")} ${rc.isMaker ? `Limit entry & TP (${RK.fee}% maker, 0% slip); stop is market (${RK.fee}% + ${RK.slip}% slip)` : `Fee ${RK.fee}% + slippage ${RK.slip}% per side`}. Change the rules in the Risk tab.</p>`}`;
}

const modeSel = () => `<label title="Futures: USDT-M perpetuals, longs and shorts. Spot: buy only. The page reloads.">Market mode<select id="rk-mode"><option value="fut" ${FUTM ? "selected" : ""}>Futures (USDT-M perps)</option><option value="spot" ${FUTM ? "" : "selected"}>Spot</option></select></label>`;

function riskFormF() {
  const n = (id, l, v, step, hint) => `<label title="${hint || ""}">${l}<input id="rk-${id}" data-rk="${id}" type="number" step="${step}" value="${v}"></label>`, L = levOf(), mm = RK.acct * RK.maxPosPct / 100;
  return `<div class="card"><h3>Risk & budget rules · Futures <span class="r mut">saved in this browser</span></h3>
  <div class="form">${modeSel()}${n("acct", "Account size ($)", RK.acct, 1)}${n("riskPct", "Risk per trade (%)", RK.riskPct, 0.1)}
  ${n("lev", "Leverage (x)", RK.lev, 1, "Used for margin and liquidation. Capped by Max leverage")}${n("maxLev", "Max leverage cap (x)", RK.maxLev, 1, "Binance's per-coin limits need a signed API call; this cap is yours")}
  <label>Margin mode<select id="rk-mmode"><option value="isolated" ${RK.mmode !== "cross" ? "selected" : ""}>Isolated</option><option value="cross" ${RK.mmode === "cross" ? "selected" : ""}>Cross (whole account)</option></select></label>
  ${n("maxPosPct", "Max margin per trade (% of account)", RK.maxPosPct, 1)}${n("maxOpen", "Max open trades", RK.maxOpen, 1)}${n("dailyLossPct", "Daily loss limit (%)", RK.dailyLossPct, 0.5)}
  ${n("fee", "Taker fee per side (%)", RK.fee, 0.005, "Binance USDT-M regular: 0.05% taker")}${n("maker", "Maker fee per side (%)", RK.maker, 0.005, "0.02% for limit orders")}
  <label title="Taker: market entry & exit with slippage. Maker: limit entry & TP at maker fee (0% slip), market stop">Order type<select id="rk-exec"><option value="taker" ${RK.exec !== "maker" ? "selected" : ""}>Market (taker + slip)</option><option value="maker" ${RK.exec === "maker" ? "selected" : ""}>Limit entry & TP (maker)</option></select></label>
  ${n("slip", "Slippage per side (%)", RK.slip, 0.01)}${n("liqBuf", "Liquidation buffer (× stop distance)", RK.liqBuf, 0.1, "Block if liquidation is closer than this many stop distances")}${n("minRR", "Min reward:risk after fees", RK.minRR, 0.1)}${n("maxFeeShare", "Block if fees eat more than (% of target)", RK.maxFeeShare, 1)}
  <label>Target used<select id="rk-tgt" data-rk="tgt"><option value="2" ${RK.tgt == 2 ? "selected" : ""}>2R</option><option value="3" ${RK.tgt == 3 ? "selected" : ""}>3R</option><option value="4.6" ${RK.tgt == 4.6 ? "selected" : ""}>4.6R (reel)</option></select></label>
  ${n("openNow", "Trades open right now", RK.openNow, 1, "You enter this; the page can't see your account")}${n("todayPnl", "Today's realised P/L ($)", RK.todayPnl, 0.01, "Negative for a loss. Resets each day (" + tzLbl() + ")")}</div>
  <div class="kv"><div><span>Risk per trade</span><b>${money(RK.acct * RK.riskPct / 100)}</b></div><div><span>Leverage</span><b>${L}x ${RK.mmode}</b></div><div><span>Max margin</span><b>${money(mm)}</b></div><div><span>Max notional at ${L}x</span><b>${money(mm * L)}</b></div><div><span>Daily loss limit</span><b>${money(RK.acct * RK.dailyLossPct / 100)}</b></div><div><span>Left today</span><b class="${RK.acct * RK.dailyLossPct / 100 + Math.min(0, RK.todayPnl) <= 0 ? "dn" : ""}">${money(Math.max(0, RK.acct * RK.dailyLossPct / 100 + Math.min(0, RK.todayPnl)))}</b></div><div><span>BTC trend filter</span><b class="${TREND.on ? "up" : TREND.on === false ? "dn" : ""}">${TREND.on === null ? "–" : TREND.on ? "ON" : "OFF"}</b></div></div>
  <p class="note">Longs and shorts are both checked the same way. Size = risk budget ÷ (stop distance + estimated entry/exit costs per unit), so a planned stop-out including estimated fees loses up to ${money(RK.acct * RK.riskPct / 100)} whatever the leverage. Leverage only changes the margin you lock up and how close liquidation is. Size is capped so margin ≤ ${RK.maxPosPct}% of the account, rounded down to the futures lot step and checked against the minimum order. <b>Liquidation is an estimate</b> (first-tier maintenance margin: BTC 0.4%, ETH 0.5%, large caps 1%, others 2%); the real price can be closer. A trade is blocked if the stop is beyond liquidation or liquidation is less than ${RK.liqBuf}× the stop distance away. The page never sees your Binance account.</p></div>`;
}

function riskFormSpot() {
  const n = (id, l, v, step, hint) => `<label title="${hint || ""}">${l}<input id="rk-${id}" data-rk="${id}" type="number" step="${step}" value="${v}"></label>`;
  return `<div class="card"><h3>Risk & budget rules <span class="r mut">saved in this browser</span></h3>
  <div class="form">${modeSel()}${n("acct", "Account size ($)", RK.acct, 1)}${n("riskPct", "Risk per trade (%)", RK.riskPct, 0.1)}${n("maxPosPct", "Max position (% of account)", RK.maxPosPct, 1)}${n("maxOpen", "Max open trades", RK.maxOpen, 1)}${n("dailyLossPct", "Daily loss limit (%)", RK.dailyLossPct, 0.5)}
  <label>Fee per side<select id="rk-fee" data-rk="fee"><option value="0.075" ${RK.fee == 0.075 ? "selected" : ""}>0.075% (paying with BNB)</option><option value="0.1" ${RK.fee == 0.1 ? "selected" : ""}>0.1% (standard)</option></select></label>
  <label title="Taker: market entry & exit with slippage. Maker: limit entry & TP (0% slip), market stop">Order type<select id="rk-exec"><option value="taker" ${RK.exec !== "maker" ? "selected" : ""}>Market (taker + slip)</option><option value="maker" ${RK.exec === "maker" ? "selected" : ""}>Limit entry & TP (0% slip)</option></select></label>
  ${n("slip", "Slippage per side (%)", RK.slip, 0.01)}${n("minRR", "Min reward:risk after fees", RK.minRR, 0.1)}${n("maxFeeShare", "Block if fees eat more than (% of target)", RK.maxFeeShare, 1)}
  <label>Target used<select id="rk-tgt" data-rk="tgt"><option value="2" ${RK.tgt == 2 ? "selected" : ""}>2R</option><option value="3" ${RK.tgt == 3 ? "selected" : ""}>3R</option><option value="4.6" ${RK.tgt == 4.6 ? "selected" : ""}>4.6R (reel)</option></select></label>
  ${n("openNow", "Trades open right now", RK.openNow, 1, "You enter this; the page can't see your account")}${n("todayPnl", "Today's realised P/L ($)", RK.todayPnl, 0.01, "Negative for a loss. Resets each day (" + tzLbl() + ")")}</div>
  <div class="kv"><div><span>Risk per trade</span><b>${money(RK.acct * RK.riskPct / 100)}</b></div><div><span>Max position</span><b>${money(RK.acct * RK.maxPosPct / 100)}</b></div><div><span>Daily loss limit</span><b>${money(RK.acct * RK.dailyLossPct / 100)}</b></div><div><span>Left today</span><b class="${RK.acct * RK.dailyLossPct / 100 + Math.min(0, RK.todayPnl) <= 0 ? "dn" : ""}">${money(Math.max(0, RK.acct * RK.dailyLossPct / 100 + Math.min(0, RK.todayPnl)))}</b></div><div><span>BTC trend filter</span><b class="${TREND.on ? "up" : TREND.on === false ? "dn" : ""}">${TREND.on === null ? "–" : TREND.on ? "ON" : "OFF"}</b></div></div>
  <p class="note">The page never sees your Binance account, so open trades and today's P/L are what you type here. Position size = risk budget ÷ (stop distance + estimated entry/exit costs per unit), capped at the max position, rounded down to Binance's lot step, and checked against the minimum order size.</p></div>`;
}

export function renderRisk() {
  rollRiskDay(); const el = $("#v-risk"); if (!el) return;
  el.innerHTML = (FUTM ? riskFormF() : riskFormSpot()) + `<div class="card" style="margin-top:14px" id="rk-list"></div>`;
  renderRiskList();
}

let rkInfoReq = 0;
export function renderRiskList() {
  const el = $("#rk-list"); if (!el || !S.rows) return;
  const stTone = ev => !ev || ev.tone === "neutral" ? "" : ev.tone;
  const shortState = s => s.replace(" – waiting for confirmation", " · waiting");
  const list = S.rows.filter(c => c.ev && c.ev.plan && c.ev.state !== "Waiting").sort((a, b) => (b.ev.plan.src === "signal") - (a.ev.plan.src === "signal") || Math.abs(b.score) - Math.abs(a.score));
  const missing = list.map(c => c.sym).filter(s => !XI.has(s));
  if (missing.length && Date.now() - rkInfoReq > 10000) { rkInfoReq = Date.now(); exInfo(missing).then(renderRiskList).catch(() => { }); }
  const rows = list.map(c => {
    const p = c.ev.plan, side = c.ev.want, tg = side === "bull" ? p.entry + RK.tgt * p.risk : p.entry - RK.tgt * p.risk, rc = riskCheck(side, p.entry, p.stop, tg, XI.get(c.sym), c.sym);
    if (FUTM) return `<tr class="click" data-open="${c.sym}"><td><b>${c.base}</b> <span class="pill ${side}">${side === "bull" ? "Long" : "Short"}</span></td><td><span class="pill ${stTone(c.ev)}">${shortState(c.ev.state)}</span> ${trendTag(side, true)}</td><td class="r num">${px(c, p.entry)}</td><td class="r num dn">${px(c, p.stop)} <span class="mut">${rc.stopPct.toFixed(2)}%</span></td><td class="r num">${rc.qty !== undefined ? +rc.qty.toPrecision(6) : "–"}</td><td class="r num">${money(rc.notional)}</td><td class="r num">${money(rc.margin)} <span class="mut">${rc.lev}x</span></td><td class="r num ${rc.liqBuf < (+RK.liqBuf || 1.5) ? "dn" : ""}">${rc.liq > 0 ? px(c, rc.liq) : "–"} <span class="mut">${isFinite(rc.liqBuf) ? rc.liqBuf.toFixed(1) + "×" : ""}</span></td><td class="r num dn">${money(-rc.lossAtStop)}</td><td class="r num ${rc.feeR > 0.3 ? "dn" : ""}">${rc.feeR.toFixed(2)}R</td><td class="r num ${rc.fund && rc.fund.against ? "dn" : ""}">${rc.fund ? `${rc.fund.pay8 >= 0 ? "−" : "+"}${money(Math.abs(rc.fund.pay8), 3)}` : "–"}</td><td class="r num ${rc.rrNet < RK.minRR ? "dn" : "up"}">1:${rc.rrNet.toFixed(2)}</td><td><span class="pill ${verdictTone(rc.verdict)}" title="${esc(rc.reasons.concat(rc.warns).join(" "))}">${rc.verdict}</span> <span class="mut why">${esc(rc.reasons[0] || (rc.warns.length ? "⚠ funding against you" : "") || (rc.capped ? "margin cap hit" : ""))}</span></td><td><button class="tmbtn" data-tm="${c.sym}" data-side="${side}" title="Replay this setup on past candles">⏱</button></td></tr>`;
    return `<tr class="click" data-open="${c.sym}"><td><b>${c.base}</b> <span class="pill ${side}">${side === "bull" ? "Long" : "Short"}</span></td><td><span class="pill ${stTone(c.ev)}">${shortState(c.ev.state)}</span> ${trendTag(side, true)}</td><td class="r num">${px(c, p.entry)}</td><td class="r num dn">${px(c, p.stop)} <span class="mut">${rc.stopPct.toFixed(2)}%</span></td><td class="r num">${rc.qty !== undefined ? +rc.qty.toPrecision(6) : "–"}</td><td class="r num">${money(rc.notional)}</td><td class="r num dn">${money(-rc.lossAtStop)}</td><td class="r num ${rc.feeR > 0.3 ? "dn" : ""}">${rc.feeR.toFixed(2)}R</td><td class="r num ${rc.rrNet < RK.minRR ? "dn" : "up"}">1:${rc.rrNet.toFixed(2)}</td><td><span class="pill ${verdictTone(rc.verdict)}" title="${esc(rc.reasons.join(" "))}">${rc.verdict}</span> <span class="mut why">${esc(rc.reasons[0] || (rc.capped ? "capped size" : ""))}</span></td><td><button class="tmbtn" data-tm="${c.sym}" data-side="${side}" title="Replay this setup on past candles">⏱</button></td></tr>`;
  }).join("");
  el.innerHTML = `<h3>Current setups vs your rules <span class="r mut">${list.length} coins with a live plan · ${FUTM ? `${levOf()}x ${RK.mmode} · ` : ""}${RK.exec === "maker" ? "maker · " : ""}target ${RK.tgt}R · ${hms(Date.now())} ${tzLbl()}</span></h3><div class="tw"><table><thead><tr><th>Coin</th><th>State</th><th class="r">Entry</th><th class="r">Stop</th><th class="r">Qty</th><th class="r">${FUTM ? "Notional" : "Size"}</th>${FUTM ? `<th class="r">Margin</th><th class="r">Liq (est.)</th>` : ""}<th class="r">Loss at stop</th><th class="r">Fees</th>${FUTM ? `<th class="r" title="Estimated funding per 8h: − you pay, + you receive">Funding/8h</th>` : ""}<th class="r">R:R net</th><th>Verdict</th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="14" class="empty">No coin has a live setup right now.</td></tr>`}</tbody></table></div>`;
}
