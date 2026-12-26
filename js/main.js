import {
  $, esc, S, LS, RK, DM, dmSave, saveRisk, CR, TM, TF_N, DAY, FUTM,
  tzLbl, tzDay, cycleTZ, baseOf, toast, beep, hooks, rollRiskDay
} from "./state.js";
import { pool, loadUniverse, loadCandles, loadScanTF, loadOI, loadFunding, loadFundInfo, loadTrend, resolveSym, spotWS, futWS } from "./net.js";
import { renderTrend, renderRisk, renderRiskList } from "./risk.js";
import { detail, getDetWS } from "./detail.js";
import { evalCoin, recompute, render, renderBacktest, renderAbout, liqDirty, clearLiqDirty, switchScanTf, testWebhook } from "./scanner.js";
import { renderTM, runTM, openTM, syncTMMode } from "./tm.js";
import { renderReportTab, openCR, crGo, crStop, crSelectTimeframe, crDrawChart, crSetMainData, crRefresh, crOverlay, crFitChart, crZoomChart, crUpdateMarkers } from "./report.js";
import { openDemo, dmStart, dmRenderSheet, dmSheetSym, dmFinish, dmCanEditStop, initializeDemoRates, dmRetryFunding, dmCatchUp, dmSync, dmTick, dmFunding, dmCSV, renderDemo, getDmSheet, setDmSheet, getDmStream, dmFitChart, dmChartLines } from "./demo.js";
import { CH, toggleCH } from "./chart.js";

export function setTab(t) {
  S.tab = t;
  document.body.classList.toggle("report-active", t === "report");
  for (const b of document.querySelectorAll("nav.tabs button")) b.classList.toggle("on", b.dataset.tab === t);
  for (const v of ["scanner", "signals", "report", "demo", "tm", "risk", "liq", "bt", "about"]) $("#v-" + v).style.display = v === t ? "" : "none";
  if (t === "scanner") render.scanner();
  if (t === "signals") render.signals();
  if (t === "liq") render.liq();
  if (t === "bt") renderBacktest();
  if (t === "about") renderAbout();
  if (t !== "report" && (CR.charts.main || CR.loading || CR.ws)) { crStop(); CR.loadedSym = null; }
  if (t === "report") renderReportTab();
  if (t === "demo") renderDemo();
  if (t === "tm") renderTM();
  if (t === "risk") renderRisk();
}
hooks.setTab = setTab;

