import test from "node:test";
import assert from "node:assert/strict";
import { barX, drawOBOverlay, renderBarHUD, CH, toggleCH } from "../js/chart.js";

test("drawOBOverlay filters broken OBs when showBroken is false and draws plan lines", () => {
  const ops = [];
  const cv = {
    width: 0, height: 0, style: {}, dataset: {},
    getContext: () => ({
      setTransform() {}, clearRect() {}, save() {}, restore() {},
      beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {},
      setLineDash() {}, stroke() {},
      fillRect: () => ops.push("fillRect"),
      strokeRect: () => ops.push("strokeRect"),
      fillText: t => ops.push("text:" + t)
    })
  };
  const el = { clientWidth: 600, clientHeight: 400 };
  const chart = {
    timeScale: () => ({ logicalToCoordinate: i => i * 10, height: () => 28 }),
    priceScale: () => ({ width: () => 60 })
  };
  const cs = { priceToCoordinate: p => 400 - p };
  const d = [[1000], [2000], [3000]];
  const zones = [
    { side: "bull", t: 1000, top: 102, bot: 100, status: "fresh", end: null },
    { side: "bear", t: 2000, top: 105, bot: 103, status: "broken", end: 3000 }
  ];
  const plan = { side: "bull", entry: 102, stop: 99, t46: 115.8 };

  const nAll = drawOBOverlay(cv, el, chart, cs, d, 1000, zones, plan, { dec: 2 }, { showBroken: true });
  assert.equal(nAll, 2);
  const nNoBroken = drawOBOverlay(cv, el, chart, cs, d, 1000, zones, plan, { dec: 2 }, { showBroken: false });
  assert.equal(nNoBroken, 1);
  assert.ok(ops.some(x => x.startsWith("text:Entry ")));
  assert.ok(ops.some(x => x.startsWith("text:Stop ")));
});

test("renderBarHUD formats OHLCV and taker delta cleanly", () => {
  const hud = { _h: "", innerHTML: "" };
  renderBarHUD(hud, [0, 100, 105, 98, 102, 500000, 350000], { dec: 2 });
  assert.ok(hud.innerHTML.includes("100.00") && hud.innerHTML.includes("+2.00%"));
  assert.ok(hud.innerHTML.includes("$500K") && hud.innerHTML.includes("$200K"));
});

test("toggleCH toggles chart UI state flags", () => {
  const prev = CH.showBroken;
  assert.equal(toggleCH("showBroken"), !prev);
  assert.equal(toggleCH("showBroken"), prev);
});
