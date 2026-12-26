// Candle fields are [time, open, high, low, close, quote volume, taker buy quote].
const sum = values => values.reduce((a, b) => a + b, 0);
const delta = k => 2 * k[6] - k[5];

// Do not bridge holes in the live stream when comparing consecutive periods.
export function closedBars(rows, step, now) {
  let end = rows.length;
  while (end && rows[end - 1][0] + step > now) end--;
  let start = end - 1;
  while (start > 0 && rows[start][0] - rows[start - 1][0] === step) start--;
  return rows.slice(Math.max(0, start), end);
}

export function candleStats(bars) {
  if (bars.length < 21) return null;
  const last = bars.at(-1), prev = bars.slice(-21, -1);
  const avg = sum(prev.map(k => k[5])) / prev.length;
  const high = Math.max(...prev.map(k => k[2])), low = Math.min(...prev.map(k => k[3]));
  const sweepHigh = last[2] > high && last[4] < high;
  const sweepLow = last[3] < low && last[4] > low;
  // Compare closes with cumulative taker delta at the same bar, not intrabar highs.
  const recent = bars.slice(-20);
  let running = 0;
  const cvd = recent.map(k => (running += delta(k)));
  const prices = recent.slice(0, -1).map(k => k[4]), prior = cvd.slice(0, -1);
  const divergence = last[4] > Math.max(...prices) && running < Math.max(...prior) ? "Bearish"
    : last[4] < Math.min(...prices) && running > Math.min(...prior) ? "Bullish" : "None";
  return { rvol: avg > 0 ? last[5] / avg : null, delta: delta(last), cvd: running,
    divergence, sweepHigh, sweepLow, high, low };
}

// Retain only the unfilled part of each three-candle gap.
export function openGaps(rows) {
  const gaps = [];
  let min = Infinity, max = -Infinity;
  for (let i = rows.length - 1; i >= 2; i--) {
    const a = rows[i - 2], c = rows[i];
    if (Math.min(c[3], min) > a[2]) gaps.push({ side: "bull", lo: a[2], hi: Math.min(c[3], min), t: c[0] });
    if (Math.max(c[2], max) < a[3]) gaps.push({ side: "bear", lo: Math.max(c[2], max), hi: a[3], t: c[0] });
    min = Math.min(min, c[3]);
    max = Math.max(max, c[2]);
  }
  return gaps;
}

export function volumeProfile(rows, count = 12) {
  if (!rows.length) return [];
  const low = Math.min(...rows.map(k => k[3])), high = Math.max(...rows.map(k => k[2]));
  const width = (high - low) / count;
  if (!width) return [];
  const bins = Array.from({ length: count }, (_, i) => ({
    lo: low + i * width, hi: low + (i + 1) * width, volume: 0
  }));
  // Uniform volume within each candle range is an estimate, not trade-by-price data.
  for (const [, , h, l, , volume] of rows) {
    if (h === l) {
      bins[Math.min(count - 1, Math.floor((l - low) / width))].volume += volume;
      continue;
    }
    for (const b of bins) b.volume += volume * Math.max(0, Math.min(b.hi, h) - Math.max(b.lo, l)) / (h - l);
  }
  return bins.reverse();
}

export function oiChange(hist, minutes, now) {
  const last = hist?.at(-1);
  if (!last || !(last.q > 0) || last.t > now || now - last.t > 600000) return null;
  const start = hist.find(x => x.t === last.t - minutes * 60000);
  return start?.q > 0 ? (last.q / start.q - 1) * 100 : null;
}

export function countdown(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "–";
  const s = Math.ceil(ms / 1000), pad = n => String(n).padStart(2, "0");
  return (s >= 3600 ? pad(Math.floor(s / 3600)) + ":" : "") + pad(Math.floor(s / 60) % 60) + ":" + pad(s % 60);
}

export function setupChecks(setup, stats, higherTrend, risk, minRR) {
  const bull = setup.side === "bull", ev = setup.ev;
  return [
    ["Higher timeframe aligned", higherTrend == null ? null : (bull ? higherTrend > 0.5 : higherTrend < -0.5)],
    ["Order block retested", !!(ev.confirmedNow || ev.plan?.src === "signal" || ev.zone?.pendingTouch != null)],
    ["20-bar sweep", stats ? (bull ? stats.sweepLow : stats.sweepHigh) : null],
    ["Volume above average", stats?.rvol == null ? null : stats.rvol > 1],
    ["Taker delta aligned", stats ? (bull ? stats.delta > 0 : stats.delta < 0) : null],
    ["Latest close confirmed", !!ev.confirmedNow],
    ["Net reward/risk meets minimum", Number.isFinite(risk.rrNet) ? risk.rrNet >= minRR : null]
  ];
}

export function levelHits(watch, price) {
  const hits = [];
  if (!watch || !(price > 0)) return hits;
  if (watch.support != null && price <= watch.support) hits.push("support");
  if (watch.resistance != null && price >= watch.resistance) hits.push("resistance");
  return hits;
}
