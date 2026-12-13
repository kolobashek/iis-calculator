// Explicit opt-in integration check against public MOEX delayed data.
// MOEX_LIVE=1 node tests/portfolio-quotes.live.cjs (Playwright via NODE_PATH).
const assert=require('node:assert/strict');
const path=require('node:path');
if(process.env.MOEX_LIVE!=='1'){
  console.log('Skipped live MOEX check; set MOEX_LIVE=1 to enable.');
}else{
  const {chromium}=require('playwright');
  (async()=>{
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try{
      const page=await browser.newPage();
      const requests=[],responses=[];
      page.on('request',req=>{if(req.url().startsWith('https://iss.moex.com/'))requests.push({url:req.url(),headers:req.headers()});});
      page.on('response',res=>{if(res.url().startsWith('https://iss.moex.com/'))responses.push(res);});
      // Real HTTPS website origin, no browser CORS bypass or network stubbing.
      await page.goto('https://kolobashek.github.io/iis-calculator/',{waitUntil:'domcontentloaded'});
      await page.addScriptTag({path:path.join(__dirname,'../portfolio-quotes.js')});
      const result=await page.evaluate(()=>PortfolioQuotes.refresh([
        {symbol:'SBER',type:'stock'},
        {symbol:'SBMM',type:'fund'},
        {isin:'RU000A1038V6',type:'bond'},
        {isin:'RU000A0JQAM6',type:'bond'},
        {symbol:'NOT_A_MOEX_SECURITY_123',type:'stock'}
      ]));
      assert.equal(result.length,5);
      for(const quote of result.slice(0,4)){
        assert.ok(quote&&quote.price>0&&Number.isFinite(quote.price));
        assert.ok(Number.isFinite(Date.parse(quote.asOf)));
        assert.match(quote.source,/MOEX ISS/);
      }
      assert.equal(result[4],null);
      assert.match(result[2].source,/НКД/);assert.match(result[3].source,/НКД/);
      assert.equal(requests.length,3);
      for(const req of requests){
        assert.ok(!req.headers.cookie);assert.ok(!req.headers.referer);
        assert.ok(!/SBER|SBMM|RU000A1038V6|RU000A0JQAM6|NOT_A_MOEX/.test(req.url));
      }
      const cors=[];
      for(const response of responses){
        assert.equal(response.status(),200);
        const headers=await response.allHeaders();
        cors.push(headers['access-control-allow-origin']);
        assert.ok(['*','https://kolobashek.github.io'].includes(headers['access-control-allow-origin']));
      }
      console.log(JSON.stringify({quotes:result,requests:requests.length,cors},null,2));
    }finally{await browser.close();}
  })().catch(error=>{console.error(error);process.exitCode=1;});
}
