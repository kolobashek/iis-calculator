/* Local Sber broker-report reader. Never creates DOM, executes HTML, or fetches URLs.
 * Format checked against public fictitious 2025/2026 reports:
 * https://github.com/hexqnt/sber-invest-report/tree/master/tests/fixtures
 * Bond quotation convention: https://www.sberbank.ru/ru/person/investments/broker_service/faq/7782
 */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.SberReport=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const norm=s=>String(s||'').toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ').trim();
  function entities(text){
    const named={nbsp:' ',amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",minus:'-',ndash:'-',mdash:'-',sup1:'¹',sup2:'²',sup3:'³'};
    return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi,(all,key)=>{
      if(key[0]!=='#')return named[key.toLowerCase()]??all;
      const n=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):parseInt(key.slice(1),10);
      return n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):'';
    });
  }
  const text=html=>entities(html.replace(/<[^>]*>/g,' ')).replace(/[\s\u00a0\u202f]+/g,' ').trim();
  function num(s){
    let value=String(s??'').trim().replace(/[\s\u00a0\u202f]/g,'').replace(/−/g,'-');
    if(!value||/^[-–—]$/.test(value))return null;
    if(/^\([\d.,]+\)$/.test(value))value='-'+value.slice(1,-1);
    value=value.replace(',','.');
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)&&Number.isFinite(Number(value))?Number(value):null;
  }
  function date(s){
    const m=String(s||'').match(/\b(\d{2})\.(\d{2})\.(\d{4})\b/);if(!m)return '';
    const y=+m[3],mo=+m[2],d=+m[1],dt=new Date(Date.UTC(y,mo-1,d));
    return y>=1990&&y<=2100&&dt.getUTCFullYear()===y&&dt.getUTCMonth()===mo-1&&dt.getUTCDate()===d?`${m[3]}-${m[2]}-${m[1]}`:'';
  }
  function decode(buffer){
    if(!(buffer instanceof ArrayBuffer)&&!ArrayBuffer.isView(buffer))throw new Error('Ожидается HTML-файл отчёта брокера.');
    const bytes=buffer instanceof ArrayBuffer?new Uint8Array(buffer):new Uint8Array(buffer.buffer,buffer.byteOffset,buffer.byteLength);
    if(bytes.length>15*1024*1024)throw new Error('Отчёт слишком большой: максимум 15 МБ.');
    const signature=new TextDecoder('windows-1251').decode(bytes.subarray(0,2000));
    if(/charset\s*=\s*["']?\s*(?:windows-1251|cp1251)/i.test(signature))return new TextDecoder('windows-1251').decode(bytes);
    try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return new TextDecoder('windows-1251').decode(bytes);}
  }
  function cellsOf(html){
    const rows=[];const pending=[];
    for(const match of html.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr\s*>/gi)){
      const cells=[],expanded=[];let column=0;
      for(let i=0;i<pending.length;i++)if(pending[i]?.remaining>0){expanded[i]=pending[i].text;pending[i].remaining--;}
      for(const cell of match[2].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]\s*>/gi)){
        while(expanded[column]!==undefined)column++;
        const content=text(cell[2]);cells.push(content);
        const span=key=>Math.min(50,Math.max(1,Number(cell[1].match(new RegExp(key+'\\s*=\\s*["\']?(\\d+)','i'))?.[1]||1)));
        const width=span('colspan'),height=span('rowspan');
        for(let j=0;j<width;j++){expanded[column+j]=content;if(height>1)pending[column+j]={text:content,remaining:height-1};}
        column+=width;
      }
      if(cells.length)rows.push({cells,expanded,header:/table-header/i.test(match[1])||/<th\b/i.test(match[2])});
    }
    return rows;
  }
  function index(headers,pattern){return headers.findIndex(h=>pattern.test(norm(h)));}
  const dataRow=row=>row.cells.some(c=>/[a-zа-я]/i.test(c))&&!/^(итого|всего|оборот|торговый код|основной рынок|фондовый рынок)(?:\s|$|[:,])/i.test(row.cells[0]||'')&&!row.header;
  const currency=s=>/^(rub|rur|sur|руб\.?|российский рубль)$/i.test(String(s||'').trim());
  const kind=s=>/облиг|(?:^|\s)офз|bond/i.test(s)?'bond':/пай|паи|фонд|etf|бпиф|пиф/i.test(s)?'fund':/акци|stock|share/i.test(s)?'stock':'other';
  function parse(buffer){
    let html=decode(buffer);
    if(!/<table\b/i.test(html)||!(/отч[её]т\s+брокера/i.test(html)||/портфель\s+ценных\s+бумаг/i.test(html)))throw new Error('Формат не распознан. Нужен HTML-отчёт брокера СберИнвестиций, не PDF или Excel.');
    // Removing active contents is only for data integrity. Nothing below is given to a browser HTML parser.
    html=html.replace(/<!--[\s\S]*?(?:-->|$)/g,'').replace(/<(script|style|iframe|object|svg)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,'');
    const body=text(html),warnings=[],warn=message=>{if(!warnings.includes(message))warnings.push(message);};
    const period=body.match(/за\s+период\s+с\s+(\d{2}\.\d{2}\.\d{4})\s+по\s+(\d{2}\.\d{2}\.\d{4})/i);
    const result={from:date(period?.[1]),asOf:date(period?.[2]),holdings:[],cash:null,trades:[],flows:[],hasFlows:false,warnings};
    const account=body.match(/Договор\s+(?:на\s+ведение\s+индивидуального\s+инвестиционного\s+сч[её]та\s+)?(?:№\s*)?([a-zа-я0-9-]{4,30})\s+от\s+\d{2}\.\d{2}\.\d{4}/i)?.[1];
    if(account){result.accountId=account.toUpperCase();result.accountHint='•••'+account.slice(-4);}
    if(!result.asOf)warn('Не удалось определить дату окончания отчёта. Укажите дату снимка вручную.');
    const tables=[];let previousEnd=0;
    for(const match of html.matchAll(/<table\b[^>]*>[\s\S]*?<\/table\s*>/gi)){
      const context=text(html.slice(previousEnd,match.index)).slice(-1600);
      if(/<table\b/i.test(match[0].slice(match[0].indexOf('>')+1)))throw new Error('Вложенные таблицы отчёта не поддерживаются.');
      tables.push({context,rows:cellsOf(match[0])});previousEnd=match.index+match[0].length;
    }
    if(tables.length>500)throw new Error('В отчёте слишком много таблиц.');
    const byName=new Map(),byCode=new Map();
    const add=(map,key,value)=>{key=norm(key);if(!key)return;if(map.has(key)&&map.get(key)?.isin!==value.isin)map.set(key,null);else if(!map.has(key))map.set(key,value);};
    // Dictionary is often located after trades. Read it first, without treating its rows as positions.
    for(const table of tables){
      if(!/справочник\s+ценных\s+бумаг/i.test(table.context))continue;
      const header=table.rows.find(r=>r.cells.some(c=>/isin/i.test(c))&&r.cells.some(c=>/код/i.test(c)));if(!header)continue;
      const h=header.expanded,ni=index(h,/наименование/),ii=index(h,/isin/),ci=index(h,/^код$/),ti=index(h,/тикер/),ki=index(h,/категори|^вид/);
      for(const row of table.rows){if(!dataRow(row))continue;const c=row.expanded,isin=c[ii]?.trim();if(!isin||/isin/i.test(isin)||!c[ni])continue;
        const security={isin,name:c[ni],symbol:ti>=0?c[ti]||isin:isin,type:kind((c[ki]||'')+' '+c[ni])};
        add(byName,c[ni],security);add(byCode,c[ci],security);add(byCode,isin,security);
      }
    }
    const seenHoldings=new Set(),seenTrades=new Set();let hasPortfolio=false,skippedHoldings=0,skippedTrades=0,incomplete=false;
    for(const table of tables){
      const portfolio=/портфель\s+ценных\s+бумаг/i.test(table.context);
      if(portfolio){
        hasPortfolio=true;
        const header=table.rows.find(r=>r.cells.filter(c=>/количество/i.test(c)).length>=2)||table.rows.find(r=>r.cells.some(c=>/количество.*(?:конец|исходящ)|(?:конец|исходящ).*количество/i.test(c)));
        if(!header){incomplete=true;warn('Не распознаны колонки остатков портфеля. Позиции из этой таблицы пропущены.');continue;}
        const h=header.expanded,all=pattern=>h.map((v,i)=>pattern.test(norm(v))?i:-1).filter(i=>i>=0);
        const second=pattern=>{const indexes=all(pattern);return indexes.length>1?indexes[1]:indexes[0]??-1;};
        const ni=index(h,/наименование/),ii=index(h,/isin/),ci=index(h,/валюта/),qi=second(/количество/),pi=second(/рыночная цена/),vi=second(/рыночная стоимость/),nomi=second(/^номинал/),nki=second(/^нкд/),si=index(h,/тикер/);
        for(const row of table.rows){if(!dataRow(row))continue;const c=row.expanded,name=c[ni],quantity=num(c[qi]);if(!name||quantity===null){if(name&&!/наименование/i.test(name)&&c.length>=h.length)skippedHoldings++;continue;}if(quantity===0)continue;
          if(ci<0||!currency(c[ci])){incomplete=true;warn('Позиции без подтверждённой рублёвой цены или в иностранной валюте пропущены.');continue;}
          const security=byCode.get(norm(c[ii]))||byName.get(norm(name));const isin=c[ii]||security?.isin||'';const symbol=si>=0?c[si]||isin:security?.symbol||isin;
          if(!symbol){skippedHoldings++;continue;}
          let type=security?.type||kind(name),value=num(c[vi]),price=num(c[pi]),nominal=num(c[nomi]),nkd=num(c[nki]);
          if(type==='other'&&nkd>0)type='bond';
          // Prefer the report's total, divided by settled quantity. This correctly converts bond %-of-face quotations.
          if(value!==null)price=value/quantity;
          else if(type==='bond'&&price!==null&&nominal!==null){price=price*nominal/100;value=price*quantity;}
          else if(type==='stock'||type==='fund'){if(price!==null)value=price*quantity;}
          else{price=null;value=null;}
          if(value===null)warn('Для части позиций нет надёжной рублёвой оценки; стоимость оставлена пустой.');
          if(type==='bond')warn('Облигации оценены без НКД; купонный доход не включён в стоимость снимка.');
          const key=[symbol,name,quantity,value].join('|');if(seenHoldings.has(key))continue;seenHoldings.add(key);
          result.holdings.push({symbol,name,isin,quantity,price,value,type});
        }
      }
      if(/сделки\s+купли\s*[/-]\s*продажи\s+ценных\s+бумаг/i.test(table.context)){
        const header=table.rows.find(r=>r.cells.some(c=>/дата заключения/i.test(c))&&r.cells.some(c=>/количество/i.test(c)));if(!header){warn('Таблица сделок найдена, но её колонки не поддерживаются.');continue;}
        const h=header.expanded,di=index(h,/дата заключения/),ni=index(h,/наименование/),ci=index(h,/код.*цб/),vi=index(h,/^валюта/),sidei=index(h,/^вид$/),qi=index(h,/количество/),pi=index(h,/^цена/),ai=index(h,/^сумма$/),idi=index(h,/номер сделки/);
        const feeCols=h.map((v,i)=>/комиссия/i.test(v)?i:-1).filter(i=>i>=0);
        for(const row of table.rows){const c=row.expanded;if(!date(c[di]))continue;const side=/^покупка$/i.test(c[sidei])?'buy':/^продажа$/i.test(c[sidei])?'sell':null;if(!side){skippedTrades++;continue;}
          if(!currency(c[vi])){warn('Сделки в иностранной валюте пропущены.');continue;}
          const security=byCode.get(norm(c[ci]))||byName.get(norm(c[ni]));const isin=security?.isin||(/^([A-Z]{2}[A-Z0-9]{9}\d)$/.test(c[ci]||'')?c[ci]:'');
          const quantity=num(c[qi]),amount=num(c[ai]);if(!isin||!(quantity>0)||amount===null){skippedTrades++;continue;}
          const fees=feeCols.map(i=>num(c[i]));const fee=fees.length&&fees.every(v=>v!==null)?fees.reduce((sum,v)=>sum+v,0):null;
          if(fee===null)warn('Для части сделок комиссия неизвестна; она не заменена нулём.');
          if(security?.type==='bond')warn('Суммы сделок с облигациями приведены без НКД; они не описывают полное списание или зачисление денег.');
          const trade={date:date(c[di]),id:c[idi]||'',side,symbol:security?.symbol||isin,name:c[ni]||security?.name||isin,quantity,price:amount/quantity,amount,fee};
          const key=trade.id?[trade.date,trade.id].join('|'):JSON.stringify(trade);if(seenTrades.has(key))continue;seenTrades.add(key);result.trades.push(trade);
        }
      }
    }
    if(skippedHoldings)warn('Пропущено позиций с неизвестным идентификатором или количеством: '+skippedHoldings+'.');
    if(skippedTrades)warn('Пропущено неподдерживаемых или неоднозначных сделок: '+skippedTrades+'.');
    let cashSeen=false,cash=0;const cashKeys=new Set();
    for(const table of tables){
      if(!/сводная информация по движению денежных средств/i.test(table.context))continue;
      for(const row of table.rows){const c=row.expanded;if(!/^исходящий остаток(?:\s|$|[:,])/i.test(c[0]||''))continue;
        const amount=num(c[1]);if(amount===null)continue;if(!currency(c[2])){warn('Остатки иностранной валюты не включены в рублёвые деньги.');continue;}
        const key=norm(table.context)+'|'+c.join('|');if(cashKeys.has(key))continue;cashKeys.add(key);cash+=amount;cashSeen=true;
      }
    }
    if(cashSeen)result.cash=cash;
    else warn('Рублёвый исходящий остаток денег не найден; он не заменён нулём.');
    for(const table of tables){
      if(!/(?:^|\s)движение денежных средств за период/i.test(table.context)||/сводная информация/i.test(table.context))continue;
      const header=table.rows.find(r=>r.cells.some(c=>/описание операции/i.test(c))&&r.cells.some(c=>/сумма зачисления/i.test(c)));
      if(!header){warn('Движения денег найдены, но их формат не поддерживается: пополнения нужно проверить вручную.');continue;}
      const h=header.expanded,di=index(h,/^дата$/),oi=index(h,/описание операции/),ci=index(h,/валюта/),credit=index(h,/сумма зачисления/),debit=index(h,/сумма списания/);
      if([di,oi,ci,credit,debit].some(i=>i<0)){warn('Не все колонки движений денег распознаны: пополнения нужно проверить вручную.');continue;}
      result.hasFlows=true;
      for(const row of table.rows){const c=row.expanded,when=date(c[di]);if(!when)continue;const description=norm(c[oi]);
        if(!currency(c[ci])){warn('Движения иностранной валюты не включены в пополнения/выводы.');continue;}
        if(/купон|дивид|погаш|сделк|продаж|покупк|репо|комисс|налог|процент|внутрен|сальдо|возврат|переоцен|корпорат|бонус|кешб|кэшб|между|площадк|зачисление цб|списание цб/.test(description))continue;
        const incoming=/пополнение|(?:зачислен|поступлен).*?(?:денежн.*средств|д\s*\/\s*с|(?:^|\s)дс(?:\s|$))/.test(description);
        const outgoing=/вывод|перевод на банковск.*счет/.test(description);
        if(!incoming&&!outgoing){warn('Есть денежные операции, которые не удалось уверенно отнести к внешним пополнениям или выводам; проверьте историю.');continue;}
        const movementNumber=s=>!String(s||'').trim()||/^[-–—]$/.test(String(s).trim())?0:num(s);
        const cr=movementNumber(c[credit]),dr=movementNumber(c[debit]);
        if(cr===null||dr===null||cr<0||dr<0||cr&&dr){warn('Неоднозначная сумма внешнего движения денег пропущена.');continue;}
        const amount=cr-dr;
        if(!amount||incoming&&amount<0||outgoing&&amount>0){warn('Неоднозначная сумма внешнего движения денег пропущена.');continue;}
        // Identical same-day deposits can be separate real payments. Without a bank ID keep every row.
        result.flows.push({date:when,amount,id:''});
      }
    }
    result.partial=!hasPortfolio||incomplete||skippedHoldings>0;
    if(!hasPortfolio)warn('Раздел портфеля не найден. Отчёт не подтверждает текущий состав активов.');
    if(!result.holdings.length&&result.cash===null&&!result.trades.length&&!result.hasFlows)throw new Error('В отчёте не найдены поддерживаемые данные. Проверьте, что это полный HTML-отчёт СберИнвестиций.');
    result.trades.sort((a,b)=>a.date.localeCompare(b.date));result.flows.sort((a,b)=>a.date.localeCompare(b.date));
    return result;
  }
  return {parse};
});
