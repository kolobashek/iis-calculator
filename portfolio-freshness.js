/* Freshness describes the evidence stored in a snapshot, never a live connection.
 * No storage, network requests, account identifiers or portfolio amounts are used.
 */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.PortfolioFreshness=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const accounts={iis:'ИИС-3',broker:'Брокерский'};
  const CHECK_MAX_AGE=15*60*1000;
  const finite=value=>typeof value==='number'&&Number.isFinite(value);
  function isoDay(value){
    if(typeof value!=='string')return '';
    const day=value.slice(0,10);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return '';
    const date=new Date(day+'T00:00:00Z');
    return Number.isFinite(+date)&&date.toISOString().slice(0,10)===day?day:'';
  }
  function localDay(timestamp){
    const date=new Date(timestamp);
    return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
  }
  const formatDay=day=>day?day.split('-').reverse().join('.'):'дата неизвестна';
  function dateRange(dates){
    const unique=[...new Set(dates.filter(Boolean))].sort();
    return {from:unique[0]||'',to:unique.at(-1)||'',text:unique.length?formatDay(unique[0])+(unique[0]!==unique.at(-1)?' — '+formatDay(unique.at(-1)):''):'Дата неизвестна'};
  }
  function sourceKind(source){
    if(/^MOEX(?:\s|$)/i.test(String(source||'')))return 'moex';
    if(/^QUIK(?:\s|$)/i.test(String(source||'')))return 'quik';
    if(source==='Сбер')return 'sber';
    if(source==='Вручную')return 'manual';
    return 'other';
  }
  const sourceNames={moex:'Мосбиржа',quik:'Файл QUIK',sber:'Отчёт Сбера',manual:'Вручную',other:'Сохранённые цены'};
  function fileTime(value){
    // The QLua file has no time zone. Keep its original wall-clock time, and
    // do not infer liveness by interpreting the PC clock in a phone's time zone.
    if(!isoDay(value)||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value||''))return '';
    return formatDay(value.slice(0,10))+' '+value.slice(11,16)+' (время ПК)';
  }
  function quoteDate(value){
    const day=isoDay(value);
    if(!day)return null;
    if(value.length===10)return {day,text:formatDay(day),stamp:null};
    if(!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value))return {day,text:formatDay(day),stamp:null};
    const stamp=Date.parse(value);
    if(!Number.isFinite(stamp))return {day,text:formatDay(day),stamp:null};
    const zone=value.endsWith('+03:00')?' МСК':value.endsWith('Z')?' UTC':' '+value.slice(-6);
    return {day,text:formatDay(day)+' '+value.slice(11,16)+zone,stamp};
  }
  function model({data,filter='all',valuation={},checkedAt=0,loading=false,demo=false,now=Date.now()}={}){
    if(!finite(now))now=Date.now();
    const today=localDay(now),ids=Object.keys(accounts).filter(id=>filter==='all'||filter===id);
    const composition=ids.map(id=>{
      const account=data?.[id]||{},asOf=isoDay(account.asOf),holdings=Array.isArray(account.holdings)?account.holdings:[];
      const dates=holdings.map(h=>isoDay(h.asOf)||asOf).concat(asOf);
      const range=dateRange(dates),kind=sourceKind(account.source),written=fileTime(account.updatedAt);
      const hasSnapshot=!!asOf,partial=!!account.partial,missingDate=!hasSnapshot||dates.some(d=>!d);
      const future=range.to>today,older=!!range.from&&range.from<today;
      let state=!hasSnapshot?'missing':partial||missingDate?'partial':future?'future':older?'older':'dated';
      let detail=!hasSnapshot?(holdings.length?'Дата состава неизвестна':'Снимок не загружен'):partial?'Неполный снимок':future?'Проверьте дату снимка':range.from!==range.to?'У позиций разные даты':older?'Сохранённый снимок':'Снимок за сегодня';
      if(demo){state='demo';detail='Учебный пример';}
      let cash;
      if(!finite(account.cash))cash={state:'missing',text:'Рубли: нет данных'};
      else if(!hasSnapshot)cash={state:'unknown',text:'Рубли: дата неизвестна'};
      else if(kind==='manual'&&isoDay(account.cashAsOf)){
        const cashDate=isoDay(account.cashAsOf);
        cash={state:cashDate>today?'future':cashDate<today?'older':'dated',text:'Остаток рублей на '+formatDay(cashDate)};
      }
      else if(kind==='manual')cash={state:'unknown',text:'Сверьте дату остатка рублей'};
      else cash={state:asOf>today?'future':asOf<today?'older':'dated',text:'Рубли: снимок на '+formatDay(asOf)};
      return {id,label:accounts[id],state,detail,date:range.text,from:range.from,to:range.to,
        source:hasSnapshot?sourceNames[kind]:'',file:kind==='quik'?written:'',cash};
    });
    const rows=(Array.isArray(valuation.rows)?valuation.rows:[]).filter(row=>ids.includes(row.id));
    const priced=rows.filter(row=>finite(row.price)&&row.price>=0);
    const missing=rows.length-priced.length;
    const groups=['moex','quik','sber','manual','other'].flatMap(kind=>{
      const selected=priced.filter(row=>sourceKind(row.source)===kind);
      if(!selected.length)return [];
      const parsed=selected.map(row=>quoteDate(row.date));
      const dated=parsed.filter(Boolean),range=dateRange(dated.map(d=>d.day));
      const distinct=[...new Set(dated.map(d=>d.text))];
      const unknownDates=parsed.length-dated.length;
      const future=dated.some(d=>d.stamp!==null?d.stamp>now+60000:d.day>today);
      const older=dated.some(d=>d.day<today);
      const time=distinct.length===1?distinct[0]:range.text;
      return [{kind,label:sourceNames[kind],count:selected.length,from:range.from,to:range.to,date:time,unknownDates,
        state:future?'future':unknownDates?'unknown':older?'older':kind==='moex'?'dated':'snapshot'}];
    });
    const moex=groups.find(g=>g.kind==='moex')?.count||0;
    const checked=finite(checkedAt)&&checkedAt>0;
    const invalidCheck=checked&&checkedAt>now+60000;
    const checkOld=checked&&now-checkedAt>CHECK_MAX_AGE;
    const checkDate=checked&&!invalidCheck?new Date(checkedAt):null;
    const checkTime=checkDate?formatDay(localDay(checkedAt))+' '+[checkDate.getHours(),checkDate.getMinutes()].map(n=>String(n).padStart(2,'0')).join(':'):'';
    let checkText=invalidCheck?'Проверьте время проверки':checked?'Проверка Мосбиржи: '+checkTime:'Мосбиржа ещё не проверена';
    if(checkOld&&!invalidCheck)checkText+=' · старше 15 мин';
    if(loading)checkText='Проверяем Мосбиржу…'+(checkTime?' Последняя проверка: '+checkTime:'');
    if(demo)checkText='Учебные цены — без подключения к бирже';
    const notes=[];
    if(!demo){
      if(invalidCheck)notes.push('Время проверки находится в будущем.');
      else if(checkOld)notes.push('Проверка старше 15 минут.');
      if(missing)notes.push('Без цены: '+missing+' из '+rows.length+'.');
      if(priced.length)notes.push('В оценке: MOEX '+moex+' из '+rows.length+' поз.'+(priced.length>moex?' Другие цены — из снимков.':''));
      if(groups.some(g=>g.state==='future'))notes.push('У части цен дата в будущем; проверьте источник.');
      if(groups.some(g=>g.state==='older'))notes.push('Есть цены за прошлые даты; возможен неторговый день.');
      if(groups.some(g=>g.unknownDates))notes.push('Дата части цен неизвестна.');
      if(groups.some(g=>g.kind==='quik'))notes.push('QUIK: время сделок неизвестно; файл не подтверждает связь с брокером.');
      if(moex)notes.push('MOEX ISS — данные с задержкой.');
      if(!valuation.complete&&composition.some(a=>a.state!=='missing'))notes.push('Оценка портфеля неполная.');
      if(!rows.length)notes.push(composition.some(a=>a.state!=='missing')?'В сохранённом составе нет ценных бумаг.':'Загрузите состав, чтобы проверить цены.');
    }
    let state=demo?'demo':loading?'loading':missing||groups.some(g=>['unknown','future'].includes(g.state))?'partial':!rows.length?'missing':!moex?'snapshot':moex<rows.length?'partial':checkOld||groups.some(g=>g.state==='older')?'older':checked&&!invalidCheck?'dated':'unknown';
    return {composition,quotes:{state,check:checkText,checkedAt:checked&&!invalidCheck?checkedAt:0,loading:!!loading,total:rows.length,priced:priced.length,missing,moex,groups,notes},demo:!!demo};
  }
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const tone=state=>['partial','future','older','unknown','snapshot'].includes(state)?'attention':state==='dated'?'dated':state==='loading'?'loading':'muted';
  function render(container,input){
    if(!container||typeof container!=='object')return null;
    const view=model(input);
    const badge=state=>'<i class="pf-fresh-dot pf-fresh-'+tone(state)+'" aria-hidden="true"></i>';
    const holdings=view.composition.map(a=>`<div class="pf-fresh-account">
      <div class="pf-fresh-line">${badge(a.state)}<strong>${escape(a.label)}</strong><span>${escape(a.date)}</span></div>
      <div class="pf-fresh-sub">${escape([a.source,a.detail].filter(Boolean).join(' · '))}</div>
      ${a.file?'<div class="pf-fresh-sub">Файл '+escape(a.file)+'</div>':''}
      <div class="pf-fresh-cash pf-fresh-${tone(a.cash.state)}">${escape(a.cash.text)}</div>
    </div>`).join('');
    const q=view.quotes;
    const groups=q.groups.map(g=>`<div class="pf-fresh-quote-row"><span>${escape(g.label)} · ${g.count} поз.</span><span>${escape(g.date)}${g.unknownDates?' · без даты: '+g.unknownDates:''}</span></div>`).join('');
    const coverage=q.total?'MOEX в оценке: '+q.moex+' из '+q.total+(q.missing?' · без цены: '+q.missing:''):'';
    const explanation=['partial','older','unknown','snapshot'].includes(q.state)?'Ограничения свежести':'Об этих датах';
    container.innerHTML=`<div class="pf-fresh" role="region" aria-label="Свежесть данных портфеля">
      <section class="pf-fresh-group" aria-label="Даты состава и рублей">
        <h2 class="pf-fresh-title">Состав</h2><div class="pf-fresh-accounts">${holdings}</div>
      </section>
      <section class="pf-fresh-group" aria-label="Проверка и даты котировок">
        <h2 class="pf-fresh-title">Котировки</h2>
        <div class="pf-fresh-check" role="status" aria-live="polite">${badge(q.state)}<span>${escape(q.check)}</span></div>
        <div class="pf-fresh-quotes">${groups}</div>
        ${coverage?'<div class="pf-fresh-coverage">'+escape(coverage)+'</div>':''}
        ${q.notes.length?'<details class="pf-fresh-details"><summary>'+explanation+'</summary><div class="pf-fresh-note">'+q.notes.map(escape).join(' ')+'</div></details>':''}
      </section>
    </div>`;
    return view;
  }
  return Object.freeze({model,render});
});
