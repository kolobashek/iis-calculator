// Calculate the entire import against a draft. The live portfolio is only
// changed on confirmation. Same-contract periods share one ending balance.
(function(root){
  'use strict';
  const M=root.PortfolioModel,ids=M.ids;
  const round=n=>Math.round(n*100)/100;
  const available=s=>s.holdings.length>0||s.cash!==null;
  const other=id=>ids.find(x=>x!==id);
  const binding=(data,entry)=>entry.s.accountId&&ids.find(id=>data[id][entry.kind+'Id']===entry.s.accountId);
  function assign(data,items){
    const reserved=new Map();
    const priority=e=>binding(data,e)?0:e.fixed?1:e.s.accountType?2:3;
    const valid=items.filter(e=>e.s);
    for(const entry of [...valid].sort((a,b)=>priority(a)-priority(b))){
      const {kind,s}=entry;
      if(!reserved.has(kind))reserved.set(kind,new Map());
      const slots=reserved.get(kind),locked=binding(data,entry);
      let same=s.accountId&&ids.find(k=>slots.get(k)===s.accountId);
      const type=kind==='sber'&&ids.includes(s.accountType)?s.accountType:'';
      const preferred=locked||same||entry.fixed||type||entry.preferred||'iis';
      const free=id=>!slots.has(id)&&(!s.accountId||!data[id][kind+'Id']||data[id][kind+'Id']===s.accountId);
      entry.id=(locked||same||entry.fixed||type||free(preferred))?preferred:free(other(preferred))?other(preferred):preferred;
      entry.locked=!!locked;
      if(entry.enabled!==false)slots.set(entry.id,s.accountId||entry);
    }
  }
  function compare(s,a){
    if(s.asOf!==a.asOf)return s.asOf>a.asOf?1:-1;
    if(s.updatedAtUtc&&a.updatedAtUtc)return Date.parse(s.updatedAtUtc)-Date.parse(a.updatedAtUtc);
    return (s.updatedAt||'').localeCompare(a.updatedAt||'');
  }
  function status(data,entry){
    const {id,s,kind}=entry,a=data[id];
    let reason='',caution='';
    if(!M.validDate(s.asOf))reason='Не определена дата остатков.';
    else if(!available(s))reason='В файле есть только история операций.';
    else if(s.asOf<a.asOf||s.updatedAt&&a.updatedAt&&compare(s,a)<0)
      reason='В портфеле уже есть более свежие остатки.';
    else if(s.partial)caution='Не все позиции подтверждены.';
    else if(!s.holdings.length&&a.holdings.length)caution='Список бумаг станет пустым.';
    else if(s.cash===null&&a.cash!==null)caution='В отчёте нет остатка рублей.';
    else if(s.asOf===a.asOf&&kind==='sber'&&a.source==='QUIK')caution='Состав за эту дату уже получен из QUIK.';
    return {reason,caution,replace:!reason&&(entry.positions??(!caution||(!a.asOf&&s.holdings.length>0)))};
  }
  function amounts(s){
    const securities=round(s.holdings.reduce((n,h)=>n+(h.price===null?0:round(h.quantity*h.price)),0));
    const total=round(securities+(s.cash??0));
    const missing=s.holdings.filter(h=>h.price===null).length;
    const difference=Number.isFinite(s.reportedSecuritiesValue)&&!missing?round(securities-s.reportedSecuritiesValue):null;
    return {securities,total,missing,difference,net:round(s.flows.reduce((n,f)=>n+f.amount,0))};
  }
  function review(state,items){
    assign(state,items);
    const data=structuredClone(state),before=M.valuation(state);
    const selected=items.filter(e=>e.enabled!==false);
    const rows=selected.filter(e=>e.s).map(entry=>({entry,...status(state,entry)}));
    const problems=[];
    if(!rows.length)problems.push('Выберите хотя бы один файл для расчёта.');
    if(selected.some(e=>e.error))problems.push('Исправьте ошибку в файле или удалите его из списка.');
    const snapshots={};
    for(const kind of ['quik','sber']){
      const contracts=new Set(rows.filter(r=>r.entry.kind===kind).map(r=>r.entry.s.accountId).filter(Boolean));
      if(contracts.size>2)problems.push('Можно учесть два договора. Оставьте для расчёта один ИИС и один брокерский счёт.');
    }
    for(const row of rows){
      const {id,s,kind}=row.entry;
      const prev=snapshots[id];
      if(row.replace&&(!prev||compare(s,prev.entry.s)>0))snapshots[id]=row;
      if(s.accountId&&state[id][kind+'Id']&&state[id][kind+'Id']!==s.accountId)problems.push('К выбранному счёту уже привязан другой договор.');
      if(kind==='sber'&&s.accountType&&id!==s.accountType)problems.push('Тип счёта не совпадает с договором. Проверьте назначение.');
    }
    const beforeCount=k=>ids.reduce((n,id)=>n+state[id][k].length,0);
    for(const row of rows){
      const {id,s,kind}=row.entry;
      if(row.replace&&snapshots[id]!==row){
        const latest=snapshots[id].entry.s;
        const tie=compare(s,latest)===0;
        if(tie&&(s.cash!==latest.cash||JSON.stringify(s.holdings)!==JSON.stringify(latest.holdings))){
          problems.push('На одну дату указаны разные остатки по счёту. Оставьте галочку загрузки остатков только у одного из этих файлов.');
        }
        row.replace=false;row.reason=tie?'На эту дату уже выбран другой файл.':'Для этого счёта выбран более свежий снимок.';
      }
      if(!row.replace&&!s.trades.length&&!s.flows.length){
        row.skipped=true;continue;
      }
      try{M.ingest(data,id,kind,s,row.replace);}catch(e){problems.push(e.message);}
    }
    if(!problems.length&&rows.length&&rows.every(r=>r.skipped))problems.push('Нет операций для добавления. Проверьте даты и выберите загрузку остатков.');
    const count=k=>ids.reduce((n,id)=>n+data[id][k].length,0);
    const changed=ids.filter(id=>JSON.stringify(data[id])!==JSON.stringify(state[id]));
    return {data,rows,changed,before,after:M.valuation(data),snapshots,
      problems:[...new Set(problems)],newTrades:count('trades')-beforeCount('trades'),newFlows:count('flows')-beforeCount('flows')};
  }
  function issues(data,quotes){
    const problems=[];
    for(const id of ids){
      const a=data[id],v=M.valuation(data,id,quotes);
      if(!a.asOf){
        if(a.trades.length||a.flows.some(f=>!f.excluded))problems.push({id,reason:'Есть история, но нет снимка остатков. Загрузите полный отчёт или укажите состав вручную.'});
        continue;
      }
      if(a.cash===null)problems.push({id,reason:'Укажите остаток рублей, даже если он равен нулю.',kind:'cash'});
      const missing=v.rows.filter(h=>h.price===null);
      if(missing.length)problems.push({id,reason:'Нет цены у '+missing.map(h=>h.symbol).join(', ')+'.',kind:'price',holding:missing[0]});
      if(a.partial)problems.push({id,reason:'Отчёт распознан частично. Сверьте все бумаги и остаток рублей.',kind:'partial'});
    }
    return problems;
  }
  root.PortfolioImport=Object.freeze({assign,status,amounts,review,issues});
})(globalThis);
