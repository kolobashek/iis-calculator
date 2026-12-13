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
  assert.equal(r.partial,false);assert.equal(r.accountType,undefined);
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
  const r=parse(bytes(html));assert.equal(r.accountId,'I000TEST');assert.equal(r.accountType,'iis');assert.equal(r.hasFlows,false);assert.deepEqual(r.flows,[]);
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

const cashMatrix=(rows)=>section('Денежные средства',[
  'Торговая площадка','Валюта','Курс на конец периода','Начало периода','Изменение за период','Конец периода',
  'Плановые зачисления по операциям','Плановые списания по операциям','Плановый исходящий остаток'
],rows);
const endOnly=(rows)=>section('Портфель Ценных Бумаг',[
  'Наименование','ISIN ценной бумаги','Остаток на конец периода, шт','Цена, руб.','Рыночная стоимость на конец периода, руб.'
],rows);
const totalPortfolio=(amount)=>'<tr class="summary-row"><td colspan="6">Итого, RUB</td><td>1000</td><td>0</td><td colspan="3"></td><td>'+amount+'</td><td>0</td><td colspan="5"></td></tr>';

test('market banners, row numbers, subtotals and page headings never create false partial holdings',()=>{
  const html=portfolio([holding()]).replace('</table>',
    '<tr><td colspan="18">Площадка: Фондовый рынок</td></tr>'+tr(['','Торговый код: 100TEST'])+
    '<tr class="rn">'+Array.from({length:18},(_,i)=>'<td>'+(i+1)+'</td>').join('')+'</tr>'+totalPortfolio(1320)+'</table>');
  const r=parse(bytes(document(cash()+html)));
  assert.equal(r.partial,false);assert.equal(r.holdings.length,1);assert.equal(r.reportedSecuritiesValue,1320);
  assert.ok(!r.warnings.some(w=>w.includes('Пропущено позиций')));
});

test('second report layout: end-only rubric, captions, matrix cash and alternative movement headings',()=>{
  const p=endOnly([['Тестовый фонд',' RU000 TEST001 ',12,'110,00','1 320,00'],['Итого, RUB','','','','1320']])
    .replace('<p>Портфель Ценных Бумаг</p><table>','<table><caption>Портфель Ценных Бумаг</caption>');
  const m=cashMatrix([['Основной рынок','RUB',1,500,100,'600,00',9000,0,9600],['Итого','',1,500,100,600,9000,0,9600],Array.from({length:9},(_,i)=>i+1)]);
  const f=section('Движение денежных средств за период',['Дата операции','Назначение','Валюта','Зачислено','Списано'],[
    ['15.01.2026','Ввод денежных средств','RUB','18000',''],['20.01.2026','Списание денежных средств по поручению клиента','RUB','','500']
  ]);
  const html=document(p+m+f,{account:'на открытие и ведение индивидуального инвестиционного счёта № I000TEST'})
    .replace('за период с 01.01.2026 по 31.01.2026','Период: с 1.1.2026 по 31.1.2026');
  const r=parse(bytes(html));
  assert.equal(r.partial,false);assert.equal(r.from,'2026-01-01');assert.equal(r.asOf,'2026-01-31');assert.equal(r.accountType,'iis');
  assert.equal(r.holdings[0].quantity,12);assert.equal(r.holdings[0].isin,'RU000TEST001');assert.equal(r.holdings[0].value,1320);
  assert.equal(r.cash,600);assert.equal(r.hasFlows,true);assert.deepEqual(r.flows.map(f=>f.amount),[18000,-500]);assert.equal(r.reportedSecuritiesValue,1320);
});

