// Monthly national CPI factors (previous month = 1). No account data is sent.
(function(root){
  'use strict';
  const cache='iis.cpi.v1';
  const url='https://raw.githubusercontent.com/kolobashek/iis-calculator/main/data/cpi.json';
  const key=(y,m)=>String(y+Math.floor(m/12))+'-'+String(m%12+1).padStart(2,'0');
  const current=()=>{const d=new Date();return key(d.getFullYear(),d.getMonth());};
  let months=Object.freeze({}),latest='',source='https://rosstat.gov.ru/statistics/price/',status='loading',running;
  function accept(data){
    if(!data?.months||typeof data.source!=='string'||!/^https:\/\/rosstat\.gov\.ru\/[a-zA-Z0-9._/-]+$/.test(data.source))return false;
    const keys=Object.keys(data.months).sort(),now=current(),valid={};
    for(const k of keys){
      const v=data.months[k];
      if(!/^(19|20)\d\d-(0[1-9]|1[012])$/.test(k)||!Number.isFinite(v)||v<0.5||v>3)return false;
      if(k<now)valid[k]=v;
    }
    const dates=Object.keys(valid),last=dates.at(-1);
    if(dates.some((k,i)=>k!==key(+dates[0].slice(0,4),+dates[0].slice(5)-1+i)))return false;
    if(!last||last<latest||Object.keys(months).some(k=>!valid[k]))return false;
    months=Object.freeze(valid);latest=last;source=data.source;return true;
  }
  function factor(start,n,annual){
    const y=Number(start.slice(0,4)),m=Number(start.slice(5,7))-1;
    let v=1,i=0;
    for(;i<n;i++){
      const k=key(y,m+i);
      if(k>latest)break;
      v*=months[k]??Math.pow(1+annual,1/12);
    }
    return v*Math.pow(1+annual,(n-i)/12);
  }
  function notify(){root.dispatchEvent(new Event('cpi-ready'));}
  async function update(){
    status='loading';
    let fresh=false;
    for(const endpoint of ['data/cpi.json',url]){
      if(location.protocol==='file:')break;
      const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),10000);
      try{
        const res=await fetch(endpoint,{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:ctrl.signal});
        if(!res.ok||!accept(await res.json()))continue;
        fresh=true;
        try{localStorage.setItem(cache,JSON.stringify({months,source}));}catch{}
        notify();
      }catch{}finally{clearTimeout(timer);}
    }
    status=fresh?'online':latest?'cached':'offline';notify();
  }
  function refresh(){return running??=(update().finally(()=>running=null));}
  root.CPI=Object.freeze({get months(){return months;},get latest(){return latest;},get source(){return source;},
    get status(){return status;},factor,refresh});
  if(typeof document!=='undefined'){
    try{if(accept(JSON.parse(localStorage.getItem(cache))))notify();}catch{}
    refresh();
    setInterval(()=>{if(!document.hidden)refresh();},6*60*60*1000);
  }
})(globalThis);
