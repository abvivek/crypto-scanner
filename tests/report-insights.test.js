import test from "node:test";
import assert from "node:assert/strict";
import { CR, CR_TFS, TFMS, TF_N } from "../js/state.js";
import { candleStats, closedBars, countdown, oiChange, openGaps, setupChecks, volumeProfile } from "../js/report-insights.js";
import { crAnalyze, crSelectMode, crSelectTimeframe, crWatchLevels, recordReportTrade, reportStreamNames, resetReportData } from "../js/report.js";
import { activityHTML, historyHTML, pulseHTML, trendStrip } from "../js/report-panel.js";

const candle = (t, h = 102, l = 98, close = 100, vol = 100, buy = 50) => [t, 100, h, l, close, vol, buy];
const bars = n => Array.from({ length: n }, (_, i) => candle(i * 60000));

test("presets keep all chart intervals and subscriptions, including 1m", () => {
  const streams = reportStreamNames("BTCUSDT");
  for (const [mode, tf] of [["Scalping","1m"], ["Intraday","5m"], ["Swing","1h"]]) {
    assert.ok(crSelectMode(mode));
    assert.equal(CR.tf, tf);
    assert.ok(trendStrip({ tr: {} }).includes(`>${tf}<`));
    for (const frame of CR_TFS) {
      assert.ok(crSelectTimeframe(frame));
      assert.ok(TF_N[frame] && TFMS[frame]);
      assert.equal(CR.mode, mode);
      assert.ok(streams.includes("btcusdt@kline_" + frame));
    }
  }
  assert.equal(crSelectMode("toString"), false);
  assert.equal(crSelectTimeframe("2s"), false);
});

test("live and disconnected candles cannot trigger new confirmation", () => {
  const rows = bars(25);
  rows.splice(19, 1);
  assert.deepEqual(closedBars(rows, 60000, 24 * 60000), rows.slice(-5, -1));
  resetReportData();
  crSelectMode("Scalping");
  const now = Math.floor(Date.now()/60000) * 60000;
  CR.k["5m"] = [candle(now)];
  CR.k["1m"] = bars(65).map(k => candle(k[0] + now - 65 * 60000));
  assert.equal(crAnalyze().stats, null);
  CR.closedAt["1m"] = now - 60000;
  assert.equal(crAnalyze().stats.rvol, 1);
  CR.k["1m"].push(candle(now, 200, 1, 190, 5000, 5000));
  const a = crAnalyze();
  assert.equal(a.stats.rvol, 1);
  assert.equal(a.stats.sweepLow, false);
  assert.ok(pulseHTML(a).includes("1m relative volume"));
  assert.ok(historyHTML(a).includes("65 closed 1m"));
});

test("relative volume, cumulative delta, divergence and wick rejection use closed windows", () => {
  const rows = bars(20);
  assert.equal(candleStats(rows), null);
  rows.push(candle(1200000, 104, 99, 101, 250, 25));
  const stats = candleStats(rows);
  assert.equal(stats.cvd, -200);
  assert.equal(stats.rvol, 2.5);
  assert.equal(stats.divergence, "Bearish");
  assert.ok(stats.sweepHigh && !stats.sweepLow);
  rows[20] = candle(1200000, 101, 96, 99, 250, 200);
  assert.equal(candleStats(rows).divergence, "Bullish");
  assert.equal(candleStats(rows).sweepLow, true);
  assert.equal(candleStats(rows.map(r => [...r.slice(0,5),0,0])).rvol, null);
});

test("fair value gaps shrink after partial fills and disappear on full fills", () => {
  const rows = [candle(0), candle(1, 107, 99), candle(2, 110, 106), candle(3, 109, 104)];
  assert.deepEqual(openGaps(rows), [{side:"bull",lo:102,hi:104,t:2}]);
  rows.push(candle(4,109,102));
  assert.deepEqual(openGaps(rows), []);
  assert.deepEqual(openGaps(rows.slice(0,3).reverse()), [{side:"bear",lo:102,hi:106,t:0}]);
});

test("estimated profile preserves volume including flat candles at the upper bound", () => {
  const bins = volumeProfile([candle(0),candle(1,102,102,102)],2);
  assert.deepEqual(bins.map(x => x.volume), [150,50]);
  assert.deepEqual(volumeProfile([]), []);
});

test("OI requires a fresh, timestamp-aligned sample and countdown never goes negative", () => {
  const hist = [{t:0,q:100},{t:900000,q:125}];
  assert.equal(oiChange(hist,15,900000),25);
  assert.equal(oiChange(hist,60,900000),null);
  assert.equal(oiChange(hist,15,1800000),null);
  assert.equal(countdown(3600001),"01:00:01");
  assert.equal(countdown(29999),"00:30");
  assert.equal(countdown(-1),"–");
});

test("watch pins levels, fires once per side and resets between symbols", () => {
  resetReportData();
  CR.A = { c:{dec:2}, sup:[{px:98}], res:[{px:102}] };
  crWatchLevels();
  CR.A.sup[0].px = 95;
  const trade = price => recordReportTrade({ T:Date.now(), p:price, q:1, m:false });
  trade(98);
  assert.equal(CR.watch.support, undefined);
  assert.match(CR.alertText, /98.00/);
  trade(97);
  assert.equal(CR.watch.resistance, 102);
  trade(102);
  assert.equal(CR.watch, null);
  assert.match(CR.alertText, /resistance/);
  resetReportData();
  assert.equal(CR.alertText, "");
  assert.deepEqual(CR.prints, []);
});

test("large prints are bounded, ranked and expire while pressure counts all trades", () => {
  resetReportData();
  const t = Math.floor(Date.now()/1000)*1000;
  for (const q of [5,7,6,9,1]) recordReportTrade({T:t,p:100,q,m:q===7});
  assert.equal(CR.tape[0].sell,700);
  assert.equal(CR.tape[0].buy,2100);
  assert.deepEqual(CR.prints.map(x=>x.usd),[700,600,900]);
  const html = activityHTML({bars:[],c:{dec:2}});
  assert.ok(html.indexOf("Buy $900") < html.indexOf("Sell $700"));
  recordReportTrade({T:t+61000,p:100,q:1,m:false});
  assert.equal(CR.prints.length,1);
});

test("an older signal is not a new confirmation and missing inputs stay unknown", () => {
  const setup = {side:"bear",ev:{plan:{src:"signal"}}};
  const checks = setupChecks(setup,null,null,{},1.5);
  assert.deepEqual(checks.map(x=>x[1]),[null,true,null,null,null,false,null]);
  setup.ev.confirmedNow = {};
  const stats = {rvol:2,delta:-30,sweepHigh:true};
  assert.ok(setupChecks(setup,stats,-1,{rrNet:1.6},1.5).every(x=>x[1]));
});
