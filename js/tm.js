import { OB } from "./ob.js";
import {
  $, esc, S, LS, RK, TM, TREND, TFMS, TF_N, FUTM,
  baseOf, px, dmh, tzLbl, cls, pctl, fR, money, DEMO_TAG, hooks
} from "./state.js";
import { resolveSym, fetchHist, exInfo, loadTrend } from "./net.js";
import { execRates, trendAt, againstTrend, trendTag, riskCheck, riskHTML } from "./risk.js";
import { detail } from "./detail.js";

export function simTrade(c, i, dir, entry, stop, tgt, N, cost) {
  const risk = Math.abs(entry - stop), path = [0];
  const inR = cost.inRate ?? (cost.fee + cost.slip), stopR = cost.stopRate ?? (cost.fee + cost.slip), tgtR = cost.tgtRate ?? (cost.fee + cost.slip);
  const fin = (why, n, exitPx) => { const g = (exitPx - entry) * dir / risk, outR = why === "target" ? tgtR : stopR, fees = (entry * inR + exitPx * outR) / risk; path.push(g); return { why, hold: n - i, exitPx, grossR: g, netR: g - fees, feeR: fees, path }; };
  for (let n = i + 1; n <= Math.min(i + N, c.length - 1); n++) {
    const [, o, h, l, cl] = c[n];
    if (dir > 0 ? l <= stop : h >= stop) return fin("stop", n, dir > 0 ? Math.min(stop, o) : Math.max(stop, o));
    if (dir > 0 ? h >= tgt : l <= tgt) return fin("target", n, tgt);
    path.push((cl - entry) * dir / risk);
  }
  if (i + N > c.length - 1) return null;
  path.pop(); return fin("time", i + N, c[i + N][4]);
}

export function runReplay(c, cfg) {
  const dir = cfg.side === "bull" ? 1 : -1, cost = cfg.rates || { fee: cfg.fee / 100, slip: cfg.slip / 100 };
  const candidates = [];
  if (cfg.mode === "ob") {
    const a = OB.atr(c), vw = OB.sessionVwap(c), dop = OB.dayOpen(c), obs = OB.findOrderBlocks(c,a);
    for (const s of OB.entrySignals(c,a,vw,dop,obs,{ deltaConfirm: cfg.deltaConfirm, emaAlign: cfg.emaAlign, minStopPct: cfg.minStopPct }).filter(s=>s.side===cfg.side))
      candidates.push({ i:s.m, t:s.t, entry:s.entry, stop:s.stop, tgt:s.entry+dir*cfg.rr*s.risk });
  } else {
    for (let i=60; i<c.length; i++) {
      const e = c[i][4];
      candidates.push({i,t:c[i][0],entry:e,stop:e*(1-dir*cfg.stopPct/100),tgt:e*(1+dir*cfg.tgtPct/100)});
    }
  }
  const step = TFMS[cfg.tf] || (c.length > 1 ? c[1][0]-c[0][0] : 0);
  const simulate = filter => {
    const trades = []; let open=0, skipped=0, found=0, busy=-1;
    for (const s of candidates) {
      const trend = trendAt(s.t + step);
      if ((filter==="on" && trend!==true) || (filter==="off" && trend!==false)) continue;
      found++;
      if (cfg.noOverlap !== false && s.i<=busy) { skipped++; continue; }
      if (![s.entry,s.stop,s.tgt].every(x=>Number.isFinite(x)&&x>0) || (s.entry-s.stop)*dir<=0 || (s.tgt-s.entry)*dir<=0) continue;
      const r=simTrade(c,s.i,dir,s.entry,s.stop,s.tgt,cfg.N,cost);
      if (!r) { open++; busy=c.length-1; continue; }
      // A baseline may enter again at the exit candle's close.
      busy=s.i+r.hold-(cfg.mode==="fixed" ? 1 : 0);
      trades.push({...r, t:s.t, entry:s.entry, stop:s.stop, tgt:s.tgt, trend});
    }
    return {trades,found,open,skipped};
  };
  const selected=simulate(cfg.trendF || "all");
  return {...selected, all: cfg.trendF && cfg.trendF!=="all" ? simulate("all").trades : selected.trades};
}

