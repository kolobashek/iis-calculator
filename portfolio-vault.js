// Browser-only encrypted snapshot. A temporary, non-exportable CryptoKey may
// persist in IndexedDB. Neither passwords nor raw keys go into browser storage.
(() => {
  'use strict';
  const storeKey='iis-calculator.portfolio.v1';
  const format='portfolio-v1';
  const encoder=new TextEncoder();
  const domain=encoder.encode(storeKey);
  const maxBytes=8*1024*1024;
  const invalid='Файл не является резервной копией портфеля или имеет неподдерживаемый формат.';
  const locked='Портфель закрыт. Введите пароль ещё раз.';
  const conflict='Портфель изменился в другой вкладке. Закройте портфель и откройте его заново.';
  let session=null, generation=0;

  function read(){
    try { return localStorage.getItem(storeKey); }
    catch { throw new Error('Браузер заблокировал локальное хранилище. Проверьте настройки сайта.'); }
  }
  function exists(){
    try { return read()!==null; }
    catch { return false; }
  }
  function idle(){
    session=null;
    generation++;
  }
  function lock(){
    idle();
    revoke(false);
    revoke(true);
  }
  function check(ticket,expected){
    if(ticket!==generation)throw new Error(locked);
    if(read()!==expected)throw new Error(conflict);
  }
  function write(ticket,expected,text){
    check(ticket,expected);
    try { localStorage.setItem(storeKey,text); }
    catch { throw new Error('Не удалось сохранить портфель. Проверьте свободное место и разрешения сайта.'); }
  }
  function exclusive(task){
    if(!globalThis.crypto?.subtle||!globalThis.navigator?.locks?.request){
      throw new Error('Для защищённого хранения откройте сайт по HTTPS в современном браузере.');
    }
    // All reads and writes share the same origin-wide exclusive lock, including
    // the async encryption interval. Prevent stale writes after an unlock or edit.
    return navigator.locks.request(storeKey,task);
  }
  function encode(bytes){
    let s='';
    for(let i=0;i<bytes.length;i+=16384)s+=String.fromCharCode(...bytes.subarray(i,i+16384));
    return btoa(s);
  }
  function decode(s){
    if(typeof s!=='string')throw new Error(invalid);
    const binary=atob(s);
    if(btoa(binary)!==s)throw new Error(invalid);
    return Uint8Array.from(binary,c=>c.charCodeAt(0));
  }
  function parse(text){
    try {
      if(typeof text!=='string'||text.length>maxBytes)throw new Error();
      const box=JSON.parse(text);
      if(box.format!==format||Object.keys(box).length!==4)throw new Error();
      const salt=decode(box.salt),iv=decode(box.iv),cipher=decode(box.cipher);
      if(salt.length!==16||iv.length!==12||cipher.length<17)throw new Error();
      return {salt,iv,cipher};
    }catch{throw new Error(invalid);}
  }
  function serialize(data){
    try{
      if(!data||typeof data!=='object')throw new Error();
      return encoder.encode(JSON.stringify(data));
    }catch{throw new Error('Не удалось подготовить данные портфеля для сохранения.');}
  }
  async function derive(password,salt){
    const material=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveKey']);
    return crypto.subtle.deriveKey(
      {name:'PBKDF2',hash:'SHA-256',salt,iterations:600000},
      material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']
    );
  }
  const algorithm=iv=>({name:'AES-GCM',iv,additionalData:domain,tagLength:128});
  async function encrypt(key,salt,bytes){
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const encrypted=await crypto.subtle.encrypt(algorithm(iv),key,bytes);
    const text=JSON.stringify({format,salt:encode(salt),iv:encode(iv),cipher:encode(new Uint8Array(encrypted))});
    if(text.length>maxBytes)throw new Error('Объём портфеля превышает лимит локального хранилища.');
    return text;
  }
  async function openBox({salt,iv,cipher},key){
    try{
      const bytes=await crypto.subtle.decrypt(algorithm(iv),key,cipher);
      const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      if(!data||typeof data!=='object')throw new Error();
      return {key,salt,data};
    }catch{throw new Error('Неверный пароль или данные портфеля повреждены.');}
  }
  async function decrypt(password,text){
    const box=parse(text);
    return openBox(box,await derive(password,box.salt));
  }
  async function validated(result,validate){
    if(typeof validate!=='function'||await validate(result.data)===false)throw new Error(invalid);
    return result;
  }
  async function seal(password,data,bytes){
    const salt=crypto.getRandomValues(new Uint8Array(16));
    const key=await derive(password,salt);
    const text=await encrypt(key,salt,bytes);
    return {key,salt,text,data};
  }
  async function initialize(password,load){
    const ticket=generation;
    return exclusive(async()=>{
      if(read()!==null)throw new Error('В этом браузере уже есть портфель. Данные не перезаписаны.');
      if(typeof password!=='string'||password.length<8||!password.trim())throw new Error('Придумайте пароль длиной от 8 символов.');
      const {key,salt,text,data}=await load();
      write(ticket,null,text);
      session={key,salt,text};
      return data;
    });
  }
  async function create(password,data){
    const bytes=serialize(data);
    return initialize(password,()=>seal(password,data,bytes));
  }
  async function unlock(password){
    const ticket=generation;
    return exclusive(async()=>{
      const text=backup();
      const {key,salt,data}=await decrypt(password,text);
      check(ticket,text);
      session={key,salt,text};
      return data;
    });
  }
  async function save(data){
    const opened=session,ticket=generation;
    if(!opened)throw new Error(locked);
    const bytes=serialize(data);
    return exclusive(async()=>{
      if(session!==opened)throw new Error(locked);
      check(ticket,opened.text);
      const text=await encrypt(opened.key,opened.salt,bytes);
      write(ticket,opened.text,text);
      opened.text=text;
    });
  }
  function backup(){
    const text=read();
    if(text===null)throw new Error('Сохранённый портфель не найден.');
    parse(text);
    return text;
  }
  async function restore(password,text,validate){
    return initialize(password,async()=>{
      const {data}=await validated(await decrypt(password,text),validate);
      return seal(password,data,serialize(data));
    });
  }
  function current(){
    if(!session)throw new Error(locked);
    check(generation,session.text);
    return session.text;
  }
  async function verify(password,text,validate){
    const ticket=generation;
    const {data}=await validated(await decrypt(password,text),validate);
    if(ticket!==generation)throw new Error(locked);
    return data;
  }
  // Cloud snapshots must stay byte-for-byte identical for revision comparisons.
  async function adopt(password,text,validate){
    return initialize(password,async()=>({
      ...await validated(await decrypt(password,text),validate),text
    }));
  }
  async function install(text,validate,open){
    // Capture the exact revision *before* queuing behind any pending local edit.
    const opened=session,ticket=generation,expected=current();
    return exclusive(async()=>{
      if(session!==opened)throw new Error(locked);
      check(ticket,expected);
      const {key,salt,data}=await validated(await open(opened),validate);
      write(ticket,expected,text);
      session={key,salt,text,grant:opened.grant};
      // Reusing the same key needs no IDB update. A password-based cloud
      // switch may change the key, but must never restart the trust period.
      if(opened.grant&&key!==opened.key){
        await refresh(session,ticket,true);
        check(ticket,text);
      }
      return data;
    });
  }
  function openWithSession(opened,text){
    const box=parse(text);
    if(!box.salt.every((b,i)=>b===opened.salt[i])){
      const error=new Error('У облачной копии другой ключ. Введите пароль от этой копии.');
      error.code='SALT_MISMATCH';
      throw error;
    }
    return openBox(box,opened.key);
  }
  async function preview(text,validate){
    const opened=session,ticket=generation,expected=current();
    const {data}=await validated(await openWithSession(opened,text),validate);
    if(session!==opened)throw new Error(locked);
    check(ticket,expected);
    return data;
  }
  async function replace(text,validate){
    return install(text,validate,opened=>openWithSession(opened,text));
  }
  async function switchTo(password,text,validate){
    return install(text,validate,()=>decrypt(password,text));
  }

  // Session continuation is optional. Every storage error falls back to the
  // regular password flow. Never enumerate stored keys to find one that works.
  const tabTTL=15*60*1000,deviceTTL=7*24*60*60*1000;
  const cache=storeKey+'.sessions';
  const pointer=device=>device?localStorage:sessionStorage;
  const ttl=device=>device?deviceTTL:tabTTL;
  function allowed(owner){
    if(window.top!==window||!window.isSecureContext||!window.indexedDB)return false;
    if(document.documentElement.dataset.cloud!=='private')return owner==='';
    return typeof owner==='string'&&/^[a-f0-9]{32,64}$/.test(owner)
      &&JSON.parse(localStorage.getItem('iis.portfolio.sync.v1'))?.owner===owner;
  }
  function live(grant){
    const now=Date.now();
    return Number.isSafeInteger(grant?.until)&&grant.until>now&&grant.until<=now+ttl(grant.device);
  }
  function lookup(device){
    const meta=JSON.parse(pointer(device).getItem(cache));
    if(typeof meta?.id==='string'&&/^[A-Za-z0-9+/]{32}$/.test(meta.id))return {...meta,device};
    return null;
  }
  function trusted(){
    try{return window.top===window&&live(lookup(true));}
    catch{return false;}
  }
  // One short transaction per operation, with bounded expiry cleanup via
  // an index. A blocked or disabled database must not stall normal login.
  function records(task){
    return new Promise((resolve,reject)=>{
      const request=indexedDB.open(cache,1);
      let db,tx,done=false;
      const fail=()=>{
        if(done)return;
        done=true;
        clearTimeout(timer);
        try{tx?.abort();}catch{}
        db?.close();
        reject(new Error('Временное хранилище недоступно.'));
      };
      const timer=setTimeout(fail,2500);
      request.onerror=request.onblocked=fail;
      request.onupgradeneeded=()=>{
        request.result.createObjectStore('grants',{keyPath:'id'}).createIndex('until','until');
      };
      request.onsuccess=()=>{
        db=request.result;
        if(done){db.close();return;}
        try{
          tx=db.transaction('grants','readwrite');
          const store=tx.objectStore('grants');
          const expired=store.index('until').getAllKeys(IDBKeyRange.upperBound(Date.now()),12);
          expired.onsuccess=()=>{for(const id of expired.result)store.delete(id);};
          const result=task(store);
          tx.onabort=tx.onerror=fail;
          tx.oncomplete=()=>{
            if(done)return;
            done=true;clearTimeout(timer);db.close();
            resolve(result?.result);
          };
        }catch{fail();}
      };
    });
  }
  function discard(id){
    if(id)records(store=>store.delete(id)).catch(()=>{});
  }
  function revoke(device){
    try{
      const id=lookup(device)?.id;
      pointer(device).removeItem(cache);
      discard(id);
    }catch{}
  }
  function active(grant){
    const meta=lookup(grant.device);
    return live(grant)&&live(meta)&&meta.id===grant.id&&allowed(grant.owner);
  }
  async function persist(opened,ticket,grant,initial){
    const {id,device,until}=grant;
    const before=lookup(device)?.id;
    if(!initial&&before!==id)return false;
    try{
      await records(store=>store.put({...grant,key:opened.key,salt:encode(opened.salt)}));
      check(ticket,opened.text);
      if(session!==opened||!live(grant)||before!==lookup(device)?.id||!allowed(grant.owner))throw new Error();
      pointer(device).setItem(cache,JSON.stringify({id,until}));
      if(before&&before!==id)discard(before);
      opened.grant=grant;
      return true;
    }catch{
      // pagehide during a touch must not delete an existing lease. lock()
      // removes the handle synchronously, so a revoked lease cannot reopen.
      if(initial||lookup(device)?.id!==id)discard(id);
      return false;
    }
  }
  async function remember(device=false,owner=''){
    const opened=session,ticket=generation;
    try{
      if(!opened||typeof device!=='boolean'||!allowed(owner))return false;
      return await exclusive(async()=>{
        if(session!==opened||!allowed(owner))return false;
        check(ticket,opened.text);
        const grant={id:encode(crypto.getRandomValues(new Uint8Array(24))),device,owner,until:Date.now()+ttl(device)};
        const saved=await persist(opened,ticket,grant,true);
        if(saved&&device)revoke(false);
        return saved;
      });
    }catch{return false;}
  }
  async function refresh(opened,ticket,rotate=false){
    try{
      const grant=opened.grant;
      if(!grant||session!==opened||!active(grant))return false;
      check(ticket,opened.text);
      const until=grant.device||rotate?grant.until:Date.now()+tabTTL;
      if(!rotate&&until-grant.until<5000)return true;
      return await persist(opened,ticket,{...grant,until},false);
    }catch{return false;}
  }
  async function touch(){
    const opened=session,ticket=generation;
    try{
      const grant=opened?.grant;
      if(!grant||!live(grant))return false;
      if(grant.device||Date.now()+tabTTL-grant.until<5000)return true;
      return await exclusive(()=>refresh(opened,ticket));
    }catch{return false;}
  }
  async function forget(){
    revoke(true);
    if(session?.grant?.device)await remember(false,session.grant.owner);
  }
  async function resume(validate,owner=''){
    const ticket=generation;
    try{
      if(session||!allowed(owner))return null;
      return await exclusive(async()=>{
        if(session||ticket!==generation)return null;
        const text=backup(),box=parse(text);
        for(const device of [false,true]){
          // A newly opened child tab may inherit a copy of sessionStorage.
          if(!device&&window.opener)continue;
          const meta=lookup(device);
          if(!meta)continue;
          if(!live(meta)){revoke(device);continue;}
          const saved=await records(store=>store.get(meta.id));
          if(!saved||saved.owner!==owner||saved.device!==device||saved.salt!==encode(box.salt)
             ||saved.key?.extractable!==false||saved.key.algorithm?.name!=='AES-GCM')continue;
          const grant={id:meta.id,device,owner,until:saved.until};
          if(!active(grant))continue;
          const {data,key,salt}=await validated(await openBox(box,saved.key),validate);
          check(ticket,text);
          if(!active(grant))return null;
          session={key,salt,text,grant};
          return data;
        }
        return null;
      });
    }catch{return null;}
  }
  globalThis.PortfolioVault=Object.freeze({
    exists,create,unlock,save,lock,backup,restore,current,verify,adopt,preview,replace,switchTo,
    remember,resume,touch,trusted,forget,idle
  });
})();
