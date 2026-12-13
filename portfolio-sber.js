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
    let value=String(s??'').trim().replace(/[\s\u00a0\u202f]/g,'').replace(/−/g,'-').replace(/(?:₽|руб\.?)$/i,'');
    if(!value||/^[-–—]$/.test(value))return null;
    if(/^\([\d.,]+\)$/.test(value))value='-'+value.slice(1,-1);
    value=value.replace(',','.');
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)&&Number.isFinite(Number(value))?Number(value):null;
  }
  function date(s){
    const m=String(s||'').match(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/);if(!m)return '';
    const y=+m[3],mo=+m[2],d=+m[1],dt=new Date(Date.UTC(y,mo-1,d));
    return y>=1990&&y<=2100&&dt.getUTCFullYear()===y&&dt.getUTCMonth()===mo-1&&dt.getUTCDate()===d?`${m[3]}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`:'';
  }
  function decode(buffer){
    if(!(buffer instanceof ArrayBuffer)&&!ArrayBuffer.isView(buffer))throw new Error('Ожидается HTML-файл отчёта брокера.');
    const bytes=buffer instanceof ArrayBuffer?new Uint8Array(buffer):new Uint8Array(buffer.buffer,buffer.byteOffset,buffer.byteLength);
    if(bytes.length>15*1024*1024)throw new Error('Отчёт слишком большой: максимум 15 МБ.');
    const signature=new TextDecoder('windows-1251').decode(bytes.subarray(0,2000));
    let utf8='';try{utf8=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{}
    if(utf8&&/отч[её]т\s+брокера|портфель\s+ценных\s+бумаг/i.test(utf8))return utf8;
    if(/charset\s*=\s*["']?\s*(?:windows-1251|cp1251)/i.test(signature)||!utf8)return new TextDecoder('windows-1251').decode(bytes);
    return utf8;
  }
  function cellsOf(html){
    const rows=[];const pending=[];
    for(const match of html.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr\s*>/gi)){
      const cells=[],expanded=[],widths=[];let column=0;
      for(let i=0;i<pending.length;i++)if(pending[i]?.remaining>0){expanded[i]=pending[i].text;pending[i].remaining--;}
      for(const cell of match[2].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]\s*>/gi)){
        while(expanded[column]!==undefined)column++;
        const content=text(cell[2]);cells.push(content);
        const span=key=>Math.min(50,Math.max(1,Number(cell[1].match(new RegExp(key+'\\s*=\\s*["\']?(\\d+)','i'))?.[1]||1)));
        const width=span('colspan'),height=span('rowspan');
        for(let j=0;j<width;j++){expanded[column+j]=content;widths[column+j]=width;if(height>1)pending[column+j]={text:content,remaining:height-1};}
        column+=width;
      }
      if(cells.length)rows.push({cells,expanded,widths,header:/table-header/i.test(match[1])||/<th\b/i.test(match[2]),summary:/summary-row/i.test(match[1])});
    }
    return rows;
  }
  function index(headers,pattern){return headers.findIndex(h=>pattern.test(norm(h)));}
  const totalRow=row=>row.summary||/^(итого|всего)(?:\s|$|[:,])/i.test(row.cells.find(c=>c.trim())||'');
  const dataRow=row=>row.cells.length>1&&row.cells.some(c=>/[a-zа-я]/i.test(c))&&!totalRow(row)&&!row.header&&
    !/^(оборот|торговый код|торговая площадка|площадка|основной рынок|фондовый рынок|внебиржевой рынок)(?:\s|$|[:,])/i.test(row.cells.find(c=>c.trim())||'');
  const currency=s=>/^(rub|rur|sur|руб\.?|рубли|российский рубль|₽)$/i.test(String(s||'').trim());
  const isinOf=s=>{const code=String(s||'').replace(/\s/g,'').toUpperCase();return /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(code)?code:'';};
  const tickerOf=s=>{const code=String(s||'').trim().toUpperCase();return /^[A-Z0-9._-]{1,32}$/.test(code)?code:'';};
  const quantityHeader=/количество|остаток.*(?:шт|штук)/;
  const valueHeader=/рыночная стоимость|оценочная стоимость|стоимость.*(?:конец|исходящ)/;
  function columns(table,header){
    const h=header.expanded,position=table.rows.indexOf(header);
    const parents=table.rows.slice(Math.max(0,position-3),position).filter(r=>r.header||r.cells.some(c=>/начало периода|конец периода|плановые/i.test(c)));
    const description=i=>norm(h[i]+' '+parents.map(r=>r.expanded[i]||'').join(' '));
    const end=pattern=>{
      const candidates=h.map((v,i)=>pattern.test(norm(v))&&!/планов/i.test(description(i))?i:-1).filter(i=>i>=0);
      const explicit=candidates.filter(i=>/конец(?:\s+периода)?|исходящ/i.test(description(i)));
      if(explicit.length===1)return explicit[0];
      if(explicit.length>1)return -1;
      if(candidates.length>1)return candidates[1];
      return candidates.length===1&&!/начало|входящ/i.test(description(candidates[0]))?candidates[0]:-1;
    };
    return {h,end};
  }
  const kind=s=>/облиг|(?:^|\s)офз|bond/i.test(s)?'bond':/пай|паи|фонд|etf|бпиф|пиф/i.test(s)?'fund':/акци|stock|share/i.test(s)?'stock':'other';
  function parse(buffer){
    let html=decode(buffer);
    if(!/<table\b/i.test(html)||!(/отч[её]т\s+брокера/i.test(html)||/портфель\s+ценных\s+бумаг/i.test(html)))throw new Error('Формат не распознан. Нужен HTML-отчёт брокера СберИнвестиций, не PDF или Excel.');
    // Removing active contents is only for data integrity. Nothing below is given to a browser HTML parser.
    html=html.replace(/<!--[\s\S]*?(?:-->|$)/g,'').replace(/<(script|style|iframe|object|svg)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,'');
    const body=text(html),warnings=[],warn=message=>{if(!warnings.includes(message))warnings.push(message);};
    const period=body.match(/(?:за\s+)?период\s*:?\s*(?:с\s+)?(\d{1,2}\.\d{1,2}\.\d{4})\s*(?:по|[-–—])\s*(\d{1,2}\.\d{1,2}\.\d{4})/i);
    const result={from:date(period?.[1]),asOf:date(period?.[2]),holdings:[],cash:null,trades:[],flows:[],hasFlows:false,warnings};
    if(result.from&&result.asOf&&result.from>result.asOf){result.from='';result.asOf='';warn('Даты периода отчёта противоречат друг другу; проверьте дату снимка.');}
    const contract=body.match(/Договор\s+((?:на\s+(?:открытие\s+и\s+)?ведение|о\s+ведении)\s+индивидуального\s+инвестиционного\s+сч[её]та\s+)?(?:№\s*)?([a-zа-я0-9-]{4,30})\s+от\s+(\d{1,2}\.\d{1,2}\.\d{4})/i);
    const account=contract?.[2];
    if(account){result.accountId=account.toUpperCase();result.accountHint='•••'+account.slice(-4);}
    if(contract?.[1]&&date(contract[3]))result.accountType='iis';
    if(!result.asOf)warn('Не удалось определить дату окончания отчёта. Укажите дату снимка вручную.');
    const tables=[];let previousEnd=0;
    for(const match of html.matchAll(/<table\b[^>]*>[\s\S]*?<\/table\s*>/gi)){
      const context=text(html.slice(previousEnd,match.index)).slice(-1600)+' '+text(match[0].match(/<caption\b[^>]*>([\s\S]*?)<\/caption\s*>/i)?.[1]||'');
      if(/<table\b/i.test(match[0].slice(match[0].indexOf('>')+1)))throw new Error('Вложенные таблицы отчёта не поддерживаются.');
      tables.push({context,rows:cellsOf(match[0])});previousEnd=match.index+match[0].length;
    }
    if(tables.length>500)throw new Error('В отчёте слишком много таблиц.');
    const byName=new Map(),byCode=new Map();
    const add=(map,key,value)=>{key=norm(key);if(!key)return;if(map.has(key)&&(map.get(key)?.isin!==value.isin||!value.isin&&map.get(key)?.symbol!==value.symbol))map.set(key,null);else if(!map.has(key))map.set(key,value);};
    // Dictionary is often located after trades. Read it first, without treating its rows as positions.
    for(const table of tables){
      if(!/справочник\s+ценных\s+бумаг/i.test(table.context))continue;
      const header=table.rows.find(r=>r.cells.some(c=>/isin/i.test(c))&&r.cells.some(c=>/код/i.test(c)));if(!header)continue;
      const h=header.expanded,ni=index(h,/наименование/),ii=index(h,/isin/),ci=index(h,/^код(?:\s+цб)?$/),ti=index(h,/тикер/),ki=index(h,/категори|^вид/);
      for(const row of table.rows){if(!dataRow(row))continue;const c=row.expanded,isin=isinOf(c[ii]),ticker=ti>=0?tickerOf(c[ti]):'';if((!isin&&!ticker)||!c[ni])continue;
        const category=kind(c[ki]||'');
        const security={isin,name:c[ni],symbol:ticker||isin,type:category==='other'?kind(c[ni]):category};
        add(byName,c[ni],security);add(byCode,c[ci],security);add(byCode,isin,security);
      }
    }
    const seenHoldings=new Set(),seenTrades=new Set(),portfolioTotals=[];let hasPortfolio=false,portfolioTables=0,skippedHoldings=0,skippedTrades=0,incomplete=false;
    for(const table of tables){
      const portfolio=/портфель\s+ценных\s+бумаг/i.test(table.context);
      if(portfolio){
        hasPortfolio=true;
        portfolioTables++;
        const header=table.rows.find(r=>r.expanded.some(c=>quantityHeader.test(norm(c)))&&r.expanded.some(c=>/наименование|isin/i.test(c)));
        if(!header&&table.rows.some(r=>/нет (?:остатков|позиций|ценных бумаг)|ценные бумаги отсутствуют/i.test(r.cells.join(' ')))){portfolioTotals.push(0);continue;}
        if(!header){incomplete=true;warn('Не распознаны колонки остатков портфеля. Позиции из этой таблицы пропущены.');continue;}
        const {h,end}=columns(table,header);
        const ni=index(h,/наименование/),ii=index(h,/isin/),ci=index(h,/валюта/),qi=end(quantityHeader),pi=end(/рыночная цена|^цена/),vi=end(valueHeader),nomi=end(/^номинал/),nki=end(/^нкд/),si=index(h,/тикер/);
        if(qi<0||ni<0){incomplete=true;warn('Не определена колонка количества на конец периода; позиции из этой таблицы пропущены.');continue;}
        const rubValue=/руб|₽/i.test(h[vi]||'');let tableRub=true;
        for(const row of table.rows){if(!dataRow(row))continue;const c=row.expanded,directIsin=isinOf(c[ii]),name=c[ni]||directIsin;let quantity=num(c[qi]);
          if(quantity===null&&/^[-–—]$/.test((c[qi]||'').trim()))quantity=0;
          if(!name||quantity===null){if(name&&!/наименование/i.test(name)&&(directIsin||ci>=0&&currency(c[ci])||byName.has(norm(name))||c.length>=h.length))skippedHoldings++;continue;}if(quantity===0)continue;
          if(!(ci>=0&&currency(c[ci]))&&!rubValue){tableRub=false;incomplete=true;warn('Позиции без подтверждённой рублёвой цены или в иностранной валюте пропущены.');continue;}
          const named=byName.get(norm(name));
          const security=byCode.get(norm(directIsin))||(!directIsin||named?.isin===directIsin?named:null);const isin=directIsin||security?.isin||'';const symbol=si>=0?tickerOf(c[si])||isin:security?.symbol||isin;
          if(!symbol){skippedHoldings++;continue;}
          let type=security?.type||kind(name),value=num(c[vi]),price=num(c[pi]),nominal=num(c[nomi]),nkd=num(c[nki]);
          const priceInRub=ci>=0&&currency(c[ci])||/руб|₽/i.test(h[pi]||'');
          if(type==='other'&&nkd>0)type='bond';
          // Prefer the report's total, divided by settled quantity. This correctly converts bond %-of-face quotations.
          if(value!==null)price=value/quantity;
          else if(priceInRub&&type==='bond'&&price!==null&&nominal!==null){price=price*nominal/100;value=price*quantity;}
          else if(priceInRub&&(type==='stock'||type==='fund')){if(price!==null)value=price*quantity;}
          else{price=null;value=null;}
          if(value===null)warn('Для части позиций нет надёжной рублёвой оценки; стоимость оставлена пустой.');
          if(type==='bond')warn('Облигации оценены без НКД; купонный доход не включён в стоимость снимка.');
          const key=[symbol,name,quantity,value].join('|');if(seenHoldings.has(key))continue;seenHoldings.add(key);
          result.holdings.push({symbol,name,isin,quantity,price,value,type});
        }
        // Independent, explicitly aligned end-value totals. Colspan totals for
        // all assets are not security values and must never be treated as such.
        const totals=table.rows.filter(row=>totalRow(row)&&/^(?:итого|всего)(?:\s*[,.:]?\s*(?:rub|rur|sur|руб\.?|₽))?\s*:?$/i.test(row.cells.find(c=>c.trim())||''))
          .filter(row=>vi>=0&&row.widths[vi]===1&&(tableRub||row.expanded.some(currency)))
          .map(row=>num(row.expanded[vi])).filter(value=>value!==null);
        if(totals.length&&totals.every(value=>Math.abs(value-totals[0])<.005))portfolioTotals.push(totals[0]);
      }
      if(/сделки\s+купли\s*[/-]\s*продажи\s+ценных\s+бумаг/i.test(table.context)){
        const header=table.rows.find(r=>r.cells.some(c=>/дата заключения/i.test(c))&&r.cells.some(c=>/количество/i.test(c)));if(!header){warn('Таблица сделок найдена, но её колонки не поддерживаются.');continue;}
        const h=header.expanded,di=index(h,/дата заключения/),ni=index(h,/наименование/),ci=index(h,/код.*цб/),vi=index(h,/^валюта/),sidei=index(h,/^вид$/),qi=index(h,/количество/),pi=index(h,/^цена/),ai=index(h,/^сумма$/),idi=index(h,/номер сделки/);
        const feeCols=h.map((v,i)=>/комиссия/i.test(v)?i:-1).filter(i=>i>=0);
        for(const row of table.rows){const c=row.expanded;if(!date(c[di]))continue;const side=/^покупка$/i.test(c[sidei])?'buy':/^продажа$/i.test(c[sidei])?'sell':null;if(!side){skippedTrades++;continue;}
          if(!currency(c[vi])){warn('Сделки в иностранной валюте пропущены.');continue;}
          const security=byCode.get(norm(c[ci]))||byName.get(norm(c[ni]));const isin=security?.isin||isinOf(c[ci]);
          const quantity=num(c[qi]),amount=num(c[ai]);if(!(security?.symbol||isin)||!(quantity>0)||amount===null){skippedTrades++;continue;}
          const fees=feeCols.map(i=>num(c[i]));const fee=fees.length&&fees.every(v=>v!==null)?fees.reduce((sum,v)=>sum+v,0):null;
          if(fee===null)warn('Для части сделок комиссия неизвестна; она не заменена нулём.');
          if(security?.type==='bond')warn('Суммы сделок с облигациями приведены без НКД; они не описывают полное списание или зачисление денег.');
          const trade={date:date(c[di]),id:c[idi]||'',side,symbol:security?.symbol||isin,name:c[ni]||security?.name||isin,quantity,price:amount/quantity,amount,fee};
          const key=trade.id?[trade.date,trade.id].join('|'):'';if(key&&seenTrades.has(key))continue;if(key)seenTrades.add(key);result.trades.push(trade);
        }
      }
    }
    if(skippedHoldings)warn('Пропущено позиций с неизвестным идентификатором или количеством: '+skippedHoldings+'.');
    if(skippedTrades)warn('Пропущено неподдерживаемых или неоднозначных сделок: '+skippedTrades+'.');
    if(portfolioTables&&portfolioTotals.length===portfolioTables)result.reportedSecuritiesValue=portfolioTotals.reduce((sum,value)=>sum+value,0);
    let cashSeen=false,cash=0,balanceSeen=false,balanceCash=0;const cashKeys=new Set(),balanceKeys=new Set();
    for(const table of tables){
      if(/сводная информация по движению денежных средств/i.test(table.context)){
      const header=table.rows.find(row=>row.expanded.some(c=>/описание/i.test(c))&&row.expanded.some(c=>/сумма/i.test(c)));
      const h=header?.expanded||[],di=header?index(h,/описание/):0,ai=header?index(h,/сумма/):1,ci=header?index(h,/валюта/):2;
      for(const row of table.rows){const c=row.expanded;if(!/^(?:исходящий остаток|остаток на конец периода)(?:\s|$|[:,])/i.test(c[di]||''))continue;
        const amount=num(c[ai]);if(amount===null)continue;if(!currency(c[ci])){if(amount!==0)incomplete=true;warn('Остатки иностранной валюты не включены в рублёвые деньги.');continue;}
        const key=norm(table.context)+'|'+c.join('|');if(cashKeys.has(key))continue;cashKeys.add(key);cash+=amount;cashSeen=true;
      }
      }else if(/денежные\s+средства|остатки\s+денежных\s+средств/i.test(table.context)){
        const header=table.rows.find(row=>row.expanded.some(c=>/валюта/i.test(c))&&row.expanded.some(c=>/конец периода|исходящий остаток/i.test(c)));
        if(!header)continue;
        const {h,end}=columns(table,header),ci=index(h,/валюта/),ai=end(/^конец периода|^исходящий остаток|^остаток.*конец периода/);
        if(ci<0||ai<0)continue;
        for(const row of table.rows){if(row.header||totalRow(row)||!row.cells.some(c=>/[a-zа-я]/i.test(c)))continue;const c=row.expanded,amount=num(c[ai]);if(amount===null)continue;
          if(!currency(c[ci])){if(amount!==0){incomplete=true;warn('Остатки иностранной валюты не включены в рублёвые деньги.');}continue;}
          const key=norm(table.context)+'|'+c.join('|');if(balanceKeys.has(key))continue;balanceKeys.add(key);balanceCash+=amount;balanceSeen=true;
        }
      }
    }
    if(cashSeen&&balanceSeen&&Math.abs(cash-balanceCash)>.01)warn('Рублёвые остатки в двух разделах отчёта расходятся; сверьте сумму денег вручную.');
    else if(cashSeen||balanceSeen)result.cash=cashSeen?cash:balanceCash;
    if(result.cash===null)
      warn('Рублёвый исходящий остаток денег не найден или неоднозначен; он не заменён нулём.');
    // A bank reference alone does not establish a deposit. Match otherwise
    // ambiguous credits one-to-one with the dated IIS contribution register.
    const datedDeposits=new Map(),unclassified=[];
    const keyOf=(day,amount)=>day+'/'+Math.round(amount*100);
    if(result.accountType==='iis')for(const table of tables){
      if(!/информация о зачислениях денежных средств на иис/i.test(table.context))continue;
      const h=table.rows.find(row=>row.expanded.some(v=>/основание операции/i.test(v)))?.expanded||[];
      const di=index(h,/^дата операции$/),ai=index(h,/^сумма,?\s*(?:руб|₽)/),oi=index(h,/^основание операции$/);
      if([di,ai,oi].some(i=>i<0))continue;
      for(const row of table.rows){
        const c=row.expanded,when=date(c[di]),amount=num(c[ai]);
        if(!when||!(amount>0)||!/^зачисление (?:д\s*\/\s*с|денежных средств) на иис$/.test(norm(c[oi])))continue;
        const key=keyOf(when,amount);
        datedDeposits.set(key,(datedDeposits.get(key)||0)+1);
      }
    }
    for(const table of tables){
      if(!/(?:^|\s)движение денежных средств за период/i.test(table.context)||/сводная информация/i.test(table.context))continue;
      const header=table.rows.find(r=>r.cells.some(c=>/описание операции|^операция$|назначение/i.test(c))&&r.cells.some(c=>/сумма зачисления|^зачислен|^приход/i.test(c)));
      if(!header){warn('Движения денег найдены, но их формат не поддерживается: пополнения нужно проверить вручную.');continue;}
      const h=header.expanded,di=index(h,/^дата(?: операции)?$/),oi=index(h,/описание операции|^операция$|назначение/),ci=index(h,/валюта/),credit=index(h,/сумма зачисления|^зачислен|^приход/),debit=index(h,/сумма списания|^списан|^расход/);
      if([di,oi,ci,credit,debit].some(i=>i<0)){warn('Не все колонки движений денег распознаны: пополнения нужно проверить вручную.');continue;}
      result.hasFlows=true;
      for(const row of table.rows){const c=row.expanded,when=date(c[di]);if(!when){
          if(!row.header&&!totalRow(row)&&/[a-zа-я]/i.test(c[oi]||'')&&(num(c[credit])!==null||num(c[debit])!==null))warn('Есть денежные операции с нераспознанной датой; проверьте историю пополнений вручную.');
          continue;
        }const description=norm(c[oi]);
        if(!currency(c[ci])){warn('Движения иностранной валюты не включены в пополнения/выводы.');continue;}
        if(/купон|дивид|погаш|сделк|продаж|покупк|репо|комисс|налог|процент|внутрен|сальдо|возврат|переоцен|корпорат|бонус|кешб|кэшб|между|площадк|зачисление цб|списание цб/.test(description))continue;
        if(/зачислен.*(?:с|из)\s+(?:фондового|валютного|срочного)\s+рынка/.test(description))continue;
        const incoming=/пополнение|(?:^|\s)ввод(?:\s|$)|(?:зачислен|поступлен).*?(?:денежн.*средств|д\s*\/\s*с|(?:^|\s)дс(?:\s|$))/.test(description);
        const outgoing=/вывод|перевод на банковск.*счет|списан.*(?:по поручению|на банковск.*счет)/.test(description);
        const movementNumber=s=>!String(s||'').trim()||/^[-–—]$/.test(String(s).trim())?0:num(s);
        const cr=movementNumber(c[credit]),dr=movementNumber(c[debit]);
        if(cr===null||dr===null||cr<0||dr<0||cr&&dr){warn('Неоднозначная сумма внешнего движения денег пропущена.');continue;}
        const amount=cr-dr;
        if(!amount||incoming&&amount<0||outgoing&&amount>0){warn('Неоднозначная сумма внешнего движения денег пропущена.');continue;}
        if(result.from&&when<result.from||result.asOf&&when>result.asOf){warn('Внешнее движение денег вне указанного периода отчёта пропущено; сверьте дату операции.');continue;}
        // Identical same-day deposits can be separate real payments. Without a bank ID keep every row.
        const transfer={date:when,amount,id:''};
        if(!incoming&&!outgoing)unclassified.push(transfer);
        else result.flows.push(transfer);
      }
    }
    for(const [entries,unknown] of [[result.flows,false],[unclassified,true]])for(const f of entries){
      const key=keyOf(f.date,f.amount),count=datedDeposits.get(key)||0;
      if(count)datedDeposits.set(key,count-1);
      if(unknown){
        if(count)result.flows.push(f);
        else warn('Есть денежные операции, которые не удалось уверенно отнести к внешним пополнениям или выводам. Проверьте историю.');
      }
    }
    // The top-level assets matrix gives an independent end-of-period total,
    // even when the holdings table only has merged market subtotals.
    for(const table of tables){
      if(!/оценка активов.*(?:руб|₽)/i.test(table.context))continue;
      const header=table.rows.find(row=>row.expanded.some(c=>/ценные бумаги|стоимость цб/i.test(c)));
      if(!header)continue;
      const {end}=columns(table,header);
      const vi=end(/ценные бумаги|стоимость цб/),ci=end(/^денежные средства$/),ti=end(/^(всего|итого)$/);
      if([vi,ci,ti].some(i=>i<0))continue;
      const markets=table.rows.filter(row=>!row.header&&!totalRow(row)&&/[a-zа-я]/i.test(row.cells[0]||'')&&row.cells.length>1);
      if(!markets.length||!markets.every(row=>[vi,ci,ti].every(i=>row.widths[i]===1&&num(row.expanded[i])!==null)))continue;
      const sum=i=>Math.round(markets.reduce((n,row)=>n+num(row.expanded[i]),0)*100)/100;
      const total=sum(ti),securities=sum(vi),rubles=sum(ci);
      if(Math.abs(total-securities-rubles)>.02)continue;
      if(result.reportedSecuritiesValue!==undefined&&Math.abs(result.reportedSecuritiesValue-securities)>.02){
        incomplete=true;warn('Итоги бумаг в двух разделах отчёта расходятся. Сверьте позиции.');
      }
      result.reportedSecuritiesValue=securities;
      result.reportedTotal=total;
      if(result.cash!==null&&Math.abs(rubles-result.cash)>.01){
        incomplete=true;warn('Остаток рублей отличается от сводной оценки активов. Проверьте сумму.');
      }
      break;
    }
    let confirmedEmpty=false;
    if(!hasPortfolio){
      // Some cash-only reports omit the portfolio table. An explicit zero in
      // each market's end-of-period securities valuation confirms that case.
      // Do not mistake a colspan total of securities + cash for securities.
      for(const table of tables){
        if(!/оценка активов.*(?:руб|₽)/i.test(table.context))continue;
        const header=table.rows.find(row=>row.expanded.some(c=>/ценные бумаги|стоимость цб/i.test(c)));
        if(!header)continue;
        const {end}=columns(table,header),vi=end(/ценные бумаги|стоимость цб/);
        if(vi<0)continue;
        const values=table.rows.filter(row=>!row.header&&!totalRow(row)&&/[a-zа-я]/i.test(row.cells[0]||'')&&row.widths[vi]===1)
          .map(row=>num(row.expanded[vi]));
        if(values.length&&values.every(value=>value===0))confirmedEmpty=true;
        else if(values.length){confirmedEmpty=false;break;}
      }
      if(confirmedEmpty)result.reportedSecuritiesValue=0;
    }
    if(result.reportedSecuritiesValue!==undefined&&result.holdings.every(h=>h.value!==null)){
      const parsed=result.holdings.reduce((sum,h)=>sum+h.value,0);
      if(Math.abs(parsed-result.reportedSecuritiesValue)>Math.max(.05,result.holdings.length*.01)){
        incomplete=true;warn('Сумма позиций расходится с независимым итогом ценных бумаг в отчёте; сверьте состав.');
      }
    }
    result.partial=(!hasPortfolio&&!confirmedEmpty)||incomplete||skippedHoldings>0;
    if(!hasPortfolio&&!confirmedEmpty)warn('Раздел портфеля не найден. Отчёт не подтверждает текущий состав активов.');
    if(!result.holdings.length&&result.cash===null&&!result.trades.length&&!result.hasFlows)throw new Error('В отчёте не найдены поддерживаемые данные. Проверьте, что это полный HTML-отчёт СберИнвестиций.');
    result.trades.sort((a,b)=>a.date.localeCompare(b.date));result.flows.sort((a,b)=>a.date.localeCompare(b.date));
    return result;
  }
  return {parse};
});
