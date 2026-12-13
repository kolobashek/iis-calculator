// Same-origin storage on the private deployment only. The server sees a sealed
// vault, a per-site identity and a revision. The password stays in Web Crypto.
(()=>{
  'use strict';
  if(document.documentElement.dataset.cloud!=='private')return;
  const V=PortfolioVault,M=PortfolioModel,metaKey='iis.portfolio.sync.v1',endpoint='/api/portfolio';
  const dirty='Изменения на устройстве ещё не отправлены.';
  const signedOut='Войдите в аккаунт ChatGPT, чтобы продолжить синхронизацию.';
  const failed='Связь с облаком недоступна. Повторим автоматически.';
  const date=d=>new Date(d).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'});
  const validRevision=s=>typeof s==='string'&&/^[a-f0-9]{32,64}$/.test(s);
  function metadata(){
    try{
      const data=JSON.parse(localStorage.getItem(metaKey));
      return data&&validRevision(data.owner)&&validRevision(data.hash)&&(data.revision===null||validRevision(data.revision))?data:null;
    }catch{return null;}
  }
  async function digest(text){
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
    return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  }
  const problem=(message,code)=>Object.assign(new Error(message),{code});
  async function request({meta=false,revision,owner,text,signal}={}){
    const headers={'X-Portfolio-Client':'v1'};
    if(text){
      headers['X-Portfolio-Owner']=owner;
      headers['X-Portfolio-Base']=revision||'new';
      headers['Content-Type']='application/json';
    }else if(revision)headers['X-Portfolio-Revision']=revision;
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),16000);
    const cancel=()=>controller.abort();
    signal?.addEventListener('abort',cancel,{once:true});
    try{
      if(signal?.aborted)throw new Error();
      const response=await fetch(endpoint+(meta?'?meta':''),{method:text?'PUT':'GET',headers,body:text,credentials:'same-origin',mode:'same-origin',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',signal:controller.signal});
      if(response.status===401||response.status===403)throw problem(signedOut,'AUTH');
      if(response.status===409)throw problem('На другом устройстве есть изменения.','CONFLICT');
      if(response.status===413)throw problem('Слишком большая копия. Скачайте резервную копию.','SIZE');
      if(!response.ok)throw new Error();
      const data=await response.json();
      if(!validRevision(data.owner)||data.revision!==null&&(!validRevision(data.revision)||!Number.isFinite(Date.parse(data.savedAt))))throw new Error();
      if(owner&&data.owner!==owner)throw problem('Аккаунт ChatGPT изменился. Вернитесь в исходный аккаунт.','AUTH');
      if(!meta&&!text&&data.revision!==null&&data.revision!==revision&&typeof data.text!=='string')throw new Error();
      if(text&&!data.revision)throw new Error();
      return data;
    }catch(e){if(typeof e.code==='string')throw e;throw problem(failed,'NETWORK');}
    finally{clearTimeout(timeout);signal?.removeEventListener('abort',cancel);}
  }
  function remember(info,hash){
    localStorage.setItem(metaKey,JSON.stringify({owner:info.owner,revision:info.revision,hash,savedAt:info.savedAt}));
  }
  async function first(password,backup,defaultData,owner,expectCloud,signal){
    const remote=await request({owner,signal});
    if(signal.aborted)throw new DOMException('','AbortError');
    if(!!remote.revision!==expectCloud)throw new Error('Облако изменилось. Обновите страницу для входа.');
    const text=remote.text||backup;
    const data=text?await V.adopt(password,text,M.validate):await V.create(password,defaultData);
    const local=V.current(),hash=await digest(local);
    if(!signal.aborted&&local===V.current())remember(remote,hash);
    return data;
  }

  // Combine independent changes while a common baseline is still in memory.
  // Never pick a winner when the same group was edited on both devices.
  function combine(base,here,there){
    if(!base)return null;
    const output=structuredClone(here);
    const groups=[['plan'],['weights']];
    for(const id of M.ids){
      groups.push([id,'flows']);
      groups.push([id,'snapshot']);
    }
    function part(data,[k,field]){
      if(!field)return data[k];
      if(field==='flows')return data[k].flows;
      const {flows,...snapshot}=data[k];return snapshot;
    }
    for(const group of groups){
      const [k,f]=group;
      const original=JSON.stringify(part(base,group)),local=JSON.stringify(part(here,group));
      const value=part(there,group),remote=JSON.stringify(value);
      if(local===remote||remote===original)continue;
      if(local!==original)return null;
      if(f==='snapshot')output[k]={...value,flows:output[k].flows};
      else if(f==='flows')output[k].flows=value;
      else output[k]=value;
    }
    output.checked=here.checked===there.checked?here.checked:'';
    for(const key of ['sberId','quikId'])if(output.iis[key]&&output.iis[key]===output.broker[key])return null;
    M.validate(output);
    return output;
  }
  function start(hooks){
    const ctrl=new AbortController(),signal=ctrl.signal;
    let active=false,again=false,blocked=null,base=null,scheduled=0,localDirty=false;
    const view=(message,state='ok',stamp=null)=>{
      if(!signal.aborted)hooks.status({message,state,stamp:stamp?date(stamp):''});
    };
    const check=expected=>{
      if(signal.aborted)throw new DOMException('','AbortError');
      if(hooks.busy()||V.current()!==expected)throw problem(dirty,'CHANGED');
    };
    async function acknowledge(remote,local,data){
      const hash=await digest(local);
      if(signal.aborted)return;
      // Remember the exact revision sent even if a newer edit is already queued.
      V.current();
      remember(remote,hash);base={revision:remote.revision,data};
      if(local!==V.current()){again=true;return;}
      localDirty=false;view('Синхронизировано','ok',remote.savedAt);
    }
    async function upload(remote,local,data){
      check(local);
      view('Сохраняю в облаке…','pending');
      const result=await request({text:local,revision:remote.revision,owner:remote.owner,signal});
      await acknowledge(result,local,data);
    }
    function conflict(remote,local,reason){
      blocked={remote,local};view(reason,'conflict',remote.savedAt);
    }
    async function run(choice,password){
      if(signal.aborted)return;
      if(active||hooks.busy()){again=true;return;}
      if(blocked&&!choice)return;
      active=true;again=false;
      try{
        const local=V.current(),meta=metadata(),data=hooks.data(),hash=await digest(local);
        check(local);
        localDirty=!meta?.revision||meta.hash!==hash;
        if(!choice&&!base&&meta?.revision&&!localDirty)base={revision:meta.revision,data};
        if(choice){
          const {remote,local:original}=blocked;
          if(local!==original){blocked=null;again=true;return;}
          if(choice==='here'){
            await upload(remote,local,data);
            blocked=null;
          }else{
            // The chosen version is never applied if another device updated it again.
            const fresh=await request({meta:true,owner:remote.owner,signal});
            check(local);
            if(fresh.revision!==remote.revision){blocked=null;again=true;return;}
            const updated=await hooks.install(()=>password?V.switchTo(password,remote.text,M.validate):V.replace(remote.text,M.validate),true);
            blocked=null;await acknowledge(remote,remote.text,updated);
          }
          return;
        }
        const remote=await request({revision:meta?.revision,owner:meta?.owner,signal});
        check(local);
        if(!meta){
          if(remote.text===local)return await acknowledge(remote,local,data);
          if(remote.revision)return conflict(remote,local,'Данные на этом устройстве отличаются от облачной копии.');
          throw new Error('Связь с аккаунтом потеряна. Скачайте копию и войдите на новом устройстве.');
        }
        if(remote.revision===meta.revision){
          if(localDirty)return await upload(remote,local,data);
          return view('Синхронизировано','ok',remote.savedAt);
        }
        if(!remote.revision)throw new Error('Облачная копия отсутствует. Скачайте местную копию перед восстановлением.');
        if(remote.text===local)return await acknowledge(remote,local,data);
        let other;
        try{other=await V.preview(remote.text,M.validate);}
        catch(error){
          if(error.code==='SALT_MISMATCH')return conflict(remote,local,'У облачной копии другой пароль или ключ.');
          throw error;
        }
        check(local);
        if(!localDirty){
          const updated=await hooks.install(()=>V.replace(remote.text,M.validate),false);
          return await acknowledge(remote,remote.text,updated);
        }
        const merged=combine(base?.revision===meta.revision?base.data:null,data,other);
        if(!merged)return conflict(remote,local,'Портфель изменён на двух устройствах. Выберите версию.');
        const updated=await hooks.install(async()=>{await V.save(merged);return merged;},false);
        if(signal.aborted)return;
        // Pending changes must be pushed against this remote revision, never an older one.
        const newLocal=V.current(),remoteHash=await digest(remote.text);
        check(newLocal);remember(remote,remoteHash);base={revision:remote.revision,data:other};
        await upload(remote,newLocal,updated);
      }catch(err){
        if(signal.aborted)return;
        if(err.code==='CONFLICT'||err.code==='CHANGED'){
          blocked=null;again=true;view('Сверяю изменения…','pending');return;
        }
        if(blocked)return view(err.message,'conflict',blocked.remote.savedAt);
        view((localDirty?dirty+' ':'')+err.message,err.code==='AUTH'?'auth':'warning',metadata()?.savedAt);
      }finally{
        active=false;
        if(again&&!signal.aborted){again=false;queue();}
      }
    }
    function queue(){
      if(signal.aborted||blocked)return;
      clearTimeout(scheduled);
      scheduled=setTimeout(()=>run(),350);
    }
    function changed(){
      localDirty=true;
      if(!blocked)view(dirty,'pending');
      queue();
    }
    const tick=()=>{if(!document.hidden&&!blocked)run();};
    const timer=setInterval(tick,30000);
    window.addEventListener('online',tick,{signal});
    document.addEventListener('visibilitychange',tick,{signal});
    view('Сверяю с облаком…','pending');
    run();
    return {
      changed,refresh:tick,
      get blocked(){return !!blocked;},
      copy:()=>blocked?.remote.text,
      choose:(choice,password)=>blocked?run(choice,password):undefined,
      stop(){ctrl.abort();clearTimeout(scheduled);clearInterval(timer);blocked=base=null;}
    };
  }
  globalThis.PortfolioSync=Object.freeze({start,first,combine,inspect:signal=>request({meta:true,signal})});
})();
