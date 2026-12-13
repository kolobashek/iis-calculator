const {test}=require('node:test');
const assert=require('node:assert/strict');
const {model,render}=require('../portfolio-freshness.js');
const now=Date.parse('2026-12-14T12:00:00Z');
const account=(overrides={})=>({asOf:'2026-12-14',source:'Сбер',cash:1500,holdings:[],...overrides});
const row=(overrides={})=>({id:'iis',symbol:'TEST',price:100,date:'2026-12-14T14:45:00+03:00',source:'MOEX ISS · TQBR · последняя сделка, данные с задержкой',...overrides});
const input=(overrides={})=>({data:{iis:account(),broker:account({asOf:'2026-12-10',cash:0})},filter:'all',valuation:{rows:[row()],complete:true},checkedAt:now-60000,now,...overrides});
const text=view=>JSON.stringify(view);

test('new MOEX check never advances composition or cash dates of either account',()=>{
  const view=model(input({data:{iis:account({asOf:'2026-11-30'}),broker:account({asOf:'2026-12-10'})}}));
  assert.deepEqual(view.composition.map(a=>[a.id,a.from,a.state]),[['iis','2026-11-30','older'],['broker','2026-12-10','older']]);
  assert.match(view.composition[0].cash.text,/30\.11\.2026/);
  assert.match(view.composition[1].cash.text,/10\.12\.2026/);
  assert.equal(view.quotes.state,'dated');assert.equal(view.quotes.checkedAt,now-60000);
  assert.match(view.quotes.groups[0].date,/14\.12\.2026 14:45 МСК/);
});

test('recent QUIK file is a snapshot, not evidence of live broker prices',()=>{
  const view=model(input({data:{iis:account({source:'QUIK',updatedAt:'2026-12-14T18:59:30'})},filter:'iis',valuation:{rows:[row({source:'QUIK',date:'2026-12-14'})],complete:true}}));
  assert.equal(view.quotes.state,'snapshot');assert.equal(view.quotes.moex,0);
  assert.equal(view.quotes.groups[0].kind,'quik');assert.equal(view.quotes.groups[0].state,'snapshot');
  assert.equal(view.composition[0].file,'14.12.2026 18:59 (время ПК)');
  assert.ok(view.quotes.notes.some(n=>n.includes('время сделок неизвестно')));
  assert.ok(view.quotes.notes.some(n=>n.includes('не подтверждает связь')));
  assert.doesNotMatch(text(view),/онлайн|online|актуальн/i);
});

test('a switched-off PC leaves old file dates visible despite a successful mobile quote check',()=>{
  const view=model(input({data:{iis:account({source:'QUIK',asOf:'2026-12-11',updatedAt:'2026-12-11T19:00:00'})},filter:'iis'}));
  assert.equal(view.composition[0].state,'older');assert.match(view.composition[0].file,/11\.12\.2026 19:00/);
  assert.match(view.composition[0].cash.text,/11\.12\.2026/);
  assert.equal(view.quotes.state,'dated');
});

test('partial quote coverage and missing prices are explicit and use the selected accounts only',()=>{
  const view=model(input({filter:'iis',valuation:{rows:[row(),row({price:null,date:'',source:'Сбер'}),row({id:'broker',source:'QUIK'})],complete:false}}));
  assert.equal(view.composition.length,1);assert.equal(view.composition[0].id,'iis');
  assert.equal(view.quotes.total,2);assert.equal(view.quotes.priced,1);assert.equal(view.quotes.missing,1);assert.equal(view.quotes.moex,1);
  assert.equal(view.quotes.state,'partial');assert.match(view.quotes.notes.join(' '),/Без цены: 1 из 2/);
  assert.match(view.quotes.notes.join(' '),/Оценка портфеля неполная/);
});

test('mixed same-day sources are not reported as full MOEX coverage',()=>{
  const view=model(input({valuation:{rows:[row(),row({source:'Сбер',date:'2026-12-14'})],complete:true}}));
  assert.equal(view.quotes.state,'partial');assert.equal(view.quotes.missing,0);assert.equal(view.quotes.moex,1);
  assert.match(view.quotes.notes.join(' '),/Другие цены — из снимков/);
});

test('successful check distinguishes historical actual quote dates and possible nontrading day',()=>{
  const view=model(input({valuation:{rows:[row({date:'2026-12-11'})],complete:true}}));
  assert.equal(view.quotes.state,'older');assert.equal(view.quotes.checkedAt,now-60000);
  assert.equal(view.quotes.groups[0].date,'11.12.2026');
  assert.match(view.quotes.notes.join(' '),/прошлые даты.*неторговый день/);
});

test('15-minute-old check is identified independently of same-day actual quote data',()=>{
  const view=model(input({checkedAt:now-16*60000}));
  assert.equal(view.quotes.state,'older');assert.match(view.quotes.notes.join(' '),/старше 15 минут/);
  assert.equal(view.quotes.groups[0].from,'2026-12-14');
});

test('manual mixed snapshots expose different holding dates and never invent cash freshness',()=>{
  const view=model(input({filter:'iis',data:{iis:account({source:'Вручную',holdings:[{asOf:'2026-10-01'},{asOf:'2026-12-14'}]})}}));
  assert.equal(view.composition[0].date,'01.10.2026 — 14.12.2026');
  assert.equal(view.composition[0].detail,'У позиций разные даты');
  assert.equal(view.composition[0].cash.state,'unknown');assert.match(view.composition[0].cash.text,/Сверьте дату остатка/);
});