test('grouped rowspan headers select explicit end columns even when they precede start columns',()=>{
  const h='<p>Портфель Ценных Бумаг</p><table><tr class="table-header">'+
    '<td rowspan="2">Наименование</td><td rowspan="2">ISIN ценной бумаги</td><td rowspan="2">Валюта рыночной цены</td>'+
    '<td colspan="3">Конец периода</td><td colspan="3">Начало периода</td><td>Плановые</td></tr>'+
    tr(['Количество, шт','Рыночная цена','Рыночная стоимость, без НКД','Количество, шт','Рыночная цена','Рыночная стоимость, без НКД','Количество, шт'],'class="table-header"')+
    tr(['Тестовая акция','RU000TEST001','RUB',12,110,1320,10,100,1000,999])+'</table>';
  const r=parse(bytes(document(cash()+h)));
  assert.equal(r.partial,false);assert.equal(r.holdings.length,1);assert.equal(r.holdings[0].quantity,12);assert.equal(r.holdings[0].value,1320);
});

test('IIS hint comes only from the contract heading, never the number, security name or transfer text',()=>{
  for(const accountId of ['I000TEST','100TEST']){
    const r=parse(bytes(document(cash()+portfolio([holding({name:'Фонд ИИС'})])+flows([flow('Зачисление д/с на ИИС',100)]),{account:accountId})));
    assert.equal(r.accountType,undefined);
  }
  const r=parse(bytes(document(cash()+portfolio([holding()]),{account:'о ведении индивидуального инвестиционного счета I000TEST'})));
  assert.equal(r.accountType,'iis');assert.equal(r.accountHint,'•••TEST');
});

test('missing or malformed active position remains partial, but an explicit dash end balance is closed',()=>{
  const truncated=holding().slice(0,8);
  const missingQuantity=holding({quantity:'???'});
  const badIsin=holding({isin:'NOT-AN-ISIN'});
  for(const row of [truncated,missingQuantity,badIsin]){
    const r=parse(bytes(document(cash()+portfolio([row]))));assert.equal(r.partial,true);assert.equal(r.holdings.length,0);
  }
  const closed=parse(bytes(document(cash()+portfolio([holding({quantity:'—',value:'—'})]))));
  assert.equal(closed.partial,false);assert.equal(closed.holdings.length,0);
});

test('missing valuation preserves the identifiable position without permanently flagging partial',()=>{
  const r=parse(bytes(document(cash()+portfolio([holding({name:'Бумага без цены',value:'—',price:'—'})]))));
  assert.equal(r.partial,false);assert.equal(r.holdings.length,1);assert.equal(r.holdings[0].price,null);
  assert.equal(r.holdings[0].symbol,'RU000TEST001');
});

test('ISIN normalization and dictionary conflict never replace a direct ISIN with a namesake',()=>{
  const r=parse(bytes(document(cash()+portfolio([holding({isin:' ru000 test001 '})])+directory([
    ['Тестовая акция','OTHER','RU000TEST002','Другой эмитент','Акция','1']
  ]))));
  assert.equal(r.holdings[0].isin,'RU000TEST001');assert.equal(r.holdings[0].symbol,'RU000TEST001');assert.equal(r.partial,false);
});

test('cash summary column order is read from headers and totals/planned amounts are never added',()=>{
  const summary=section('Сводная информация по движению денежных средств за период',['Валюта','Описание операции','Сумма'],[
    ['RUB','Остаток на конец периода','600,00 ₽'],['RUB','Плановый исходящий остаток',9600],['RUB','Итого',99999]
  ]);
  const r=parse(bytes(document(summary+portfolio([holding()])+cashMatrix([['Основной рынок','RUB',1,500,100,600,9000,0,9600]]))));
  assert.equal(r.cash,600);assert.equal(r.partial,false);
});

test('conflicting ruble cash sources remain unknown instead of being summed or silently selected',()=>{
  const r=parse(bytes(document(cash(600)+portfolio([holding()])+cashMatrix([['Основной рынок','RUB',1,500,100,700,0,0,700]]))));
  assert.equal(r.cash,null);assert.ok(r.warnings.some(w=>w.includes('двух разделах')));
});

test('nonzero foreign cash is a genuine partial valuation; a zero foreign balance does not block it',()=>{
  for(const [amount,partial] of [[100,true],[0,false]]){
    const r=parse(bytes(document(cash(600)+cash(amount,'USD')+portfolio([holding()]))));
    assert.equal(r.cash,600);assert.equal(r.partial,partial);
  }
});

