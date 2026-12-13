// Run with Playwright and a local Chrome. All accounts, credentials and pages
// are synthetic, network traffic intercepted in an isolated browser context.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const origin='https://portfolio.example/';
const vault='iis-calculator.portfolio.v1',cache=vault+'.sessions';
const owner='a'.repeat(32),other='b'.repeat(32);
const password='Only for this test';
const sample={accounts:[{name:'synthetic test portfolio'}]};
const day=24*60*60*1000,minute=60*1000;
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const ctx=await browser.newContext();
    const errors=[];
    ctx.on('page',p=>p.on('pageerror',err=>errors.push(err.message)));
    await ctx.route('**/*',route=>{
      const url=route.request().url();
      if(url===origin+'portfolio-vault.js')return route.fulfill({path:path.join(__dirname,'../portfolio-vault.js')});
      if(url!==origin)return route.abort();
      return route.fulfill({contentType:'text/html',body:
        '<script src="/portfolio-vault.js"></script><script>window.V=PortfolioVault;window.valid=data=>Array.isArray(data.accounts);</script>'});
    });
    const start=Date.UTC(2026,0,1);
    async function page(){
      const p=await ctx.newPage();
      await p.clock.setFixedTime(new Date(start));
      await p.goto(origin);
      return p;
    }
    const a=await page(),b=await page();
    const at=async(p,offset)=>p.clock.setFixedTime(new Date(start+offset));
    const resume=(p,owner='')=>p.evaluate(owner=>V.resume(valid,owner),owner);
    const auth=p=>p.evaluate(pass=>V.unlock(pass),password);
    const remember=(p,device=false,owner='')=>p.evaluate(([d,o])=>V.remember(d,o),[device,owner]);
    await a.evaluate(([pass,data])=>V.create(pass,data),[password,sample]);
    assert.equal(await remember(a),true);
    assert.equal(await resume(b),null,'No session in a new tab');
    const storage=await a.evaluate(async cache=>{
      const request=indexedDB.open(cache);
      const db=await new Promise(resolve=>request.onsuccess=()=>resolve(request.result));
      const read=db.transaction('grants').objectStore('grants').getAll();
      const rows=await new Promise(resolve=>read.onsuccess=()=>resolve(read.result));
      db.close();
      return {plain:JSON.stringify([localStorage,sessionStorage,rows]),handle:JSON.parse(sessionStorage.getItem(cache)).id,
        key:rows[0].key instanceof CryptoKey,exportable:rows[0].key.extractable,persistent:localStorage.getItem(cache)};
    },cache);
    assert.equal(storage.key,true);
    assert.equal(storage.exportable,false);
    assert.equal(storage.persistent,null);
    assert.equal(storage.handle.length,32);
    assert.ok(!storage.plain.includes(password)&&!storage.plain.includes(sample.accounts[0].name));
    await a.evaluate(()=>V.idle());
    await a.reload();
    assert.equal(await a.evaluate(()=>V.resume(()=>false)),null,'Validation required');
    assert.deepEqual(await resume(a),sample,'F5');
    await at(a,14*minute);
    assert.equal(await a.evaluate(()=>V.touch()),true);
    await a.reload();
    await at(a,16*minute);
    assert.deepEqual(await resume(a),sample,'Activity renewed the lease');
    await a.reload();
    await at(a,29*minute);
    assert.equal(await resume(a),null,'Expired after 15 minutes without activity');
    await auth(a);
    assert.equal(await remember(a,true),true);
    await at(b,day);
    assert.deepEqual(await resume(b),sample,'Explicit seven-day permission');
    await b.evaluate(()=>V.idle());
    assert.equal(await b.evaluate(()=>V.trusted()),true);
    await at(a,6*day);
    assert.equal(await a.evaluate(()=>V.touch()),true);
    await at(b,7*day+29*minute);
    assert.equal(await resume(b),null,'The seven-day limit never slides');
    await at(a,8*day);
    await at(b,8*day);
    await a.reload();
    await auth(a);
    assert.equal(await remember(a,true),true);
    await a.evaluate(()=>V.forget());
    assert.equal(await a.evaluate(()=>V.trusted()),false);
    assert.equal(await resume(b),null);
    await a.reload();
    assert.deepEqual(await resume(a),sample,'Forget retained only the tab');
    await a.evaluate(()=>V.lock());
    await a.reload();
    assert.equal(await resume(a),null,'Explicit lock revokes access');
    await auth(a);
    assert.equal(await a.evaluate(async()=>{
      const request=V.remember(true);
      V.lock();
      return request;
    }),false,'Explicit lock cancels pending persistence');
    await auth(a);
    assert.equal(await remember(a),true);
    assert.equal(await a.evaluate(async()=>{
      V.idle();
      return V.resume(async()=>V.lock());
    }),null,'Explicit lock cancels pending resumption');
    await a.reload();
    assert.equal(await resume(a),null);
    const privateMode=(p,owner)=>p.evaluate(owner=>{
      document.documentElement.dataset.cloud='private';
      localStorage.setItem('iis.portfolio.sync.v1',JSON.stringify({owner}));
    },owner);
    await privateMode(a,owner);
    await auth(a);
    assert.equal(await remember(a,true),false);
    assert.equal(await remember(a,true,owner),true);
    await privateMode(b,other);
    assert.equal(await resume(b,other),null,'Different cloud identity');
    assert.equal(await resume(b,owner),null,'Local identity changed');
    await privateMode(b,owner);
    assert.deepEqual(await resume(b,owner),sample);
    await b.evaluate(()=>V.idle());
    await b.evaluate(()=>{const f=document.createElement('iframe');f.src='/';document.body.appendChild(f);});
    const frame=b.frames()[1];
    await frame.waitForFunction(()=>window.V);
    await privateMode(frame,owner);
    assert.equal(await resume(frame,owner),null,'Framed vault');
    await b.evaluate(()=>V.lock());
    await a.evaluate(()=>V.idle());
    assert.equal(await resume(a,owner),null,'Lock revokes device access in other tabs');
    const remote=await browser.newContext();
    const c=await remote.newPage();
    await c.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<body></body>'}));
    await c.goto(origin);
    await c.addScriptTag({path:path.join(__dirname,'../portfolio-vault.js')});
    const fresh=await c.evaluate(async pass=>{
      await PortfolioVault.create(pass,{accounts:[]});
      return PortfolioVault.current();
    },password);
    await remote.close();
    await auth(a);
    assert.equal(await remember(a,true,owner),true);
    await a.evaluate(([text,pass])=>V.switchTo(pass,text,valid),[fresh,password]);
    await a.evaluate(()=>V.idle());
    assert.deepEqual(await resume(a,owner),{accounts:[]},'Cloud key rotation');
    await a.evaluate(()=>V.idle());
    await a.evaluate(()=>Object.defineProperty(window,'indexedDB',{value:null}));
    assert.equal(await resume(a,owner),null,'IndexedDB unavailable');
    assert.deepEqual(await auth(a),{accounts:[]},'Password login remains available');
    assert.equal(await remember(a,true,owner),false);
    assert.deepEqual(errors,[]);
    console.log('Vault browser checks passed: reload, storage, inactivity, trust, lock, owner, frame, rotation and fallback.');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
