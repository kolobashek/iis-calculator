const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {webcrypto}=require('node:crypto');
const source=fs.readFileSync(path.join(__dirname,'../portfolio-vault.js'),'utf8');
const password='Мой проверочный пароль';
const portfolio={accounts:[{name:'Проверочный счёт',symbol:'SBER',quantity:1234}]};
const same=(input,expected)=>assert.deepEqual(JSON.parse(JSON.stringify(input)),expected);

function browser(){
  const entries=new Map();
  const storage={
    getItem:key=>entries.get(key)??null,
    setItem:(key,value)=>entries.set(key,value)
  };
  let queue=Promise.resolve();
  const locks={request(key,fn){
    const next=queue.then(()=>fn({name:key}));
    queue=next.catch(()=>{});
    return next;
  }};
  function tab(){
    const context=vm.createContext({crypto:webcrypto,navigator:{locks},localStorage:storage,TextEncoder,TextDecoder,atob,btoa});
    vm.runInContext(source,context);
    return context.PortfolioVault;
  }
  return {entries,storage,tab};
}

test('only ciphertext persists and each write uses a fresh IV',async()=>{
  const site=browser(),v=site.tab();
  assert.equal(v.exists(),false);
  await assert.rejects(v.create('short',portfolio),/8/);
  await v.create(password,portfolio);
  assert.equal(site.entries.size,1);
  const original=v.backup();
  assert.ok(!original.includes(password)&&!original.includes('SBER')&&!original.includes('Проверочный'));
  const box=JSON.parse(original);
  assert.equal(atob(box.salt).length,16);
  assert.equal(atob(box.iv).length,12);
  await v.save(portfolio);
  const updated=JSON.parse(v.backup());
  assert.notEqual(updated.iv,box.iv);
  assert.notEqual(updated.cipher,box.cipher);
  v.lock();
  assert.equal(v.exists(),true);
  await assert.rejects(v.save(portfolio),/закрыт/);
  await assert.rejects(v.unlock('неверный пароль'),/Неверный пароль/);
  same(await site.tab().unlock(password),portfolio);
});

test('restore authenticates, validates, then reencrypts without overwriting existing data',async()=>{
  const v=browser().tab(),restored=browser().tab();
  await v.create(password,portfolio);
  v.lock();
  const text=v.backup(),box=JSON.parse(text);
  const raw=Buffer.from(box.cipher,'base64');
  raw[0]^=1;
  box.cipher=raw.toString('base64');
  await assert.rejects(restored.restore(password,JSON.stringify(box),()=>{}),/повреждены/);
  await assert.rejects(restored.restore(password,text,()=>{throw new Error('schema mismatch');}),/schema mismatch/);
  await assert.rejects(restored.restore(password,'{}',()=>{}),/формат/);
  assert.equal(restored.exists(),false);
  same(await restored.restore(password,text,data=>same(data,portfolio)),portfolio);
  const current=restored.backup();
  assert.notEqual(JSON.parse(current).salt,JSON.parse(text).salt);
  await assert.rejects(restored.restore(password,text,()=>{}),/уже есть/);
  await assert.rejects(restored.create(password,{accounts:[]}),/уже есть/);
  assert.equal(restored.backup(),current);
  restored.lock();
  same(await restored.unlock(password),portfolio);
});

test('competing tabs cannot overwrite a stale snapshot and same-tab edits queue in order',async()=>{
  const site=browser(),a=site.tab(),b=site.tab();
  const first=await Promise.allSettled([a.create(password,portfolio),b.create(password,{other:true})]);
  assert.deepEqual(first.map(v=>v.status),['fulfilled','rejected']);
  await b.unlock(password);
  const edits=await Promise.allSettled([a.save({revision:1}),b.save({revision:2}),a.save({revision:3})]);
  assert.deepEqual(edits.map(v=>v.status),['fulfilled','rejected','fulfilled']);
  assert.match(edits[1].reason.message,/другой вкладке/);
  same(await b.unlock(password),{revision:3});
});

test('closing mid-operation and storage errors retain the last saved portfolio',async()=>{
  const site=browser(),v=site.tab();
  await v.create(password,portfolio);
  const saved=v.backup();
  const pending=v.save({revision:1});
  v.lock();
  await assert.rejects(pending,/закрыт/);
  assert.equal(v.backup(),saved);
  const opening=v.unlock(password);
  v.lock();
  await assert.rejects(opening,/закрыт/);
  await assert.rejects(v.save({revision:2}),/закрыт/);
  await v.unlock(password);
  site.storage.setItem=()=>{throw new Error('quota');};
  await assert.rejects(v.save({revision:3}),/Не удалось сохранить/);
  assert.equal(v.backup(),saved);
});
