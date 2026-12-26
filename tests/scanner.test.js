import test from "node:test";
import assert from "node:assert/strict";
import { S, RK, TREND, XI, DAY, tzDay } from "../js/state.js";
import { tradeCheck, formatWebhookText } from "../js/scanner.js";

test("tradeCheck flags missing setup, tight stops, against-BTC-trend, and valid setups", () => {
  Object.assign(RK, { acct: 1000, riskPct: 1, fee: 0.05, slip: 0.02, exec: "taker", tgt: 2, maxPosPct: 25, openNow: 0, maxOpen: 5, lev: 5, maxLev: 20, mmode: "isolated", dailyLossPct: 10, todayPnl: 0, pnlDay: tzDay() });
  const prevTrend = {...TREND};
  TREND.on = true; TREND.day = Math.floor(Date.now()/DAY)*DAY-DAY;
  for (const sym of ["AAAUSDT","BBBUSDT","CCCUSDT","DDDUSDT"]) XI.set(sym,{sym,step:.001,minQty:.001,maxQty:10000,minNotional:5});

  assert.equal(tradeCheck({ sym: "AAAUSDT", ev: null }), null);
  assert.equal(tradeCheck({ sym: "AAAUSDT", ev: { state: "Waiting", plan: { entry: 100, stop: 99, risk: 1 } } }), null);

  const tight = {
    sym: "BBBUSDT",
    ev: { want: "bull", state: "Ready", plan: { entry: 100, stop: 99.8, risk: 0.2 } }
  };
  const rTight = tradeCheck(tight);
  assert.equal(rTight.ok, false);
  assert.ok(rTight.rc.stopPct < 0.4);

  const against = {
    sym: "CCCUSDT",
    ev: { want: "bear", state: "Ready", plan: { entry: 100, stop: 101, risk: 1 } }
  };
  assert.equal(tradeCheck(against).ok, false);

  const good = {
    sym: "DDDUSDT",
    ev: { want: "bull", state: "Ready", plan: { entry: 100, stop: 99, risk: 1 } }
  };
  const rGood = tradeCheck(good);
  assert.equal(rGood.rc.verdict, "OK");
  assert.equal(rGood.ok, true);
  Object.assign(TREND,prevTrend);
});

test("formatWebhookText includes timeframe, base symbol, state, levels, and details", () => {
  S.scanTf = "15m";
  const txt = formatWebhookText("SOLUSDT", "Bullish entry", "Confirmed 5m OB bounce", 150, { entry: 150, stop: 148, t2: 154 });
  assert.ok(txt.includes("SOL"));
  assert.ok(txt.includes("15m"));
  assert.ok(txt.includes("Bullish entry"));
  assert.ok(txt.includes("150"));
  assert.ok(txt.includes("148"));
  assert.ok(txt.includes("154"));
});
