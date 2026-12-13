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

const validate=data=>Array.isArray(data.accounts);

test('verify never opens or changes a session, adopt binds to the exact cloud snapshot',async()=>{
  const cloud=browser().tab(),local=browser().tab();
  await cloud.create(password,portfolio);
  const text='\n'+cloud.current()+'\n';
  assert.throws(()=>local.current(),/закрыт/);
  same(await local.verify(password,text,validate),portfolio);
  assert.equal(local.exists(),false);
  assert.throws(()=>local.current(),/закрыт/);
  await assert.rejects(local.adopt('не тот пароль',text,validate),/Неверный пароль/);
  await assert.rejects(local.adopt(password,text,async()=>false),/формат/);
  assert.equal(local.exists(),false);
  same(await local.adopt(password,text,validate),portfolio);
  assert.equal(local.current(),text);
  await assert.rejects(local.adopt(password,text,validate),/уже есть/);
  await cloud.save({accounts:[]});
  same(await local.verify(password,cloud.current(),validate),{accounts:[]});
  await assert.rejects(local.verify(password,text,undefined),/формат/);
  assert.equal(local.current(),text);
  same(await local.replace(cloud.current(),validate),{accounts:[]});
  assert.equal(local.current(),cloud.current());
  await local.save(portfolio);
  same(await cloud.replace(local.current(),validate),portfolio);
  local.lock();
  assert.throws(()=>local.current(),/закрыт/);
  await assert.rejects(local.replace(text,validate),/закрыт/);
  await assert.rejects(local.switchTo(password,text,validate),/закрыт/);
});

test('replace authenticates with the session key and switchTo requires a valid password',async()=>{
  const a=browser().tab(),b=browser().tab();
  const other='другой тестовый пароль';
  await a.create(password,portfolio);
  await b.create(other,{accounts:[]});
  const original=a.current(),fresh=b.current(),box=JSON.parse(original);
  const bytes=Buffer.from(box.cipher,'base64');
  bytes[0]^=1;
  box.cipher=bytes.toString('base64');
  await assert.rejects(a.replace(JSON.stringify(box),validate),/повреждены/);
  await assert.rejects(a.replace(original,()=>false),/формат/);
  await assert.rejects(a.replace(fresh,validate),{code:'SALT_MISMATCH'});
  await assert.rejects(a.switchTo(password,fresh,validate),/Неверный пароль/);
  await assert.rejects(a.switchTo(other,fresh,async()=>{throw new Error('schema');}),/schema/);
  assert.equal(a.current(),original);
  same(await a.switchTo(other,fresh,validate),{accounts:[]});
  assert.equal(a.current(),fresh);
  await a.save(portfolio);
  same(await b.replace(a.current(),validate),portfolio);
  a.lock();
  await assert.rejects(a.unlock(password),/Неверный пароль/);
  same(await a.unlock(other),portfolio);
});

test('preview decrypts only with the open key, validates and never installs a snapshot',async()=>{
  const site=browser(),a=site.tab(),b=site.tab(),other=browser().tab();
  await a.create(password,portfolio);
  const remote=a.current();
  await a.save({accounts:[]});
  const local=a.current();
  await other.create(password,portfolio);
  const setItem=site.storage.setItem;
  site.storage.setItem=()=>{throw new Error('unexpected write');};
  same(await a.preview(remote,validate),portfolio);
  await assert.rejects(a.preview(other.current(),validate),{code:'SALT_MISMATCH'});
  await assert.rejects(a.preview(remote,()=>false),/формат/);
  assert.equal(a.current(),local);
  await assert.rejects(a.preview(remote,()=>a.lock()),/закрыт/);
  await assert.rejects(a.preview(remote,validate),/закрыт/);
  assert.equal(a.backup(),local);
  site.storage.setItem=setItem;
  same(await a.unlock(password),{accounts:[]});
  await b.unlock(password);
  await assert.rejects(a.preview(remote,async()=>b.save({accounts:[1]})),/другой вкладке/);
  assert.equal(a.backup(),b.current());
});

test('cloud updates cannot overwrite a concurrent local edit in this or another tab',async()=>{
  const site=browser(),a=site.tab(),b=site.tab();
  await a.create(password,portfolio);
  await b.unlock(password);
  const original=a.current();
  const [edit,pull]=await Promise.allSettled([a.save({accounts:[]}),a.replace(original,validate)]);
  assert.equal(edit.status,'fulfilled');
  assert.equal(pull.status,'rejected');
  const updated=a.current();
  assert.notEqual(updated,original);
  assert.throws(()=>b.current(),/другой вкладке/);
  await assert.rejects(b.replace(original,validate),/другой вкладке/);
  await assert.rejects(b.switchTo(password,original,validate),/другой вкладке/);
  assert.equal(a.backup(),updated);
  // Simulate an out-of-band storage write during async validation.
  await assert.rejects(a.replace(original,async()=>{
    site.entries.set([...site.entries.keys()][0],'changed');
  }),/другой вкладке/);
  assert.equal([...site.entries.values()][0],'changed');
});

test('cloud operations honour locking, validation and storage failures before committing',async()=>{
  const site=browser(),a=site.tab(),b=browser().tab();
  await b.create(password,portfolio);
  const text=b.current();
  const cancel=async()=>a.lock();
  await assert.rejects(a.adopt(password,text,cancel),/закрыт/);
  assert.equal(a.exists(),false);
  await a.adopt(password,text,validate);
  await b.save({accounts:[]});
  const next=b.current();
  for(const action of [()=>a.replace(next,cancel),()=>a.switchTo(password,next,cancel),()=>a.verify(password,next,cancel)]){
    await assert.rejects(action(),/закрыт/);
    assert.throws(()=>a.current(),/закрыт/);
    assert.equal(a.backup(),text);
    await a.unlock(password);
  }
  site.storage.setItem=()=>{throw new Error('quota');};
  await assert.rejects(a.replace(next,validate),/Не удалось сохранить/);
  assert.equal(a.current(),text);
});
