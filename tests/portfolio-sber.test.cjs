const {test}=require('node:test');
const assert=require('node:assert/strict');
const {parse}=require('../portfolio-sber.js');

// All names, identifiers and amounts below are invented. The column arrangement follows
// https://github.com/hexqnt/sber-invest-report/tree/master/tests/fixtures (2025/2026).
// No private broker reports are used or committed. Tests need no network or DOM library.
const bytes=html=>new TextEncoder().encode(html).buffer;
const tr=(cells,attributes='')=>`<tr ${attributes}>${cells.map(c=>`<td>${c}</td>`).join('')}</tr>`;
const section=(title,headers,rows)=>`<p>${title}</p><table>${tr(headers,'class="table-header"')}${rows.map(r=>tr(r)).join('')}</table>`;
const cash=(amount='600,00',currency='RUB')=>section('Сводная информация по движению денежных средств за период (основной рынок)',
  ['Описание','Сумма','Валюта'],[['Входящий остаток','500',currency],['Исходящий остаток',amount,currency],['Итого','900000',currency]]);
const document=(contents,{start='01.01.2026',end='31.01.2026',account='100TEST'}={})=>`<!doctype html><meta charset="utf-8"><h3>Отчет брокера<br>за период с ${start} по ${end}, дата создания 01.02.2026</h3><p>Инвестор: Вымышленный Тест<br>Договор ${account} от 01.01.2020</p>${contents}`;
const portfolioHeaders=['Наименование','ISIN ценной бумаги','Валюта рыночной цены','Количество, шт','Номинал¹','Рыночная цена²','Рыночная стоимость, без НКД³','НКД⁴','Количество, шт','Номинал¹','Рыночная цена²','Рыночная стоимость, без НКД³','НКД⁴','Количество, шт','Рыночная стоимость','Плановые зачисления по сделкам, шт','Плановые списания по сделкам, шт','Плановый исходящий остаток, шт'];
const holding=(overrides={})=>{
  const o={name:'Тестовая акция',isin:'RU000TEST001',currency:'RUB',quantity:12,price:110,value:1320,nominal:1,nkd:0,...overrides};
  return [o.name,o.isin,o.currency,10,1,100,1000,0,o.quantity,o.nominal,o.price,o.value,o.nkd,2,320,500,0,512];
};
const portfolio=rows=>section('Портфель Ценных Бумаг<br>Торговый код: 100TEST',portfolioHeaders,rows);
const directory=rows=>section('Справочник Ценных Бумаг',['Наименование','Код','ISIN ценной бумаги','Эмитент','Вид, Категория, Тип, иная информация','Выпуск, Транш, Серия'],rows);
const flowHeaders=['Дата','Торговая площадка','Описание операции','Валюта','Сумма зачисления','Сумма списания'];
const flows=rows=>section('Движение денежных средств за период',flowHeaders,rows);
const flow=(description,credit='',debit='',date='15.01.2026',currency='RUB')=>[date,'Основной рынок',description,currency,credit,debit];
const tradeHeaders=['Дата заключения','Дата расчетов','Время заключения','Наименование ЦБ','Код ЦБ','Валюта','Вид','Количество, шт.','Цена²','Сумма','НКД⁴','Комиссия Брокера','Комиссия Биржи','Номер сделки','Комментарий','Статус сделки⁵'];
const trade=(overrides={})=>{const o={date:'15.01.2026',name:'Тестовая акция',code:'TEST',currency:'RUB',side:'Покупка',quantity:2,price:110,amount:220,fee:'0,66',exchange:'0,01',id:'EXAMPLE-001',...overrides};return [o.date,'16.01.2026','12:00:00',o.name,o.code,o.currency,o.side,o.quantity,o.price,o.amount,'0',o.fee,o.exchange,o.id,'','И'];};
const trades=rows=>section('Сделки купли/продажи ценных бумаг',tradeHeaders,rows);

test('modern public report layout: end-of-period holdings, cash, period and account',()=>{
  const r=parse(bytes(document(cash()+portfolio([holding()]))));
  assert.equal(r.from,'2026-01-01');assert.equal(r.asOf,'2026-01-31');
  assert.equal(r.accountId,'100TEST');assert.equal(r.accountHint,'•••TEST');
  assert.equal(r.cash,600);assert.equal(r.holdings.length,1);
  assert.deepEqual(r.holdings[0],{symbol:'RU000TEST001',name:'Тестовая акция',isin:'RU000TEST001',quantity:12,price:110,value:1320,type:'stock'});
  assert.equal(r.hasFlows,false);assert.deepEqual(r.flows,[]);
});

test('zero balances, summary rows and planned holdings are not active positions',()=>{
  const r=parse(bytes(document(cash('0')+portfolio([
    holding({quantity:0,value:0}),holding({name:'Итого',quantity:50,value:50000}),
    holding({name:'Другой фонд',isin:'RU000TEST002',quantity:3,value:30})
  ]))));
  assert.equal(r.cash,0);assert.equal(r.holdings.length,1);assert.equal(r.holdings[0].quantity,3);
});

