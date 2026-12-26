import { CR, CR_TFS, TF_N, REPORT_MODES, RK, TREND, FINT, FUTM,
  px, pct, usd, cls, hms, tzLbl, fR } from "./state.js";
import { execRates, trendKnown } from "./risk.js";
import { runReplay, tmStats } from "./tm.js";
import { oiChange, openGaps, volumeProfile, setupChecks } from "./report-insights.js";

const metric = (label, value, tone = "") =>
  `<div><span>${label}</span><b class="num ${tone}">${value}</b></div>`;

export function reportControls() {
  return `<div class="seg full cr-modes" role="group" aria-label="Trading mode">
    ${Object.keys(REPORT_MODES).map(name => `<button data-crmode="${name}" aria-pressed="${CR.mode === name}" class="${CR.mode === name ? "on" : ""}">${name}</button>`).join("")}
  </div><div id="cr-trends" class="cr-trends" aria-label="Closed candle trends"></div>`;
}

export function trendStrip(A) {
  return REPORT_MODES[CR.mode].frames.map(tf => {
    const t = A.tr[tf], up = t?.s > 0.5, down = t?.s < -0.5;
    return `<div class="${tf === CR.tf ? "selected" : ""}"><strong>${tf}</strong> <span class="${up ? "up" : down ? "dn" : "mut"}">${!t ? "–" : up ? "↑ Bull" : down ? "↓ Bear" : "Mixed"}</span></div>`;
  }).join("");
}

export function pulseHTML(A) {
  const m = REPORT_MODES[CR.mode], stats = A.stats, t = A.tape;
  const oi = oiChange(A.fut?.hist, m.oi, Date.now());
  const share = t.buy + t.sell > 0 ? 100 * t.buy / (t.buy + t.sell) : null;
  const sweep = !stats ? "–" : stats.sweepHigh && stats.sweepLow ? "Both sides" :
    stats.sweepLow ? "Low reclaimed" : stats.sweepHigh ? "High rejected" : "None";
  const btc = !trendKnown() ? "–" : TREND.on ? "Above SMA" : "Below SMA";
  return `<div class="cr-pressure"><strong>Taker flow · 60s</strong>${share == null ? "Waiting for trades" :
    `<span class="up">Buy ${share.toFixed(1)}%</span><span class="dn">Sell ${(100-share).toFixed(1)}%</span>`}</div>
    ${share == null ? "" : `<div class="gauge sm"><i style="width:${share}%"></i></div>`}
    <div class="kv cr-metrics">
      ${metric(CR.tf + " relative volume", stats?.rvol == null ? "–" : stats.rvol.toFixed(2) + "×")}
      ${metric("OI · " + (m.oi < 60 ? m.oi + "m" : m.oi / 60 + "h"), pct(oi), cls(oi))}
      ${metric("CVD · 20 × " + CR.tf, usd(stats?.cvd), cls(stats?.cvd))}
      ${metric("CVD divergence", stats?.divergence ?? "–")}
      ${metric("Sweep · " + CR.tf, sweep)}
      ${metric("Spread", pct(A.spread?.pct, 4))}
      ${metric("BTC · 50 days", btc)}
      ${metric("Funding" + (FINT.has(CR.sym) ? " · " + FINT.get(CR.sym) + "h" : ""), pct(A.fut?.funding, 4))}
    </div>
    <p class="note">${A.fresh ? `Latest closed ${CR.tf} bar · volume and sweeps compare with the previous 20 bars.` : "Waiting for current candles. Setup checks paused."}</p>`;
}