test('independent security totals detect missing value, allow rounding, and never use a colspan asset total',()=>{
  const mismatch=parse(bytes(document(cash()+portfolio([holding()]).replace('</table>',totalPortfolio(1500)+'</table>'))));
  assert.equal(mismatch.reportedSecuritiesValue,1500);assert.equal(mismatch.partial,true);
  assert.ok(mismatch.warnings.some(w=>w.includes('независимым итогом')));
  const rounded=parse(bytes(document(cash()+portfolio([holding()]).replace('</table>',totalPortfolio('1320,01')+'</table>'))));
  assert.equal(rounded.partial,false);
  const allAssets='<tr class="summary-row"><td colspan="8">Итого, RUB</td><td colspan="5">999999</td><td colspan="5"></td></tr>';
  const grouped=parse(bytes(document(cash()+portfolio([holding()]).replace('</table>',allAssets+'</table>'))));
  assert.equal(grouped.reportedSecuritiesValue,undefined);assert.equal(grouped.partial,false);
});

test('an explicit empty portfolio is complete while a missing portfolio without proof stays partial',()=>{
  const r=parse(bytes(document(cash(200)+'<p>Портфель Ценных Бумаг</p><table><tr><td>Ценные бумаги отсутствуют</td></tr></table>')));
  assert.equal(r.partial,false);assert.equal(r.reportedSecuritiesValue,0);assert.deepEqual(r.holdings,[]);
  assert.equal(parse(bytes(document(cash(200)))).partial,true);
});

test('a cash-only report may omit portfolio when independent end securities valuation is explicitly zero',()=>{
  const assets='<p>Оценка активов, руб.</p><table><tr class="table-header"><td rowspan="2">Торговая площадка</td><td colspan="3">Начало периода</td><td colspan="3">Конец периода</td><td colspan="3">Изменение</td></tr>'+
    tr(['Ценные бумаги','Денежные средства','Итого','Ценные бумаги','Денежные средства','Итого','Ценные бумаги','Денежные средства','Итого'],'class="table-header"')+
    tr(['Основной рынок',1000,500,1500,0,600,600,-1000,100,-900])+
    '<tr class="summary-row"><td>Итого</td><td colspan="3">1500</td><td colspan="3">600</td><td colspan="3">-900</td></tr></table>';
  const r=parse(bytes(document(assets+cash(600),{account:'на ведение индивидуального инвестиционного счета I000TEST'})));
  assert.equal(r.partial,false);assert.equal(r.reportedSecuritiesValue,0);assert.equal(r.cash,600);assert.equal(r.accountType,'iis');
  const missing=parse(bytes(document(assets.replace('>0</td><td>600','>200</td><td>600')+cash(600))));
  assert.equal(missing.partial,true);assert.equal(missing.reportedSecuritiesValue,undefined);
});

test('two anonymous same-day equal trades remain separate without a stable deal ID',()=>{
  const dict=directory([['Тестовая акция','TEST','RU000TEST001','Эмитент','Акция','1']]);
  const r=parse(bytes(document(cash()+trades([trade({id:''}),trade({id:''})])+dict)));
  assert.equal(r.trades.length,2);
});

test('UTF-8 saved with a stale cp1251 meta tag is decoded by content without corrupting Russian headings',()=>{
  const html=document(cash()+portfolio([holding()])).replace('charset="utf-8"','charset="windows-1251"');
  const r=parse(bytes(html));assert.equal(r.holdings[0].name,'Тестовая акция');assert.equal(r.partial,false);assert.equal(r.cash,600);
});

test('reversed report period never falls back to the report creation date',()=>{
  const r=parse(bytes(document(cash()+portfolio([holding()]),{start:'31.01.2026',end:'01.01.2026'})));
  assert.equal(r.asOf,'');assert.equal(r.from,'');assert.ok(r.warnings.some(w=>w.includes('противоречат')));
});