test('quoted percent bond prices are converted to rubles and do not add accrued interest',()=>{
  const r=parse(bytes(document(cash()+portfolio([
    holding({name:'ОФЗ тест',quantity:2,nominal:1000,price:'97,50',value:1950,nkd:30}),
    holding({name:'Облигация пример',isin:'RU000TEST002',quantity:3,nominal:800,price:98,value:'—'})
  ]))));
  assert.equal(r.holdings[0].type,'bond');assert.equal(r.holdings[0].price,975);assert.equal(r.holdings[0].value,1950);
  assert.equal(r.holdings[1].price,784);assert.equal(r.holdings[1].value,2352);
  assert.ok(r.warnings.some(w=>w.includes('без НКД')));
});

test('dictionary after trades resolves internal codes to ISIN and asset type',()=>{
  const dict=directory([['Короткое имя','INTERNAL123','RU000TEST003','Тестовый эмитент','Инвестиционный пай','1']]);
  const r=parse(bytes(document(cash()+portfolio([holding({name:'Короткое имя',isin:'RU000TEST003'})])+trades([trade({name:'Короткое имя',code:'INTERNAL123'})])+dict)));
  assert.equal(r.holdings[0].type,'fund');assert.equal(r.trades.length,1);
  assert.equal(r.trades[0].symbol,'RU000TEST003');assert.equal(r.trades[0].price,110);
  assert.ok(Math.abs(r.trades[0].fee-.67)<1e-10);
});

test('trade IDs deduplicate reports and sides remain explicit',()=>{
  const dict=directory([['Тестовая акция','TEST','RU000TEST001','Эмитент','Акция обыкновенная','1']]);
  const r=parse(bytes(document(cash()+trades([trade(),trade(),trade({id:'EXAMPLE-002',side:'Продажа'})])+dict)));
  assert.deepEqual(r.trades.map(t=>t.side),['buy','sell']);assert.equal(r.trades[1].id,'EXAMPLE-002');
});

test('unknown commissions stay null and unsupported instruments/currencies are not invented',()=>{
  const dict=directory([['Тестовая акция','TEST','RU000TEST001','Эмитент','Акция','1']]);
  const r=parse(bytes(document(cash()+trades([trade({fee:'—'}),trade({id:'USD1',currency:'USD'}),trade({id:'UNKN',code:'MISSING',name:'Неизвестное'})])+dict)));
  assert.equal(r.trades.length,1);assert.equal(r.trades[0].fee,null);
  assert.ok(r.warnings.some(w=>w.includes('иностранной валюте')));assert.ok(r.warnings.some(w=>w.includes('неоднозначных сделок')));
});

test('foreign-currency assets are excluded and missing prices stay unknown',()=>{
  const r=parse(bytes(document(cash()+portfolio([
    holding({currency:'USD'}),holding({name:'Неопределённая бумага',isin:'RU000TEST004',value:'—',price:99})
  ]))));
  assert.equal(r.holdings.length,1);assert.equal(r.holdings[0].value,null);assert.equal(r.holdings[0].price,null);
  assert.ok(r.warnings.some(w=>w.includes('иностранной валюте')));
});

test('ruble deposits and withdrawals are dated; investment income and internal transfers are excluded',()=>{
  const r=parse(bytes(document(cash()+flows([
    flow('Зачисление д/с на ИИС','18 000,00'),flow('Пополнение брокерского счёта','1\u202f000,50'),
    flow('Вывод денежных средств','','500'),flow('Перевод на банковский счет','','200'),
    flow('Выплата купона','36,65'),flow('Дивиденды по акциям','80'),flow('Расчеты по сделкам','500'),flow('Зачисление денежных средств от продажи бумаг','500'),
    flow('Внутренний перевод денежных средств','400'),flow('Перевод между торговыми площадками','300'),
    flow('Погашение облигаций','1000'),flow('Возврат комиссии','10'),flow('Зачисление денежных средств: дивиденды','20'),
    flow('Зачисление денежных средств','50','','16.01.2026'),flow('Пополнение','50','','16.01.2026','USD')
  ]))));
  assert.equal(r.hasFlows,true);
  assert.deepEqual(r.flows.map(f=>[f.date,f.amount]),[['2026-01-15',18000],['2026-01-15',1000.5],['2026-01-15',-500],['2026-01-15',-200],['2026-01-16',50]]);
});

test('two identical deposits on the same day are not silently collapsed',()=>{
  const deposit=flow('Зачисление д/с на ИИС','18000');
  const r=parse(bytes(document(cash()+flows([deposit,deposit]))));
  assert.equal(r.flows.length,2);assert.equal(r.flows.reduce((s,f)=>s+f.amount,0),36000);
});

