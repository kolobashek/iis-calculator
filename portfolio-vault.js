// Browser-only encrypted snapshot. The password and derived key never enter storage.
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
  function lock(){
    session=null;
    generation++;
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
  async function decrypt(password,text){
    const {salt,iv,cipher}=parse(text);
    const key=await derive(password,salt);
    try{
      const bytes=await crypto.subtle.decrypt(algorithm(iv),key,cipher);
      const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      if(!data||typeof data!=='object')throw new Error();
      return {key,salt,data};
    }catch{throw new Error('Неверный пароль или данные портфеля повреждены.');}
  }
  async function initialize(password,load){
    const ticket=generation;
    return exclusive(async()=>{
      if(read()!==null)throw new Error('В этом браузере уже есть портфель. Данные не перезаписаны.');
      if(typeof password!=='string'||password.length<8||!password.trim())throw new Error('Придумайте пароль длиной от 8 символов.');
      const {data,bytes}=await load();
      const salt=crypto.getRandomValues(new Uint8Array(16));
      const key=await derive(password,salt);
      const text=await encrypt(key,salt,bytes);
      write(ticket,null,text);
      session={key,salt,text};
      return data;
    });
  }
  async function create(password,data){
    const bytes=serialize(data);
    return initialize(password,()=>({data,bytes}));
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
      const {data}=await decrypt(password,text);
      if(typeof validate!=='function'||await validate(data)===false)throw new Error(invalid);
      return {data,bytes:serialize(data)};
    });
  }
  globalThis.PortfolioVault=Object.freeze({exists,create,unlock,save,lock,backup,restore});
})();