export function activityHTML(A) {
  const bars = A.bars.slice(-100), bins = volumeProfile(bars);
  const peak = Math.max(0, ...bins.map(b => b.volume));
  const range = b => `${px(A.c, b.lo)} – ${px(A.c, b.hi)}`;
  const gaps = openGaps(bars).slice(0, 3);
  const trades = (CR.prints || []).filter(x => x.t > Date.now() - 60000).sort((a,b) => b.usd - a.usd).slice(0, 3);
  return `<h4>Largest aggregate trades · last 60s</h4>
    ${trades.map(x => `<div class="cr-line"><span>${hms(x.t)} ${tzLbl()}</span><span class="${x.sell ? "dn" : "up"}">${x.sell ? "Sell" : "Buy"} ${usd(x.usd)}</span><b>${px(A.c,x.price)}</b></div>`).join("") || "Waiting for trades"}
    <p class="note">Observed since opening this report. Trade size does not identify the trader.</p>
    <h4>Open fair value gaps · ${CR.tf}</h4>
    ${gaps.map(g => `<div class="cr-line"><span class="${g.side === "bull" ? "up" : "dn"}">${g.side === "bull" ? "Bullish" : "Bearish"}</span><b>${range(g)}</b></div>`).join("") || "No open gaps in this window"}
    <h4>Estimated volume profile · ${bars.length} closed ${CR.tf} bars</h4>
    ${peak ? bins.map(b => `<div class="cr-bin ${b.volume === peak ? "peak" : ""}"><span>${range(b)}</span><i style="--width:${100*b.volume/peak}%"></i><span>${usd(b.volume)}</span></div>`).join("") : "Insufficient volume"}
    <p class="note">Volume is spread evenly across each candle’s range. The highlight marks the busiest estimated price band. Divergence compares a new closing extreme with cumulative taker delta over 20 bars.</p>`;
}

export function checklistHTML(A, setup, risk) {
  const higher = CR_TFS[CR_TFS.indexOf(setup.tf) + 1];
  const checks = setupChecks(setup, A.stats, A.tr[higher]?.s, risk, RK.minRR);
  if (!higher) checks.shift();
  const passed = checks.filter(([,pass]) => pass).length;
  const label = risk.verdict !== "OK" ? risk.verdict : passed === checks.length ? "All checks met" : "Waiting";
  return `<div class="cr-line"><b>${label} · ${passed}/${checks.length}</b><span class="mut">${higher ? "Context · " + higher : "Daily · highest timeframe"}</span></div>
    <ul class="cr-checks">${checks.map(([name, pass]) => `<li><span class="${pass ? "up" : "mut"}">${pass == null ? "–" : pass ? "✓" : "○"}</span> ${name}</li>`).join("")}</ul>
    <p class="note">Checks describe current conditions. A dash means unavailable. Stop invalidation at ${px(A.c, setup.p.stop)}.</p>`;
}

// Replays use exactly the same signal and execution models as Time Machine.
// Avoid rerunning both sides on every two-second trade tape update.
export function historyHTML(A) {
  const bars = A.bars, rates = execRates(), tf = CR.tf;
  if (bars.length < 60) return "Waiting for at least 60 consecutive closed candles.";
  const key = JSON.stringify([CR.sym, tf, bars[0][0], bars.at(-1)[0], RK.tgt, rates]);
  if (CR.replay?.key === key) return CR.replay.html;
  const html = ["bull", "bear"].filter(side => FUTM || side === "bull").map(side => {
    const cfg = { mode: "ob", tf, rates, rr: +RK.tgt, side, N: TF_N[tf], noOverlap: true };
    const st = tmStats(runReplay(bars, cfg).trades);
    return `<h4>${side === "bull" ? "Long" : "Short"} · ${st.n} completed</h4>${st.n ?
      `<div class="kv cr-metrics">${metric("Net win rate", st.winNet.toFixed(1) + "%")}${metric("Drawdown", fR(st.dd))}
        ${metric("Mean net", fR(st.mean))}${metric("Profit factor", st.pf?.toFixed(2) ?? "–")}</div>` : "No completed trades in this sample."}`;
  }).join("") + `<p class="note">${bars.length} closed ${tf} candles · ${+RK.tgt}R target · up to ${TF_N[tf]} bars per trade. Each side simulated separately with configured execution costs, excluding funding. Order-block signals only, without the additional checklist filters. Small samples can mislead.</p>`;
  CR.replay = { key, html };
  return html;
}