test('ambiguous movements, malformed numeric cells and invalid dates are not fabricated',()=>{
  const r=parse(bytes(document(cash()+flows([
    flow('Неизвестная операция','999'),flow('Пополнение','100','???'),flow('Пополнение','100','5'),
    flow('Вывод денежных средств','50'),flow('Пополнение','100','','31.02.2026'),flow('Пополнение','NaN'),
    flow('Пополнение','-100'),flow('Пополнение','100','-50')
  ]))));
  assert.deepEqual(r.flows,[]);assert.ok(r.warnings.length>=2);
});

test('empty supported movements mean covered period; missing/unsupported tables do not',()=>{
  assert.equal(parse(bytes(document(cash()+flows([])))).hasFlows,true);
  assert.equal(parse(bytes(document(cash()))).hasFlows,false);
  const unsupported=section('Движение денежных средств за период',['Дата','Описание операции','Сумма зачисления'],[]);
  const r=parse(bytes(document(cash()+unsupported)));assert.equal(r.hasFlows,false);assert.ok(r.warnings.some(w=>w.includes('колонки')));
});

test('IIS yearly contribution table is not mistaken for complete cash movements',()=>{
  const yearly=section('Информация о зачислениях денежных средств на ИИС',['Год','Дата операции','Сумма, руб.','Основание операции'],[[2026,'15.01.2026',18000,'Зачисление д/с на ИИС']]);
  const html=document(cash()+yearly,{account:'на ведение индивидуального инвестиционного счета I000TEST'});
  const r=parse(bytes(html));assert.equal(r.accountId,'I000TEST');assert.equal(r.hasFlows,false);assert.deepEqual(r.flows,[]);
});

test('missing cash never turns into a zero balance',()=>{
  const r=parse(bytes(document(portfolio([holding()]))));assert.equal(r.cash,null);assert.ok(r.warnings.some(w=>w.includes('остаток денег')));
});

test('windows-1251 is decoded with declaration and by UTF-8 fallback',()=>{
  const html=document(cash('1&nbsp;234,56')).replace('utf-8','windows-1251');
  const decoder=new TextDecoder('windows-1251'),encodeMap=new Map();
  for(let i=0;i<256;i++)encodeMap.set(decoder.decode(new Uint8Array([i])),i);
  const encode1251=s=>Uint8Array.from([...s].map(c=>{assert.ok(encodeMap.has(c),c);return encodeMap.get(c);}));
  assert.equal(parse(encode1251(html)).cash,1234.56);
  assert.equal(parse(encode1251(html.replace('<meta charset="windows-1251">',''))).asOf,'2026-01-31');
});

test('rowspan/colspan and HTML entities do not shift end-quantity columns',()=>{
  const h=portfolio([holding({name:'Акция &amp; Тест',value:'1&nbsp;320,00'})]).replace('<table>','<table><tr class="table-header"><td colspan="3">Основной рынок</td><td colspan="5">Начало периода</td><td colspan="5">Конец периода</td><td colspan="2">Изменение</td><td colspan="3">Плановые</td></tr>');
  const r=parse(bytes(document(cash()+h)));assert.equal(r.holdings[0].quantity,12);assert.equal(r.holdings[0].value,1320);assert.equal(r.holdings[0].name,'Акция & Тест');
});

test('untrusted HTML never invokes DOM, scripts, external resources or event handlers',()=>{
  const oldFetch=global.fetch,oldDocument=global.document,oldParser=global.DOMParser;
  global.fetch=()=>{throw new Error('network forbidden');};global.document=new Proxy({}, {get(){throw new Error('DOM forbidden');}});global.DOMParser=function(){throw new Error('DOM parser forbidden');};
  try{
    const evil='<script>globalThis.__sberExecuted=true</script><img src="https://invalid.example/private" onerror="globalThis.__sberExecuted=true"><iframe src="https://invalid.example"></iframe><svg onload="globalThis.__sberExecuted=true"></svg>';
    const r=parse(bytes(document(evil+cash())));assert.equal(r.cash,600);assert.equal(global.__sberExecuted,undefined);
  }finally{global.fetch=oldFetch;global.document=oldDocument;global.DOMParser=oldParser;}
});

test('unsupported input, oversized data, nested tables and impossible report dates fail safely',()=>{
  assert.throws(()=>parse('not bytes'),/HTML/);assert.throws(()=>parse(bytes('%PDF-1.0')),/Формат/);
  assert.throws(()=>parse(new Uint8Array(15*1024*1024+1)),/15 МБ/);
  assert.throws(()=>parse(bytes(document('<table><tr><td><table></table></td></tr></table>'))),/Вложенные/);
  const r=parse(bytes(document(cash(),{end:'31.02.2026'})));assert.equal(r.asOf,'');assert.ok(r.warnings.some(w=>w.includes('дату окончания')));
});
