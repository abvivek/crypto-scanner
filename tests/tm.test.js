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
