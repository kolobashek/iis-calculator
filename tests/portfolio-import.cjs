// Run with Chrome installed and Playwright on NODE_PATH. All data here are invented.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {parse}=require('../portfolio-sber.js');

const row=(values,header=false)=>'<tr>'+values.map(value=>header?'<th>'+value+'</th>':'<td>'+value+'</td>').join('')+'</tr>';
const table=(title,headers,values)=>'<p>'+title+'</p><table>'+row(headers,true)+row(values)+'</table>';
const report=Buffer.from(
  '<!doctype html><meta charset="utf-8"><h3>Отчет брокера за период с 01.01.2026 по 31.01.2026</h3>'+
  '<p>Договор 100TEST от 01.01.2020</p>'+
  '<script>window.reportRan=true</script><img src="https://invalid.example/test" onerror="window.reportRan=true">'+
  table('Портфель Ценных Бумаг',
    ['Наименование','ISIN ценной бумаги','Валюта рыночной цены','Количество, шт','Номинал','Рыночная цена','Рыночная стоимость, без НКД','НКД','Количество, шт','Номинал','Рыночная цена','Рыночная стоимость, без НКД','НКД'],
    ['Тестовая акция','RU000TEST001','RUB',10,1,100,1000,0,12,1,110,1320,0])+
  table('Сводная информация по движению денежных средств за период',['Описание','Сумма','Валюта'],['Исходящий остаток','600,00','RUB'])+
  table('Сделки купли/продажи ценных бумаг',
    ['Дата заключения','Наименование ЦБ','Код ЦБ','Валюта','Вид','Количество, шт.','Цена','Сумма','Комиссия Брокера','Комиссия Биржи','Номер сделки'],
    ['15.01.2026','Тестовая акция','RU000TEST001','RUB','Покупка',2,110,220,'0,66','0,01','EXAMPLE-001'])
);
const stamp=()=>{
  const d=new Date();
  return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,19);
};
function snapshot(quantity,price){
  const updatedAt=stamp(),asOf=updatedAt.slice(0,10);
  return JSON.stringify({version:1,asOf,updatedAt,accounts:[{
    accountId:'quik-1ce07b490d5b0004',accountHint:'4***56',cash:150,warnings:[],
    holdings:[{symbol:'SHARE',name:'Акция QUIK',isin:'RU000TEST002',type:'stock',quantity,price,value:quantity*price}],
    trades:[{id:'1234567890123457',date:asOf,side:'sell',name:'Акция QUIK',symbol:'SHARE',quantity:2,price:25,amount:50,fee:null}]
  }]});
}
const jsonFile='portfolio-quik.json';
const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'application/javascript'};
const server=http.createServer(async(req,res)=>{
  const filename=new URL(req.url,'http://127.0.0.1').pathname.slice(1);
  try{
    if(!/^[a-z0-9._-]+\.(?:html|css|js)$/i.test(filename))throw new Error();
    const data=await fs.readFile(path.join(__dirname,'..',filename));
    res.writeHead(200,{'Content-Type':mime[path.extname(filename)]}).end(data);
  }catch{res.writeHead(404).end();}
});

(async()=>{
  const parsed=parse(report);
  assert.equal(parsed.holdings[0].quantity,12);
  assert.equal(parsed.trades[0].amount,220);
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const page=await browser.newPage();
    const errors=[],external=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.setDefaultTimeout(7500);
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin===origin)return route.continue();
      external.push(url.origin);
      return route.abort();
    });
    await page.addInitScript(name=>{
      window.testFile={bytes:'',modified:Date.now(),reads:0};
      window.showOpenFilePicker=async()=>[{
        kind:'file',name,queryPermission:async()=>'granted',requestPermission:async()=>'granted',
        async getFile(){
          window.testFile.reads++;
          return new File([window.testFile.bytes],name,{type:'application/json',lastModified:window.testFile.modified});
        }
      }];
    },jsonFile);
    const choose=async target=>{
      await page.locator('#pfConnect').evaluate(details=>{details.open=true;});
      await page.selectOption('#pfTarget',target);
    };
    const apply=async()=>{
      await page.locator('#pfApply').click();
      await page.locator('#pfApply').waitFor({state:'hidden'});
    };
    const has=async(id,token,timeout=7500)=>page.waitForFunction(
      ([id,token])=>document.getElementById(id)?.textContent.includes(token),[id,token],{timeout}
    );
    const changeFile=bytes=>page.evaluate(text=>{
      const doc=JSON.parse(text),second=structuredClone(doc.accounts[0]);
      second.accountHint='S***77';second.accountId='quik-0000000000000000';second.trades=[];
      second.holdings[0].symbol='BOTH';second.holdings[0].quantity+=10;
      doc.accounts.push(second);
      window.testFile.bytes=JSON.stringify(doc);
      window.testFile.modified+=2000;
    },bytes);
    await page.goto(origin+'/index.html#portfolio');
    await page.fill('#pfPassword','Тестовый пароль 1234');
    await page.fill('#pfRepeat','Тестовый пароль 1234');
    await page.click('#pfOpen');
    await page.locator('#pfConnect').waitFor();

    await choose('iis');
    await page.setInputFiles('#pfReport',{name:'example.html',mimeType:'text/html',buffer:report});
    await apply();
    await has('pfPositions','Тестовая акция');
    await has('pfTrades','Покупка');
    assert.equal(await page.evaluate(()=>window.reportRan),undefined);
    assert.ok(!external.includes('https://invalid.example'));

    await choose('broker');
    await page.setInputFiles('#pfFile',{name:jsonFile,mimeType:'application/json',buffer:Buffer.from(snapshot(40,25))});
    await apply();
    await has('pfPositions','SHARE');
    await has('pfTrades','Продажа');

    await choose('broker');
    await changeFile(snapshot(42,27));
    await page.click('#pfLink');
    await page.check('#pfBoth');
    await apply();
    await has('pfPositions','42');
    await has('pfPositions','BOTH');
    assert.ok((await page.textContent('#pfLinkState')).trim().length>0);
    await page.waitForTimeout(1100);
    await changeFile(snapshot(137,31));
    await has('pfPositions','137',20000);
    await has('pfPositions','147',20000);
    assert.ok(await page.evaluate(()=>window.testFile.reads>=2));
    assert.equal(await page.evaluate(()=>Object.values(localStorage).some(text=>/100TEST|RU000TEST|1234567890123457|Тестовый пароль/.test(text))),false);
    await page.click('#pfLock');
    await page.locator('#pfPassword').waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/Тестовая акция|SHARE|RU000TEST/);
    assert.deepEqual(errors,[]);
    console.log('Portfolio import passed: inert HTML, static QUIK, linked-file refresh, encrypted storage, lock.');
  }finally{
    await browser.close();
    server.close();
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
