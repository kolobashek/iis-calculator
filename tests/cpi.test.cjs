const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const script=fs.readFileSync(path.join(__dirname,'../cpi.js'),'utf8');
const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-10,`${actual} != ${expected}`);
const source='https://rosstat.gov.ru/storage/mediabank/ipc_mes_10-2026.xlsx';
function dataset(last='2026-10',overrides={}){
  const [year,month]=last.split('-').map(Number),months={};
  for(let i=0;i<(year-2000)*12+month;i++)months[`${2000+Math.floor(i/12)}-${String(i%12+1).padStart(2,'0')}`]=1;
  Object.assign(months,overrides);
  return {source,months};
}
function client(handler=()=>dataset(),{cached,document=false,protocol='https:',storageBlocked=false}={}){
  class Clock extends Date{constructor(...args){super(...(args.length?args:['2026-12-14T12:00:00Z']));}}
  const calls=[],events=[],intervals=[],storage=new Map();
  if(cached!==undefined)storage.set('iis.cpi.v1',typeof cached==='string'?cached:JSON.stringify(cached));
  const context=vm.createContext({Date:Clock,AbortController,setTimeout,clearTimeout,location:{protocol},
    Event:class{constructor(type){this.type=type;}},dispatchEvent:event=>events.push(event.type),
    setInterval:(fn,delay)=>{intervals.push({fn,delay});return intervals.length;},
    localStorage:{getItem:key=>{if(storageBlocked)throw Error('Storage disabled');return storage.get(key)||null;},setItem:(key,value)=>{if(storageBlocked)throw Error('Storage disabled');storage.set(key,value);}},
    fetch:async(url,options)=>{
      calls.push({url,options});
      const body=await handler(url,options);
      return body?.httpStatus?{ok:false,status:body.httpStatus,json:async()=>body}:{ok:true,json:async()=>body};
    },...(document?{document:{hidden:false}}:{})
  });
  vm.runInContext(script,context);
  return {api:context.CPI,calls,events,intervals,storage,context};
}

test('known official monthly factors compound before the forecast tail',async()=>{
  const {api}=client(()=>dataset('2026-10',{'2026-09':1.03,'2026-10':.99}));
  await api.refresh();
  close(api.factor('2026-09-15',0,.12),1);
  close(api.factor('2026-09-15',2,.12),1.03*.99);
  close(api.factor('2026-09-15',3,.12),1.03*.99*1.12**(1/12));
  close(api.factor('2026-11-01',12,.12),1.12);
  assert.equal(api.latest,'2026-10');assert.equal(api.status,'online');
});

test('CPI chronology crosses years without resetting the annual forecast',async()=>{
  const {api}=client(()=>dataset('2026-10',{'2025-12':1.01,'2026-01':1.02,'2026-02':1.03}));
  await api.refresh();
  close(api.factor('2025-12-31',3,.99),1.01*1.02*1.03);
});

test('live JSON can advance the bundled series and updates persisted cache',async()=>{
  const {api,calls,events,storage}=client(url=>url==='data/cpi.json'?dataset():dataset('2026-11',{'2026-11':1.007}));
  await api.refresh();
  assert.equal(calls.length,2);assert.equal(api.latest,'2026-11');close(api.months['2026-11'],1.007);
  assert.equal(JSON.parse(storage.get('iis.cpi.v1')).months['2026-11'],1.007);
  assert.ok(events.every(event=>event==='cpi-ready'));assert.ok(events.length>=1);
  for(const {url,options} of calls){
    assert.ok(url==='data/cpi.json'||url==='https://raw.githubusercontent.com/kolobashek/iis-calculator/main/data/cpi.json');
    assert.equal(options.credentials,'omit');assert.equal(options.referrerPolicy,'no-referrer');assert.equal(options.body,undefined);
  }
});