function wire() {
  document.addEventListener("click", e => {
    const dmSheet = getDmSheet();
    const d = e.target.closest("[data-demo]");
    if (d) { e.stopPropagation(); e.preventDefault(); openDemo({ sym: d.dataset.demo, side: d.dataset.side, entry: d.dataset.entry, stop: d.dataset.stop, target: d.dataset.target, src: d.dataset.src || "signal", useSig: !!d.dataset.entry }); return; }
    if (e.target.closest("#demotick")) { setTab("demo"); window.scrollTo(0, 0); return; }
    if (e.target.closest("[data-demo-new]")) { e.preventDefault(); openDemo({ src: "manual" }); return; }
    const crd = e.target.closest("[data-crdemo]");
    if (crd && CR.A) { e.stopPropagation(); e.preventDefault(); const s = CR.A.setups[+crd.dataset.crdemo]; if (s) openDemo({ sym: CR.sym, side: s.side, entry: s.p.entry, stop: s.p.stop, src: `coin report ${s.tf} setup`, useSig: true }); return; }
    const tmd = e.target.closest("[data-tmdemo]");
    if (tmd && TM.res) { e.stopPropagation(); e.preventDefault(); const f = TM.res.f, c = S.coins.get(f.sym), pl = c && c.ev && c.ev.plan && c.ev.want === f.side ? c.ev.plan : null; openDemo({ sym: f.sym, side: f.side, entry: f.entry || (pl && pl.entry), stop: f.stop || (pl && pl.stop), tmode: f.mode === "ob" && (+f.rr === 2 || +f.rr === 4.6) ? String(+f.rr) : "2", src: `Time Machine ${f.tf}`, useSig: !!(f.entry || pl) }); return; }
    const cl = e.target.closest("[data-dmclose]");
    if (cl) { e.preventDefault(); const t = DM.open.find(x => x.id === +cl.dataset.dmclose); if (t && dmCanEditStop(t)) dmFinish(t, t.last || t.entry, "Closed by you", Date.now(), "manual"); else if (t) toast("Wait for trade catch-up or exit settlement before closing."); return; }
    const dmfit = e.target.closest("[data-dmfit]");
    if (dmfit) { e.preventDefault(); dmFitChart(+dmfit.dataset.dmfit); return; }
    const dmedit = e.target.closest("[data-dmedit]");
    if (dmedit) {
      e.preventDefault(); const t = DM.open.find(x => x.id === +dmedit.dataset.dmedit); if (!t) return;
      if (!dmCanEditStop(t)) { toast("Wait for trade catch-up or exit settlement before editing the stop."); return; }
      const cur = t.last || t.entry, v = +prompt(`New stop price for ${baseOf(t.sym)} (${t.side === "bull" ? "must be below" : "must be above"} ${cur}):`, t.stop);
      if (!(v > 0)) return;
      if (t.side === "bull" ? v >= cur : v <= cur) { toast(`Stop must be ${t.side === "bull" ? "below" : "above"} live price.`); return; }
      if (t.pendingExit) return; t.stop = v; t.lastEventAt = Date.now(); t.be = Math.abs(v - t.entry) < 1e-12; t.editedStop = !t.be;
      dmSave(); dmChartLines(t); renderDemo(); return;
    }
    const chb = e.target.closest("[data-ch]");
    if (chb) {
      e.preventDefault(); const k = chb.dataset.ch, on = toggleCH(k);
      for (const x of document.querySelectorAll(`[data-ch="${k}"]`)) x.classList.toggle("on", on);
      if (k === "logScale") {
        if (detail.chart) detail.chart.priceScale("right").applyOptions({ mode: on ? 1 : 0 });
        if (CR.charts.main) CR.charts.main.chart.priceScale("right").applyOptions({ mode: on ? 1 : 0 });
      }
      if (k === "showStruct") crUpdateMarkers();
      if (detail.chart) requestAnimationFrame(() => detail.drawOverlay());
      if (CR.charts.main) requestAnimationFrame(crOverlay);
      return;
    }
    const chfit = e.target.closest("[data-chfit]");
    if (chfit) { e.preventDefault(); if (chfit.dataset.chfit === "det") detail.fitChart(); else crFitChart(); return; }
    if (dmSheet) {
      const id = e.target.id;
      if (id === "dm-x" || id === "dm-cancel" || id === "dmsheet") { setDmSheet(null); dmRenderSheet(); return; }
      if (id === "dm-go") { dmStart(); return; }
      if (id === "dm-load") { const v = resolveSym($("#dm-sym").value); if (v) dmSheetSym(v); else toast(`Not a Binance ${FUTM ? "USDT-M perpetual" : "USDT spot pair"}.`); return; }
      const en = e.target.closest("[data-dmentry]"); if (en) { dmSheet.useSig = en.dataset.dmentry === "sig"; dmRenderSheet(); return; }
    } else {
      if (e.target.id === "dm-csv") { dmCSV(); return; }
      if (e.target.id === "dm-reset" && confirm("Reset the demo account? This deletes all open and closed demo trades in this browser.")) { DM.open = []; DM.closed = []; dmSave(); dmSync(); renderDemo(); return; }
    }

    if (e.target.id === "wh-test") { e.preventDefault(); testWebhook(); return; }
    const tm = e.target.closest("[data-tm]");
    if (tm) { e.stopPropagation(); e.preventDefault(); openTM(tm.dataset.tm, tm.dataset.side, tm.dataset.tf); return; }
    if (e.target.id === "tm-run") { e.preventDefault(); runTM(); return; }

    const cr = e.target.closest("[data-cr]");
    if (cr) { e.stopPropagation(); e.preventDefault(); openCR(cr.dataset.cr); return; }
    const crq = e.target.closest("[data-crq]");
    if (crq) { e.preventDefault(); $("#cr-sym").value = baseOf(crq.dataset.crq); crGo(); return; }
    if (e.target.id === "cr-go") { e.preventDefault(); crGo(); return; }
    const zoom = e.target.closest("[data-crzoom]");
    if (zoom) { crZoomChart(zoom.dataset.crzoom); return; }
    const crtf = e.target.closest("[data-crtf]");
    if (crtf) {
      e.preventDefault();
      if (crSelectTimeframe(crtf.dataset.crtf)) for (const x of document.querySelectorAll("[data-crtf]")) {
        x.classList.toggle("on", x === crtf);
        x.setAttribute("aria-pressed", String(x === crtf));
      }
      return;
    }
    const crtm = e.target.closest("[data-crtm]");
    if (crtm && CR.A) { e.stopPropagation(); e.preventDefault(); const s = CR.A.setups[+crtm.dataset.crtm]; if (!s) return; const f = TM.f; Object.assign(f, { sym: CR.sym, tf: s.tf, side: s.side, mode: "ob", N: TF_N[s.tf], trendF: "all", rr: +RK.tgt || 2, n: 5000, entry: +s.p.entry.toPrecision(8), stop: +s.p.stop.toPrecision(8), target: +s.t2.toPrecision(8) }); TM.from = s.p.src; crStop(); CR.loadedSym = null; setTab("tm"); window.scrollTo(0, 0); runTM(); return; }

    const st = e.target.closest("[data-star]");
    if (st) { e.stopPropagation(); const s = st.dataset.star; S.watch.has(s) ? S.watch.delete(s) : S.watch.add(s); LS.set("watch", [...S.watch]); for (const x of document.querySelectorAll(`[data-star="${s}"]`)) { x.classList.toggle("on", S.watch.has(s)); x.textContent = S.watch.has(s) ? "★" : "☆"; } if (S.filter === "watch") render.cards(); return; }
    if (e.target.id === "dclose" || e.target.id === "detail") { detail.close(); return; }
    const op = e.target.closest("[data-open]");
    if (op && !e.target.closest("#dpanel")) { detail.open(op.dataset.open); return; }
    const tb = e.target.closest("nav.tabs button");
    if (tb) { setTab(tb.dataset.tab); return; }
    const ch = e.target.closest("[data-filter]");
    if (ch) { S.filter = ch.dataset.filter; LS.set("filter", S.filter); for (const x of document.querySelectorAll("[data-filter]")) x.classList.toggle("on", x === ch); render.cards(); return; }
    const tf = e.target.closest("[data-tf]");
    if (tf) { S.tf = tf.dataset.tf; for (const x of document.querySelectorAll("[data-tf]")) x.classList.toggle("on", x === tf); $("#cload").style.display = ""; detail.load(); return; }
    const bt = e.target.closest("[data-bt]");
    if (bt) { S.btv = bt.dataset.bt; renderBacktest(); return; }
    if (e.target.id === "clearlog") { S.log = []; LS.set("log", []); render.signals(); render.badge(); return; }
    if (e.target.id === "resetall") { if (confirm("Clear the watchlist, signals log and settings?")) { Object.keys(localStorage).filter(k => k.startsWith("obs.")).forEach(k => localStorage.removeItem(k)); location.reload(); } return; }
  });

  document.addEventListener("change", e => {
    const t = e.target, id = t.id;
    if (id === "loginfo") { S.logInfo = t.checked; LS.set("logInfo", S.logInfo); }
    if (id === "alerttradeable") { S.alertTradeable = t.checked; LS.set("alertTradeable", S.alertTradeable); }
    if (id === "wh-url") { S.webhook = { ...(S.webhook || {}), url: t.value.trim() }; }
    if (id === "wh-tgtok") { S.webhook = { ...(S.webhook || {}), tgToken: t.value.trim() }; }
    if (id === "wh-tgchat") { S.webhook = { ...(S.webhook || {}), tgChat: t.value.trim() }; }
    if (id === "scantf") { switchScanTf(t.value); }
    if (id === "sort") { S.sort = t.value; LS.set("sort", S.sort); render.cards(); }
    if (id === "tm-mode") syncTMMode();
    if (id === "tm-tf") { const N = $("#tm-N"); if (N) N.value = TF_N[t.value]; }
    if (id === "rk-mode") { LS.set("mode", t.value === "spot" ? "spot" : "fut"); toast(`Switching to ${t.value === "spot" ? "Spot" : "Futures"} mode…`); setTimeout(() => location.reload(), 300); return; }
    if (id === "rk-mmode") { RK.mmode = t.value === "cross" ? "cross" : "isolated"; saveRisk(); renderRisk(); if (S.sel) detail.refresh(); return; }
    if (id === "rk-exec") { RK.exec = t.value === "maker" ? "maker" : "taker"; saveRisk(); renderRisk(); if (S.sel) detail.refresh(); return; }
    if (t.dataset && t.dataset.rk) { const k = t.dataset.rk, v = +t.value; if (isFinite(v)) { rollRiskDay(); RK[k] = k === "maxOpen" || k === "openNow" ? Math.max(0, Math.round(v)) : k === "lev" || k === "maxLev" ? Math.max(1, Math.min(125, Math.round(v))) : v; RK.pnlDay = tzDay(); saveRisk(); renderRisk(); if (S.sel) detail.refresh(); } }
    if (id === "dm-be") { DM.be = t.checked; dmSave(); }
    if (id === "dm-partial") { DM.partial = t.checked; dmSave(); }
    if (id === "dm-start") { DM.start = Math.max(1, +t.value || 200); dmSave(); renderDemo(); }
    if (id === "dm-pin") { DM.pin = t.checked; dmSave(); }
    const dmSheet = getDmSheet();
    if (dmSheet) {
      if (id === "dm-side") { dmSheet.side = t.value; if (dmSheet.live && (dmSheet.stop - dmSheet.live) * (dmSheet.side === "bull" ? 1 : -1) >= 0) { dmSheet.stop = +(dmSheet.live * (dmSheet.side === "bull" ? 0.99 : 1.01)).toPrecision(6); dmSheet.sigEntry = null; dmSheet.useSig = false; } dmRenderSheet(); }
      if (id === "dm-tmode") { dmSheet.tmode = t.value; dmRenderSheet(); }
      if (id === "dm-stop") { dmSheet.stop = +t.value; dmRenderSheet(); }
      if (id === "dm-custom") { dmSheet.custom = +t.value; dmRenderSheet(); }
      if (id === "dm-lev") { dmSheet.lev = Math.max(1, Math.min(+RK.maxLev || 20, Math.round(+t.value) || 1)); dmRenderSheet(); }
      if (id === "dm-sym" && dmSheet.manual) { const v = resolveSym(t.value); if (v && S.info.has(v)) dmSheetSym(v); }
    }
  });

  $("#search").addEventListener("input", e => { S.q = e.target.value; if (S.rows) render.cards(); });
  $("#sort").value = S.sort;
  if ($("#scantf")) $("#scantf").value = S.scanTf || "5m";
  for (const x of document.querySelectorAll("[data-filter]")) x.classList.toggle("on", x.dataset.filter === S.filter);

  document.addEventListener("keydown", e => {
    const dmSheet = getDmSheet();
    if (e.key === "Enter" && e.target.id === "dm-sym") { e.preventDefault(); $("#dm-load")?.click(); }
    if (e.key === "Escape" && dmSheet) { setDmSheet(null); dmRenderSheet(); return; }
    if (e.key === "Enter" && e.target.id === "cr-sym") { e.preventDefault(); crGo(); return; }
    if (e.key === "Enter" && e.target.closest?.("#v-tm") && e.target.tagName === "INPUT") { e.preventDefault(); runTM(); return; }
    if (e.key === "Escape" && S.sel) detail.close();
    if (e.key === "/" && document.activeElement.tagName !== "INPUT") { e.preventDefault(); $("#search").focus(); }
  });

  const themeBtn = () => { $("#theme").textContent = S.theme === "dark" ? "☾ Dark" : "☀ Light"; };
  $("#theme").onclick = () => { S.theme = S.theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = S.theme; LS.set("theme", S.theme); themeBtn(); detail.retheme(); if (S.tab === "bt") renderBacktest(); };
  themeBtn();

  const setBtns = () => { $("#bnotify").classList.toggle("on", S.notify); $("#bnotify").textContent = S.notify ? "🔔 Alerts on" : "🔕 Alerts"; $("#bsound").classList.toggle("on", S.sound); $("#bsound").textContent = S.sound ? "♪ Sound on" : "♪ Sound"; };
  $("#bnotify").onclick = async () => {
    if (!S.notify) {
      if (!("Notification" in window)) toast("This browser doesn't support notifications. In-page alerts and sound still work.");
      else { let p = Notification.permission; if (p === "default") p = await Notification.requestPermission(); if (p !== "granted") toast("The browser blocked notifications for this page. Allow them in site settings; file:// pages may not be allowed, so use http://localhost or https."); S.notify = p === "granted"; }
    } else S.notify = false;
    LS.set("notify", S.notify); setBtns(); if (S.notify) toast("Notifications on for top-coin signals.");
  };
  $("#bsound").onclick = () => { S.sound = !S.sound; LS.set("sound", S.sound); setBtns(); if (S.sound) beep(); };
  setBtns();

  const tzBtn = () => { if ($("#tzbtn")) $("#tzbtn").textContent = tzLbl(); };
  if ($("#tzbtn")) $("#tzbtn").onclick = () => {
    cycleTZ(); rollRiskDay(); tzBtn();
    render.header(); renderTrend();
    if (S.tab === "scanner") render.scanner();
    else if (S.tab === "signals") render.signals();
    else if (S.tab === "liq") render.liq();
    else if (S.tab === "tm") renderTM();
    else if (S.tab === "risk") renderRisk();
    else if (S.tab === "demo") renderDemo();
    else if (S.tab === "report" && CR.charts.main) { crSetMainData(); crDrawChart(true); crRefresh(); }
    if (S.sel) { detail.drawChart(); detail.refresh(); }
  };
  tzBtn();

  window.addEventListener("hashchange", () => {
    const m = location.hash.match(/coin=(\w+)/);
    if (!m && S.sel) detail.close();
    else if (m && S.coins.has(m[1] + "USDT") && S.sel !== m[1] + "USDT") detail.open(m[1] + "USDT");
  });
}