export function tmStats(tr) {
  const n = tr.length, R = tr.map(x => x.netR); if (!n) return { n: 0 };
  const sum = R.reduce((a, b) => a + b, 0), mean = sum / n, sd = n > 1 ? Math.sqrt(R.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
  const pos = R.filter(x => x > 0).reduce((a, b) => a + b, 0), neg = -R.filter(x => x < 0).reduce((a, b) => a + b, 0);
  let eq = 0, pk = 0, dd = 0; for (const r of R) { eq += r; pk = Math.max(pk, eq); dd = Math.min(dd, eq - pk); }
  return {
    n, tgt: tr.filter(x => x.why === "target").length, stop: tr.filter(x => x.why === "stop").length, time: tr.filter(x => x.why === "time").length,
    winNet: R.filter(x => x > 0).length / n * 100, mean, gross: tr.reduce((a, x) => a + x.grossR, 0) / n, sd, ci: 1.96 * sd / Math.sqrt(n), pf: neg ? pos / neg : null,
    total: sum, dd, hold: tr.reduce((a, x) => a + x.hold, 0) / n, feeR: tr.reduce((a, x) => a + x.feeR, 0) / n
  };
}

export function monteCarlo(R, nT, sims, riskFrac, acct) {
  const n = R.length, block = n >= 12 ? 3 : 1, paths = [], finals = new Float64Array(sims); let dd20 = 0, loss = 0;
  for (let s = 0; s < sims; s++) {
    const p = new Float64Array(nT + 1); let eq = acct, pk = acct, hit = false; p[0] = acct; let t = 0;
    while (t < nT) { const st = Math.floor(Math.random() * n); for (let b = 0; b < block && t < nT; b++) { eq *= Math.max(0, 1 + riskFrac * R[(st + b) % n]); p[++t] = eq; if (eq > pk) pk = eq; if (eq <= pk * 0.8) hit = true; } }
    finals[s] = eq; if (hit) dd20++; if (eq < acct) loss++; if (s < 1500) paths.push(p);
  }
  const bands = []; for (let t = 0; t <= nT; t++) { const col = paths.map(p => p[t]).sort((a, b) => a - b); bands.push([0.05, 0.25, 0.5, 0.75, 0.95].map(q => pctl(col, q))); }
  const f = Array.from(finals).sort((a, b) => a - b);
  return { nT, sims, block, p5: pctl(f, 0.05), p50: pctl(f, 0.5), p95: pctl(f, 0.95), dd20: dd20 / sims * 100, loss: loss / sims * 100, bands };
}

/* ---------- SVG charts ---------- */
function fanSVG(tr, rr, N) {
  const W = 640, H = 260, L = 38, B = 22, T = 10, Rr = 10; if (!tr.length) return "";
  const maxH = Math.min(N, Math.max(...tr.map(x => x.hold)));
  let lo = -1.3, hi = rr + 0.4; for (const x of tr) for (const v of x.path) { if (v < lo) lo = Math.max(v, -3); if (v > hi) hi = Math.min(v, rr + 3); }
  const X = i => L + i / Math.max(1, maxH) * (W - L - Rr), Y = v => T + (hi - Math.max(lo, Math.min(hi, v))) / (hi - lo) * (H - T - B);
  const col = { target: "var(--bull)", stop: "var(--bear)", time: "var(--mut)" };
  const show = tr.slice(-400);
  const lines = show.map(x => `<polyline points="${x.path.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(" ")}" style="stroke:${col[x.why]};stroke-opacity:${show.length > 150 ? .18 : .35};fill:none;stroke-width:1.2"/>`).join("");
  const med = []; for (let i = 0; i <= maxH; i++) { const v = tr.map(x => x.path[Math.min(i, x.path.length - 1)]).sort((a, b) => a - b); med.push(`${X(i).toFixed(1)},${Y(pctl(v, 0.5)).toFixed(1)}`); }
  const gl = [[0, "0R"], [-1, "-1R stop"], [rr, `+${rr}R target`]].map(([v, t]) => `<line x1="${L}" x2="${W - Rr}" y1="${Y(v)}" y2="${Y(v)}" style="stroke:${v > 0 ? "var(--bull)" : v < 0 ? "var(--bear)" : "var(--dim)"};stroke-dasharray:4 4;stroke-width:1"/><text x="${L - 4}" y="${Y(v) + 4}" text-anchor="end" class="ax">${v > 0 ? "+" : ""}${v}R</text>`).join("");
  const xt = [0, 0.25, 0.5, 0.75, 1].map(f => Math.round(f * maxH)).map(i => `<text x="${X(i)}" y="${H - 6}" text-anchor="middle" class="ax">${i}</text>`).join("");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}">${gl}${lines}<polyline points="${med.join(" ")}" style="stroke:var(--acc);stroke-width:2.5;fill:none"/>${xt}</svg>`;
}