test('a stale remote file cannot truncate already loaded history',async()=>{
  const {api}=client(url=>url==='data/cpi.json'?dataset('2026-11',{'2026-11':1.007}):dataset('2026-09'));
  await api.refresh();assert.equal(api.latest,'2026-11');close(api.months['2026-11'],1.007);
});

test('cache remains available when both network sources fail',async()=>{
  const {api}=client(()=>{throw Error('Offline');},{cached:dataset('2026-10',{'2026-10':1.0099}),document:true});
  await api.refresh();
  assert.equal(api.status,'cached');assert.equal(api.latest,'2026-10');close(api.factor('2026-10-01',1,.5),1.0099);
});

test('no valid cache/network uses explicit offline forecast fallback',async()=>{
  const {api}=client(()=>{throw Error('Offline');},{cached:'not-json',document:true});
  await api.refresh();assert.equal(api.status,'offline');assert.equal(api.latest,'');
  close(api.factor('2026-01-01',24,.1),1.21);
});

test('a gap in the first fetched official series is rejected instead of called online',async()=>{
  const broken=dataset();delete broken.months['2026-05'];
  const {api}=client(()=>broken);await api.refresh();
  assert.equal(api.status,'offline');assert.equal(api.latest,'');
});

test('invalid factors, month labels and source URLs do not poison a good cache',async()=>{
  const variants=[
    {...dataset(),source:'https://evil.example/cpi.json'},
    {...dataset(),source:'http://rosstat.gov.ru/data'},
    dataset('2026-10',{'2026-10':'1.01'}),dataset('2026-10',{'2026-10':NaN}),
    dataset('2026-10',{'2026-10':0}),dataset('2026-10',{'2026-10':100.99}),
    dataset('2026-10',{'2026-13':1.01})
  ];
  for(const invalid of variants){
    const {api}=client(()=>invalid,{cached:dataset('2026-10',{'2026-10':1.0099}),document:true});
    await api.refresh();assert.equal(api.status,'cached');close(api.months['2026-10'],1.0099);
  }
});

test('current and future months are never treated as published historical facts',async()=>{
  const {api}=client(()=>dataset('2027-01',{'2026-11':1.01,'2026-12':1.5,'2027-01':2}));
  await api.refresh();
  assert.equal(api.latest,'2026-11');assert.equal(api.months['2026-12'],undefined);
  close(api.factor('2026-12-01',1,.12),1.12**(1/12));
});

test('concurrent refreshes share one request sequence and can retry later',async()=>{
  let release,first=true;
  const {api,calls}=client(()=>{if(first){first=false;return new Promise(resolve=>{release=resolve;});}return dataset();});
  const a=api.refresh(),b=api.refresh();assert.equal(a,b);assert.equal(calls.length,1);
  release(dataset());await a;assert.equal(calls.length,2);
  await api.refresh();assert.equal(calls.length,4);
});

test('storage restrictions and HTTP failures do not break a good bundled source',async()=>{
  const {api}=client(url=>url==='data/cpi.json'?dataset():{httpStatus:503},{storageBlocked:true,document:true});
  await api.refresh();assert.equal(api.status,'online');assert.equal(api.latest,'2026-10');
});

test('file previews use cache without sending external requests; background timers pause when hidden',async()=>{
  const {api,calls,intervals,context}=client(()=>dataset(),{protocol:'file:',cached:dataset(),document:true});
  await api.refresh();assert.equal(api.status,'cached');assert.equal(calls.length,0);
  assert.equal(intervals[0].delay,6*60*60*1000);
  context.document.hidden=true;intervals[0].fn();assert.equal(calls.length,0);
});

test('bundled actual Rosstat JSON is accepted with original precision and deflation',async()=>{
  const actual=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/cpi.json'),'utf8'));
  const {api}=client(()=>actual);await api.refresh();
  assert.equal(api.status,'online');assert.ok(api.latest>='2026-10');
  close(api.months['2000-01'],1.0233);close(api.months['2026-08'],.9992);
});
