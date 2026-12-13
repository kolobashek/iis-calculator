const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../portfolio-quotes.js'),'utf8');
const block=rows=>({columns:rows.length?Object.keys(rows[0]):[],data:rows.map(Object.values)});
const board=(securities,marketdata=[])=>({securities:block(securities),marketdata:block(marketdata)});
const stock={SECID:'SBER',ISIN:'RU0009029540',CURRENCYID:'SUR',PREVPRICE:300,PREVDATE:'2026-12-11'};
const bond={SECID:'SU26238RMFS4',ISIN:'RU000A1038V6',CURRENCYID:'SUR',FACEUNIT:'SUR',FACEVALUE:1000,FACEVALUEONSETTLEDATE:800,ACCRUEDINT:20,SETTLEDATE:'2026-12-15',PREVPRICE:95,PREVDATE:'2026-12-11'};
const market={SECID:'SBER',LAST:310.25,SYSTIME:'2026-12-13 12:45:00'};
function client(handler,timerScale=1){
  const calls=[];
  const context=vm.createContext({URLSearchParams,AbortController,setTimeout:(fn,delay)=>setTimeout(fn,delay*timerScale),clearTimeout,fetch:async(url,options)=>{
    calls.push({url,options});
    const data=await handler(url,options);
    return {ok:true,status:200,json:async()=>data};
  }});
  vm.runInContext(source,context);
  return {api:context.PortfolioQuotes,calls};
}
const snapshotHandler=url=>url.includes('/shares/')?board([stock],[market]):board([bond]);

test('shares/funds use RUB unit quotes and exact local ticker/ISIN matching',async()=>{
  const {api,calls}=client(snapshotHandler);
  const result=await api.refresh([{symbol:' sber ',type:'stock',quantity:50},{isin:'RU0009029540',type:'fund'},{symbol:'UNKNOWN',type:'stock'},{name:'Сбербанк',type:'stock'}]);
  assert.equal(result.length,4);
  assert.equal(result[0].price,310.25);assert.equal(result[1].price,310.25);
  assert.equal(result[0].asOf,'2026-12-13T12:45:00+03:00');
  assert.equal(result[2],null);assert.equal(result[3],null);
  assert.equal(calls.length,1);
});

test('requests use fixed board URLs and do not send holdings or credentials',async()=>{
  const {api,calls}=client(snapshotHandler);
  await api.refresh([{symbol:'SBER',isin:'RU0009029540',name:'private-name',quantity:987654,value:123456,price:200,type:'stock'},{symbol:'private-id',type:'bond'}]);
  assert.equal(calls.length,3);
  for(const call of calls){
    const url=new URL(call.url);
    assert.equal(url.origin,'https://iss.moex.com');
    assert.ok(!/SBER|RU0009029540|private|987654|123456/.test(call.url));
    assert.equal(call.options.credentials,'omit');assert.equal(call.options.referrerPolicy,'no-referrer');
    assert.equal(call.options.method,'GET');assert.equal(call.options.body,undefined);
    assert.equal(call.options.mode,'cors');
  }
});

test('bonds convert percent of settlement nominal plus accrued interest',async()=>{
  const {api}=client(snapshotHandler);
  const result=await api.refresh([{isin:bond.ISIN,type:'bond'}]);
  assert.equal(result[0].price,780);
  assert.equal(result[0].asOf,'2026-12-11');
  assert.match(result[0].source,/предыдущая торговая цена/);
  assert.match(result[0].source,/НКД на 2026-12-15/);
});

test('missing settlement nominal uses face value; missing accrued interest is explicit',async()=>{
  const missing={...bond,FACEVALUEONSETTLEDATE:null,ACCRUEDINT:null};
  const {api}=client(()=>board([missing]));
  const result=await api.refresh([{symbol:bond.SECID,type:'bond'}]);
  assert.equal(result[0].price,950);assert.match(result[0].source,/без НКД/);
});

test('foreign currency or FX-denominated bonds are not mislabeled RUB',async()=>{
  for(const overrides of [{CURRENCYID:'USD'},{FACEUNIT:'USD'},{FACEVALUEONSETTLEDATE:0},{FACEVALUE:0,FACEVALUEONSETTLEDATE:null}]){
    const {api}=client(()=>board([{...bond,...overrides}]));
    assert.equal((await api.refresh([{isin:bond.ISIN,type:'bond'}]))[0],null);
  }
});

test('absent/invalid quotes never fall back to local portfolio cost',async()=>{
  for(const overrides of [{PREVPRICE:null},{PREVPRICE:0},{PREVPRICE:-2},{PREVPRICE:Infinity},{PREVDATE:'0000-00-00'}]){
    const {api}=client(()=>board([{...stock,...overrides}],[{...market,LAST:null}]));
    assert.equal((await api.refresh([{symbol:'SBER',price:123,value:123000,quantity:1000}]))[0],null);
  }
});

test('LAST without quote timestamp falls back to dated previous trading price',async()=>{
  const {api}=client(()=>board([stock],[{...market,SYSTIME:null}]));
  const [quote]=await api.refresh([{symbol:'SBER',type:'stock'}]);
  assert.equal(quote.price,300);assert.equal(quote.asOf,'2026-12-11');
});

test('one unavailable board does not discard successful prices',async()=>{
  const {api}=client(url=>{if(url.includes('/bonds/'))throw Error('Network failed');return board([stock],[market]);});
  const result=await api.refresh([{symbol:'SBER',type:'stock'},{isin:bond.ISIN,type:'bond'}]);
  assert.equal(result[0].price,310.25);assert.equal(result[1],null);
});

test('malformed/server error data yields null entries without fabricated prices',async()=>{
  const {api}=client(()=>({error:'Unavailable'}));
  assert.equal((await api.refresh([{symbol:'SBER'}]))[0],null);
  const {api:broken}=client(()=>{throw Error('403');});
  assert.equal((await broken.refresh([{symbol:'SBER'}]))[0],null);
});

test('already aborted refresh rejects before network requests',async()=>{
  const {api,calls}=client(snapshotHandler);const controller=new AbortController();controller.abort();
  await assert.rejects(api.refresh([{symbol:'SBER'}],{signal:controller.signal}),{name:'AbortError'});
  assert.equal(calls.length,0);
});

test('abort during fetch rejects and cancels all in-flight endpoints',async()=>{
  let aborted=0;
  const {api}=client((_,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{aborted++;reject(Error('aborted'));},{once:true})));
  const controller=new AbortController();
  const pending=api.refresh([{symbol:'SBER',type:'stock'},{isin:bond.ISIN,type:'bond'}],{signal:controller.signal});
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});assert.equal(aborted,3);
});

test('timeout preserves completed boards and returns missing entries for stalled ones',async()=>{
  const {api}=client((url,{signal})=>url.includes('/shares/')?board([stock],[market]):new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('timeout')),{once:true})),.001);
  const result=await api.refresh([{symbol:'SBER',type:'stock'},{isin:bond.ISIN,type:'bond'}]);
  assert.equal(result[0].price,310.25);assert.equal(result[1],null);
});

test('empty/no-identifiers makes no request and wrong type does not match another market',async()=>{
  const {api,calls}=client(snapshotHandler);
  assert.equal((await api.refresh([])).length,0);
  assert.equal((await api.refresh([{name:'Sberbank'}]))[0],null);assert.equal(calls.length,0);
  assert.equal((await api.refresh([{symbol:'SBER',type:'bond'}]))[0],null);
});
