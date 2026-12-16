import test from "node:test";
import assert from "node:assert/strict";
import { simTrade, runReplay, tmStats, monteCarlo } from "../js/tm.js";
import { execRates } from "../js/risk.js";
import { RK } from "../js/state.js";

test("simTrade stops out if same candle hits both stop and target", () => {
  const c = [
    [0, 100, 100, 100, 100],
    [60000, 100, 105, 98, 101] // hits both stop (99) and target (102)
  ];
  const r = simTrade(c, 0, 1, 100, 99, 102, 10, { fee: 0, slip: 0 });
  assert.equal(r.why, "stop");
  assert.equal(r.grossR, -1);
});

test("simTrade applies maker rates on target hit and taker rates on stop", () => {
  Object.assign(RK, { fee: 0.05, maker: 0.02, slip: 0.02, exec: "maker" });
  const c = [
    [0, 100, 100, 100, 100],
    [60000, 100, 102.5, 99.5, 102]
  ];
  const taker = simTrade(c, 0, 1, 100, 99, 102, 10, execRates("taker"));
  const maker = simTrade(c, 0, 1, 100, 99, 102, 10, execRates("maker"));
  assert.equal(maker.why, "target");
  assert.ok(maker.netR > taker.netR);
  assert.ok(Math.abs(maker.feeR - (100 * 0.0002 + 102 * 0.0002)) < 1e-9);
});

test("runReplay, tmStats, and monteCarlo produce consistent statistics", () => {
  const c = [];
  for (let i = 0; i < 120; i++) {
    const px = 100 + Math.sin(i / 5) * 2;
    c.push([i * 300000, px, px + 0.8, px - 0.8, px + 0.2, 10000, 5000]);
  }
  const rp = runReplay(c, { side: "bull", mode: "fixed", stopPct: 0.5, tgtPct: 1.0, N: 10, trendF: "all", fee: 0.05, slip: 0.02 });
  assert.ok(rp.trades.length > 0);
  const st = tmStats(rp.trades);
  assert.equal(st.n, rp.trades.length);
  const mc = monteCarlo(rp.trades.map(x => x.netR), 10, 200, 0.01, 200);
  assert.equal(mc.bands.length, 11);
  assert.ok(mc.p5 <= mc.p50 && mc.p50 <= mc.p95);
});

test("runReplay ob mode passes minStopPct filter through to entrySignals", () => {
  const t0 = Date.UTC(2026, 11, 15, 0, 0, 0);
  const c = [];
  for (let i = 0; i < 80; i++) {
    const t = t0 + i * 300000;
    let o = 100, h = 100.5, l = 99.5, cl = 100.1;
    if (i === 10) h = 102;
    if (i === 25) { o = 100.5; h = 100.8; l = 99; cl = 99.2; }
    else if (i === 26) { o = 99.2; h = 104; l = 99.1; cl = 103.5; }
    else if (i > 26 && i < 40) { o = 103; h = 103.5; l = 102.5; cl = 103.2; }
    else if (i === 40) { o = 103; h = 103; l = 100.4; cl = 101; }
    else if (i === 41) { o = 101; h = 103.8; l = 100.9; cl = 103.5; }
    else if (i > 41) { o = 103.5; h = 112; l = 103; cl = 111; }
    c.push([t, o, h, l, cl, 100000, 65000]);
  }
  const normal = runReplay(c, { side: "bull", mode: "ob", rr: 2, N: 20, trendF: "all", fee: 0.05, slip: 0.02 });
  const strict = runReplay(c, { side: "bull", mode: "ob", rr: 2, N: 20, trendF: "all", minStopPct: 10, fee: 0.05, slip: 0.02 });
  assert.ok(normal.found >= 1);
  assert.equal(strict.found, 0);
});
