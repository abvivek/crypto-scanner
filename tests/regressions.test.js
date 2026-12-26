import test from "node:test";
import assert from "node:assert/strict";
import { OB } from "../js/ob.js";
import { S, RK, DM, CR, TREND, XI, DAY, tzDay, rollRiskDay, esc } from "../js/state.js";
import { riskCheckF, riskCheckSpot, execRates } from "../js/risk.js";
import { scannerStreams, fetchMissingCandles, resolveSym } from "../js/net.js";
import { ingestScannerKline, tradeCheck, validDiscordWebhook } from "../js/scanner.js";
import { dmStep, dmCalc, dmCatchUp, dmBackfill, dmFinish, dmRetryFunding, dmMsg } from "../js/demo.js";
import { resetReportData, crAnalyze, crSelectTimeframe, reportStreamNames } from "../js/report.js";
import { runReplay } from "../js/tm.js";

const filter = { sym:"BTCUSDT", step:.001, minQty:.001, minNotional:5, maxQty:10000 };
function riskSettings() {
  Object.assign(RK,{acct:200,riskPct:1,maxPosPct:25,maxOpen:3,dailyLossPct:3,fee:.05,maker:.02,slip:.02,exec:"taker",minRR:1.5,maxFeeShare:25,tgt:2,lev:5,maxLev:20,mmode:"isolated",liqBuf:1.5,openNow:0,todayPnl:0,pnlDay:tzDay()});
}
const candle=(t,p=100)=>[t,p,p+.5,p-.5,p,1000,600];
const binance=(t,o,h,l,c)=>[t,o,h,l,c,0,0,1000,0,0,600];
const frame=300000;
const recent=(tf,n)=>Array.from({length:n},(_,i)=>candle(Math.floor(Date.now()/tf)*tf-(n-i)*tf));
const mkTrade=(extra={})=>{
  const t0=Math.floor((Date.now()-3600000)/60000)*60000;
  return {id:1,sym:"BTCUSDT",side:"bull",entry:100,stop:99,stop0:99,target:105,qty:10,qty0:10,notional:1000,hi:100,lo:100,last:100,exec:"taker",t0,chk:t0,src:"test",fut:true,lev:5,margin:200,liq:80,mmode:"isolated",fund:0,fundAt:t0,...extra};
};

test("risk rejects wrong-side and invalid prices; both markets size with fees included",()=>{
  riskSettings();
  for (const fn of [riskCheckF,riskCheckSpot]) {
    const call=(side,e,s,t)=>fn(side,e,s,t,filter,"BTCUSDT");
    for (const args of [["bull",100,99,98],["bear",100,101,102],["bull",100,101,102],["bull",100,99,Infinity],["bull",0,0,1]]) assert.equal(call(...args).verdict,"Blocked");
    const rc=call("bull",100,99,102);
    assert.equal(rc.verdict,"OK");
    assert.ok(rc.lossAtStop<=rc.riskUsd+1e-9);
    assert.ok(rc.qty>0 && rc.qty<=2);
  }
  assert.equal(riskCheckF("bull",100,99,102,null,"BTCUSDT").verdict,"Unverified");
  RK.riskPct=0;
  assert.equal(riskCheckF("bull",100,99,102,null,"BTCUSDT").verdict,"Blocked");
  riskSettings();
});

test("daily risk limits roll over without page reload",()=>{
  riskSettings();
  RK.pnlDay="2000-01-01"; RK.todayPnl=-100;
  assert.equal(riskCheckF("bull",100,99,102,filter,"BTCUSDT").verdict,"OK");
  assert.equal(RK.todayPnl,0);
  RK.todayPnl=-2;
  assert.equal(rollRiskDay(),false); assert.equal(RK.todayPnl,-2);
  riskSettings();
});

test("tradeable filter fails closed for missing or stale BTC trend",()=>{
  riskSettings(); XI.set("BTCUSDT",filter);
  const c={sym:"BTCUSDT",ev:{plan:{entry:100,stop:99,risk:1},want:"bull",state:"Confirmed bullish reversal"}};
  const saved={...TREND};
  TREND.on=null; assert.equal(tradeCheck(c).ok,false);
  assert.equal(tradeCheck(c).rc.verdict,"Unverified");
  TREND.on=true; TREND.day=0; assert.equal(tradeCheck(c).ok,false);
  TREND.day=Math.floor(Date.now()/DAY)*DAY-DAY;
  assert.equal(tradeCheck(c).ok,true);
  XI.delete("BTCUSDT"); assert.equal(tradeCheck(c).rc.verdict,"Unverified");
  Object.assign(TREND,saved);
});