function histSVG(R) {
  const W = 640, H = 200, L = 30, B = 22, T = 8; if (!R.length) return "";
  const lo = Math.floor(Math.min(-1.5, ...R) * 4) / 4, hi = Math.ceil(Math.max(0.5, ...R) * 4) / 4, w = 0.25, nb = Math.max(1, Math.round((hi - lo) / w));
  const bins = new Array(nb).fill(0); for (const r of R) bins[Math.min(nb - 1, Math.max(0, Math.floor((r - lo) / w)))]++;
  const mx = Math.max(...bins), bw = (W - L - 10) / nb;
  const bars = bins.map((v, i) => { const x0 = lo + i * w, h = v / mx * (H - T - B); return v ? `<rect x="${(L + i * bw + 1).toFixed(1)}" y="${(H - B - h).toFixed(1)}" width="${Math.max(1, bw - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="2" style="fill:${x0 + w / 2 >= 0 ? "var(--bull)" : "var(--bear)"};opacity:.8"><title>${x0.toFixed(2)}R to ${(x0 + w).toFixed(2)}R: ${v} trades</title></rect>` : ""; }).join("");
  const ticks = []; for (let v = Math.ceil(lo); v <= hi; v++) ticks.push(`<text x="${(L + (v - lo) / w * bw).toFixed(1)}" y="${H - 6}" text-anchor="middle" class="ax">${v > 0 ? "+" : ""}${v}R</text>`);
  const zx = L + (0 - lo) / w * bw;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}">${bars}<line x1="${zx}" x2="${zx}" y1="${T}" y2="${H - B}" style="stroke:var(--dim);stroke-dasharray:3 3"/>${ticks.join("")}<text x="${L}" y="${T + 10}" class="ax">${mx} max</text></svg>`;
}

