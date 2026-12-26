import { DAY, setOBEnv } from "./ob.js";
export { DAY };

const hasDoc = typeof document !== "undefined";
const hasLS = typeof localStorage !== "undefined";

export const $ = (s, el = hasDoc ? document : null) => (el ? el.querySelector(s) : null);
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const UNIVERSE_N = 50;
export const TOP = 20;
export const TZ_OPTS = ["ist", "utc", "local"];

export const LS = {
  get(k, d) {
    if (!hasLS) return d;
    try { const v = localStorage.getItem("obs." + k); return v === null ? d : JSON.parse(v); } catch { return d; }
  },
  set(k, v) {
    if (!hasLS) return;
    try { localStorage.setItem("obs." + k, JSON.stringify(v)); } catch { }
  }
};

export let TZ = (() => { const v = LS.get("tz", "ist"); return TZ_OPTS.includes(v) ? v : "ist"; })();
export function setTZ(v) { TZ = TZ_OPTS.includes(v) ? v : "ist"; LS.set("tz", TZ); }
export function cycleTZ() { setTZ(TZ_OPTS[(TZ_OPTS.indexOf(TZ) + 1) % TZ_OPTS.length]); return TZ; }
export const tzOff = (ms = Date.now()) => TZ === "utc" ? 0 : TZ === "local" ? -new Date(ms).getTimezoneOffset() * 60000 : 19800000;
export const tzLbl = () => TZ === "utc" ? "UTC" : TZ === "local" ? "Local" : "IST";

export const SPOT_REST = ["https://api.binance.com", "https://data-api.binance.vision", "https://api1.binance.com", "https://api2.binance.com"];
export const FUT_REST = ["https://fapi.binance.com"];
export const SPOT_WS0 = ["wss://stream.binance.com:9443", "wss://stream.binance.com:443", "wss://data-stream.binance.vision"];
export const MODE = LS.get("mode", "fut") === "spot" ? "spot" : "fut";
export const FUTM = MODE === "fut";
export const FUT_WS_MKT = ["wss://fstream.binance.com/market", "wss://fstream.binance.com:443/market"];
export const FUT_WS_PUB = ["wss://fstream.binance.com/public", "wss://fstream.binance.com:443/public"];
export const SPOT_WS = FUTM ? FUT_WS_MKT : SPOT_WS0;
export const FUT_WS = ["wss://fstream.binance.com/market", "wss://fstream.binance.com"];

export const STABLES = new Set("USDC FDUSD TUSD USDP DAI BUSD EUR AEUR EURI USD1 PYUSD USDE RLUSD XUSD BFUSD USDS GBP TRY BRL FRAX LUSD USTC UST GUSD SUSD PAX USDD U".split(" "));
export const WRAPPED = new Set("WBTC WBETH BETH STETH BNSOL WSTETH".split(" "));
export const NON_CRYPTO = new Set("XAUT PAXG SOXLB SNDKB MSTRB CRCLB NVDAB TSLAB AAPLB COINB HOODB SPYB QQQB".split(" "));
export const SECTORS = {
  "L1": "BTC ETH SOL ADA AVAX DOT TRX TON NEAR APT SUI SEI ATOM ALGO ICP HBAR ETC KAS EGLD FTM S INJ TIA HYPE BERA XTZ EOS VET IOTA NEO KAIA FLOW MINA QTUM ZEC XMR DASH",
  "L2": "ARB OP POL MATIC STRK IMX MNT ZK METIS MANTA BLAST LINEA SCR TAIKO",
  "DeFi": "UNI AAVE LINK MKR SKY CRV COMP SNX LDO PENDLE JUP RAY CAKE DYDX GMX SUSHI 1INCH ENA ETHFI ONDO MORPHO EIGEN JTO PYTH RUNE THOR AERO QNT",
  "AI": "FET TAO RENDER WLD AR GRT AI16Z VIRTUAL ARKM IO NMR OCEAN AGIX THETA FIL KAITO",
  "Meme": "DOGE SHIB PEPE BONK WIF FLOKI TRUMP PNUT BOME MEME NEIRO TURBO PENGU POPCAT MOG BRETT 1000SATS ORDI DOGS PUMP FARTCOIN SPX ANIME",
  "Exchange": "BNB OKB CRO LEO GT KCS",
  "Payments": "XRP XLM LTC BCH XEC",
  "Gaming": "AXS SAND MANA GALA APE ENJ ILV BEAMX MAGIC PIXEL YGG",
};
export const SECTOR_OF = {};
for (const [k, v] of Object.entries(SECTORS)) for (const b of v.split(" ")) if (!SECTOR_OF[b]) SECTOR_OF[b] = k;
export const SECTOR_ORDER = ["L1", "L2", "DeFi", "AI", "Meme", "Exchange", "Gaming", "Payments", "Other"];

