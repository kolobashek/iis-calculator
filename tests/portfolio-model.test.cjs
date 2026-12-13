const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {execFileSync}=require('node:child_process');
const repo=path.join(__dirname,'..');
const context=vm.createContext({CPI:{factor:(_start,n,annual)=>(1+annual)**(n/12)}});
vm.runInContext(fs.readFileSync(path.join(repo,'portfolio-model.js'),'utf8'),context);
const model=context.PortfolioModel;
const plan=(overrides={})=>({start:'2026-01-15',end:'2027-01-15',initial:1000,monthly:100,goal:80,acc:0,pension:12,inflation:0,indexed:false,...overrides});
const data=overrides=>model.create(plan(overrides));
const close=(actual,expected,tolerance=.01)=>assert.ok(Math.abs(actual-expected)<tolerance,`${actual} != ${expected}`);
const plain=value=>JSON.parse(JSON.stringify(value));
const holding=(overrides={})=>({symbol:'SHARE',name:'Test share',type:'stock',quantity:10,price:100,...overrides});
const snapshot=(overrides={})=>({accountId:'CONTRACT-A',asOf:'2026-01-31',holdings:[holding()],trades:[],flows:[],cash:500,warnings:[],...overrides});
const trade=(overrides={})=>({date:'2026-01-15',symbol:'SHARE',id:'001',side:'buy',quantity:2,amount:200,fee:null,...overrides});

test('calendar keeps the original day, clamps month ends, and handles leap years',()=>{
  assert.equal(model.shift('2024-01-31',1),'2024-02-29');
  assert.equal(model.shift('2024-01-31',2),'2024-03-31');
  assert.equal(model.shift('2025-01-31',1),'2025-02-28');
  assert.equal(model.shift('2026-12-31',1),'2027-01-31');
  assert.equal(model.validDate('2026-02-29'),false);
  assert.equal(model.validDate('2024-02-29'),true);
  assert.equal(model.validDate('2026-13-01'),false);
});

test('plan excludes a payment on the goal date and keeps a same-month goal',()=>{
  const result=model.calculate(data(), '2026-01-15',1000);
  assert.equal(result.schedule.length,12);
  assert.equal(result.schedule.at(-1).due,'2026-12-15');
  assert.equal(result.planned,100);assert.equal(result.schedule[0].state,'Сегодня');
  const short=model.calculate(data({end:'2026-01-20'}),'2026-01-15',1000);
  assert.equal(short.schedule.length,1);
});

test('missing history remains unknown until the user checks it',()=>{
  const d=data();
  let result=model.calculate(d,'2026-03-20',1000);
  assert.equal(result.schedule[0].state,'Нет данных');
  assert.equal(result.gap,300);assert.equal(result.reviewed,false);
  d.checked='2026-03-20';result=model.calculate(d,'2026-03-20',1000);
  assert.equal(result.schedule[0].state,'Пропущен');assert.equal(result.reviewed,true);
});

test('partial, late, advance and over-plan payments use real dates and amounts',()=>{
  const d=data();
  d.iis.flows=[{date:'2026-01-10',amount:40},{date:'2026-01-20',amount:60},{date:'2026-02-10',amount:120},{date:'2026-03-16',amount:30}];
  const result=model.calculate(d,'2026-03-20',1000);
  assert.equal(result.schedule[0].state,'С опозданием');assert.equal(result.schedule[0].late,true);
  assert.equal(result.schedule[1].state,'Сверх плана');
  assert.equal(result.schedule[2].state,'Недовзнос');
  assert.equal(result.paid,250);assert.equal(result.gap,50);
});

test('whole first calendar month includes early contributions by design, prior months do not',()=>{
  const d=data();d.iis.flows=[{date:'2025-12-31',amount:999},{date:'2026-01-01',amount:100}];
  const result=model.calculate(d,'2026-01-15',1000);
  assert.equal(result.paid,100);assert.equal(result.schedule[0].state,'Досрочно');
});

test('future-dated and excluded records do not count as actual payments',()=>{
  const d=data();
  d.iis.flows=[{date:'2026-01-10',amount:100,excluded:true},{date:'2026-01-25',amount:999},{date:'2027-01-15',amount:999}];
  const result=model.calculate(d,'2026-01-20',1000);
  assert.equal(result.paid,0);assert.equal(result.gap,100);
});

test('advance transfers for the upcoming due date are not surplus on earlier dates',()=>{
  const d=data();d.iis.flows=[{date:'2026-01-15',amount:100},{date:'2026-02-01',amount:40}];
  const result=model.calculate(d,'2026-02-10',1140);
  assert.equal(result.planned,100);assert.equal(result.paid,140);assert.equal(result.gap,0);
  assert.equal(result.next.due,'2026-02-15');assert.equal(result.next.remaining,60);
  close(result.projected,2200);
});