function mcSVG(mc, acct) {
  const W = 640, H = 220, L = 46, B = 22, T = 10, Rr = 10, b = mc.bands;
  let lo = Math.min(acct * 0.78, ...b.map(x => x[0])), hi = Math.max(acct * 1.05, ...b.map(x => x[4]));
  const X = i => L + i / mc.nT * (W - L - Rr), Y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  const area = (a, z) => `M${b.map((x, i) => `${X(i).toFixed(1)},${Y(x[a]).toFixed(1)}`).join("L")}L${b.map((x, i) => [i, x]).reverse().map(([i, x]) => `${X(i).toFixed(1)},${Y(x[z]).toFixed(1)}`).join("L")}Z`;
  const yt = [lo, acct, hi].map(v => `<text x="${L - 4}" y="${Y(v) + 4}" text-anchor="end" class="ax">$${v.toFixed(0)}</text>`).join("");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}"><path d="${area(0, 4)}" style="fill:var(--acc);opacity:.15"/><path d="${area(1, 3)}" style="fill:var(--acc);opacity:.28"/>
   <polyline points="${b.map((x, i) => `${X(i).toFixed(1)},${Y(x[2]).toFixed(1)}`).join(" ")}" style="stroke:var(--acc);stroke-width:2.5;fill:none"/>
   <line x1="${L}" x2="${W - Rr}" y1="${Y(acct)}" y2="${Y(acct)}" style="stroke:var(--dim);stroke-dasharray:4 4"/><line x1="${L}" x2="${W - Rr}" y1="${Y(acct * 0.8)}" y2="${Y(acct * 0.8)}" style="stroke:var(--bear);stroke-dasharray:4 4"/><text x="${W - Rr}" y="${Y(acct * 0.8) - 4}" text-anchor="end" class="ax" style="fill:var(--bear)">-20%</text>
   ${yt}<text x="${L}" y="${H - 6}" class="ax">trade 0</text><text x="${W - Rr}" y="${H - 6}" text-anchor="end" class="ax">trade ${mc.nT}</text></svg>`;
}

function tmForm() {
  const f = TM.f, opts = S.info.size ? [...S.info.keys()].sort() : [...new Set([...S.uni, f.sym])];
  return `<div class="card"><h3>⏱ Time Machine <span class="r mut">replays this setup on the coin's own past candles</span></h3>
  <div class="form">
    <label>Coin<input id="tm-sym" list="tm-list" value="${esc(baseOf(f.sym))}" autocomplete="off"><datalist id="tm-list">${opts.map(s => `<option value="${esc(baseOf(s))}">`).join("")}</datalist></label>
    <label>Timeframe<select id="tm-tf">${Object.keys(TFMS).map(t => `<option ${t === f.tf ? "selected" : ""}>${t}</option>`).join("")}</select></label>
    <label>Side<select id="tm-side"><option value="bull" ${f.side === "bull" ? "selected" : ""}>Long (bullish)</option><option value="bear" ${f.side === "bear" ? "selected" : ""}>Short (bearish)</option></select></label>
    <label>Setup<select id="tm-mode"><option value="ob" ${f.mode === "ob" ? "selected" : ""}>Order-block signal (dashboard rules)</option><option value="fixed" ${f.mode === "fixed" ? "selected" : ""}>Same % stop/target, any candle (baseline)</option></select></label>
    <label>History<select id="tm-n">${[1000, 1500, 3000, 5000, 10000].map(n => `<option ${n == f.n ? "selected" : ""}>${n}</option>`).join("")}</select></label>
    <label title="Close the trade at market if neither stop nor target is hit within N candles">Max candles (N)<input id="tm-N" type="number" min="5" max="2000" value="${f.N}"></label>
    <label class="ob-only">Target (R)<input id="tm-rr" type="number" step="0.1" min="0.5" value="${f.rr}"></label>
    <label class="fx-only">Stop %<input id="tm-sp" type="number" step="0.05" min="0.05" value="${f.stopPct}"></label>
    <label class="fx-only">Target %<input id="tm-tp" type="number" step="0.05" min="0.05" value="${f.tgtPct}"></label>
    <label>BTC trend filter<select id="tm-tr"><option value="all" ${f.trendF === "all" ? "selected" : ""}>All trades</option><option value="on" ${f.trendF === "on" ? "selected" : ""}>Only when BTC trend ON</option><option value="off" ${f.trendF === "off" ? "selected" : ""}>Only when OFF</option></select></label>
    <label class="ob-only">Min stop %<input id="tm-minstop" type="number" step="0.1" min="0" value="${f.minStopPct || 0}" title="Skip signals whose stop distance is tighter than this % (0 = off)"></label>
    <label class="chk"><input type="checkbox" id="tm-ov" ${f.noOverlap ? "checked" : ""}> One trade at a time</label>
    <label class="chk ob-only" title="Require taker buy volume > 55% (bull) or < 45% (bear) on signal candle"><input type="checkbox" id="tm-delta" ${f.deltaConfirm ? "checked" : ""}> Delta confirm</label>
    <label class="chk ob-only" title="Require close aligned with EMA20/EMA50 trend"><input type="checkbox" id="tm-ema" ${f.emaAlign ? "checked" : ""}> EMA 20/50 align</label>
  </div>
  <details class="manual" ${f.entry ? "open" : ""}><summary>Manual levels (optional): entry, stop, target</summary>
    <div class="form"><label>Entry<input id="tm-e" type="number" step="any" value="${f.entry}"></label><label>Stop<input id="tm-s" type="number" step="any" value="${f.stop}"></label><label>Target<input id="tm-t" type="number" step="any" value="${f.target}"></label>
    <div class="note" style="align-self:end">Sets the side, target R (order-block mode) and stop/target % (baseline mode) from your prices, and adds a risk check.</div></div></details>
  <div style="display:flex;gap:8px;align-items:center;margin-top:12px;flex-wrap:wrap"><button class="btn" id="tm-run">${TM.busy ? "Running…" : "▶ Run replay"}</button><span class="note">Costs: ${RK.exec === "maker" ? `limit entry/TP (${FUTM ? RK.maker : RK.fee}% maker, 0% slip), market stop (${RK.fee}% + ${RK.slip}% slip)` : `fee ${RK.fee}% + slippage ${RK.slip}% per side`} (from the Risk tab). Monte Carlo risks ${RK.riskPct}% of ${money(+RK.acct, 0)} per trade.</span></div></div>`;
}

export function readTM() {
  const v = id => $("#" + id) ? $("#" + id).value : null, f = TM.f;
  const raw = (v("tm-sym") || "BTC").trim().toUpperCase().replace(/[\/ ]/g, "").replace(/USDT$/, "");
  const sym = resolveSym(raw); if (!sym) throw new Error("Enter a valid Binance symbol."); f.sym = sym;
  f.tf = v("tm-tf"); f.side = v("tm-side"); f.mode = v("tm-mode"); f.n = +v("tm-n"); f.N = Math.max(5, Math.min(2000, Math.floor(+v("tm-N") || TF_N[f.tf]))); f.rr = Math.max(0.3, +v("tm-rr") || 2);
  f.stopPct = Math.max(0.02, +v("tm-sp") || 0.5); f.tgtPct = Math.max(0.02, +v("tm-tp") || 1); f.trendF = v("tm-tr"); f.noOverlap = $("#tm-ov").checked;
  f.deltaConfirm = !!$("#tm-delta")?.checked; f.emaAlign = !!$("#tm-ema")?.checked; f.minStopPct = Math.max(0, +v("tm-minstop") || 0);
  f.entry = v("tm-e"); f.stop = v("tm-s"); f.target = v("tm-t");
  const e = +f.entry, s = +f.stop, t = +f.target;
  if ([f.entry,f.stop,f.target].some(x=>x!=="") && !([e,s,t].every(x=>Number.isFinite(x)&&x>0) && (t-e)*(e-s)>0)) throw new Error("Manual levels must include positive entry, stop and target on the correct sides.");
  if (e > 0 && s > 0 && t > 0 && (t - e) * (e - s) > 0) { f.side = t > e ? "bull" : "bear"; f.rr = +(Math.abs(t - e) / Math.abs(e - s)).toFixed(2); f.stopPct = +(Math.abs(e - s) / e * 100).toFixed(3); f.tgtPct = +(Math.abs(t - e) / e * 100).toFixed(3); }
  LS.set("tm", f);
}

export function renderTM() {
  const el = $("#v-tm"); if (!el) return;
  el.innerHTML = tmForm() + `<div id="tm-out">${TM.res ? tmResultHTML() : `<div class="card" style="margin-top:14px"><div class="empty">Pick a coin and press Run, or press <b>⏱</b> on any signal in the Scanner or Signals tabs.</div></div>`}</div>`;
  syncTMMode();
}

export function syncTMMode() {
  const m = $("#tm-mode") && $("#tm-mode").value;
  for (const x of document.querySelectorAll("#v-tm .ob-only")) x.style.display = m === "ob" ? "" : "none";
  for (const x of document.querySelectorAll("#v-tm .fx-only")) x.style.display = m === "fixed" ? "" : "none";
}

export async function runTM() {
  if (TM.busy) return; try { readTM(); } catch (e) { $("#tm-out").textContent = e.message; return; } const f = { ...TM.f }; TM.busy = true; renderTM();
  $("#tm-out").innerHTML = `<div class="card" style="margin-top:14px"><div class="loading"><div class="spin"></div>Downloading ${f.n} ${f.tf} candles for ${esc(baseOf(f.sym))} from Binance…</div></div>`;
  try {
    if (!TREND.hist.size) await loadTrend();
    const [k, [info]] = await Promise.all([fetchHist(f.sym, f.tf, f.n), exInfo([f.sym]).catch(() => [null])]);
    if (k.length < 120) throw new Error(`only ${k.length} candles available`);
    const rp = runReplay(k, { ...f, fee: RK.fee, slip: RK.slip, rates: execRates() }), st = tmStats(rp.trades);
    const R = rp.trades.map(x => x.netR), rf = RK.riskPct / 100;
    const mc = st.n >= 5 ? [monteCarlo(R, 20, 3000, rf, +RK.acct), monteCarlo(R, 50, 3000, rf, +RK.acct)] : null;
    const byT = { on: tmStats(rp.all.filter(x => x.trend === true)), off: tmStats(rp.all.filter(x => x.trend === false)) };
    let plan = null; const e = +f.entry, s = +f.stop, t = +f.target;
    if (e > 0 && s > 0 && t > 0) plan = { entry: e, stop: s, target: t, src: TM.from || "manual" };
    TM.res = { f, k: { n: k.length, from: k[0][0], to: k[k.length - 1][0] }, rp, st, mc, byT, plan, info, at: Date.now(), coin: S.coins.get(f.sym) || { base: baseOf(f.sym), sym: f.sym, dec: undefined } };
    window.TM_LAST = { sym: f.sym, tf: f.tf, side: f.side, mode: f.mode, rr: f.rr, candles: k.length, stats: st, mc20: mc && { p5: mc[0].p5, p50: mc[0].p50, p95: mc[0].p95, dd20: mc[0].dd20 }, mc50: mc && { p5: mc[1].p5, p50: mc[1].p50, p95: mc[1].p95, dd20: mc[1].dd20 } };
  } catch (err) {
    TM.res = null; TM.busy = false; renderTM();
    $("#tm-out").innerHTML = `<div class="card" style="margin-top:14px"><div class="empty">Replay failed: ${esc(err.message || err)}. Check the coin name (it must be a Binance ${FUTM ? "USDT-M perpetual" : "USDT spot pair"}).</div></div>`;
    return;
  }
  TM.busy = false; renderTM();
  const o = $("#tm-out"); if (o) o.scrollIntoView({ behavior: "smooth", block: "start" });
}

function tmResultHTML() {
  const r = TM.res, f = r.f, st = r.st, c = r.coin, rr = f.mode === "ob" ? f.rr : +(f.tgtPct / f.stopPct).toFixed(2);
  const setup = f.mode === "ob" ? `${f.side === "bull" ? "long" : "short"} order-block signal, target ${f.rr}R` : `${f.side === "bull" ? "long" : "short"} from any candle, stop ${f.stopPct}% / target ${f.tgtPct}%`;
  const span = `${dmh(r.k.from)} → ${dmh(r.k.to)} ${tzLbl()}`;
  const banner = `<div class="card dmtm" style="margin-top:14px"><div><b>Want to watch it live?</b> <span class="mut">Start a paper trade of this ${f.side === "bull" ? "long" : "short"} on ${esc(baseOf(f.sym))} now.</span> ${DEMO_TAG}</div><button class="btn demo-btn" data-tmdemo="1">▶ Demo entry</button></div>`;
  if (!st.n) return banner + `<div class="card" style="margin-top:14px"><h3>${esc(baseOf(f.sym))} · ${f.tf} · ${setup}</h3><div class="callout w"><b>No past occurrences.</b> The ${r.k.n} candles (${span}) had ${r.rp.found} matching setups${r.rp.open ? `, ${r.rp.open} still open` : ""}${f.trendF !== "all" ? " after the BTC trend filter" : ""}. Try a longer history or a higher timeframe.</div></div>`;
  const small = st.n < 30, neg = st.mean < 0;
  const head = small ? `<div class="callout w"><b>Small sample: ${st.n} trades.</b> Fewer than 30 past cases, so these numbers are unreliable and can change a lot with a few more trades. Treat them as a rough hint only.</div>` : "";
  const verdict = `<div class="callout ${neg ? "" : "g"}"><b>${neg ? `Negative expectancy: ${fR(st.mean)} per trade after costs.` : `Positive after costs: ${fR(st.mean)} per trade.`}</b> Over ${span}, this setup came up ${st.n} times on ${esc(baseOf(f.sym))}. It hit the target first ${st.tgt}× and the stop first ${st.stop}×, and ${st.time}× it hit neither within ${f.N} candles. 95% range of the average: ${fR(st.mean - st.ci)} to ${fR(st.mean + st.ci)}${st.mean - st.ci < 0 && st.mean + st.ci > 0 ? ", which includes zero, so there is no proven edge" : ""}. Past results don't guarantee future ones.</div>`;
  const kv = `<div class="kv">
    <div><span>Sample size</span><b class="${small ? "warn-t" : ""}">${st.n}${small ? " ⚠" : ""}</b></div>
    <div><span>Target first / stop first / neither</span><b>${st.tgt} / ${st.stop} / ${st.time}</b></div>
    <div><span>Hit target first</span><b>${(st.tgt / st.n * 100).toFixed(1)}%</b></div>
    <div><span>Win rate (net R > 0)</span><b>${st.winNet.toFixed(1)}%</b></div>
    <div><span>Expectancy after costs</span><b class="${cls(st.mean)}">${fR(st.mean)}</b></div>
    <div><span>Before costs</span><b class="${cls(st.gross)}">${fR(st.gross)}</b></div>
    <div><span>Avg cost per trade</span><b class="dn">${fR(-st.feeR)}</b></div>
    <div><span>Total</span><b class="${cls(st.total)}">${fR(st.total, 1)}</b></div>
    <div><span>Profit factor</span><b>${st.pf === null ? "–" : st.pf.toFixed(2)}</b></div>
    <div><span>Worst run (drawdown)</span><b class="dn">${fR(st.dd, 1)}</b></div>
    <div><span>Avg hold</span><b>${st.hold.toFixed(0)} × ${f.tf}</b></div>
    <div><span>Same setup at ${RK.riskPct}% risk</span><b class="${cls(st.mean)}">${money(st.mean * RK.acct * RK.riskPct / 100)} / trade</b></div></div>`;
  const tsplit = (r.byT.on.n || r.byT.off.n) ? `<div class="note" style="margin-top:8px">BTC trend split (all trades): ON ${r.byT.on.n} trades, ${r.byT.on.n ? fR(r.byT.on.mean) : "–"} avg · OFF ${r.byT.off.n} trades, ${r.byT.off.n ? fR(r.byT.off.mean) : "–"} avg.${TREND.on !== null ? ` BTC trend now: <b class="${TREND.on ? "up" : "dn"}">${TREND.on ? "ON" : "OFF"}</b>${againstTrend(f.side) ? " (this side is against it)" : ""}.` : ""}</div>` : "";
  let riskBox = "";
  if (r.plan) { const tgt = r.plan.target, rc = riskCheck(f.side, r.plan.entry, r.plan.stop, tgt, r.info, f.sym); riskBox = `<div class="card"><h3>This trade · risk check <span class="r mut">${r.plan.src === "signal" ? "levels from the live signal" : r.plan.src === "zone" ? "levels if the zone is retested" : "your levels"}</span></h3>${riskHTML(c, f.side, r.plan, tgt, rc)}</div>`; }
  const mcCard = m => `<div class="card"><h3>Next ${m.nT} trades · Monte Carlo <span class="r mut">${m.sims} block-bootstrap runs</span></h3>
    <div class="kv"><div><span>Bad case (5th pct)</span><b class="${m.p5 < RK.acct ? "dn" : "up"}">${money(m.p5)}</b></div><div><span>Median</span><b class="${m.p50 < RK.acct ? "dn" : "up"}">${money(m.p50)}</b></div><div><span>Good case (95th pct)</span><b class="${m.p95 < RK.acct ? "dn" : "up"}">${money(m.p95)}</b></div><div><span>Chance of a −20% drawdown</span><b class="${m.dd20 > 10 ? "dn" : ""}">${m.dd20.toFixed(1)}%</b></div><div><span>Chance of ending down</span><b class="${m.loss > 50 ? "dn" : ""}">${m.loss.toFixed(0)}%</b></div></div>
    ${mcSVG(m, +RK.acct)}<div class="legend"><span><i style="background:var(--acc);opacity:.3"></i>5–95% range</span><span><i style="background:var(--acc);opacity:.55"></i>25–75%</span><span><i style="background:var(--acc);height:3px"></i>median</span><span>Start ${money(+RK.acct, 0)}, risking ${RK.riskPct}% of equity per trade</span></div></div>`;
  const rows = r.rp.trades.slice(-40).reverse().map(x => `<tr><td class="num">${dmh(x.t)}</td><td class="r num">${px(c, x.entry)}</td><td class="r num dn">${px(c, x.stop)}</td><td class="r num up">${px(c, x.tgt)}</td><td><span class="pill ${x.why === "target" ? "bull" : x.why === "stop" ? "bear" : ""}">${x.why === "time" ? "neither" : x.why}</span></td><td class="r num">${x.hold}</td><td class="r num ${cls(x.netR)}">${fR(x.netR)}</td><td>${x.trend === null ? "–" : x.trend ? '<span class="up">ON</span>' : '<span class="dn">OFF</span>'}</td></tr>`).join("");
  return banner + `<div class="card" style="margin-top:14px" id="tm-res"><h3>${esc(baseOf(f.sym))} · ${f.tf} · ${setup} <span class="r mut">${r.k.n} candles · ${span}</span></h3>${head}${verdict}${kv}${tsplit}</div>
  ${riskBox ? `<div class="grid g2" style="margin-top:14px">${riskBox}<div class="card"><h3>How to read this</h3><p class="note" style="font-size:13px">Each past case uses the same detection code as the live dashboard, entered at the confirming candle's close, then walked forward candle by candle. If one candle touches both stop and target, the stop counts. Costs: ${RK.exec === "maker" ? `limit entry/TP (${FUTM ? RK.maker : RK.fee}% maker, 0% slip), market stop (${RK.fee}% + ${RK.slip}% slip)` : `${RK.fee}% fee + ${RK.slip}% slippage per side`}, converted to R. "Neither" trades exit at the close of candle ${f.N}. ${r.rp.open ? `${r.rp.open} recent case(s) are still open and left out. ` : ""}${r.rp.skipped ? `${r.rp.skipped} overlapping case(s) skipped (one trade at a time). ` : ""}</p></div></div>` : ""}
  <div class="grid g2" style="margin-top:14px"><div class="card"><h3>Every past path <span class="r mut">R vs candles after entry</span></h3>${fanSVG(r.rp.trades, rr, f.N)}<div class="legend"><span><i style="background:var(--bull)"></i>hit target</span><span><i style="background:var(--bear)"></i>hit stop</span><span><i style="background:var(--mut)"></i>neither</span><span><i style="background:var(--acc);height:3px"></i>median path</span><span>x: candles (${f.tf})</span></div></div>
  <div class="card"><h3>Final R after costs <span class="r mut">distribution</span></h3>${histSVG(r.rp.trades.map(x => x.netR))}<div class="note">Each bar is a 0.25R bucket. The fee drag moves wins below their target and losses beyond −1R.</div></div></div>
  ${r.mc ? `<div class="grid g2" style="margin-top:14px">${mcCard(r.mc[0])}${mcCard(r.mc[1])}</div><p class="note">Monte Carlo resamples the ${st.n} past results in blocks of ${r.mc[0].block} (to keep losing streaks together), ${r.mc[0].sims} times, and compounds them at ${RK.riskPct}% risk per trade. It assumes the future looks like this sample, which is a big assumption${small ? ", especially with so few trades" : ""}.</p>` : `<p class="note">Monte Carlo needs at least 5 past trades.</p>`}
  <div class="card" style="margin-top:14px"><h3>Past cases <span class="r mut">latest ${Math.min(40, st.n)} of ${st.n}</span></h3><div class="tw"><table><thead><tr><th>Time (${tzLbl()})</th><th class="r">Entry</th><th class="r">Stop</th><th class="r">Target</th><th>Outcome</th><th class="r">Candles</th><th class="r">Net R</th><th>BTC trend</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}

export function openTM(sym, side, tf) {
  const c = S.coins.get(sym), f = TM.f, useTf = TFMS[tf] ? tf : (TFMS[S.scanTf] ? S.scanTf : "5m");
  f.sym = sym; f.mode = "ob"; f.tf = useTf; f.N = TF_N[useTf]; f.trendF = "all"; f.rr = +RK.tgt || 2; f.n = 5000;
  const ev = c && c.ev; f.side = side || (ev ? ev.want : (c && c.bias) || "bull");
  const p = ev && ev.want === f.side ? ev.plan : null;
  if (p) { f.entry = +p.entry.toPrecision(8); f.stop = +p.stop.toPrecision(8); f.target = +(f.side === "bull" ? p.entry + f.rr * p.risk : p.entry - f.rr * p.risk).toPrecision(8); TM.from = p.src; } else { f.entry = f.stop = f.target = ""; TM.from = null; }
  if (S.sel) detail.close();
  hooks.setTab("tm"); window.scrollTo(0, 0); runTM();
}