export const TFMS = { "1m": 60000, "5m": 300000, "15m": 900000, "1h": 3600000, "4h": 14400000, "1d": DAY };
export const TF_N = { "1m": 240, "5m": 288, "15m": 96, "1h": 48, "4h": 42, "1d": 30 };
export const CR_TFS = Object.keys(TFMS);
export const TFMS2 = TFMS;
export const REPORT_MODES = {
  Scalping: { frames: ["1m", "5m", "15m"], start: "1m", oi: 15 },
  Intraday: { frames: ["5m", "15m", "1h", "4h"], start: "5m", oi: 60 },
  Swing: { frames: ["1h", "4h", "1d"], start: "1h", oi: 240 }
};

export const S = {
  coins: new Map(), uni: [], fut: new Set(), info: new Map(), tab: "scanner",
  filter: LS.get("filter", "all"), sort: LS.get("sort", "score"), q: "", scanTf: ["5m", "15m", "1h"].includes(LS.get("scanTf", "5m")) ? LS.get("scanTf", "5m") : "5m",
  watch: new Set(LS.get("watch", [])), theme: LS.get("theme", "dark"),
  notify: LS.get("notify", false), sound: LS.get("sound", false), logInfo: LS.get("logInfo", true),
  alertTradeable: LS.get("alertTradeable", false),
  webhook: { url: "", tgToken: "", tgChat: "" },
  log: LS.get("log", []), liq: [],
  conn: { spot: "wait", fut: "wait", rest: "wait", detail: "off" },
  lastMsg: 0, lastUpd: 0, ready: false, sel: null, tf: "5m",
  alerted: new Set(LS.get("alerted", [])), btv: "1:2",
  rows: null, bull: [], bear: [], sectors: [], N: 0,
};
if (hasDoc) document.documentElement.dataset.theme = S.theme;
// Webhook URLs and bot tokens are credentials. Do not persist them across reloads.
if (hasLS) { try { localStorage.removeItem("obs.webhook"); } catch { } }

/* ---------------- formatting ---------------- */
export const tzNow = () => new Date(Date.now() + tzOff()).toISOString().slice(11, 19);
export const hm = ms => new Date(ms + tzOff(ms)).toISOString().slice(11, 16);
export const hms = ms => new Date(ms + tzOff(ms)).toISOString().slice(11, 19);
export const dmh = ms => { const d = new Date(ms + tzOff(ms)); return `${d.getUTCDate()} ${"Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[d.getUTCMonth()]} ${d.toISOString().slice(11, 16)}`; };
export const tzDay = () => new Date(Date.now() + tzOff()).toISOString().slice(0, 10);
export const pct = (v, d = 2) => v === null || v === undefined || !isFinite(v) ? "–" : `${v > 0 ? "+" : ""}${v.toFixed(d)}%`;
export const cls = v => v === null || v === undefined || !isFinite(v) ? "" : v >= 0 ? "up" : "dn";
export const usd = v => { if (v === null || v === undefined || !isFinite(v)) return "–"; const a = Math.abs(v), s = v < 0 ? "-" : ""; return a >= 1e9 ? `${s}$${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${s}$${(a / 1e3).toFixed(0)}K` : `${s}$${a.toFixed(0)}`; };
export function px(c, v) { if (v === null || v === undefined || !isFinite(v)) return "–"; const d = c && c.dec !== undefined ? c.dec : (Math.abs(v) >= 100 ? 2 : Math.abs(v) >= 1 ? 4 : 6); return Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }); }
export const baseOf = s => s.replace(/USDT$/, "");
export const cssv = n => (hasDoc ? getComputedStyle(document.documentElement).getPropertyValue(n).trim() : "");
export const fR = (x, d = 2) => x === null || x === undefined || !isFinite(x) ? "–" : `${x > 0 ? "+" : ""}${x.toFixed(d)}R`;
export const money = (v, d = 2) => v === null || v === undefined || !isFinite(v) ? "–" : `${v < 0 ? "-" : ""}$${Math.abs(v).toFixed(d)}`;
export const pctl = (sorted, p) => { if (!sorted.length) return NaN; const i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo); };