test('an explicit dictionary ticker is a reliable fallback when the optional ISIN is invalid',()=>{
  const dict=section('Справочник ценных бумаг',['Код','ISIN','Тикер','Наименование','Категория'],[
    ['INTERNAL1','RU000BATCH001','TEST','Тестовая акция','Акции']
  ]);
  const r=parse(bytes(document(cash()+portfolio([holding({isin:'RU000BATCH001'})])+trades([trade({code:'INTERNAL1'})])+dict)));
  assert.equal(r.partial,false);assert.equal(r.holdings[0].symbol,'TEST');assert.equal(r.holdings[0].isin,'');
  assert.equal(r.trades[0].symbol,'TEST');assert.deepEqual(r.warnings,[]);
});

test('invalid or out-of-period cash dates warn rather than quietly inventing contributions',()=>{
  const r=parse(bytes(document(cash()+portfolio([holding()])+flows([
    flow('Пополнение','100','','31.02.2026'),flow('Пополнение','100','','15.02.2026'),
    flow('Зачисление д/с с фондового рынка','100'),flow('Зачисление д/с на ИИС','200')
  ]))));
  assert.deepEqual(r.flows.map(f=>f.amount),[200]);assert.ok(r.warnings.some(w=>w.includes('нераспознанной датой')));
  assert.ok(r.warnings.some(w=>w.includes('вне указанного периода')));
});

test('a bond fund remains a fund based on its security category',()=>{
  const name='Фонд региональных облигаций';
  const dict=directory([[name,'EXAMPLE','RU000TEST001','Пример','Биржевой фонд','']]);
  const r=parse(bytes(document(cash()+portfolio([holding({name})])+dict)));
  assert.equal(r.holdings[0].type,'fund');
});

test('IIS register verifies otherwise anonymous credits by day, amount and multiplicity',()=>{
  const options={account:'на ведение индивидуального инвестиционного счета I000TEST'};
  const register=section('Информация о зачислениях денежных средств на ИИС',['Год','Дата операции','Сумма, руб.','Основание операции'],[
    ['2026','08.01.2026','900','Зачисление д/с на ИИС'],
    ['','10.01.2026','400','Зачисление д/с на ИИС'],
    ['','12.01.2026','700','Зачисление д/с на ИИС']
  ]);
  const history=flows([
    flow('Код договора TEST','900','','08.01.2026'),flow('Код договора TEST','900','','08.01.2026'),
    flow('Код договора TEST','400','','10.01.2026'),flow('Зачисление д/с','400','','10.01.2026'),
    flow('Бонус','700','','12.01.2026'),flow('Код договора TEST','700','','13.01.2026')
  ]);
  const html=cash()+portfolio([holding()])+register+history;
  assert.deepEqual(parse(bytes(document(html,options))).flows.map(f=>f.amount),[900,400]);
  assert.deepEqual(parse(bytes(document(html))).flows.map(f=>f.amount),[400]);
});

test('cross-checks securities and cash with end values in the assets summary',()=>{
  const summary='<p>Оценка активов, руб.</p><table><tr class="table-header"><td rowspan="2">Торговая площадка</td><td colspan="3">Начало периода</td><td colspan="3">Конец периода</td><td colspan="3">Плановые показатели</td></tr>'+
    tr(Array(3).fill(['Ценные бумаги','Денежные средства','Всего']).flat(),'class="table-header"')+
    tr(['Основной рынок',100,400,500,1320,600,1920,2000,300,2300])+
    '<tr><td>Итого</td><td colspan="3">500</td><td colspan="3">1920</td><td colspan="3">2300</td></tr></table>';
  const read=(rub,price)=>parse(bytes(document(summary+cash(rub)+portfolio([holding({value:price})]))));
  const r=read(600,1320);
  assert.equal(r.reportedTotal,1920);assert.equal(r.reportedSecuritiesValue,1320);assert.equal(r.partial,false);
  assert.equal(read(600,1300).partial,true);assert.equal(read(590,1320).partial,true);
});
