import test from "node:test";
import assert from "node:assert/strict";
import { DM, RK } from "../js/state.js";
import { dmCalc, dmStep, dmClose, dmCatchUp } from "../js/demo.js";

test("dmCalc respects maker vs taker execution on Target hit", () => {
  Object.assign(RK, { fee: 0.05, maker: 0.02, slip: 0.02, exec: "maker" });
  const t = { side: "bull", entry: 100, stop0: 99, stop: 99, target: 102, qty: 10, fund: 0, exec: "maker" };
  const k = dmCalc(t, 102, "Target hit");
  assert.ok(Math.abs(k.feeIn - 0.2) < 1e-9);
  assert.ok(Math.abs(k.feeOut - 0.204) < 1e-9);
  assert.ok(Math.abs(k.net - (20 - 0.404)) < 1e-9);
});

test("dmCatchUp settles funding only up to trade exit time (not past stop-out)", async () => {
  Object.assign(RK, { fee: 0.05, maker: 0.02, slip: 0.02, exec: "taker" });
  const t0 = Math.floor(1700000000000 / 60000) * 60000;
  DM.open = [{
    id: 1, sym: "BTCUSDT", side: "bull", entry: 100, stop: 99, stop0: 99, target: 105,
    qty: 10, notional: 1000, fut: true, lev: 5, margin: 200, liq: 80, mmr: 0.004,
    mmode: "isolated", acct: 1000, fund: 0, fundN: 0, fundAt: t0, t0, chk: t0,
    hi: 100, lo: 100, last: 100, exec: "taker", src: "test", fill: "live", rr: 5
  }];
  DM.closed = [];

  const spotFn = async () => [
    [t0, "100", "100.5", "99.5", "100", "0", "0", "1000", "0", "0", "500"],
    [t0 + 60000, "100", "100", "98.5", "98.8", "0", "0", "1000", "0", "0", "500"],
    [t0 + 120000, "98.8", "106", "98.8", "105", "0", "0", "1000", "0", "0", "500"]
  ];
  const futFn = async () => [
    { fundingTime: t0 + 30000, fundingRate: "0.001", markPrice: "100" },
    { fundingTime: t0 + 3600000, fundingRate: "0.01", markPrice: "100" }
  ];

  await dmCatchUp("reopen", { spotFn, futFn });
  assert.equal(DM.open.length, 0);
  assert.equal(DM.closed.length, 1);
  assert.equal(DM.closed[0].why, "Stop hit");
  assert.equal(DM.closed[0].fundN, 1);
  assert.ok(Math.abs(DM.closed[0].fund - 1.0) < 1e-9);
});

test("dmClose accounts for cross-margin liquidation across full account balance", () => {
  const t0 = Math.floor(1700000000000 / 60000) * 60000;
  DM.open = [{
    id: 2, sym: "ETHUSDT", side: "bull", entry: 100, stop: 85, stop0: 85, target: 120,
    qty: 10, notional: 1000, fut: true, lev: 5, margin: 200, liq: 90, mmr: 0.005,
    mmode: "cross", acct: 500, fund: 0, fundN: 0, fundAt: t0, t0, chk: t0,
    hi: 100, lo: 100, last: 100, exec: "taker", src: "test", fill: "live", rr: 1.33
  }];
  DM.closed = [];
  const hit = dmStep(DM.open[0], 90, 100, 89.5, t0 + 5000);
  assert.equal(hit.why, "Liquidated");
  dmClose(DM.open[0], hit.exitPx, hit.why, hit.at, "live");
  assert.equal(DM.closed[0].net, -500);
});

test("DM.partial banks 50% at +2R, moves stop to BE, and computes full trade R accurately", () => {
  Object.assign(RK, { fee: 0, maker: 0, slip: 0, exec: "taker" });
  DM.partial = true;
  DM.be = false;
  const t0 = Math.floor(1700000000000 / 60000) * 60000;
  const t = {
    id: 3, sym: "SOLUSDT", side: "bull", entry: 100, stop: 99, stop0: 99, target: 104,
    qty: 10, qty0: 10, notional: 1000, fut: false, t0, chk: t0,
    hi: 100, lo: 100, last: 100, exec: "taker", src: "test", fill: "live", rr: 4,
    be: false, tp1: false, realized: 0, realizedFees: 0
  };
  DM.open = [t];
  DM.closed = [];

  // Price hits +2R (102) without hitting 4R target (104)
  const r1 = dmStep(t, 102.2, 102.5, 100.5, t0 + 60000);
  assert.equal(r1.tp1Moved, true);
  assert.equal(r1.tp1Px, 102);
  assert.equal(t.tp1, true);
  assert.equal(t.be, true);
  assert.equal(t.stop, 100);
  assert.equal(t.qty, 5);
  assert.equal(t.realized, 10); // 5 qty * +$2

  // Remaining 50% runs to 4R target (104) => +$20 more => +$30 total = +3R on initial $10 risk
  const r2 = dmStep(t, 104, 104.2, 101.8, t0 + 120000);
  assert.equal(r2.why, "Target hit");
  dmClose(t, r2.exitPx, r2.why, r2.at, "live");
  assert.equal(DM.closed[0].net, 30);
  assert.equal(DM.closed[0].R, 3);
  DM.partial = false;
});