/* ---------------- risk, futures, trend, module states ---------------- */
export const RISK_KEY = FUTM ? "riskF" : "risk";
export const RISK_DEF = FUTM
  ? { acct: 200, riskPct: 1, maxPosPct: 25, maxOpen: 3, dailyLossPct: 3, fee: 0.05, maker: 0.02, slip: 0.02, exec: "taker", minRR: 1.5, maxFeeShare: 25, tgt: 2, lev: 5, maxLev: 20, mmode: "isolated", liqBuf: 1.5, openNow: 0, todayPnl: 0, pnlDay: "" }
  : { acct: 200, riskPct: 1, maxPosPct: 25, maxOpen: 3, dailyLossPct: 3, fee: 0.075, slip: 0.02, exec: "taker", minRR: 1.5, maxFeeShare: 25, tgt: 2, openNow: 0, todayPnl: 0, pnlDay: "" };
export const RK = (() => {
  const shared = {};
  if (FUTM && !LS.get("riskF", null)) {
    const o = LS.get("risk", {});
    for (const k of ["acct", "riskPct", "maxOpen", "dailyLossPct", "minRR", "maxFeeShare", "tgt", "exec", "openNow", "todayPnl", "pnlDay"]) if (o[k] !== undefined) shared[k] = o[k];
  }
  return Object.assign({}, RISK_DEF, shared, LS.get(RISK_KEY, {}));
})();
export const saveRisk = () => LS.set(RISK_KEY, RK);
export function rollRiskDay(day = tzDay()) {
  if (RK.pnlDay === day) return false;
  RK.todayPnl = 0; RK.pnlDay = day; saveRisk(); return true;
}
rollRiskDay();

export const FUND = new Map();
export const FINT = new Map();
export const XI = new Map();
export const TREND = { on: null, close: null, sma: null, day: null, hist: new Map() };
const savedMode = LS.get("crMode", "Intraday");
const reportMode = Object.hasOwn(REPORT_MODES, savedMode) ? savedMode : "Intraday";
const savedFrame = LS.get("crTf", null);
export const CR = { mode: reportMode, sym: LS.get("crSym", "BTCUSDT"), tf: CR_TFS.includes(savedFrame) ? savedFrame : REPORT_MODES[reportMode].start, gen: 0, k: {}, btc: {}, depth: null, book: null, tape: [], fut: null, t24: null, rank: null, nUsdt: 0, ws: null, timers: [], charts: {}, last: {}, asOf: 0, loading: false, err: null, rankAt: 0, allT: null, _ac: null };
export const TM = { f: Object.assign({ sym: "BTCUSDT", tf: "5m", side: "bull", mode: "ob", rr: 2, n: 5000, N: 288, stopPct: 0.5, tgtPct: 1, noOverlap: true, trendF: "all", deltaConfirm: false, emaAlign: false, minStopPct: 0, entry: "", stop: "", target: "" }, LS.get("tm", {})), res: null, busy: false, from: null };

export const DM_DEF = { start: 200, open: [], closed: [], be: false, pin: true, partial: false, seq: 1 };
export const DM_KEY = FUTM ? "demoF" : "demo";
export const DM = Object.assign({}, DM_DEF, LS.get(DM_KEY, null) || (FUTM ? LS.get("demo", {}) : {}));
export const dmSave = () => LS.set(DM_KEY, { start: DM.start, open: DM.open, closed: DM.closed, be: DM.be, pin: DM.pin, partial: DM.partial, seq: DM.seq });

export const DEMO_TAG = `<span class="pill demo" title="Paper trade: simulated in this browser only. Nothing is sent to Binance.">DEMO · no real money</span>`;
export const demoBtn = (sym, side, p, src, cls2) => `<button class="tmbtn demob ${esc(cls2 || "")}" data-demo="${esc(sym)}" data-side="${side === "bear" ? "bear" : "bull"}"${p ? ` data-entry="${esc(p.entry)}" data-stop="${esc(p.stop)}"` : ""} data-src="${esc(src || "")}" title="Paper-trade this (DEMO, no real money)">▶ Demo</button>`;

let actx = null;
export function beep() {
  if (typeof window === "undefined") return;
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.18].forEach((d, i) => {
      const o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = i ? 1046 : 784;
      g.gain.setValueAtTime(0.0001, actx.currentTime + d);
      g.gain.exponentialRampToValueAtTime(0.25, actx.currentTime + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + d + 0.16);
      o.connect(g).connect(actx.destination); o.start(actx.currentTime + d); o.stop(actx.currentTime + d + 0.18);
    });
  } catch { }
}

export function toast(html) {
  if (!hasDoc) return;
  const box = $("#toast"); if (!box) return;
  const d = document.createElement("div"); d.innerHTML = html; box.prepend(d);
  setTimeout(() => d.remove(), 9000);
}

/* Hook registry so lower modules can trigger status/tab updates without circular imports */
export const hooks = {
  renderStatus: () => {},
  onSpot: () => {},
  onFut: () => {},
  setTab: () => {},
};

setOBEnv({ tzOff, tzLbl });
