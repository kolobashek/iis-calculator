(function(root){
  'use strict';
  const types=['stock','bond','fund','other'],ids=['iis','broker'];
  const round=x=>Math.round(x*100)/100;
  const month=date=>Number(date.slice(0,4))*12+Number(date.slice(5,7))-1;
  function shift(date,n){
    const t=month(date)+n,y=Math.floor(t/12),m=t%12;
    const d=Math.min(+date.slice(8,10),new Date(Date.UTC(y,m+1,0)).getUTCDate());
    return new Date(Date.UTC(y,m,d)).toISOString().slice(0,10);
  }
  const validDate=d=>typeof d==='string'&&/^(19|20|21)\d\d-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
  // Only timestamps with an explicit zone are comparable across a PC and phone.
  const timestamp=s=>typeof s==='string'&&validDate(s.slice(0,10))&&/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)$/.test(s)&&Number.isFinite(Date.parse(s))?Date.parse(s):null;
  const utcTimestamp=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s)?timestamp(s):null;
  const validOptionalUtc=s=>s===undefined||s===''||utcTimestamp(s)!==null;
  const moscowDay=ms=>new Date(ms+3*60*60*1000).toISOString().slice(0,10);
  const num=n=>Number.isFinite(n)&&Math.abs(n)<=1e15;
  const str=s=>typeof s==='string'&&s.length<=512;
  const ensure=(ok,message='Проверьте формат и содержимое файла.')=>{if(!ok)throw new Error(message);};
  function validPlan(p){
    ensure(p&&validDate(p.start)&&validDate(p.end)&&p.start<p.end&&month(p.end)-month(p.start)<=720,'Укажите даты первого взноса и цели с интервалом до 60 лет.');
    ensure([p.initial,p.monthly,p.goal].every(x=>num(x)&&x>=0&&x<=1e12)&&p.goal>0,'Проверьте суммы в плане и укажите доход больше нуля.');
    ensure([p.acc,p.pension,p.inflation].every(x=>num(x)&&x>=-20&&x<=50)&&p.inflation>=0&&typeof p.indexed==='boolean','Проверьте годовые ставки.');
  }
  const empty=()=>({asOf:'',source:'',holdings:[],trades:[],flows:[],cash:null,warnings:[]});
  function create(plan){return {version:1,plan,checked:'',iis:empty(),broker:empty(),weights:null};}
  function validateAccount(a){
    ensure(a&&(a.cash===null||num(a.cash))&&Array.isArray(a.holdings)&&a.holdings.length<=5000&&
      Array.isArray(a.trades)&&a.trades.length<=100000&&Array.isArray(a.warnings)&&a.warnings.every(str)&&validOptionalUtc(a.updatedAtUtc));
    for(const h of a.holdings){
      ensure(h&&str(h.symbol)&&h.symbol&&str(h.name)&&(!h.isin||str(h.isin))&&types.includes(h.type)&&num(h.quantity)&&h.quantity!==0&&
        (h.price===null||num(h.price)&&h.price>=0)&&(!h.asOf||validDate(h.asOf)));
    }
    for(const t of a.trades)ensure(t&&validDate(t.date)&&str(t.symbol)&&str(t.id)&&['buy','sell'].includes(t.side)&&num(t.quantity)&&t.quantity>0&&num(t.amount)&&(t.fee===null||num(t.fee)));
  }
  function validate(data){
    ensure(data?.version===1&&(!data.checked||validDate(data.checked)));
    validPlan(data.plan);
    if(data.weights)validateWeights(data.weights);
    for(const id of ids){
      const a=data[id];validateAccount(a);
      ensure((!a.asOf||validDate(a.asOf))&&str(a.source)&&Array.isArray(a.flows)&&a.flows.every(f=>f&&validDate(f.date)&&num(f.amount)&&f.amount!==0));
    }
  }
  function quik(text){
    const doc=JSON.parse(text.replace(/^\uFEFF/,''));
    ensure(doc?.version===1&&validDate(doc.asOf)&&str(doc.updatedAt)&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(doc.updatedAt)&&
      Number.isFinite(Date.parse(doc.updatedAt))&&validOptionalUtc(doc.updatedAtUtc)&&Array.isArray(doc.accounts)&&doc.accounts.length&&doc.accounts.length<=100,'Выберите portfolio-quik.json, созданный скриптом QUIK.');
    const seen=new Set();
    return doc.accounts.map(a=>{
      validateAccount(a);
      ensure(str(a.accountId)&&a.accountId&&str(a.accountHint)&&!seen.has(a.accountId));
      seen.add(a.accountId);
      return {...a,asOf:doc.asOf,updatedAt:doc.updatedAt,updatedAtUtc:doc.updatedAtUtc||'',flows:[],hasFlows:false};
    });
  }
  // Multiset union keeps two identical real transfers while removing an overlapping report.
  function mergeRows(rows,add,key,preferNew=false){
    const available=new Map();
    rows.forEach((v,i)=>{const k=key(v);if(!available.has(k))available.set(k,[]);available.get(k).push(i);});
    for(const row of add){
      const matches=available.get(key(row));
      if(!matches?.length)rows.push(row);
      else{const i=matches.pop();if(preferNew)rows[i]=row;}
    }
  }
  function ingest(data,id,kind,s,positions){
    ensure(ids.includes(id)&&['sber','quik'].includes(kind));
    const a=data[id],other=data[ids.find(i=>i!==id)],binding=kind+'Id';
    if(s.accountId){
      ensure(!a[binding]||a[binding]===s.accountId,'К этому счёту уже привязан другой договор. Проверьте назначение.');
      ensure(other[binding]!==s.accountId,'Договор уже привязан к другому счёту.');
      a[binding]=s.accountId;
    }
    if(positions){
      ensure(validOptionalUtc(s.updatedAtUtc));
      const incomingUtc=utcTimestamp(s.updatedAtUtc),previousUtc=utcTimestamp(a.updatedAtUtc);
      const newer=incomingUtc!==null&&previousUtc!==null?incomingUtc>=previousUtc:!s.updatedAt||!a.updatedAt||s.updatedAt>=a.updatedAt;
      ensure(validDate(s.asOf)&&s.asOf>=a.asOf&&newer,'Этот снимок старше уже загруженного. Загрузите только историю.');
      ensure(s.holdings.length||s.cash!==null,'Нет остатков для обновления позиций.');
      a.holdings=s.holdings;a.cash=s.cash;a.cashAsOf=s.asOf;a.asOf=s.asOf;a.updatedAt=s.updatedAt||'';a.updatedAtUtc=s.updatedAtUtc||'';
      a.source=kind==='quik'?'QUIK':'Сбер';a.warnings=s.warnings;a.partial=!!s.partial;
    }
    const before=a.flows.length;
    mergeRows(a.trades,s.trades,t=>JSON.stringify([t.date,t.id||[t.side,t.symbol,t.quantity,t.amount]]),kind==='sber');
    mergeRows(a.flows,s.flows.map(f=>({...f,source:'Сбер'})),f=>f.date+'/'+round(f.amount));
    if(a.flows.length!==before)data.checked='';
    validate(data);
  }
  const priceKey=h=>[h.symbol,h.isin||'',h.type].join('|');
  function valuation(data,selected='all',quotes=new Map()){
    let cash=0,complete=true,active=0;
    const rows=[],sums={stock:0,bond:0,fund:0,other:0,cash:0};
    for(const id of ids){
      if(selected!=='all'&&id!==selected)continue;
      const a=data[id];
      if(!a.asOf){if(a.flows.some(f=>!f.excluded)||a.trades.length)complete=false;continue;}
      active++;
      if(a.cash===null||a.partial)complete=false;
      cash+=a.cash||0;
      a.holdings.forEach((h,index)=>{
        const quote=quotes.get(priceKey(h)),date=h.asOf||a.asOf;
        const quoteTime=timestamp(quote?.asOf),isMoex=/^MOEX(?:\s|$)/i.test(quote?.source||'');
        // A public ISS check can be newer than the price it carries. Allow for
        // the 15-minute delay, and compare calendar dates in Moscow, not the phone's zone.
        const effectiveTime=quoteTime===null?null:quoteTime-(isMoex?15*60*1000:0);
        const quoteDay=effectiveTime===null?(validDate(quote?.asOf)?quote.asOf:''):moscowDay(effectiveTime);
        const source=h.source||a.source;
        let use=!!quote&&quoteDay>=date&&!!quoteDay;
        if(use&&source==='QUIK'&&h.price!==null){
          const recorded=utcTimestamp(a.updatedAtUtc);
          use=recorded===null?quoteDay>date:effectiveTime!==null?effectiveTime>recorded:quoteDay>moscowDay(recorded);
        }
        const price=use?quote.price:h.price,value=price===null?null:round(h.quantity*price);
        if(value===null)complete=false;
        sums[h.type]+=value||0;
        rows.push({...h,price,value,id,index,source:use?quote.source:(h.source||a.source),date:use?quote.asOf:date});
      });
    }
    sums.cash=cash;
    return {rows:rows.sort((a,b)=>b.value-a.value),sums,total:round(Object.values(sums).reduce((a,b)=>a+b,0)),complete:complete&&active>0,active};
  }
  function validateWeights(w){
    const vals=[...types,'cash'].map(k=>w[k]);
    ensure(vals.every(x=>num(x)&&x>=0)&&Math.abs(vals.reduce((a,b)=>a+b)-100)<1e-6,'Сумма целевых долей должна равняться 100%.');
  }
  function rebalance(v,weights,amount){
    validateWeights(weights);
    if(!v.complete||v.total<0||amount<=0||Object.values(v.sums).some(x=>x<0))return [];
    const needs=Object.entries(v.sums).map(([k,x])=>[k,Math.max(0,weights[k]/100*(v.total+amount)-x)]).filter(r=>r[1]>0);
    const total=needs.reduce((s,r)=>s+r[1],0);
    let spent=0;
    return needs.map(([k,d],i)=>{
      const x=i===needs.length-1?round(amount-spent):Math.floor(amount*d/total*100)/100;
      spent+=x;return [k,x];
    }).filter(r=>r[1]>0);
  }
  function calculate(data,today,current,factor=root.CPI.factor){
    const p=data.plan;validPlan(p);ensure(validDate(today));
    const schedule=[],byMonth=new Map(),prices=n=>factor(p.start,n,p.inflation/100);
    const byDate=(x,y)=>(x.date||x.due).localeCompare(y.date||y.due);
    const growth=(a,b)=>Math.pow(1+p.acc/100,(Date.parse(b)-Date.parse(a))/31557600000);
    const horizon=month(p.end)-month(p.start),elapsed=Math.max(0,month(today)-month(p.start));
    const now=today>p.end?p.end:today;
    let planned=0,paid=0,planValue=p.initial*growth(p.start,now<p.start?p.start:now);
    for(let i=0;i<=horizon;i++){
      const due=shift(p.start,i);
      if(due>=p.end)break;
      const weight=p.indexed?prices(12*Math.floor(i/12)):1;
      const r={due,weight,amount:round(p.monthly*weight),paid:0,flows:[]};
      byMonth.set(due.slice(0,7),r);schedule.push(r);
    }
    for(const id of ids)for(const f of data[id].flows){
      const r=byMonth.get(f.date.slice(0,7));
      if(!r||f.date>now||f.date>=p.end||f.excluded)continue;
      r.flows.push({...f,id});r.paid=round(r.paid+f.amount);paid+=f.amount;
    }
    const future=[];
    for(const r of schedule){
      r.flows.sort(byDate);
      r.remaining=round(Math.max(0,r.amount-r.paid));
      if(r.due<=now){
        planned+=r.amount;planValue+=r.amount*growth(r.due,now);
      }else future.push(r);
      let net=0,completed='';
      for(const f of r.flows){net+=f.amount;if(net+.005<r.amount)completed='';else if(!completed)completed=f.date;}
      r.state=r.remaining===0?(r.paid>r.amount?'Сверх плана':completed>r.due?'С опозданием':completed&&completed<r.due?'Досрочно':'По плану'):
        r.due>today?(r.paid>0?'Внесено частично':'Впереди'):r.due===today?'Сегодня':r.paid>0?'Недовзнос':data.checked>=r.due?'Пропущен':'Нет данных';
      r.late=completed>r.due;
    }
    // A transfer already allocated to an upcoming date is not a surplus on past dates.
    const advance=future.reduce((s,r)=>s+Math.min(r.amount,Math.max(0,r.paid)),0);
    const gap=round(planned-paid+advance),next=future.find(r=>r.remaining>0)||null;
    const overdue=schedule.filter(r=>r.due<=now).at(-1)?.due;
    const reviewed=!!data.checked&&data.checked>=now;
    const realRate=Math.pow((1+p.pension/100)/(1+p.inflation/100),1/12)-1;
    const priceEnd=prices(horizon),priceNow=prices(Math.min(horizon,elapsed));
    const target=realRate>0?p.goal/realRate*priceEnd:null;
    const capital=current===null?null:current*growth(now,p.end);
    // A withdrawal prior to this month's due date belongs to the gap, never assume its repayment.
    for(const r of future)r.remaining=Math.min(r.remaining,r.amount);
    const projected=capital===null?null:capital+future.reduce((s,r)=>s+r.remaining*growth(r.due,p.end),0);
    let needed=null;
    if(target!==null&&capital!==null&&next){
      // Increase only outstanding instalments, keeping the planned anniversaries.
      const unit=future.filter(r=>r.remaining>0).reduce((s,r)=>s+r.weight/next.weight*growth(r.due,p.end),0);
      needed=Math.max(0,(target-projected)/unit);
    }
    const count=Math.min(3,future.filter(r=>r.remaining>0).length);
    return {schedule,planned:round(planned),paid:round(paid),planValue:round(planValue),gap,reviewed,overdue,next,count,
      target,priceEnd,priceNow,projected,needed,realRate,income:projected===null?null:projected*Math.max(0,realRate)/priceEnd,
      lump:target===null||capital===null?null:Math.max(0,(target-projected)/growth(now,p.end))};
  }
  root.PortfolioModel=Object.freeze({ids,types,validDate,shift,month,create,validate,validPlan,quik,ingest,priceKey,valuation,calculate,rebalance,validateWeights});
})(globalThis);