test('unknown cash and partial reports do not become complete simply because prices were checked',()=>{
  const view=model(input({data:{iis:account({partial:true,cash:null}),broker:account({asOf:'',cash:null})},valuation:{rows:[row()],complete:false}}));
  assert.equal(view.composition[0].state,'partial');assert.equal(view.composition[0].detail,'Неполный снимок');
  assert.equal(view.composition[0].cash.state,'missing');assert.equal(view.composition[1].state,'missing');
  assert.match(view.quotes.notes.join(' '),/Оценка портфеля неполная/);
});

test('cash-only snapshots do not ask for invented quotes, and zero is a known cash amount',()=>{
  const view=model(input({filter:'iis',data:{iis:account({cash:0})},valuation:{rows:[],complete:true},checkedAt:0}));
  assert.equal(view.composition[0].cash.state,'dated');assert.equal(view.quotes.total,0);
  assert.match(view.quotes.notes.join(' '),/нет ценных бумаг/);
  assert.doesNotMatch(view.composition[0].cash.text,/нет данных/);
});

test('loading retains the last check and existing data dates without claiming success',()=>{
  const view=model(input({loading:true,checkedAt:now-3600000,valuation:{rows:[row({date:'2026-12-11'})],complete:true}}));
  assert.equal(view.quotes.state,'loading');assert.match(view.quotes.check,/Проверяем Мосбиржу.*Последняя проверка/);
  assert.equal(view.quotes.groups[0].date,'11.12.2026');assert.equal(view.quotes.checkedAt,now-3600000);
});

test('future and malformed timestamps are not marked as current evidence',()=>{
  const view=model(input({checkedAt:now+3600000,data:{iis:account({asOf:'2026-12-15'}),broker:account({asOf:'2026-02-30'})},valuation:{rows:[row({date:'2026-12-15T12:00:00+03:00'}),row({date:'invalid'})],complete:true}}));
  assert.equal(view.composition[0].state,'future');assert.equal(view.composition[1].state,'missing');
  assert.equal(view.quotes.checkedAt,0);assert.equal(view.quotes.state,'partial');
  assert.match(view.quotes.check,/Проверьте время/);assert.match(view.quotes.notes.join(' '),/Дата части цен неизвестна/);
});

test('multiple source dates remain separate and missing date is explicit',()=>{
  const view=model(input({valuation:{rows:[row(),row({date:'2026-12-11',source:'MOEX ISS'}),row({date:'2026-12-01',source:'Сбер'}),row({date:'',source:'Вручную'})],complete:true}}));
  assert.equal(view.quotes.groups.length,3);assert.equal(view.quotes.groups[0].date,'11.12.2026 — 14.12.2026');
  assert.equal(view.quotes.groups[1].date,'01.12.2026');assert.equal(view.quotes.groups[2].unknownDates,1);
  assert.equal(view.quotes.state,'partial');assert.equal(view.quotes.moex,2);
});

test('demo is clearly separated from actual checks and data',()=>{
  const view=model(input({demo:true,checkedAt:now,loading:true}));
  assert.equal(view.quotes.state,'demo');assert.match(view.quotes.check,/Учебные цены/);
  assert.equal(view.composition[0].state,'demo');assert.equal(view.quotes.notes.length,0);
});

test('render has semantic groups, no raw imported HTML and no amounts or account identifiers',()=>{
  const container={innerHTML:''};
  const dangerous='<img src=x onerror=alert(1)>';
  const view=render(container,input({data:{iis:account({accountId:'PRIVATE-ACCOUNT-999',cash:98765432,source:dangerous,updatedAt:dangerous})},filter:'iis',valuation:{rows:[row({symbol:dangerous,name:dangerous,quantity:87654321,price:76543210,value:65432109,source:dangerous,date:dangerous})],complete:true}}));
  assert.equal(view.composition.length,1);assert.match(container.innerHTML,/Свежесть данных портфеля/);
  assert.match(container.innerHTML,/>Состав</);assert.match(container.innerHTML,/>Котировки</);
  assert.match(container.innerHTML,/aria-live="polite"/);
  assert.doesNotMatch(container.innerHTML,/<img|onerror|PRIVATE-ACCOUNT|98765432|87654321|76543210|65432109|TEST/);
});

test('model and render do not mutate inputs, require no DOM library, network or storage',()=>{
  const options=input();const before=JSON.stringify(options);
  Object.freeze(options.data.iis);Object.freeze(options.data.broker);Object.freeze(options.data);Object.freeze(options.valuation.rows[0]);Object.freeze(options.valuation.rows);Object.freeze(options.valuation);Object.freeze(options);
  assert.doesNotThrow(()=>model(options));assert.doesNotThrow(()=>render({innerHTML:''},options));
  assert.equal(JSON.stringify(options),before);assert.equal(render(null,options),null);
});

test('missing data defaults safely without reporting a successful refresh',()=>{
  const view=model({now});assert.equal(view.composition.length,2);
  assert.ok(view.composition.every(a=>a.state==='missing'));assert.equal(view.quotes.state,'missing');
  assert.equal(view.quotes.checkedAt,0);assert.equal(view.quotes.total,0);
  assert.match(view.quotes.check,/ещё не проверена/);
});
