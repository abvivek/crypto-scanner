import { LS, RK, cssv, px, pct, cls, usd, tzOff } from "./state.js";

export const CH = {
  showBroken: LS.get("chBroken", true),
  logScale: LS.get("chLog", false),
  showStruct: LS.get("chStruct", true),
};

export function toggleCH(key) {
  CH[key] = !CH[key];
  const lsKey = key === "showBroken" ? "chBroken" : key === "logScale" ? "chLog" : "chStruct";
  LS.set(lsKey, CH[key]);
  return CH[key];
}

export function barX(ts, d, t, step) {
  if (!d || !d.length) return null;
  const first = d[0][0], last = d[d.length - 1][0];
  if (t < first) return ts.logicalToCoordinate((t - first) / step);
  if (t > last) return ts.logicalToCoordinate((d.length - 1) + (t - last) / step);
  let lo = 0, hi = d.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, mt = d[mid][0];
    if (mt === t) return ts.logicalToCoordinate(mid);
    if (mt < t) lo = mid + 1; else hi = mid - 1;
  }
  return ts.logicalToCoordinate(lo);
}

export function chartOpts() {
  const compact = typeof window !== "undefined" && window.matchMedia("(max-width: 760px)").matches;
  return {
    layout: { background: { type: "solid", color: cssv("--card") }, textColor: cssv("--mut"), fontFamily: "Inter, system-ui, sans-serif" },
    grid: { vertLines: { color: cssv("--line") }, horzLines: { color: cssv("--line") } },
    rightPriceScale: { borderColor: cssv("--line"), mode: CH.logScale ? 1 : 0, minimumWidth: compact ? 56 : 68 },
    timeScale: { borderColor: cssv("--line"), timeVisible: true, secondsVisible: false, rightOffset: compact ? 4 : 8, barSpacing: compact ? 7 : 8, minBarSpacing: 2 },
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    handleScale: { axisPressedMouseMove: true, axisDoubleClickReset: true, mouseWheel: true, pinch: true },
  };
}

export function setRecentRange(chart, count, el, desktopBars = 130) {
  if (!chart || !count) return;
  const compact = typeof window !== "undefined" && window.matchMedia("(max-width: 760px)").matches;
  const target = compact ? Math.min(72, Math.max(36, Math.floor((el?.clientWidth || 360) / 5))) : desktopBars;
  chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, count - target), to: count + (compact ? 3 : 5) });
}

export function bindChartRedraw(chart, el, ac, drawFn) {
  const rafDraw = () => requestAnimationFrame(drawFn);
  chart.timeScale().subscribeVisibleLogicalRangeChange(rafDraw);
  const ro = new ResizeObserver(rafDraw);
  ro.observe(el);
  let raf = 0;
  el.addEventListener("pointermove", () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; drawFn(); }); }, { signal: ac.signal, passive: true });
  el.addEventListener("pointerup", rafDraw, { signal: ac.signal, passive: true });
  el.addEventListener("wheel", rafDraw, { signal: ac.signal, passive: true });
  el.addEventListener("dblclick", rafDraw, { signal: ac.signal, passive: true });
  return ro;
}

function findBarByTime(d, sec) {
  if (!d || !d.length) return null;
  let lo = 0, hi = d.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = (d[mid][0] + tzOff(d[mid][0])) / 1000;
    if (t === sec) return d[mid];
    if (t < sec) lo = mid + 1; else hi = mid - 1;
  }
  return null;
}

export function renderBarHUD(hudEl, bar, c) {
  if (!hudEl || !bar) return;
  const [, o, h, l, cl, qv, tbq] = bar;
  const chg = o ? (cl / o - 1) * 100 : 0, delta = 2 * tbq - qv;
  const html = `<span class="num"><span>O <b>${px(c, o)}</b></span> · <span>H <b>${px(c, h)}</b></span> · <span>L <b>${px(c, l)}</b></span> · <span>C <b class="${cl >= o ? "up" : "dn"}">${px(c, cl)}</b></span> <span class="${cls(chg)}">(${pct(chg)})</span></span><span class="num mut">Vol <b>${usd(qv)}</b> · Δ <b class="${cls(delta)}">${usd(delta)}</b></span>`;
  if (hudEl._h !== html) { hudEl._h = html; hudEl.innerHTML = html; }
}

export function bindCrosshairHUD(chart, hudEl, getData, getCoin) {
  if (!hudEl) return;
  let selectedTime = null;
  const update = () => {
    const d = getData();
    if (!d?.length) return;
    const bar = selectedTime === null ? null : findBarByTime(d, selectedTime);
    renderBarHUD(hudEl, bar || d[d.length - 1], getCoin());
  };
  update();
  chart.subscribeCrosshairMove(param => {
    selectedTime = param?.point?.x >= 0 && param.point.y >= 0 ? param.time ?? null : null;
    update();
  });
  return update;
}

