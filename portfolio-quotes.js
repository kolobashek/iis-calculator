/* Public, delayed MOEX ISS data. No holdings, quantities, names or account IDs
   leave the browser: fixed board snapshots are matched by ticker/ISIN locally.
   https://www.moex.com/a8531 — anonymous data is delayed, not a live feed. */
(function(root){
  'use strict';
  const BOARDS=[
    {market:'shares',board:'TQBR',kind:'share'},
    {market:'bonds',board:'TQOB',kind:'bond'},
    {market:'bonds',board:'TQCB',kind:'bond'}
  ];
  const SECURITY_COLUMNS='SECID,ISIN,FACEVALUE,FACEVALUEONSETTLEDATE,FACEUNIT,CURRENCYID,ACCRUEDINT,PREVPRICE,PREVDATE,SETTLEDATE';
  const MARKET_COLUMNS='SECID,LAST,SYSTIME';
  const RUB=new Set(['RUB','SUR','RUR']);
  const key=value=>typeof value==='string'?value.trim().toUpperCase():'';
  const positive=value=>typeof value==='number'&&Number.isFinite(value)&&value>0;
  const validDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&value.slice(0,4)!=='0000'&&Number.isFinite(Date.parse(value));
  function timestamp(value){
    if(typeof value!=='string')return null;
    const match=value.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/);
    if(!match||!validDate(match[1]))return null;
    const date=match[1]+'T'+match[2]+'+03:00';
    return Number.isFinite(Date.parse(date))?date:null;
  }
  function abortError(){
    const error=new Error('Обновление котировок отменено');error.name='AbortError';return error;
  }
  function table(block){
    if(!block||!Array.isArray(block.columns)||!Array.isArray(block.data))return [];
    return block.data.filter(Array.isArray).map(row=>Object.fromEntries(block.columns.map((name,i)=>[name,row[i]])));
  }
  function identifiers(holding){
    if(!holding||typeof holding!=='object')return [];
    return [...new Set([key(holding.isin),key(holding.symbol)].filter(Boolean))];
  }
  function kind(holding){
    if(holding?.type==='bond')return 'bond';
    if(holding?.type==='stock'||holding?.type==='fund')return 'share';
    return 'any';
  }
  function quoteFor(security,market,board){
    // Shares are priced per unit, not per lot. Do not silently convert FX.
    if(!RUB.has(key(security.CURRENCYID)))return null;
    let price,asOf,method;
    const observed=timestamp(market?.SYSTIME);
    if(positive(market?.LAST)&&observed){
      price=market.LAST;asOf=observed;method='последняя сделка, данные с задержкой';
    }else if(positive(security.PREVPRICE)&&validDate(security.PREVDATE)){
      price=security.PREVPRICE;asOf=security.PREVDATE;method='предыдущая торговая цена';
    }else return null;
    let coupon='';
    if(board.kind==='bond'){
      // Some RUB-settled bonds have FX face values. A percent quote cannot be
      // converted to RUB without an exchange rate; leave those holdings alone.
      if(!RUB.has(key(security.FACEUNIT)))return null;
      const nominal=security.FACEVALUEONSETTLEDATE==null?security.FACEVALUE:security.FACEVALUEONSETTLEDATE;
      if(!positive(nominal))return null;
      price=price*nominal/100;
      if(typeof security.ACCRUEDINT==='number'&&Number.isFinite(security.ACCRUEDINT)&&security.ACCRUEDINT>=0){
        price+=security.ACCRUEDINT;
        coupon='; с НКД'+(validDate(security.SETTLEDATE)?' на '+security.SETTLEDATE:'');
      }else coupon='; без НКД — биржа не передала его';
    }
    if(!positive(price)||!key(security.SECID))return null;
    return {symbol:key(security.SECID),price,asOf,source:'MOEX ISS · '+board.board+' · '+method+coupon};
  }
  async function snapshot(board,signal){
    const params=new URLSearchParams({
      'iss.meta':'off','iss.only':'securities,marketdata',
      'securities.columns':SECURITY_COLUMNS,'marketdata.columns':MARKET_COLUMNS
    });
    const url='https://iss.moex.com/iss/engines/stock/markets/'+board.market+'/boards/'+board.board+'/securities.json?'+params;
    const response=await root.fetch(url,{
      method:'GET',mode:'cors',credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',signal
    });
    if(!response.ok)throw new Error('MOEX ISS HTTP '+response.status);
    const body=await response.json();
    const markets=new Map(table(body.marketdata).map(row=>[key(row.SECID),row]));
    return table(body.securities).flatMap(security=>{
      const quote=quoteFor(security,markets.get(key(security.SECID)),board);
      return quote?[{quote,kind:board.kind,ids:[key(security.SECID),key(security.ISIN)].filter(Boolean)}]:[];
    });
  }
  async function refresh(holdings,{signal}={}){
    if(!Array.isArray(holdings))throw new TypeError('Ожидается массив позиций');
    if(signal?.aborted)throw abortError();
    const prepared=holdings.map(holding=>({ids:identifiers(holding),kind:kind(holding)}));
    const wanted=prepared.filter(item=>item.ids.length);
    if(!wanted.length)return holdings.map(()=>null);
    const controller=new AbortController();
    const cancel=()=>controller.abort();
    signal?.addEventListener('abort',cancel,{once:true});
    // Bound a manual refresh even if one of the public endpoints hangs. A
    // timeout leaves other successful boards available; user cancellation rejects.
    const timer=setTimeout(cancel,15000);
    try{
      const selected=BOARDS.filter(board=>wanted.some(item=>item.kind==='any'||item.kind===board.kind));
      const responses=await Promise.allSettled(selected.map(board=>snapshot(board,controller.signal)));
      if(signal?.aborted)throw abortError();
      const quotes=new Map();
      for(const response of responses){
        if(response.status!=='fulfilled')continue;
        for(const candidate of response.value)for(const id of candidate.ids){
          const cacheKey=candidate.kind+':'+id;
          const previous=quotes.get(cacheKey);
          if(!previous||Date.parse(candidate.quote.asOf)>Date.parse(previous.asOf))quotes.set(cacheKey,candidate.quote);
        }
      }
      return prepared.map(item=>{
        for(const id of item.ids){
          const candidate=(item.kind!=='bond'?quotes.get('share:'+id):null)||(item.kind!=='share'?quotes.get('bond:'+id):null);
          if(candidate)return {...candidate};
        }
        return null;
      });
    }finally{
      clearTimeout(timer);signal?.removeEventListener('abort',cancel);
    }
  }
  root.PortfolioQuotes=Object.freeze({refresh});
})(globalThis);
