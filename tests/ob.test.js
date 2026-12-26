import test from "node:test";
import assert from "node:assert/strict";
import {
  atr, ema, sessionVwap, dayOpen, swings, findOrderBlocks, obStatus,
  isBullConfirm, isBearConfirm, isBullPin, isBearPin, pivots,
  entrySignals, evaluate, buildup, score, DAY
} from "../js/ob.js";

test("atr, sessionVwap, dayOpen, pivots compute expected values", () => {
  const t0 = Date.UTC(2026, 11, 15, 0, 0, 0);
  const c = [
    [t0, 100, 102, 98, 101, 1000, 600],
    [t0 + 300000, 101, 105, 100, 104, 2000, 1200],
    [t0 + DAY, 104, 106, 102, 103, 500, 200]
  ];
  const a = atr(c, 14);
  assert.equal(a.length, 3);
  assert.equal(a[0], 4);
  assert.equal(dayOpen(c)[0], 100);
  assert.equal(dayOpen(c)[2], 104); // resets at UTC midnight
  const vw = sessionVwap(c);
  assert.ok(vw[1] > 100 && vw[1] < 105);
  assert.equal(vw[2], (106 + 102 + 103) / 3); // resets at UTC midnight
  const p = pivots(110, 90, 100);
  assert.equal(p.P, 100);
  assert.equal(p.R1, 110);
  assert.equal(p.S1, 90);
});

test("findOrderBlocks, obStatus, and entrySignals detect bullish OB & confirmation", () => {
  const t0 = Date.UTC(2026, 11, 15, 0, 0, 0);
  const c = [];
  for (let i = 0; i < 65; i++) {
    const t = t0 + i * 300000;
    let o = 100, h = 100.5, l = 99.5, cl = 100.1;
    if (i === 10) { h = 102; } // swing high at 102
    if (i === 25) { o = 100.5; h = 100.8; l = 99; cl = 99.2; } // bearish OB candle
    else if (i === 26) { o = 99.2; h = 104; l = 99.1; cl = 103.5; } // strong bullish displacement > 102
    else if (i > 26 && i < 40) { o = 103; h = 103.5; l = 102.5; cl = 103.2; }
    else if (i === 40) { o = 103; h = 103; l = 100.4; cl = 101; } // retest into OB [99..100.8]
    else if (i === 41) { o = 101; h = 103.8; l = 100.9; cl = 103.5; } // bullish confirm above prior high 103
    else if (i > 41) { o = 103.5; h = 104; l = 103; cl = 103.8; }
    c.push([t, o, h, l, cl, 100000, 60000]);
  }
  const a = atr(c);
  const obs = findOrderBlocks(c, a);
  assert.ok(obs.some(ob => ob.side === "bull" && ob.j === 25));
  const ob = obs.find(x => x.j === 25);
  const [st, touch] = obStatus(c, ob);
  assert.equal(st, "tested");
  assert.equal(touch, 40);
  const sigs = entrySignals(c, a, sessionVwap(c), dayOpen(c), obs);
  assert.ok(sigs.some(s => s.side === "bull" && s.m === 41));

  const live = [t0 + c.length * 300000, 104, 114, 103, 105, 1000, 600];
  const options = { targetR: 2, checkLive: true };
  assert.equal(evaluate(c, "bull", live, options).plan, null);
  assert.equal(evaluate(c, "bull", live).plan.src, "signal");
  assert.equal(evaluate(c, "bull", [...live.slice(0,2),105,97,104,1000,600], options).plan, null);
  assert.notEqual(evaluate([...c, live], "bull", null, options).plan?.src, "signal");
});

test("evaluate on 1h retains order blocks older than 24h within 12 days", () => {
  const HOUR = 3600000;
  const now = Date.UTC(2026, 11, 16, 12, 0, 0);
  const c = [];
  for (let i = 0; i < 120; i++) {
    const t = now - (120 - i) * HOUR;
    let o = 100, h = 101, l = 99, cl = 100.2;
    if (i === 40) { o = 100; h = 100.5; l = 98; cl = 98.5; }
    else if (i === 41) { o = 98.5; h = 108; l = 98.4; cl = 107; }
    else if (i > 41) { o = 106; h = 107; l = 105; cl = 106.5; }
    c.push([t, o, h, l, cl, 100000, 60000]);
  }
  const ev = evaluate(c, "bull");
  assert.ok(ev && ev.zones.some(z => z.side === "bull" && z.status === "fresh"));
});

test("pin-bar helpers, buildup, and score behave as expected", () => {
  assert.equal(isBearPin([0, 100, 110, 99, 101]), true);
  assert.equal(isBullPin([0, 101, 102, 90, 100]), true);
  assert.equal(isBullConfirm([[0, 100, 102, 99, 100], [1, 100, 103, 99.5, 102.5]], 1), true);
  assert.equal(isBearConfirm([[0, 100, 102, 99, 101], [1, 101, 101.5, 98, 98.5]], 1), true);
  assert.equal(buildup(2, 5), "Long build-up");
  assert.equal(buildup(-2, 5), "Short build-up");
  assert.equal(buildup(2, -5), "Short covering");
  assert.equal(buildup(-2, -5), "Long unwinding");
  const rows = [
    { intra: 4, vwapDist: 2, chg24: 5, buildup: "Long build-up", volRatio: 1.5 },
    { intra: -3, vwapDist: -2, chg24: -4, buildup: "Short build-up", volRatio: 1.2 }
  ];
  score(rows);
  assert.ok(rows[0].score > 0 && rows[0].score100 > 50);
  assert.ok(rows[1].score < 0 && rows[1].score100 < 50);
});

test("ema and entrySignals opts (deltaConfirm, emaAlign, minStopPct) filter signals cleanly", () => {
  const t0 = Date.UTC(2026, 11, 15, 0, 0, 0);
  const c = [];
  for (let i = 0; i < 65; i++) {
    const t = t0 + i * 300000;
    let o = 100, h = 100.5, l = 99.5, cl = 100.1, buy = 60000;
    if (i === 10) h = 102;
    if (i === 25) { o = 100.5; h = 100.8; l = 99; cl = 99.2; }
    else if (i === 26) { o = 99.2; h = 104; l = 99.1; cl = 103.5; }
    else if (i > 26 && i < 40) { o = 103; h = 103.5; l = 102.5; cl = 103.2; }
    else if (i === 40) { o = 103; h = 103; l = 100.4; cl = 101; }
    else if (i === 41) { o = 101; h = 103.8; l = 100.9; cl = 103.5; buy = 40000; } // weak taker buy ratio (40%)
    else if (i > 41) { o = 103.5; h = 104; l = 103; cl = 103.8; }
    c.push([t, o, h, l, cl, 100000, buy]);
  }
  const e20 = ema(c, 20);
  assert.equal(e20.length, c.length);
  const a = atr(c), vw = sessionVwap(c), dop = dayOpen(c), obs = findOrderBlocks(c, a);
  const base = entrySignals(c, a, vw, dop, obs);
  assert.ok(base.some(s => s.m === 41));
  const withDelta = entrySignals(c, a, vw, dop, obs, { deltaConfirm: true });
  assert.equal(withDelta.some(s => s.m === 41), false);
  const withEma = entrySignals(c, a, vw, dop, obs, { emaAlign: true });
  assert.ok(withEma.some(s => s.m === 41));
  const withMinStop = entrySignals(c, a, vw, dop, obs, { minStopPct: 10 });
  assert.equal(withMinStop.some(s => s.m === 41), false);
});
