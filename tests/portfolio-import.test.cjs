const test=require('node:test');
const assert=require('node:assert/strict');
require('../portfolio-model.js');
require('../portfolio-import.js');
const M=globalThis.PortfolioModel,I=globalThis.PortfolioImport;
const fresh=()=>M.create({start:'2026-01-15',end:'2041-01-15',monthly:100,initial:0,goal:80,acc:8,pension:6,inflation:4,indexed:true});
const item=(accountId,asOf,cash=100,extra={})=>({kind:'sber',s:{accountId,asOf,cash,holdings:[],trades:[],flows:[],warnings:[],...extra}});
test('explicit IIS comes first even if the plain report was picked first',()=>{
  const data=fresh(),first=item('A','2026-02-01'),second=item('B','2026-01-01',30,{accountType:'iis'});
  const r=I.review(data,[first,second]);
  assert.deepEqual(r.problems,[]);
  assert.equal(first.id,'broker');assert.equal(second.id,'iis');
  assert.equal(r.after.total,130);assert.deepEqual(data,fresh());
});
test('same account and different periods retain all unique transfers and only the latest balance',()=>{
  const a=item('A','2026-02-01',200,{flows:[{date:'2026-01-15',amount:100}]});
  const b=item('A','2026-01-01',100,{flows:[{date:'2026-01-01',amount:50}]});
  for(const order of [[a,b],[b,a]]){
    const r=I.review(fresh(),order);
    assert.deepEqual(r.problems,[]);assert.equal(r.newFlows,2);
    assert.equal(r.after.total,200);assert.equal(r.after.active,1);
    const replay=I.review(r.data,[b]);assert.deepEqual(replay.changed,[]);
  }
});
test('equal-date conflicts ask for one snapshot and never silently pick the last file',()=>{
  const a=item('A','2026-02-01',100),b=item('A','2026-02-01',111);
  assert.match(I.review(fresh(),[a,b]).problems.join(' '),/разные остатки/);
  a.positions=false;
  const r=I.review(fresh(),[a,b]);
  assert.deepEqual(r.problems,[]);assert.equal(r.after.total,111);
});
test('history only and a missing cash balance are identified, not turned into complete valuations',()=>{
  const only=item('A','2026-01-15',null,{flows:[{date:'2026-01-15',amount:100}]});
  const r=I.review(fresh(),[only]);
  assert.equal(r.after.complete,false);assert.equal(r.newFlows,1);
  assert.match(I.issues(r.data)[0].reason,/история/);
  const position=item('A','2026-01-16',null,{holdings:[{name:'Example',symbol:'TEST',price:12,quantity:3,type:'stock'}]});
  const next=I.review(r.data,[position]);
  assert.equal(next.after.total,36);assert.equal(next.after.complete,false);
  assert.equal(I.issues(next.data)[0].kind,'cash');
});
test('an invalid second file or a third contract blocks batch confirmation',()=>{
  const a=item('A','2026-02-01');
  assert.ok(I.review(fresh(),[a,{error:'bad'}]).problems.length);
  assert.match(I.review(fresh(),[a,item('B','2026-02-01'),item('C','2026-02-01')]).problems.join(' '),/два договора/);
});