async function boot() {
  wire(); render.status(); render.badge(); render.header();
  {
    const mp = $("#modepill");
    if (mp) { mp.textContent = FUTM ? "FUTURES" : "SPOT"; mp.classList.add(FUTM ? "fut" : "spotm"); mp.onclick = () => setTab("risk"); }
    document.title = (FUTM ? "Futures · " : "Spot · ") + document.title.replace(/^(Futures|Spot) · /, "");
  }
  setInterval(() => render.header(), 1000);
  for (let attempt = 1; ; attempt++) {
    try {
      $("#loadmsg").textContent = "Loading the top 50 coins from Binance…";
      await loadUniverse(); break;
    } catch (e) {
      console.warn("universe load failed", e);
      $("#loadmsg").innerHTML = `Could not reach Binance (${esc(e.message || "network error")}). Retrying in ${Math.min(30, 5 * attempt)} s…<br><span class="note">If Binance is blocked on your network, try mobile data or a VPN.</span>`;
      await new Promise(r => setTimeout(r, Math.min(30000, 5000 * attempt)));
    }
  }
  const syms = S.uni.map(s => S.coins.get(s)); let done = 0;
  await pool(syms, 6, async c => { try { await loadCandles(c); } finally { $("#loadmsg").textContent = `Loading 5m candles ${++done} / ${syms.length}…`; } });
  if (S.scanTf !== "5m") await pool(syms, 4, c => loadScanTF(c, S.scanTf));
  spotWS.open(); futWS.open();
  await Promise.all([loadFunding(), loadFundInfo()]);
  recompute(); for (const c of S.rows) evalCoin(c, false);
  S.ready = true; $("#loading").style.display = "none"; $("#v-scanner-body").style.display = ""; render.scanner();
  pool(syms, 3, loadOI).then(() => { recompute(); if (S.tab === "scanner") render.scanner(); });
  const m = location.hash.match(/coin=(\w+)/); if (m && S.coins.has(m[1] + "USDT")) detail.open(m[1] + "USDT");

  setInterval(() => { recompute(); if (document.hidden) return; if (S.tab === "scanner" && !S.sel) render.scanner(); if (S.sel) detail.refresh(); }, 3000);
  setInterval(async () => { try { const { fresh, changed } = await loadUniverse(); await pool(fresh, 4, loadCandles); if (S.scanTf !== "5m") await pool(fresh, 4, c => loadScanTF(c, S.scanTf)); await pool(fresh, 3, loadOI); if (changed) spotWS.restart(); } catch { } }, 600000);

  setInterval(() => pool(S.uni.map(s => S.coins.get(s)), 3, loadOI), 300000);
  setInterval(loadFunding, 600000);
  setInterval(() => { spotWS.watchdog(30000); futWS.watchdog(90000); const detWS = getDetWS(); if (detWS) detWS.watchdog(30000); }, 10000);
  setInterval(() => { const d0 = Math.floor(Date.now() / DAY) * DAY; pool(S.uni.map(s => S.coins.get(s)).filter(c => c?.pivDay && c.pivDay !== d0),4,c => loadCandles(c)); }, 60000);
  setInterval(() => { if (!liqDirty) return; clearLiqDirty(); if (S.tab === "liq") render.liq(); render.liqMini(); }, 1000);
  setInterval(() => { const reset = rollRiskDay(); if (S.tab === "risk" && !document.hidden) { if (reset) renderRisk(); else renderRiskList(); } }, 5000);
  setInterval(loadTrend, 3600000);

  let dmHiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { dmHiddenAt = Date.now(); dmSave(); }
    else {
      if (!spotWS.ws || spotWS.ws.readyState > 1) spotWS.restart();
      if (!futWS.ws || futWS.ws.readyState > 1) futWS.restart();
      if (DM.open.length && Date.now() - dmHiddenAt > 20000) dmCatchUp("reopen");
    }
  });
  window.addEventListener("pagehide", dmSave);
  setInterval(() => { if (!document.hidden) dmTick(); }, 1000);
  setInterval(() => { for (const t of DM.open) if (t.fut && !t.pendingExit && Date.now() >= (t.nextF || 0)) dmFunding(t); dmRetryFunding(); }, 60000);
  setInterval(() => { if (!document.hidden && DM.open.length) { dmSave(); const dmStream = getDmStream(); if (!dmStream || !dmStream.ws || dmStream.ws.readyState !== 1 || Date.now() - dmStream.last > 15000 || DM.open.some(t=>t.dataPending || Date.now()-(t.lastEventAt||t.chk||t.t0)>90000)) dmCatchUp("catchup"); } }, 30000);
}

loadTrend();
initializeDemoRates();
if (DM.open.length) dmCatchUp("reopen").then(dmSync); else dmSync();
window.DM = DM;
boot();
