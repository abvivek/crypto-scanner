import test from "node:test";
import assert from "node:assert/strict";
import { CR } from "../js/state.js";
import { crZoomChart, reportRange } from "../js/report.js";

test("Coin Report fits readable candles on small screens and preserves desktop defaults", () => {
  for (const width of [298, 368, 548, 822]) {
    const { from, to } = reportRange(500, width);
    assert.ok((width - 68) / (to - from) >= 8);
    assert.equal(to, 502);
  }
  assert.deepEqual(reportRange(500, 1200), { from: 340, to: 505 });
  assert.deepEqual(reportRange(8, 320), { from: 0, to: 10 });
});

test("Coin Report zoom keeps the right edge in history and limits repeated taps", t => {
  const prev = { charts: CR.charts, k: CR.k };
  t.after(() => { Object.assign(CR, prev); delete globalThis.requestAnimationFrame; });
  globalThis.requestAnimationFrame = () => {};
  let range = { from: 50, to: 90 };
  const scale = { getVisibleLogicalRange: () => range, setVisibleLogicalRange: r => { range = r; } };
  CR.charts = { main: { chart: { timeScale: () => scale } } };
  CR.k = { [CR.tf]: Array(500) };
  crZoomChart("in");
  assert.deepEqual(range, { from: 60, to: 90 });
  crZoomChart("out");
  assert.deepEqual(range, { from: 50, to: 90 });
  for (let i = 0; i < 30; i++) crZoomChart("in");
  assert.deepEqual(range, { from: 80, to: 90 });
  for (let i = 0; i < 30; i++) crZoomChart("out");
  assert.deepEqual(range, { from: -1, to: 505 });
});
