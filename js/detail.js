import { OB } from "./ob.js";
import {
  $, esc, S, RK, FUTM, XI, TOP, SPOT_WS,
  cssv, px, pct, cls, usd, hm, dmh, tzOff, tzLbl
} from "./state.js";
import { spot, fut, mkStream, parseK, spotWS, exInfo } from "./net.js";
import { riskCheck, riskHTML, trendTag } from "./risk.js";
import { CH, barX, chartOpts, bindChartRedraw, bindCrosshairHUD, renderBarHUD, drawOBOverlay, chartToolsHTML } from "./chart.js";

export { barX };
export let detWS = null;
export const getDetWS = () => detWS;

const buTone = b => b === "Long build-up" || b === "Short covering" ? "bull" : b === "n/a" || !b ? "" : "bear";
const stTone = ev => !ev || ev.tone === "neutral" ? "" : ev.tone;
const scoreOf = c => c.bias === "bull" ? c.score100 : 100 - c.score100;

function miniSpark(vals, w = 300, h = 26, color = "var(--acc)") {
  const v = vals.filter(x => x !== null && x !== undefined && isFinite(x));
  if (v.length < 2) return `<svg class="spark" viewBox="0 0 ${w} ${h}"></svg>`;
  let lo = Infinity, hi = -Infinity; for (const x of v) { if (x < lo) lo = x; if (x > hi) hi = x; } const r = hi - lo || 1;
  const pts = v.map((x, i) => `${(i / (v.length - 1) * w).toFixed(1)},${(h - 2 - (x - lo) / r * (h - 4)).toFixed(1)}`).join(" ");
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline fill="none" stroke="${color}" stroke-width="1.6" points="${pts}" vector-effect="non-scaling-stroke"/></svg>`;
}

export const detail = {
  chart: null, cs: null, vw: null, vol: null, data: [], zones: [], ev: null, c: null, extra: {}, gen: 0, _ac: null,
  open(sym) {
    const c = S.coins.get(sym); if (!c) return; S.sel = sym; this.c = c; this.gen++;
    $("#detail").classList.add("open"); document.body.style.overflow = "hidden";
    if (location.hash !== "#coin=" + c.base) history.replaceState(null, "", "#coin=" + c.base);
    this.extra = {}; this.renderShell(); this.load(); this.loadExtra();
  },
  close() {
    S.sel = null; this.gen++; $("#detail").classList.remove("open"); document.body.style.overflow = "";
    if (detWS) { detWS.stop(); detWS = null; }
    if (this._ro) this._ro.disconnect();
    if (this._ac) { this._ac.abort(); this._ac = null; }
    if (this.chart) { this.chart.remove(); this.chart = null; }
    clearTimeout(this._xt);
    history.replaceState(null, "", location.pathname + location.search);
  },
  renderShell() {
    const c = this.c;
    $("#dpanel").innerHTML = `<div class="dhead"><button class="iconbtn" id="dclose">← Back</button><button class="star ${S.watch.has(c.sym) ? "on" : ""}" data-star="${c.sym}" style="font-size:22px">${S.watch.has(c.sym) ? "★" : "☆"}</button>
      <div style="font-size:20px;font-weight:800">${c.base}<span class="dim" style="font-weight:500">${FUTM ? "USDT perp" : "/USDT"}</span> <span class="pill">${c.sector}</span></div>
      <div id="dprice" class="num" style="font-size:20px;font-weight:700"></div><div class="spacer"></div>
      <button class="iconbtn tmhead demob" data-demo="${c.sym}" data-side="${c.ev ? c.ev.want : c.bias || "bull"}"${c.ev && c.ev.plan ? ` data-entry="${c.ev.plan.entry}" data-stop="${c.ev.plan.stop}"` : ""} data-src="coin detail">▶ Demo</button>
      <button class="iconbtn tmhead" data-tm="${c.sym}" title="Replay this setup on past candles">⏱ Time Machine</button>
      <button class="iconbtn tmhead" data-cr="${c.sym}" title="Full live coin report">📊 Report</button>
      <div class="seg" id="tfseg">${["1m", "5m", "15m", "1h"].map(t => `<button data-tf="${t}" class="${S.tf === t ? "on" : ""}">${t}</button>`).join("")}</div>
      <a class="iconbtn" href="${FUTM ? `https://www.binance.com/en/futures/${c.sym}` : `https://www.binance.com/en/trade/${c.base}_USDT?type=spot`}" target="_blank" rel="noopener">Binance ↗</a></div>
      <div class="dbody"><div><div class="chartwrap"><div id="chart"></div><div class="chud" id="dhud"></div><canvas id="ovl"></canvas><div id="cload" class="loading" style="position:absolute;inset:0;z-index:4;background:var(--card)"><div class="spin"></div>Loading candles…</div></div>
      ${chartToolsHTML("det")}
      <div class="legend"><span><i style="background:var(--bull-s);border:1px solid var(--bull)"></i>Bullish OB</span><span><i style="background:var(--bear-s);border:1px solid var(--bear)"></i>Bearish OB</span><span>solid = fresh · dashed = mitigated · faded = broken</span><span><i style="background:var(--acc);height:3px"></i>Session VWAP</span><span><i style="background:var(--mut);height:2px"></i>Prev-day pivots</span><span>Bars: taker buy − sell</span><span>Times ${tzLbl()}</span></div>
      <div class="grid g2" style="margin-top:14px"><div class="card" id="dstats"></div><div class="card" id="dflow"></div></div>
      <div class="card" style="margin-top:14px" id="dzones"></div></div>
      <div><div id="dstate"></div><div class="card" id="dplan"></div><div class="card" style="margin-top:14px" id="drisk"><h3>Risk & budget check</h3><p class="note">Loading Binance filters…</p></div><div class="card" style="margin-top:14px" id="dfut"><h3>Futures positioning</h3><p class="note">Loading…</p></div></div></div>`;
    exInfo([c.sym]).then(() => this.refresh()).catch(() => { });
  },
  async load() {
    const c = this.c, tf = S.tf, g = this.gen; let ks;
    if (tf === "5m") ks = c.k5.slice(-400).concat(c.live ? [c.live] : []);
    else { try { ks = (await spot(`/api/v3/klines?symbol=${c.sym}&interval=${tf}&limit=500`)).map(parseK); } catch (e) { $("#cload").textContent = "Could not load candles: " + e.message; return; } }
    if (g !== this.gen || S.tf !== tf) return;
    this.data = ks; this.drawChart(); this.openWS(); this.refresh();
  },
  openWS() {
    if (detWS) detWS.stop(); const s = this.c.sym.toLowerCase(); const g = this.gen;
    const streams = [`${s}@depth20@1000ms`]; if (S.tf !== "5m") streams.push(`${s}@kline_${S.tf}`);
    const bi = spotWS.bi % SPOT_WS.length;
    const bases = SPOT_WS.slice(bi).concat(SPOT_WS.slice(0, bi));
    detWS = mkStream("detail", bases, () => "/stream?streams=" + streams.join("/"), d => {
      if (g !== this.gen) return;
      if (d.e === "kline") { const k = d.k; this.onKline([k.t, +k.o, +k.h, +k.l, +k.c, +k.q, +k.Q], k.x); }
      else if (d.bids) this.depth(d);
    });
    detWS.open();
  },
  depth(d) {
    const c = this.c, mid = c.last; let b1 = 0, a1 = 0;
    for (const [p, q] of d.bids) if (+p >= mid * 0.99) b1 += +p * +q;
    for (const [p, q] of d.asks) if (+p <= mid * 1.01) a1 += +p * +q;
    const partial = (d.bids.length && +d.bids[d.bids.length - 1][0] > mid * 0.99) || (d.asks.length && +d.asks[d.asks.length - 1][0] < mid * 1.01);
    this.extra.depth = { b1, a1, partial, bestB: d.bids.length ? +d.bids[0][0] : null, bestA: d.asks.length ? +d.asks[0][0] : null };
    const h = this.extra.imbH ||= []; h.push((b1 - a1) / ((b1 + a1) || 1) * 100); if (h.length > 120) h.shift();
    this.renderFlow();
  },
  onKline(row, closed) {
    if (!this.chart) return; const d = this.data; const last = d[d.length - 1];
    if (last && last[0] === row[0]) d[d.length - 1] = row; else if (!last || row[0] > last[0]) d.push(row); else return;
    const t = (row[0] + tzOff(row[0])) / 1000, v = 2 * row[6] - row[5];
    this.cs.update({ time: t, open: row[1], high: row[2], low: row[3], close: row[4] });
    this.vol.update({ time: t, value: Math.abs(v), color: v >= 0 ? "rgba(34,197,94,.5)" : "rgba(244,63,94,.5)" });
    if (closed || !this._lastZ || Date.now() - this._lastZ > 5000) { this.computeOverlays(); this._lastZ = Date.now(); }
    else { const vw = OB.sessionVwap(d); this.vw.update({ time: t, value: vw[vw.length - 1] }); }
    renderBarHUD($("#dhud"), row, this.c);
    this.drawOverlay();
  },
  computeOverlays() {
    const d = this.data, c = this.c; if (d.length < 30) return;
    const closed = d.slice(0, -1), live = d[d.length - 1];
    this.ev = S.tf === "5m" ? (c.ev || OB.evaluate(c.k5, c.bias || "bull", c.live)) : OB.evaluate(closed, c.bias || "bull", live);
    const vw = OB.sessionVwap(d); this.vw.setData(d.map((k, i) => ({ time: (k[0] + tzOff(k[0])) / 1000, value: vw[i] })));
    const a = OB.atr(closed), obs = OB.findOrderBlocks(closed, a); const first = d[Math.max(0, d.length - 400)][0];
    this.zones = obs.map(ob => { const [st, , br] = OB.obStatus(closed, ob); return { side: ob.side, t: ob.t, top: ob.top, bot: ob.bot, status: st, end: br !== null ? closed[br][0] : null }; })
      .filter(z => (z.end === null || z.end >= first)).slice(-16);
    if (this.cs && closed.length >= 30) {
      const sigs = OB.entrySignals(closed, a, vw.slice(0, closed.length), OB.dayOpen(closed), obs).filter(s => s.t >= first);
      this.cs.setMarkers(sigs.slice(-12).map(s => ({ time: (s.t + tzOff(s.t)) / 1000, position: s.side === "bull" ? "belowBar" : "aboveBar", color: cssv(s.side === "bull" ? "--bull" : "--bear"), shape: s.side === "bull" ? "arrowUp" : "arrowDown", text: s.side === "bull" ? "Long" : "Short" })));
    }
  },
  chartOpts,
  fitChart() {
    if (!this.chart || !this.data.length) return;
    const n = this.data.length;
    this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 150), to: n + 6 });
    this.chart.priceScale("right").applyOptions({ autoScale: true });
    requestAnimationFrame(() => this.drawOverlay());
  },
  drawChart() {
    const el = $("#chart"); if (!el) return; if (this.chart) { this.chart.remove(); this.chart = null; } $("#cload").style.display = "none";
    const c = this.c;
    this.chart = LightweightCharts.createChart(el, { autoSize: true, ...chartOpts(), crosshair: { mode: 0 } });
    const pf = { type: "price", precision: Math.min(c.dec ?? 4, 8), minMove: c.tick || 0.0001 };
    this.cs = this.chart.addCandlestickSeries({ upColor: cssv("--bull"), downColor: cssv("--bear"), borderVisible: false, wickUpColor: cssv("--bull"), wickDownColor: cssv("--bear"), priceFormat: pf });
    this.vw = this.chart.addLineSeries({ color: cssv("--acc"), lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat: pf });
    this.vol = this.chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
    this.chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
    this.cs.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.2 } });
    const d = this.data;
    this.cs.setData(d.map(k => ({ time: (k[0] + tzOff(k[0])) / 1000, open: k[1], high: k[2], low: k[3], close: k[4] })));
    this.vol.setData(d.map(k => { const v = 2 * k[6] - k[5]; return { time: (k[0] + tzOff(k[0])) / 1000, value: Math.abs(v), color: v >= 0 ? "rgba(34,197,94,.5)" : "rgba(244,63,94,.5)" }; }));
    if (c.piv) for (const k of ["R2", "R1", "P", "S1", "S2"]) this.cs.createPriceLine({ price: c.piv[k], color: k === "P" ? cssv("--mut") : k[0] === "R" ? cssv("--bear") : cssv("--bull"), lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: k });
    this.computeOverlays();
    const n = d.length; this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 150), to: n + 6 });
    if (this._ro) this._ro.disconnect();
    if (this._ac) this._ac.abort(); this._ac = new AbortController();
    this._ro = bindChartRedraw(this.chart, el, this._ac, () => this.drawOverlay());
    bindCrosshairHUD(this.chart, $("#dhud"), () => this.data, () => this.c);
    setTimeout(() => this.drawOverlay(), 80); setTimeout(() => this.drawOverlay(), 400);
  },
  drawOverlay() {
    const d = this.data; if (!d.length) return;
    const step = d.length > 1 ? d[1][0] - d[0][0] : 300000;
    const plan = this.ev && this.ev.plan ? { ...this.ev.plan, side: this.ev.want } : null;
    drawOBOverlay($("#ovl"), $("#chart"), this.chart, this.cs, d, step, this.zones, plan, this.c, { showBroken: CH.showBroken });
  },
  refresh() {
    const c = this.c; if (!c || !$("#dstats")) return; const ev = S.tf === "5m" ? (c.ev || this.ev) : this.ev;
    if (S.tf === "5m") this.ev = ev;
    $("#dprice").innerHTML = `${px(c, c.last)} <span class="${cls(c.chg24)}" style="font-size:14px">${pct(c.chg24)}</span>`;
    const sc = c.score100 !== undefined ? scoreOf(c) : "–", bull = c.bias === "bull";
    $("#dstats").innerHTML = `<h3>Scanner read</h3><div class="plan">
      <span>Bias</span><b class="${bull ? "up" : "dn"}">${bull ? "Bullish" : "Bearish"} ${sc}/100 · #${bull ? c.rank : c.rankBear} / ${S.N}</b>
      <span>In top-${TOP} list</span><b>${S.bull.slice(0, TOP).includes(c.sym) ? '<span class="up">Bullish</span>' : S.bear.slice(0, TOP).includes(c.sym) ? '<span class="dn">Bearish</span>' : "No"}</b>
      <span>Today (since 00:00 UTC)</span><b class="num ${cls(c.intra)}">${pct(c.intra)}</b>
      <span>Session VWAP</span><b class="num">${px(c, c.vwap)} <span class="${cls(c.vwapDist)}">(${pct(c.vwapDist)})</span></b>
      <span>Day open</span><b class="num">${px(c, c.dayOpen)}</b>
      <span>24h volume</span><b class="num">${usd(c.qv24)} · ${c.volRatio ? c.volRatio.toFixed(2) : "–"}× avg</b>
      <span>Build-up</span><b><span class="pill ${buTone(c.buildup)}">${c.buildup || "–"}</span></b>
      <span>Open interest 24h</span><b class="num ${cls(c.oiChg)}">${c.oiChg === null ? "no perpetual" : pct(c.oiChg, 1) + " · " + usd(c.oiUsd)}</b>
      <span>Funding (8h)</span><b class="num">${c.funding == null ? "–" : c.funding.toFixed(4) + "%"}</b>
      ${c.piv ? `<span>Pivots</span><b class="num" style="white-space:normal;text-align:right">S2 ${px(c, c.piv.S2)} · S1 ${px(c, c.piv.S1)} · P ${px(c, c.piv.P)}<br>R1 ${px(c, c.piv.R1)} · R2 ${px(c, c.piv.R2)}</b>` : ""}
      <span>${S.tf} ATR</span><b class="num">${ev ? px(c, ev.atr) : "–"}</b></div>`;
    if (ev) {
      $("#dstate").innerHTML = `<div class="state ${stTone(ev)}"><span class="lbl">Signal state · ${S.tf} · ${ev.want === "bull" ? "long side" : "short side"}</span><b>${esc(ev.state)}</b><div style="font-size:13px">${esc(ev.detail)}</div></div>`;
      const p = ev.plan;
      $("#dplan").innerHTML = `<h3>${p && p.src === "signal" ? "Trade plan from the signal" : "Plan if the zone is retested"}</h3>` + (p ? `<div class="plan">
        <span>Entry</span><b class="num">${px(c, p.entry)}</b>
        <span>Stop (zone edge ± 0.1 ATR)</span><b class="num dn">${px(c, p.stop)} <span class="mut">(${p.riskPct.toFixed(2)}%)</span></b>
        <span>Target 1:2</span><b class="num up">${px(c, p.t2)}</b>
        <span>Target 1:4.6 (reel)</span><b class="num up">${px(c, p.t46)}</b>
        <span>Fees, round trip</span><b class="num ${p.feeR > 0.4 ? "dn" : ""}">${p.feeR.toFixed(2)}R</b>
        <span>Early exit</span><b>first ${ev.want === "bull" ? "bearish" : "bullish"} pin bar in profit</b></div>
        <p class="note">${S.tf !== "5m" ? `Plan from the ${S.tf} chart; alerts and the backtest use 5m. ` : ""}${FUTM ? `${ev.want === "bull" ? "Long" : "Short"} on the USDT-M perpetual; size, leverage and liquidation are in the risk check below. ` : `Spot can't short, so a bearish plan means "don't buy". `}${p.feeR > 0.4 ? `The stop is tight here, so ${FUTM ? "fees and slippage" : "0.1% fees per side"} eat a big part of 1R.` : ""}</p>` : `<p class="mut">No zone to plan from right now.</p>`);
    }
    const drisk = $("#drisk");
    if (drisk) {
      const p = ev && ev.plan;
      if (!p) drisk.innerHTML = `<h3>Risk & budget check</h3><p class="mut">No plan to size right now.</p>`;
      else {
        const side = ev.want, tg = side === "bull" ? p.entry + RK.tgt * p.risk : p.entry - RK.tgt * p.risk, rc = riskCheck(side, p.entry, p.stop, tg, XI.get(c.sym), c.sym);
        drisk.innerHTML = `<h3>Risk & budget check <span class="r">${trendTag(side)}</span></h3>${riskHTML(c, side, p, tg, rc)}<button class="btn" style="margin-top:10px;width:100%" data-tm="${c.sym}" data-side="${side}">⏱ Replay this setup on past candles</button><button class="btn demo-btn" style="margin-top:8px;width:100%" data-demo="${c.sym}" data-side="${side}" data-entry="${p.entry}" data-stop="${p.stop}" data-src="coin detail ${S.tf}">▶ Demo entry <span class="mut">(no real money)</span></button>`;
      }
    }
    const zs = (S.tf === "5m" && ev ? ev.zones : this.zones).slice().reverse();
    $("#dzones").innerHTML = `<h3>Order blocks (${S.tf}) <span class="r mut">mitigated = price came back into the zone</span></h3><div class="tw"><table><thead><tr><th>Side</th><th>Formed (${tzLbl()})</th><th class="r">Bottom</th><th class="r">Top</th><th class="r">From price</th><th>Status</th></tr></thead><tbody>${zs.map(z => { const e = z.side === "bull" ? z.top : z.bot; return `<tr><td><span class="pill ${z.side}">${z.side === "bull" ? "Bullish" : "Bearish"}</span></td><td class="num">${dmh(z.t)}</td><td class="r num">${px(c, z.bot)}</td><td class="r num">${px(c, z.top)}</td><td class="r num">${pct((e / c.last - 1) * 100)}</td><td>${z.status === "tested" ? "mitigated" : z.status}${z.end ? " at " + hm(z.end) : ""}</td></tr>`; }).join("") || `<tr><td colspan=6 class="empty">No order blocks in range</td></tr>`}</tbody></table></div>`;
    this.renderFlow();
  },
  renderFlow() {
    const c = this.c, d = this.extra.depth; if (!$("#dflow")) return;
    const k = this.data.slice(-12); const buy = k.reduce((a, x) => a + x[6], 0), tot = k.reduce((a, x) => a + x[5], 0);
    const imb = d ? (d.b1 - d.a1) / ((d.b1 + d.a1) || 1) * 100 : null;
    $("#dflow").innerHTML = `<h3>Order flow <span class="r mut">${FUTM ? "perp" : "spot"}, live</span></h3>
      <div class="lbl">Order-book depth within ±1% (top 20 levels${d && d.partial ? ", partial" : ""})</div>
      ${d ? `<div class="gauge"><i style="width:${d.b1 / ((d.b1 + d.a1) || 1) * 100}%"></i></div><div style="display:flex;justify-content:space-between;font-size:12px"><span class="up">Bids ${usd(d.b1)}</span><b class="${cls(imb)}">${imb >= 0 ? "Bid-heavy" : "Ask-heavy"} ${Math.abs(imb).toFixed(0)}%</b><span class="dn">Asks ${usd(d.a1)}</span></div>${miniSpark(this.extra.imbH || [], 300, 26, "var(--acc)")}<div class="note">Best bid ${px(c, d.bestB)} · best ask ${px(c, d.bestA)} · line = imbalance history${d.partial ? " · top 20 levels don't reach ±1% on this book" : ""}</div>` : `<div class="note">Connecting to the depth stream…</div>`}
      <div class="lbl" style="margin-top:12px">Taker buy vs sell, last 12 × ${S.tf}</div>
      <div class="gauge"><i style="width:${tot ? buy / tot * 100 : 50}%"></i></div><div style="display:flex;justify-content:space-between;font-size:12px"><span class="up">Buy ${usd(buy)}</span><b class="${cls(2 * buy - tot)}">Δ ${usd(2 * buy - tot)}</b><span class="dn">Sell ${usd(tot - buy)}</span></div>
      <div class="plan" style="margin-top:10px"><span>Taker flow today</span><b class="num ${cls(c.deltaToday)}">${usd(c.deltaToday)}</b><span>Taker flow 1h</span><b class="num ${cls(c.delta1h)}">${usd(c.delta1h)}</b></div>`;
  },
  async loadExtra() {
    const c = this.c, g = this.gen;
    if (!S.fut.has(c.sym)) { $("#dfut").innerHTML = `<h3>Futures positioning</h3><p class="mut">${c.base} has no Binance USDT perpetual, so there is no open interest, funding or long/short data.</p>`; return; }
    const q = p => fut(p).catch(() => null);
    const [oi, fr, ls, top, tk] = await Promise.all([q(`/futures/data/openInterestHist?symbol=${c.sym}&period=5m&limit=96`), q(`/fapi/v1/fundingRate?symbol=${c.sym}&limit=30`), q(`/futures/data/globalLongShortAccountRatio?symbol=${c.sym}&period=5m&limit=96`), q(`/futures/data/topLongShortPositionRatio?symbol=${c.sym}&period=5m&limit=96`), q(`/futures/data/takerlongshortRatio?symbol=${c.sym}&period=5m&limit=96`)]);
    if (g !== this.gen || !$("#dfut")) return;
    const L = a => a && a.length ? a[a.length - 1] : null;
    const oiv = oi ? oi.map(x => +x.sumOpenInterestValue) : [], frv = fr ? fr.map(x => +x.fundingRate * 100) : [], lsv = ls ? ls.map(x => +x.longShortRatio) : [], tpv = top ? top.map(x => +x.longShortRatio) : [], tkv = tk ? tk.map(x => +x.buySellRatio) : [];
    const chg = v => v.length > 1 && v[0] ? (v[v.length - 1] / v[0] - 1) * 100 : null;
    const blk = (t, val, sub, v, color) => `<div style="margin-bottom:12px"><div style="display:flex;justify-content:space-between"><span class="lbl">${t}</span><b class="num">${val}</b></div><div class="note">${sub}</div>${miniSpark(v, 300, 34, color)}</div>`;
    const l = L(ls), tp = L(top);
    $("#dfut").innerHTML = `<h3>Futures positioning <span class="r mut">USDT-M · 5m · last 8h</span></h3>` +
      (oiv.length ? blk("Open interest", usd(oiv[oiv.length - 1]), `${pct(chg(oiv), 2)} over 8h`, oiv) : `<p class="note">Open interest unavailable.</p>`) +
      (frv.length ? blk("Funding rate", (c.funding ?? frv[frv.length - 1]).toFixed(4) + "%", `last ${frv.length} payments · positive = longs pay shorts`, frv, "var(--acc)") : "") +
      (l ? blk("Long/short ratio, all accounts", (+l.longShortRatio).toFixed(2), `${(+l.longAccount * 100).toFixed(1)}% of accounts are long`, lsv, "var(--warn)") : `<p class="note">Long/short ratio unavailable.</p>`) +
      (tp ? blk("Top traders, by position", (+tp.longShortRatio).toFixed(2), `${(+tp.longAccount * 100).toFixed(1)}% long by position size`, tpv, "var(--info)") : "") +
      (tkv.length ? blk("Futures taker buy/sell ratio", tkv[tkv.length - 1].toFixed(2), "above 1 = aggressive buyers dominate", tkv) : "");
    clearTimeout(this._xt); this._xt = setTimeout(() => { if (g === this.gen) this.loadExtra(); }, 120000);
  },
  retheme() { if (this.chart && S.sel) { this.drawChart(); this.refresh(); } },
};