test('withdrawals undo payment completion and are netted across both accounts',()=>{
  const d=data();d.iis.flows=[{date:'2026-01-10',amount:100},{date:'2026-01-20',amount:-60}];
  d.broker.flows=[{date:'2026-01-22',amount:20}];
  const result=model.calculate(d,'2026-01-25',1060);
  assert.equal(result.paid,60);assert.equal(result.gap,40);assert.equal(result.schedule[0].state,'Недовзнос');
});

test('contribution indexing occurs on plan anniversaries, using the supplied CPI factor',()=>{
  const calls=[];
  const factor=(_start,n)=>{calls.push(n);return n<12?1:n<24?1.1:1.21;};
  const result=model.calculate(data({end:'2028-03-15',indexed:true}),'2026-01-15',1000,factor);
  close(result.schedule[11].amount,100);close(result.schedule[12].amount,110);close(result.schedule[24].amount,121);
  assert.ok(calls.includes(12)&&calls.includes(24));
});

test('plan valuation grows individual contributions over their actual holding periods',()=>{
  const p={acc:12,monthly:100,start:'2026-01-15',end:'2028-01-15'};
  const result=model.calculate(data(p),'2026-02-15',1200);
  const growth=1.12**(31/365.25);
  close(result.planValue,1100*growth+100);
});

test('perpetual goal, projected capital and catch-up agree with independent formulas',()=>{
  const result=model.calculate(data(),'2026-01-15',1000);
  const rate=1.12**(1/12)-1,target=80/rate;
  close(result.realRate,rate,1e-12);close(result.target,target);
  close(result.projected,2100);
  close(result.income,2100*rate);
  close(result.lump,target-2100);
  close(result.needed,(target-2100)/11);
});

test('inflation is applied to target capital once and nonpositive real return has no perpetual target',()=>{
  const d=data({inflation:10,pension:12});
  const result=model.calculate(d,'2026-01-15',1000);
  const rate=(1.12/1.1)**(1/12)-1;
  close(result.target,80/rate*1.1);
  close(result.income,result.projected*rate/1.1);
  for(const pension of [5,10]){
    const impossible=model.calculate(data({inflation:10,pension}),'2026-01-15',1000);
    assert.equal(impossible.target,null);assert.equal(impossible.needed,null);assert.equal(impossible.lump,null);
    assert.equal(impossible.income,0);
  }
});

test('unknown current portfolio never turns into a zero-valued goal forecast',()=>{
  const result=model.calculate(data(),'2026-02-01',null);
  assert.equal(result.projected,null);assert.equal(result.income,null);assert.equal(result.needed,null);assert.equal(result.lump,null);
  assert.ok(result.target>0);assert.ok(result.planValue>0);
});

test('after the goal date there is no invented next payment or monthly catch-up',()=>{
  const result=model.calculate(data(),'2028-01-01',10000);
  assert.equal(result.next,null);assert.equal(result.needed,null);assert.equal(result.count,0);
  close(result.projected,10000);
});

test('overlapping statements deduplicate while preserving equal real transfers',()=>{
  const d=data();
  const flows=[{date:'2026-01-15',amount:100},{date:'2026-01-15',amount:100}];
  const s=snapshot({flows,trades:[trade()]});
  model.ingest(d,'iis','sber',s,true);d.checked='2026-01-31';
  model.ingest(d,'iis','sber',s,false);
  assert.equal(d.iis.flows.length,2);assert.equal(d.iis.trades.length,1);assert.equal(d.checked,'2026-01-31');
  model.ingest(d,'iis','sber',snapshot({flows:[...flows,{date:'2026-01-15',amount:100}],trades:[trade({fee:3})]}),false);
  assert.equal(d.iis.flows.length,3);assert.equal(d.iis.trades[0].fee,3);assert.equal(d.checked,'');
});

test('same-day duplicate fallback trade keys preserve true multiplicity',()=>{
  const d=data(),s=snapshot({trades:[trade({id:''}),trade({id:''})]});
  model.ingest(d,'iis','sber',s,true);model.ingest(d,'iis','sber',s,false);
  assert.equal(d.iis.trades.length,2);
});

test('account bindings prevent mixing contracts or counting one contract twice',()=>{
  const d=data();model.ingest(d,'iis','sber',snapshot(),true);
  assert.throws(()=>model.ingest(d,'broker','sber',snapshot(),true),/другому счёту/);
  assert.throws(()=>model.ingest(d,'iis','sber',snapshot({accountId:'OTHER'}),true),/другой договор/);
});

test('older snapshot can add history but cannot overwrite current holdings',()=>{
  const d=data();model.ingest(d,'iis','sber',snapshot(),true);
  const old=snapshot({asOf:'2025-12-31',cash:1,holdings:[holding({price:1})],flows:[{date:'2025-12-15',amount:100}]});
  assert.throws(()=>model.ingest(d,'iis','sber',old,true),/старше/);
  model.ingest(d,'iis','sber',old,false);
  assert.equal(d.iis.cash,500);assert.equal(d.iis.holdings[0].price,100);assert.equal(d.iis.flows.length,1);
});

