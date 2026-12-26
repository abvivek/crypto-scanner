import test from "node:test";
import assert from "node:assert/strict";
import { RK, XI } from "../js/state.js";
import { execRates, liqPrice, floorStep, riskCheckF, riskCheckSpot } from "../js/risk.js";
import { barX } from "../js/detail.js";

test("floorStep rounds quantities down without floating-point drift", () => {
  assert.equal(floorStep(1.239, 0.01), 1.23);
  assert.equal(floorStep(0.3, 0.1), 0.3);
  assert.equal(floorStep(5.999, 1), 5);
  assert.equal(floorStep(0.00000015, 1.25e-7), 1.25e-7);
});

test("execRates and riskCheckF distinguish taker vs maker fees", () => {
  Object.assign(RK, {
    acct: 1000, riskPct: 1, maxPosPct: 50, maxOpen: 3, dailyLossPct: 5,
    fee: 0.05, maker: 0.02, slip: 0.02, exec: "taker", minRR: 1.2,
    maxFeeShare: 30, tgt: 2, lev: 5, maxLev: 20, mmode: "isolated",
    liqBuf: 1.5, openNow: 0, todayPnl: 0
  });
  const info = { sym: "BTCUSDT", step: 0.001, minQty: 0.001, maxQty: 100, minNotional: 5 };
  const takerRC = riskCheckF("bull", 100, 99, 102, info, "BTCUSDT");
  RK.exec = "maker";
  const makerRC = riskCheckF("bull", 100, 99, 102, info, "BTCUSDT");

  assert.equal(takerRC.verdict, "OK");
  assert.equal(makerRC.verdict, "OK");
  assert.equal(makerRC.isMaker, true);
  assert.ok(Math.abs(makerRC.feesTgt - makerRC.qty * (100 * 0.0002 + 102 * 0.0002)) < 1e-9);
  assert.ok(Math.abs(makerRC.feesStop - makerRC.qty * (100 * 0.0002 + 99 * 0.0007)) < 1e-9);
  assert.ok(makerRC.rrNet > takerRC.rrNet);
  assert.ok(makerRC.lossAtStop <= makerRC.riskUsd && takerRC.lossAtStop <= takerRC.riskUsd);
});

test("riskCheckF blocks when stop sits beyond estimated liquidation", () => {
  Object.assign(RK, {
    acct: 200, riskPct: 1, maxPosPct: 100, maxOpen: 3, dailyLossPct: 10,
    fee: 0.05, maker: 0.02, slip: 0.02, exec: "taker", minRR: 1.0,
    maxFeeShare: 50, tgt: 2, lev: 20, maxLev: 20, mmode: "isolated",
    liqBuf: 1.5, openNow: 0, todayPnl: 0
  });
  const rc = riskCheckF("bull", 100, 90, 120, null, "ALTUSDT");
  assert.equal(rc.verdict, "Blocked");
  assert.ok(rc.reasons.some(r => /liquidation/i.test(r)));
  const isoLiq = liqPrice("bull", 100, 20, 0.02, 1, 200);
  assert.ok(isoLiq > 95 && isoLiq < 100);
});

test("riskCheckSpot blocks shorts and applies position cap", () => {
  Object.assign(RK, { acct: 1000, riskPct: 5, maxPosPct: 25, maxOpen: 3, dailyLossPct: 10, fee: 0.1, slip: 0.02, exec: "taker", minRR: 1, maxFeeShare: 50, openNow: 0, todayPnl: 0 });
  const shortSpot = riskCheckSpot("bear", 100, 102, 96, null);
  assert.equal(shortSpot.verdict, "Blocked");
  const capped = riskCheckSpot("bull", 100, 99, 102, null);
  assert.equal(capped.capped, true);
  assert.equal(capped.notional, 250);
});

test("barX maps contiguous, gapped, and off-screen timestamps accurately", () => {
  const ts = { logicalToCoordinate: idx => idx * 10 };
  const d = [[1000], [2000], [3000], [5000], [6000]];
  assert.equal(barX(ts, d, 5000, 1000), 30);
  assert.equal(barX(ts, d, 0, 1000), -10);
  assert.equal(barX(ts, d, 4000, 1000), 30);
  assert.equal(barX(ts, d, 7000, 1000), 50);
});