export function drawOBOverlay(cv, el, chart, cs, d, step, zones, plan, c, opts = {}) {
  if (!cv || !el || !chart || !cs || !d || !d.length) return 0;
  const dpr = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
  const W = el.clientWidth, H = el.clientHeight;
  if (cv.width !== W * dpr || cv.height !== H * dpr) {
    cv.width = W * dpr; cv.height = H * dpr;
    cv.style.width = W + "px"; cv.style.height = H + "px";
  }
  const g = cv.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const ts = chart.timeScale();
  const pw = W - (chart.priceScale("right").width() || 60), ph = H - (ts.height() || 28);
  const xOf = t => barX(ts, d, t, step);
  const bullC = cssv("--bull"), bearC = cssv("--bear"), bullS = cssv("--bull-s"), bearS = cssv("--bear-s");
  const showBroken = opts.showBroken !== false;

  g.save(); g.beginPath(); g.rect(0, 0, pw, ph); g.clip();
  let drawn = 0;
  for (const z of zones || []) {
    if (!showBroken && z.status === "broken") continue;
    const x1 = xOf(z.t), x2 = z.end ? xOf(z.end) : pw, y1 = cs.priceToCoordinate(z.top), y2 = cs.priceToCoordinate(z.bot);
    if (x1 === null || y1 === null || y2 === null || x2 === null) continue;
    if (x2 < 0 || x1 > pw) continue;
    const bull = z.side === "bull", c1 = bull ? bullC : bearC, w = Math.max(3, x2 - x1), h = Math.max(2, y2 - y1);
    g.globalAlpha = z.status === "broken" ? 0.25 : 1;
    g.fillStyle = bull ? bullS : bearS; g.fillRect(x1, y1, w, h);
    g.strokeStyle = c1; g.lineWidth = 1; g.setLineDash(z.status === "fresh" ? [] : [5, 4]); g.strokeRect(x1 + .5, y1 + .5, w, h); g.setLineDash([]);
    if (!opts.compact && z.status !== "broken") {
      g.fillStyle = c1; g.font = "600 11px Inter, system-ui, sans-serif";
      const lbl = `${z.tf ? z.tf + " " : ""}${bull ? "Bull" : "Bear"} OB · ${z.status === "tested" ? "mitigated" : z.status}`;
      g.fillText(lbl, Math.max(4, x1 + 4), bull ? Math.min(ph - 4, y2 + 13) : Math.max(12, y1 - 4));
    }
    drawn++;
  }
  g.globalAlpha = 1;

  if (plan) {
    const dir = plan.side === "bear" ? -1 : 1;
    const r = Math.abs(plan.entry - plan.stop), tgtR = +RK.tgt || 2;
    const lines = [
      [`Entry ${px(c, plan.entry)}`, plan.entry, cssv("--info")],
      [`Stop ${px(c, plan.stop)}`, plan.stop, bearC],
      [`${tgtR}R ${px(c, plan.entry + dir * tgtR * r)}`, plan.entry + dir * tgtR * r, bullC],
    ];
    if (tgtR !== 4.6 && plan.t46) lines.push([`4.6R ${px(c, plan.t46)}`, plan.t46, bullC]);
    for (const [label, v, cc] of lines) {
      const y = cs.priceToCoordinate(v);
      if (y === null || y < 0 || y > ph) continue;
      const start = Math.max(0, pw - (opts.compact ? 60 : 190));
      g.strokeStyle = cc; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(start, y); g.lineTo(pw, y); g.stroke(); g.setLineDash([]);
      g.fillStyle = cc; g.font = "700 11px Inter, system-ui, sans-serif"; g.fillText(opts.compact ? label.split(" ")[0] : label, start + 4, Math.max(12, y - 3));
    }
  }
  g.restore();
  cv.dataset.zones = drawn;
  return drawn;
}

export function chartToolsHTML(prefix, { struct = false, fit = true } = {}) {
  return `<div class="chtools">
    <button class="chbtn ${CH.showBroken ? "on" : ""}" data-ch="showBroken" data-chp="${prefix}" title="Toggle faded broken order blocks">Broken OBs</button>
    ${struct ? `<button class="chbtn ${CH.showStruct ? "on" : ""}" data-ch="showStruct" data-chp="${prefix}" title="Toggle BOS / CHoCH & signal markers">Structure & signals</button>` : ""}
    <button class="chbtn ${CH.logScale ? "on" : ""}" data-ch="logScale" data-chp="${prefix}" title="Toggle logarithmic price axis">Log</button>
    ${fit ? `<button class="chbtn" data-chfit="${prefix}" title="Reset chart zoom to latest candles">Fit</button>` : ""}
  </div>`;
}