test('valuation reports partial sums without claiming completeness',()=>{
  const d=data();assert.equal(model.valuation(d).complete,false);
  model.ingest(d,'iis','sber',snapshot({holdings:[holding(),holding({symbol:'MISSING',price:null})],cash:null}),true);
  const v=model.valuation(d);
  assert.equal(v.complete,false);assert.equal(v.total,1000);assert.equal(v.active,1);
  assert.equal(v.rows.find(r=>r.symbol==='MISSING').value,null);
});

test('quotes respect snapshot dates and same-day QUIK prices, without multiplying by lot size',()=>{
  const d=data();model.ingest(d,'iis','quik',snapshot({updatedAt:'2026-01-31T12:00:00'}),true);
  const quotes=new Map([[model.priceKey(d.iis.holdings[0]),{price:200,asOf:'2026-01-31T13:00:00+03:00',source:'MOEX'}]]);
  close(model.valuation(d,'all',quotes).total,1500);
  quotes.values().next().value.asOf='2026-02-01';close(model.valuation(d,'all',quotes).total,2500);
  quotes.values().next().value.asOf='2026-01-30';close(model.valuation(d,'all',quotes).total,1500);
  d.iis.holdings[0].price=null;quotes.values().next().value.asOf='2026-01-31';
  assert.equal(model.valuation(d,'all',quotes).complete,true);close(model.valuation(d,'all',quotes).total,2500);
});

test('account filtering avoids mixing totals and allocation conserves new money',()=>{
  const d=data();model.ingest(d,'iis','sber',snapshot(),true);
  model.ingest(d,'broker','sber',snapshot({accountId:'CONTRACT-B',cash:1000,holdings:[]}),true);
  close(model.valuation(d,'iis').total,1500);close(model.valuation(d,'broker').total,1000);close(model.valuation(d).total,2500);
  const weights={stock:40,bond:40,fund:10,other:0,cash:10};
  const r=model.rebalance(model.valuation(d),weights,18000);
  close(r.reduce((sum,row)=>sum+row[1],0),18000);
  assert.ok(r.every(([,value])=>value>0));
  assert.throws(()=>model.validateWeights({...weights,cash:20}),/100%/);
  assert.equal(model.rebalance({...model.valuation(d),complete:false},weights,18000).length,0);
});

test('invalid saved dates, amounts and holding prices are rejected',()=>{
  const d=data();model.validate(d);
  assert.throws(()=>model.validPlan(plan({goal:0})),/больше нуля/);
  assert.throws(()=>model.validPlan(plan({end:'2026-02-30'})));
  model.ingest(d,'iis','sber',snapshot(),true);d.iis.holdings[0].price=-1;
  assert.throws(()=>model.validate(d));
});

test('QLua schema accepts masked accounts with mixed assets but never invents transfers',()=>{
  const account={...snapshot(),accountHint:'S***56'};
  const result=model.quik('\uFEFF'+JSON.stringify({version:1,asOf:'2026-01-31',updatedAt:'2026-01-31T12:00:00',accounts:[account]}));
  assert.equal(result[0].hasFlows,false);assert.equal(result[0].flows.length,0);assert.equal(result[0].holdings[0].quantity,10);
  assert.throws(()=>model.quik(JSON.stringify({version:1,asOf:'2026-01-31',updatedAt:'2026-01-31T12:00:00',accounts:[account,account]})));
});

const luaRuntime=path.resolve(repo,'../quik-test-runtime');
test('actual QLua fixture output round-trips through importer and valuation',{skip:!fs.existsSync(path.join(luaRuntime,'lupa'))},()=>{
  const python=`import sys\nsys.path.insert(0, ${JSON.stringify(luaRuntime)})\nfrom lupa import LuaRuntime\nruntime=LuaRuntime(unpack_returned_tuples=True)\nprint(runtime.execute('return dofile("tests/quik-export.lua")'))`;
  const exported=execFileSync('python',['-B','-c',python],{cwd:repo,encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}});
  const accounts=model.quik(exported);assert.equal(accounts.length,2);
  const first=accounts.find(a=>a.accountHint==='S***56'),second=accounts.find(a=>a.accountHint==='4***56');
  const d=data();model.ingest(d,'iis','quik',first,true);model.ingest(d,'broker','quik',second,true);
  close(model.valuation(d,'iis').total,1150);assert.equal(model.valuation(d,'iis').complete,true);
  const broker=model.valuation(d,'broker');assert.equal(broker.complete,false);close(broker.total,3330);
  assert.equal(d.iis.trades.length,2);assert.equal(d.iis.flows.length,0);
});