test("scanner subscribes to and logs higher-timeframe closed candles exactly once",async()=>{
  const prev=OB.evaluate, saved={uni:S.uni,coins:S.coins,scanTf:S.scanTf,ready:S.ready,log:S.log,alerted:S.alerted,alertTradeable:S.alertTradeable,logInfo:S.logInfo};
  try {
    S.scanTf="15m"; S.uni=["BTCUSDT"]; S.coins=new Map(); S.log=[]; S.alerted=new Set(); S.alertTradeable=false; S.logInfo=true; S.ready=true;
    const step=900000, k=recent(step,65); const newest=k.pop();
    const c={sym:"BTCUSDT",base:"BTC",sector:"L1",k5:recent(frame,100),live:candle(Math.floor(Date.now()/frame)*frame),tfK:{"15m":k},tfLive:{},last:102,chg24:1,oiChg:1,qv24:1000,avgQv:1000};
    S.coins.set(c.sym,c);
    assert.ok(scannerStreams().includes("btcusdt@kline_15m"));
    assert.ok(scannerStreams().includes("btcusdt@kline_5m"));
    OB.evaluate=(bars,want)=>({state:"Confirmed bullish reversal",want,detail:"test",plan:{entry:100,stop:99,risk:1,t2:102,t46:104.6},confirmedNow:{t:bars.at(-1)[0]}});
    await ingestScannerKline(c,"15m",newest,true);
    await ingestScannerKline(c,"15m",newest,true);
    assert.equal(S.log.length,1); assert.equal(S.log[0].tf,"15m"); assert.equal(S.log[0].level,"alert");
  } finally { OB.evaluate=prev; Object.assign(S,saved); }
});

test("scanner repairs a reconnect gap before adding the closed bar",async()=>{
  const from=Math.floor(Date.now()/frame)*frame-frame*4;
  const c={sym:"GAPUSDT",k5:[candle(from)],live:null};
  const calls=[];
  await ingestScannerKline(c,"5m",candle(from+2*frame),true,{fetchMissing:async(sym,tf,start,end)=>{calls.push([start,end]); return [candle(start)];}});
  assert.deepEqual(calls,[[from+frame,from+2*frame]]);
  assert.deepEqual(c.k5.map(k=>k[0]),[from,from+frame,from+2*frame]);
  assert.equal(c.gaps.has("5m"),false);
});

test("scanner buffers live messages during repair and refuses incomplete history",async()=>{
  const from=Math.floor(Date.now()/frame)*frame-frame*6;
  const c={sym:"BUFFERUSDT",k5:[candle(from)]};
  let release;
  const first=ingestScannerKline(c,"5m",candle(from+2*frame),true,{fetchMissing:async()=>new Promise(r=>release=r)});
  const second=ingestScannerKline(c,"5m",candle(from+3*frame),false);
  release([candle(from+frame)]); await Promise.all([first,second]);
  assert.equal(c.k5.at(-1)[0],from+2*frame); assert.equal(c.live[0],from+3*frame);
  const d={sym:"BADGAPUSDT",k5:[candle(from)]};
  await ingestScannerKline(d,"5m",candle(from+2*frame),true,{fetchMissing:async()=>[]});
  assert.equal(d.k5.length,1); assert.equal(d.gaps.has("5m"),true);
});

test("gap REST loader validates exact open times",async()=>{
  const from=300000;
  const good=await fetchMissingCandles("BTCUSDT","5m",from,from+2*frame,async()=>[binance(from,100,101,99,100),binance(from+frame,100,101,99,100)]);
  assert.equal(good.length,2);
  await assert.rejects(()=>fetchMissingCandles("BTCUSDT","5m",from,from+2*frame,async()=>[binance(from+frame,100,101,99,100)]),/Non-contiguous/);
});

test("demo funding before partial exit uses original quantity and does not replay completed bars",async()=>{
  riskSettings(); DM.partial=true; DM.be=false; DM.closed=[];
  const t=mkTrade(); DM.open=[t];
  await dmCatchUp("reopen",{spotFn:async()=>[
    binance(t.t0,100,100.5,99.5,100),
    binance(t.t0+60000,100.5,102.5,100.5,102),
    binance(t.t0+120000,102,105,101,105)
  ],futFn:async()=>[{fundingTime:t.t0+30000,fundingRate:.001,markPrice:100}]});
  assert.equal(DM.closed[0].fund,1);
  assert.equal(DM.closed[0].qty,5);
  const replay=mkTrade(); DM.open=[replay]; DM.closed=[];
  dmStep(replay,102,102.5,99.5,replay.t0+119999);
  replay.chk=replay.t0+120000;
  await dmBackfill(replay,"reopen",{spotFn:async()=>[binance(replay.t0+60000,100,102.5,99.5,102)]});
  assert.equal(DM.open.length,1); assert.equal(DM.closed.length,0);
  DM.open=[]; DM.partial=false;
});

test("demo intrabar cumulative lows cannot trigger a newly moved stop",()=>{
  const t0=Math.floor(Date.now()/60000)*60000, t=mkTrade({t0,chk:t0,fut:false,lastEventAt:t0});
  DM.open=[t]; DM.closed=[]; DM.partial=true;
  dmMsg({e:"aggTrade",s:t.sym,p:102.1,T:t0+1000});
  assert.equal(t.stop,100);
  dmMsg({e:"kline",s:t.sym,k:{i:"1m",t:t0,T:t0+59999,x:false,c:102.1,h:102.5,l:99.5}});
  assert.equal(DM.open.length,1); assert.equal(DM.closed.length,0);
  DM.open=[]; DM.partial=false;
});

test("demo freezes execution rates and fills gaps at the observed price",()=>{
  riskSettings(); const t=mkTrade(); DM.open=[t];
  const before=dmCalc(t,102,"Target hit").net;
  RK.fee=1; assert.equal(dmCalc(t,102,"Target hit").net,before);
  assert.equal(dmStep(t,90,90,90,t.t0+1000).exitPx,90);
  const short=mkTrade({side:"bear",stop:101,stop0:101,target:95,liq:120}); DM.open=[short];
  assert.equal(dmStep(short,110,110,110,short.t0+1000).exitPx,110);
  DM.open=[]; riskSettings();
});

test("live/demo manual finish settles funding and retries missing funding explicitly",async()=>{
  riskSettings(); DM.closed=[]; const t=mkTrade(); DM.open=[t];
  await dmFinish(t,102,"Closed by you",t.t0+120000,"manual",{futFn:async()=>[
    {fundingTime:t.t0+60000,fundingRate:.001,markPrice:100},
    {fundingTime:t.t0+180000,fundingRate:.001,markPrice:100}
  ]});
  assert.equal(DM.closed[0].fund,1); assert.equal(DM.closed[0].fundingPending,false);
  const t2=mkTrade(); DM.open=[t2]; DM.closed=[];
  await dmFinish(t2,102,"Closed by you",t2.t0+120000,"manual",{futFn:async()=>{throw Error("offline");}});
  assert.equal(DM.closed[0].fundingPending,true);
  DM.closed[0].nextF=0;
  await dmRetryFunding({futFn:async()=>[{fundingTime:t2.t0+60000,fundingRate:.001,markPrice:100}]});
  assert.equal(DM.closed[0].fund,1); assert.equal(DM.closed[0].fundingPending,false);
});

test("coin report clears stale symbol price and timeframe selection keeps all subscriptions",()=>{
  CR.livePx=100000; CR.A={}; CR.rank=1; CR.sym="TESTUSDT";
  resetReportData(); CR.k["5m"]=recent(frame,70).map(k=>[...k.slice(0,4),5,1000,600]);
  assert.equal(crAnalyze().px,5);
  assert.equal(CR.A,null); assert.equal(CR.rank,null);
  const ws={}; CR.ws=ws; CR.timers=[123];
  assert.equal(crSelectTimeframe("1h"),true);
  assert.equal(CR.ws,ws); assert.deepEqual(CR.timers,[123]);
  for (const tf of ["5m","15m","1h","4h","1d"]) assert.ok(reportStreamNames("TESTUSDT").includes("testusdt@kline_"+tf));
  CR.ws=null; CR.timers=[];
});

test("replay filters candidates before no-overlap scheduling",()=>{
  const old=OB.entrySignals, day=Math.floor(Date.now()/DAY)*DAY;
  const k=Array.from({length:40},(_,i)=>candle(day+(i-20)*frame));
  const saved=TREND.hist; TREND.hist=new Map([[day-DAY,{on:false}],[day,{on:true}]]);
  try {
    OB.entrySignals=()=>[18,21].map(i=>({side:"bull",m:i,t:k[i][0],entry:100,stop:99,risk:1}));
    const result=runReplay(k,{side:"bull",tf:"5m",mode:"ob",fee:0,slip:0,N:5,rr:2,trendF:"on",noOverlap:true});
    assert.equal(result.trades.length,1); assert.equal(result.trades[0].t,k[21][0]); assert.equal(result.skipped,0);
  } finally { OB.entrySignals=old; TREND.hist=saved; }
});

test("symbol resolution rejects markup and Discord webhook requests use approved HTTPS hosts",()=>{
  assert.equal(resolveSym("<img src=x>"),null);
  assert.equal(resolveSym("BTC/USDT"),"BTCUSDT");
  assert.equal(esc("<'\"&>"),"&lt;&#39;&quot;&amp;&gt;");
  for(const url of ["http://discord.com/api/webhooks/1/token","https://discord.com.evil.example/api/webhooks/1/token","https://discord.com@evil.example/api/webhooks/1/token","https://discord.com/other"]) assert.equal(validDiscordWebhook(url),false);
  assert.equal(validDiscordWebhook("https://discord.com/api/webhooks/1/token"),true);
});
