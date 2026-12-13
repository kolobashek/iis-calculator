// Private portfolio. Imported text is escaped at the presentation boundary.
(()=>{
  'use strict';
  const M=PortfolioModel,V=PortfolioVault,panel=$('portfolioPanel');
  const cloud=window.PortfolioSync;
  let sync=null,loginRequest=null,quoteSuccess=0,quoteLoading=false;
  const accounts={iis:'ИИС-3',broker:'Брокерский'};
  const names={stock:'Акции',bond:'Облигации',fund:'Фонды',other:'Прочее',cash:'Рубли'};
  const esc=v=>String(v??'').replace(/[<>&"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money=n=>n==null?'—':n.toLocaleString('ru-RU',{maximumFractionDigits:2})+' ₽';
  const percent=n=>n.toLocaleString('ru-RU',{maximumFractionDigits:2})+'%';
  const date=d=>d?d.slice(0,10).split('-').reverse().join('.'):'—';
  const monthLabel=d=>d.slice(0,7).split('-').reverse().join('.');
  function today(){const d=new Date();return new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,10);}
  const options=obj=>Object.entries(obj).map(([v,n])=>`<option value="${v}">${n}</option>`).join('');
  const metric=(title,val,note='',tone='')=>`<div class="res"><div class="lbl">${title}</div><div class="val ${tone}">${val}</div><div class="note">${note}</div></div>`;
  const table=(headers,rows,empty)=>rows.length?`<div class="pf-scroll" tabindex="0"><table><thead><tr>${headers.map(x=>'<th scope="col">'+x+'</th>').join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`:`<p class="hint">${empty}</p>`;
  const field=(id,label,type='text',extra='')=>`<label>${label}<input id="${id}" type="${type}" ${extra} required></label>`;
  const cashField=(id,label)=>field(id,label,'text','data-money inputmode="decimal" maxlength="24" autocomplete="off"');
  const numberField=(id,label,lo=-20,hi=50)=>field(id,label,'number',`step="any" min="${lo}" max="${hi}"`);
  let state=null,demo=false,filter='all',session=0,busy=false,pending=null,link=null,quoteRequest=null;
  let lastActive=Date.now(),prices=new Map(),copied=null,day=today(),lastRefresh=0;
  const msg=(t,bad=false)=>{
    const out=$('pfStatus');
    out.textContent=t;out.classList.toggle('pf-warning',bad);out.hidden=!t;
  };
  function bind(id,fn,event='click'){
    $(id).addEventListener(event,async e=>{
      if(event==='submit')e.preventDefault();
      const ticket=session;
      try{msg('');await fn(e);}
      catch(err){if(ticket===session&&err.name!=='AbortError')msg(err.name==='SyntaxError'?'Не удалось прочитать файл. Проверьте формат.':err.message,true);}
    });
  }
  async function edit(change){
    if(sync?.blocked)throw new Error('Сначала выберите версию портфеля в разделе синхронизации.');
    if(busy)throw new Error('Сохранение ещё идёт. Повторите через секунду.');
    const ticket=session;
    busy=true;
    try{
      const data=structuredClone(state);
      change(data);M.validate(data);
      if(!demo)await V.save(data);
      if(ticket!==session)return false;
      state=data;sync?.changed();render();return true;
    }finally{if(ticket===session)busy=false;}
  }
  function defaultPlan(){
    return {start:'2026-10-15',end:'2041-10-15',monthly:18000,initial:0,goal:80000,acc:10,pension:8,inflation:6,indexed:true};
  }
  function example(){
    const anchor=today().slice(0,7)+'-15',d=M.create({...defaultPlan(),start:M.shift(anchor,-3),end:M.shift(anchor,177),initial:100000});
    d.iis={...d.iis,asOf:today(),source:'Пример',cash:4800,holdings:[
      {symbol:'DEMO1',name:'Акции компании',type:'stock',quantity:200,price:420},
      {symbol:'DEMO2',name:'Облигации',type:'bond',quantity:50,price:990},
      {symbol:'DEMO3',name:'Фонд',type:'fund',quantity:100,price:120}],
      flows:[[-3,15,18000],[-2,19,18000],[-1,10,7000],[-1,24,5000]].map(([i,n,amount])=>({date:M.shift(anchor,i).slice(0,8)+n,amount,source:'Пример'}))};
    d.checked=today();return d;
  }
  function lock(){
    sync?.stop();sync=null;loginRequest?.abort();loginRequest=null;quoteSuccess=0;quoteLoading=false;
    session++;V.lock();quoteRequest?.abort();quoteRequest=null;prices.clear();
    state=null;demo=false;filter='all';pending=null;link=null;busy=false;lastRefresh=0;
    if(copied&&$('startCap').value===copied.value){
      $('startCap').value=copied.old;$('startCap').dispatchEvent(new Event('input'));
    }
    copied=null;
    const exists=V.exists(),ticket=session;
    let remote=null;
    panel.innerHTML=`<div class="pf-title"><h1>Мой портфель</h1></div>
      <div id="pfStatus" role="status" hidden></div>
      <div class="pf-gate">
        <form class="card" id="pfLogin" autocomplete="off">
          <h2 id="pfLoginTitle">${exists?'Войти в портфель':cloud?'Ищу портфель в облаке…':'Создать локальный портфель'}</h2>
          <p id="pfLoginText">${exists?cloud?'Введите пароль портфеля. После входа изменения сверятся с облаком.':'Откройте сохранённые в этом браузере счета и план.':cloud?'Проверяю, есть ли данные в вашем аккаунте.':'Придумайте отдельный пароль для этого браузера. Пароль от Сбера здесь не нужен.'}</p>
          ${field('pfPassword',exists?'Пароль портфеля':'Пароль портфеля · от 8 символов','password','minlength="8" maxlength="256" autocomplete="'+(exists?'current-password':'new-password')+'"')}
          ${exists?'':field('pfRepeat','Повторите пароль','password','minlength="8" maxlength="256" autocomplete="new-password"')}
          <div class="pf-actions"><button class="pf-main" id="pfOpen" ${cloud&&!exists?'disabled':''}>${exists?'Войти':'Создать портфель'}</button>
          <button type="button" id="pfDemo">Посмотреть пример</button></div>
          <p class="hint">${cloud?'В облако отправляется зашифрованная копия. Пароль портфеля остаётся на устройстве.':'Данные шифруются на этом устройстве. После очистки браузера для восстановления нужны копия и пароль.'} Сбросить забытый пароль нельзя.</p>
          ${cloud?'<div id="pfLoginRetry" hidden><button type="button" id="pfRetry">Повторить</button> <a href="/signin-with-chatgpt?return_to=%2F" target="_top">Войти через ChatGPT</a></div>':'<p class="hint">Для переноса на другое устройство откройте портфель и выберите «Скачать копию». В личном приложении выберите «Восстановить из копии» при первом входе.</p>'}
          ${exists?'':`<details><summary>Восстановить из копии</summary><p class="hint">Выберите зашифрованную копию и дважды введите её пароль выше.</p><input id="pfBackupFile" type="file" accept=".json" aria-label="Резервная копия"></details>`}
        </form>
        <section class="card pf-intro"><h2>${cloud?'На телефоне и компьютере':'СберИнвестиции'}</h2>
          ${cloud?'<p>Открывайте эту страницу под одним аккаунтом ChatGPT. На телефоне котировки и инфляция обновляются независимо от ПК. Состав останется на дату последней синхронизации.</p><p class="hint">Для быстрого доступа выберите в меню браузера «На главный экран».</p>':''}
          <h3>Оба счёта в одном плане</h3>
          <p>Загрузите HTML-отчёты Сбера для ИИС-3 и брокерского счёта. Можно начать с ручного ввода.</p>
          <h3>Обновление на компьютере</h3>
          <p>Войдите в настольный <a href="https://www.sberbank.ru/ru/person/investments/broker_service/quik?tab=faq" rel="noreferrer" target="_blank">QUIK Сбера</a> и подключите локальный файл позиций. Цены доступны и отдельно с Мосбиржи.</p>
          <h3>План и факт по месяцам</h3>
          <p>Сверьте переводы, посмотрите влияние инфляции и узнайте, как скорректировать взнос для выхода на пенсию.</p>
        </section>
      </div>`;
    const loginCtrl=loginRequest=new AbortController();
    if(cloud&&!exists){
      $('pfBackupFile').closest('details').hidden=true;
      $('pfRepeat').parentElement.hidden=true;
      bind('pfRetry',lock);
      cloud.inspect(loginCtrl.signal).then(result=>{
        if(ticket!==session)return;
        remote=result;
        const found=!!remote.revision;
        $('pfRepeat').required=!found;$('pfRepeat').parentElement.hidden=found;
        $('pfBackupFile').closest('details').hidden=found;
        $('pfLoginTitle').textContent=found?'Открыть свой портфель':'Создать портфель';
        $('pfLoginText').textContent=found?'Найдена копия от '+new Date(remote.savedAt).toLocaleString('ru-RU')+'. Введите пароль портфеля с другого устройства.':'Задайте единый пароль портфеля для всех устройств. Уже есть портфель на GitHub Pages? Выберите «Восстановить из копии» и введите прежний пароль.';
        $('pfOpen').textContent=found?'Открыть портфель':'Создать портфель';
        $('pfPassword').autocomplete=found?'current-password':'new-password';$('pfOpen').disabled=false;
      }).catch(e=>{
        if(ticket!==session)return;
        $('pfLoginTitle').textContent='Не удалось проверить облако';
        $('pfLoginText').textContent=e.code==='AUTH'?e.message:'Проверьте интернет и повторите вход.';
        $('pfLoginRetry').hidden=false;
      });
    }
    $('pfBackupFile')?.addEventListener('change',e=>{$('pfOpen').textContent=e.target.files.length?'Восстановить':'Создать портфель';});
    bind('pfDemo',()=>{demo=true;open(example());});
    bind('pfLogin',async()=>{
      const ticket=session,pass=$('pfPassword').value,backup=$('pfBackupFile')?.files[0];
      if(cloud&&!exists&&!remote)throw new Error('Дождитесь проверки облака.');
      if(!exists&&!remote?.revision&&pass!==$('pfRepeat').value)throw new Error('Пароли не совпадают.');
      if(backup&&backup.size>8*1024*1024)throw new Error('Слишком большой файл.');
      $('pfOpen').disabled=$('pfDemo').disabled=true;
      try{
        const data=exists?await V.unlock(pass):cloud?
          await cloud.first(pass,backup?await backup.text():null,M.create(defaultPlan()),remote.owner,!!remote.revision,loginCtrl.signal):
          backup?await V.restore(pass,await backup.text(),M.validate):await V.create(pass,M.create(defaultPlan()));
        M.validate(data);if(session===ticket)open(data);
      }catch(err){
        if(session===ticket){V.lock();$('pfOpen').disabled=$('pfDemo').disabled=false;}
        throw err;
      }
    },'submit');
  }
  function planHTML(){
    return `<details id="pfSettings"><summary>Настроить пенсионный план</summary>
      <form id="pfPlanForm" autocomplete="off">
        <div class="pf-fields">
        ${field('pfStart','Первый взнос','date')}${field('pfEnd','Дата выхода на пенсию','date')}
        ${cashField('pfInitial','Капитал до первого месяца, ₽')}${cashField('pfMonthly','Взнос в месяц, ₽')}
        ${cashField('pfGoal','Доход в ценах первого месяца, ₽/мес.')}
        ${numberField('pfInflation','Прогноз инфляции, % в год',0)}
        ${numberField('pfAcc','Доходность при накоплении, % в год')}
        ${numberField('pfPension','Доходность на пенсии, % в год')}
        </div>
        <label class="toggle"><input id="pfIndexed" type="checkbox">Повышать взнос каждые 12 месяцев на накопленную инфляцию</label>
        <p class="hint">Доходность укажите после налогов и комиссий, до инфляции. В плане нет автоматических вычетов ИИС. Учитывайте их при фактическом зачислении. Доход на пенсии индексируется ежемесячно с сохранением покупательной способности капитала.</p>
        <div class="pf-actions"><button class="pf-main">Сохранить план</button><button type="button" id="pfPull">Взять параметры из «Инвестиции и пенсия»</button></div>
        <p class="hint" id="pfPullNote"></p>
      </form></details>`;
  }
  function connectHTML(){
    return `<details class="card" id="pfConnect" ${!state.iis.asOf&&!state.broker.asOf?'open':''}><summary>Подключить СберИнвестиции</summary>
      <label class="pf-select">Куда загрузить данные<select id="pfTarget">${options(accounts)}</select></label>
      <div class="pf-pair">
        <div><h3>История и пополнения</h3><p>В СберИнвестициях откройте «Профиль» → «Отчёты и выписки» → «Брокерские отчёты». Выберите период с начала плана и формат HTML. Загрузите по одному отчёту на каждый счёт.</p>
        <label>Отчёт Сбера в рублях<input type="file" id="pfReport" accept=".html,.htm"></label></div>
        <div><h3>Текущие позиции через QUIK</h3>
        <p>Войдите в QUIK Сбера на ПК. Сохраните <a href="quik/portfolio.lua" download="portfolio.lua">скрипт для QUIK</a> в личную папку, запустите в «Сервисы» → «Lua скрипты». Выберите созданный рядом portfolio-quik.json. <a href="https://github.com/kolobashek/iis-calculator/blob/main/quik/README.md" target="_blank" rel="noreferrer">Инструкция</a></p>
        <button id="pfLink" ${typeof window.showOpenFilePicker==='function'?'':'hidden'}>Подключить файл QUIK</button>
        <label>Разовая загрузка JSON<input id="pfFile" type="file" accept=".json"></label></div>
      </div>
      <p class="hint">Автообновление раз в 15 секунд доступно в Chrome и Edge на компьютере, пока портфель открыт. QUIK передаёт остатки и доступные сделки. Для пополнений нужен отчёт или ручной ввод. Исходные файлы на диске не зашифрованы, храните их в личной папке.</p>
      <div id="pfPreview" hidden></div>
    </details>`;
  }
  function manualHTML(){
    return `<details id="pfManual"><summary>Ввести или исправить остатки вручную</summary>
      <form id="pfPositionForm" autocomplete="off">
        <div class="pf-fields"><label>Счёт<select id="pfAccount">${options(accounts)}</select></label>
        ${field('pfDate','Дата остатков','date')}
        <label>Вид актива<select id="pfKind">${options({cash:names.cash,...names})}</select></label>
        <label id="pfSymbolBox">Тикер или ISIN<input id="pfSymbol" maxlength="32" autocomplete="off"></label>
        <label id="pfQtyBox">Количество, шт.<input id="pfQty" type="number" step="any" min="0.000001" max="1000000000"></label>
        ${cashField('pfPrice','Остаток ₽ или цена за 1 шт., ₽')}</div>
        <button>Записать остаток</button>
        <p class="hint">Вводите итоговое количество. Повторный ввод того же тикера заменяет позицию. Для облигаций указывайте рубли за штуку с НКД. Укажите остаток рублей отдельно, даже если он нулевой.</p>
      </form></details>`;
  }
  function syncHTML(){
    return `<section id="pfSync" class="card" aria-label="Облачная синхронизация">
      <div class="pf-line">
        <div><strong id="pfCloudLabel" role="status">Сверяю с облаком…</strong><small id="pfCloudTime"></small></div>
        <button id="pfSyncNow">Сверить сейчас</button>
      </div>
      <a id="pfSignIn" href="/signin-with-chatgpt?return_to=%2F" target="_top" hidden>Войти через ChatGPT</a>
      <div id="pfConflict" hidden>
        <p>Автоматическое обновление приостановлено. Скачайте обе копии перед выбором. При замене останется выбранная версия, без объединения изменений.</p>
        <div class="pf-actions"><button id="pfSaveLocal">Скачать с устройства</button><button id="pfSaveRemote">Скачать из облака</button></div>
        <label>Пароль облачной копии, если отличается<input type="password" id="pfOtherPassword" maxlength="256" autocomplete="off"></label>
        <div class="pf-actions"><button id="pfUseRemote">Открыть облачную версию</button><button id="pfUseLocal">Заменить облачную версию своей</button></div>
      </div>
      <details><summary>Как работает обмен</summary>
        <p>Войдите на другом устройстве с тем же аккаунтом ChatGPT и паролем портфеля. Синхронизация идёт после сохранения и каждые 30 секунд при открытом портфеле. Для получения новых сделок держите QUIK и вкладку портфеля на ПК открытыми и разблокированными.</p>
        <p>Котировки и ИПЦ обновляются на каждом устройстве. После отключения ПК в расчёт попадут только уже сохранённые позиции, сделки и остатки.</p>
        <a href="/signout-with-chatgpt?return_to=%2F" target="_top">Выйти из аккаунта на этом устройстве</a>
      </details>
    </section>`;
  }
  function startSync(){
    const ticket=session;
    sync=cloud.start({
      data:()=>state,busy:()=>busy||ticket!==session,
      status({message,state:mode,stamp}){
        if(session!==ticket)return;
        $('pfCloudLabel').textContent=message;
        $('pfCloudTime').textContent=stamp?'Облачная копия от '+stamp:'';
        $('pfSync').dataset.state=mode;
        $('pfConflict').hidden=mode!=='conflict';
        $('pfSyncNow').hidden=mode==='conflict';$('pfSignIn').hidden=mode!=='auth';
      },
      async install(action,force){
        if(busy||ticket!==session)throw new Error('Дождитесь сохранения.');
        busy=true;
        try{
          const next=await action();
          if(ticket!==session)throw new DOMException('','AbortError');
          const changedPlan=JSON.stringify(next.plan)!==JSON.stringify(state.plan);
          const changedWeights=JSON.stringify(next.weights)!==JSON.stringify(state.weights);
          const changedPositions=M.ids.some(id=>JSON.stringify(next[id].holdings)!==JSON.stringify(state[id].holdings));
          if(link&&(force||Object.entries(link.map).some(([id,code])=>next[id].quikId!==code||next[id].source!=='QUIK')))unlink();
          state=next;
          if(changedPlan||force){fillPlan(next.plan);$('pfPullNote').textContent='Параметры обновлены из облака.';}
          if(changedWeights||force)for(const k of Object.keys(names))$('pfW'+k).value=next.weights?.[k]??'';
          if(force||changedPositions)clearPreview();
          render();
          if(changedPositions||force)quotes();
          return next;
        }finally{if(ticket===session)busy=false;}
      }
    });
    bind('pfSyncNow',()=>sync.refresh());
    bind('pfSaveLocal',()=>$('pfBackup').click());
    bind('pfSaveRemote',()=>download(sync.copy(),'cloud'));
    bind('pfUseLocal',async()=>{
      if(confirm('Заменить зашифрованную копию в облаке текущими данными устройства?'))await sync.choose('here');
    });
    bind('pfUseRemote',async()=>{
      if(!confirm('Заменить данные этого браузера копией из облака?'))return;
      const password=$('pfOtherPassword').value;$('pfOtherPassword').value='';
      await sync.choose('there',password);
    });
  }
  function download(text,tag){
    if(!text)return;
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'application/json'}));
    a.download='portfolio-'+tag+'-'+today()+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
  }
  function open(data){
    loginRequest?.abort();loginRequest=null;
    session++;state=data;lastActive=Date.now();day=today();
    panel.innerHTML=`<div class="pf-title"><h1>Мой портфель</h1>
      <div class="pf-actions"><button id="pfBackup" ${demo?'hidden':''}>Скачать копию</button><button id="pfLock">${demo?'Закрыть пример':'Заблокировать'}</button></div></div>
      <div id="pfStatus" role="status" hidden></div>
      <p class="sub">${demo?'Пример на вымышленных суммах. Изменения не сохранятся.':(cloud?'':'Данные хранятся в этом браузере. ')+'Автоблокировка через 15 минут бездействия.'}</p>
      <div id="pfOverview" hidden></div>
      ${cloud&&!demo?syncHTML():''}
      <div id="pfFreshness"></div>
      <div id="pfLinkBox" class="pf-line" hidden><span id="pfLinkState"></span><button id="pfUnlink">Отключить QUIK</button></div>
      ${demo?'':connectHTML()}
      <div class="pf-board">
        <div class="pf-stack">
          <section class="card"><div class="pf-line"><h2>Состав портфеля</h2>
            <select class="pf-select" id="pfFilter" aria-label="Показать счёт">${options({all:'Все счета',...accounts})}</select></div>
            <div id="pfSummary"></div>
            <div class="pf-actions"><button id="pfRefresh">Обновить цены</button><button id="pfTransfer">В пенсионный расчёт</button></div>
            <p class="hint" id="pfQuoteState"></p>
            <p class="hint">Цены MOEX ISS с задержкой от 15 минут или за прошлые торги. Запрашиваются общие таблицы без данных счёта. Состав меняется только при импорте, подключении QUIK или ручной правке.</p>
            <div id="pfPositions"></div>${manualHTML()}
            <details><summary>История сделок</summary><div id="pfTrades"></div></details>
          </section>
          <section class="card"><h2>Пополнения и выводы</h2>
            <p>Запишите реальные переводы. Остатки берутся из состава портфеля отдельно. Перемещения между своими счетами исключите с обеих сторон.</p>
            <form autocomplete="off" id="pfFlowForm"><div class="pf-fields">
            <label>Счёт<select id="pfFlowAccount">${options(accounts)}</select></label>
            <label>Операция<select id="pfFlowKind"><option value="1">Пополнение</option><option value="-1">Вывод</option></select></label>
            ${field('pfFlowDate','Дата перевода','date')}${cashField('pfAmount','Сумма, ₽')}</div>
            <button>Добавить перевод</button></form>
            <div id="pfLedger"></div>
            <div class="pf-actions"><button id="pfVerify">Все переводы сверены по сегодня</button></div>
            <p class="hint" id="pfVerified"></p>
          </section>
        </div>
        <div class="pf-stack">
          <section class="card"><h2>План по обоим счетам</h2><p id="pfPlanLabel"></p>
            ${planHTML()}
            <div id="pfProgress"></div><div id="pfAdvice"></div>
            <details id="pfBalance"><summary>Как распределить следующий взнос</summary><p>Укажите собственные целевые доли. Сумма должна составлять 100%. Фонды учитываются целиком.</p>
              <form id="pfWeights" autocomplete="off"><div class="pf-fields">${Object.entries(names).map(([k,n])=>numberField('pfW'+k,n+', %',0,100)).join('')}</div>
              <button>Рассчитать и сохранить доли</button></form><p id="pfAllocation"></p></details>
          </section>
          <section class="card"><h2>Календарь взносов</h2><div id="pfCalendar"></div>
          <p class="hint">На месяц приходится один плановый взнос. Факт включает все переводы за календарный месяц за вычетом выводов. День взноса совпадает с первым или с последним днём короткого месяца.</p></section>
          <section class="card"><div class="pf-line"><h2>Инфляция в России</h2><button id="pfCpiReload">Обновить ИПЦ</button></div><div id="pfInflationInfo"></div>
          <details><summary>ИПЦ по месяцам</summary><div id="pfMonths"></div></details></section>
        </div>
      </div>`;
    bind('pfLock',lock);
    bind('pfBackup',()=>download(V.current(),'local'));
    bind('pfFilter',()=>{filter=$('pfFilter').value;render();},'change');
    bind('pfRefresh',()=>quotes());bind('pfCpiReload',async()=>{await CPI.refresh();render();});
    bind('pfTransfer',()=>{
      const v=M.valuation(state,filter,prices);
      if(!v.complete||v.total<0)return;
      const input=$('startCap'),value=formatMoneyInput(v.total);
      copied={old:copied&&input.value===copied.value?copied.old:input.value,value};
      input.value=value;input.dispatchEvent(new Event('input'));$('investmentTab').click();
    });
    panel.querySelectorAll('[data-money]').forEach(x=>x.oninput=()=>formatMoneyField(x));
    if(!demo)bindImports();
    setupForms();
    render();quotes();
    if(cloud&&!demo)startSync();
  }
  function fillPlan(p){
    for(const k of Object.keys(p)){
      const input=$('pf'+k[0].toUpperCase()+k.slice(1));
      if(k==='indexed')input.checked=p[k];
      else input.value=input.hasAttribute('data-money')?formatMoneyInput(p[k]):p[k];
    }
  }
  function setupForms(){
    fillPlan(state.plan);
    if(state.weights)for(const k of Object.keys(names))$('pfW'+k).value=state.weights[k];
    bind('pfPull',()=>{
      const precise=$('precise').checked,iis=$('accountType').value==='iis3',tax=$('incomeTaxes').checked;
      const start=precise?$('startDate').value:today();
      if(!M.validDate(start)||precise&&!M.validDate($('birthDate').value))throw new Error('Проверьте даты на первой вкладке.');
      const end=precise?M.shift($('birthDate').value,12*+$('ageRet').value):M.shift(start,12*(+$('ageRet').value-+$('ageNow').value));
      const net=(k,t,share=1)=>Number((100*netAnnualReturn(+$(k).value/100,{incomeTaxRate:tax?+$(t).value:0,taxableShare:share})).toFixed(4));
      fillPlan({start,end,initial:parseMoney($('startCap').value),monthly:parseMoney($('monthly').value),goal:parseMoney($('withdraw').value),
        acc:net('ret','incomeTaxAcc',iis?+$('dividendShare').value/100:1),pension:net('retP','incomeTaxPension'),
        inflation:+$('inflation').value,indexed:$('indexContributions').checked});
      $('pfPullNote').textContent='Проверьте даты и сохраните план. Использованы ставки после текущего налога и сумма из режима «Забираю N ₽/мес». Вычеты, работа на пенсии и отложенный налог при закрытии ИИС отдельно не моделируются.';
    });
    bind('pfPlanForm',async()=>{
      const plan={start:$('pfStart').value,end:$('pfEnd').value,monthly:parseMoney($('pfMonthly').value),
        initial:parseMoney($('pfInitial').value),goal:parseMoney($('pfGoal').value),acc:+$('pfAcc').value,
        inflation:+$('pfInflation').value,pension:+$('pfPension').value,indexed:$('pfIndexed').checked};
      if(await edit(d=>{if(plan.start!==d.plan.start)d.checked='';d.plan=plan;})){
        $('pfSettings').open=false;msg('План пересчитан.');
      }
    },'submit');
    bind('pfWeights',()=>edit(d=>{d.weights=Object.fromEntries(Object.keys(names).map(k=>[k,+$('pfW'+k).value]));M.validateWeights(d.weights);}), 'submit');
    for(const id of ['pfDate','pfFlowDate']){$(id).max=today();$(id).value=today();}
    function kindChanged(){
      const cash=$('pfKind').value==='cash';
      for(const id of ['pfSymbol','pfQty']){$(id+'Box').hidden=cash;$(id).required=!cash;$(id).disabled=cash;}
    }
    $('pfKind').onchange=kindChanged;kindChanged();
    bind('pfPositionForm',async()=>{
      const id=$('pfAccount').value,asOf=$('pfDate').value,price=parseMoney($('pfPrice').value);
      const symbol=$('pfSymbol').value.trim().toUpperCase(),type=$('pfKind').value,quantity=+$('pfQty').value;
      if(type!=='cash'&&(!/^[A-Z0-9._-]{1,32}$/.test(symbol)||!price))throw new Error('Укажите тикер латиницей и цену больше нуля.');
      if(link?.map[id])throw new Error('Перед ручной правкой отключите обновление QUIK.');
      if(await edit(d=>{
        const a=d[id];
        if(a.asOf>asOf)throw new Error('Выберите дату не раньше последних остатков.');
        a.holdings.forEach(h=>{h.asOf=h.asOf||a.asOf;h.source=h.source||a.source;});
        if(type==='cash'){a.cash=price;a.cashAsOf=asOf;}
        else{
          const index=a.holdings.findIndex(h=>h.symbol===symbol||h.isin===symbol);
          const old=a.holdings[index];
          a.holdings[index<0?a.holdings.length:index]={symbol,name:old?.name||symbol,isin:old?.isin||'',price,quantity,type,asOf,source:'Вручную'};
        }
          a.source='Вручную';a.asOf=asOf;a.updatedAt='';a.updatedAtUtc='';
      })){
        $('pfQty').value=$('pfPrice').value=$('pfSymbol').value='';filter='all';$('pfFilter').value=filter;render();quotes();
        msg('Остаток записан.');
      }
    },'submit');
    bind('pfPositions',async e=>{
      const b=e.target.closest('button[data-remove]');if(!b)return;
      if(link?.map[b.dataset.id])throw new Error('Сначала отключите обновление QUIK.');
      if(confirm(cloud&&!demo?'Удалить позицию на всех синхронизированных устройствах?':'Удалить позицию из локального портфеля?'))await edit(d=>d[b.dataset.id].holdings.splice(+b.dataset.remove,1));
    });
    bind('pfFlowForm',async()=>{
      const id=$('pfFlowAccount').value,amount=parseMoney($('pfAmount').value)*+$('pfFlowKind').value,date=$('pfFlowDate').value;
      if(!amount||amount>1e12||amount< -1e12)throw new Error('Введите ненулевую сумму до 1 трлн ₽.');
      if(state[id].flows.some(f=>f.amount===amount&&f.date===date)&&!confirm('Такой перевод уже есть. Добавить ещё один?'))return;
      if(await edit(d=>{d[id].flows.push({date,amount,source:'Вручную'});d.checked='';}))$('pfAmount').value='';
    },'submit');
    bind('pfLedger',async e=>{
      const b=e.target.closest('button[data-flow]');if(!b)return;
      const id=b.dataset.id,i=+b.dataset.flow;
      await edit(d=>{
        const f=d[id].flows[i];
        if(f.source==='Сбер')f.excluded=!f.excluded;
        else d[id].flows.splice(i,1);
        d.checked='';
      });
    });
    bind('pfVerify',()=>edit(d=>{d.checked=d.checked===today()?'':today();}));
  }
  const timeLabel=t=>t?esc(date(t)+(t.length>10?' '+t.slice(11,19):'')):'—';
  function preview(){
    const {list,id,kind,selected,handle}=pending,s=list[selected];
    const other=M.ids.find(k=>k!==id),second=list.length===2?list[1-selected]:null;
    const canReplace=M.validDate(s.asOf)&&s.asOf>=state[id].asOf&&(s.holdings.length||s.cash!==null);
    const safeDefault=canReplace&&!s.partial&&(s.holdings.length||!state[id].holdings.length);
    const stale=s.updatedAt&&Math.abs(Date.now()-Date.parse(s.updatedAt))>90000;
    $('pfPreview').hidden=false;
    $('pfPreview').innerHTML=`<h3>Проверьте данные для счёта «${accounts[id]}»</h3>
      ${list.length>1?`<label class="pf-select">Счёт в терминале<select id="pfChoice">${list.map((x,i)=>`<option value="${i}" ${selected===i?'selected':''}>${esc(x.accountHint)} · ${x.holdings.length} поз.</option>`).join('')}</select></label>`:esc(s.accountHint||'Договор не распознан, сверьте счёт вручную.')}
      <p>${s.from?date(s.from)+' – ':''}${date(s.asOf)} · ${s.holdings.length} поз. · Рубли ${money(s.cash)} · Сделок ${s.trades.length} · Переводов ${s.flows.length}</p>
      <p>${s.holdings.slice(0,8).map(h=>esc(h.symbol)+' × '+h.quantity).join(' · ')}</p>
      ${s.updatedAt?`<p class="${stale?'pf-warning':''}">Запись файла ${timeLabel(s.updatedAt)}${stale?' · Проверьте подключение терминала, файл не обновлялся более 90 секунд.':''}</p>`:''}
      ${kind==='sber'&&!s.hasFlows?'<p class="pf-warning">Нет таблицы движения рублей. Сверьте переводы вручную.</p>':''}
      ${s.warnings.map(x=>'<p class="hint">'+esc(x)+'</p>').join('')}
      ${second?`<label class="toggle"><input type="checkbox" id="pfBoth">Также загрузить ${esc(second.accountHint)} на счёт «${accounts[other]}»</label>
      <p class="hint">Рубли ${money(second.cash)} · ${second.holdings.length} поз. · ${second.holdings.slice(0,8).map(h=>esc(h.symbol)+' × '+h.quantity).join(' · ')}</p>
      ${second.warnings.map(x=>'<p class="hint">'+esc(x)+'</p>').join('')}`:''}
      <label class="toggle"><input type="checkbox" id="pfReplace" ${!canReplace?'disabled':safeDefault?'checked':''}>Заменить позиции и остаток рублей на выбранном счёте${handle?' и включить автообновление':''}</label>
      <p class="hint">Без замены добавится только история. Старый снимок не заменит более новый. Повторные сделки и совпадающие переводы объединяются.</p>
      <div class="pf-actions"><button class="pf-main" id="pfApply">Применить к счёту «${accounts[id]}»</button><button id="pfCancel">Отмена</button></div>`;
    if($('pfChoice'))bind('pfChoice',()=>{pending.selected=+$('pfChoice').value;preview();},'change');
    bind('pfCancel',clearPreview);
    bind('pfApply',async()=>{
      const positions=$('pfReplace').checked,both=$('pfBoth')?.checked;
      if(positions&&both&&!second.holdings.length&&state[other].holdings.length&&!confirm('Заменить текущие позиции второго счёта пустым списком?'))return;
      if(await edit(d=>{
        M.ingest(d,id,kind,s,positions);
        if(both)M.ingest(d,other,kind,second,positions);
      })){
        if(positions&&(link?.map[id]||both||handle))unlink();
        if(handle&&positions){
          link={map:{[id]:s.accountId},handle,updatedAt:s.updatedAt};
          if(both)link.map[other]=second.accountId;
          $('pfLinkBox').hidden=false;linkStatus();
        }
        clearPreview();filter='all';$('pfFilter').value=filter;render();quotes();
        msg((positions?'Остатки и история обновлены. ':'Обновлена только история. ')+'Сверьте суммы переводов и дату позиций.');
      }
    });
  }
  function clearPreview(){
    pending=null;$('pfPreview').hidden=true;$('pfPreview').replaceChildren();$('pfFile').value=$('pfReport').value='';
  }
  async function loadFile(kind,file,handle){
    if(!file)return;
    const ticket=session,id=$('pfTarget').value;
    clearPreview();
    if(file.size>20*1024*1024)throw new Error('Файл больше 20 МБ. Выберите более короткий период.');
    const list=kind==='quik'?M.quik(await file.text()):[SberReport.parse(await file.arrayBuffer())];
    if(ticket!==session||id!==$('pfTarget').value)return;
    pending={list,id,handle,kind,selected:Math.max(0,list.findIndex(a=>a.accountId===state[id][kind+'Id']))};preview();
  }
  function unlink(){link=null;$('pfLinkBox').hidden=true;$('pfLinkState').textContent='';}
  function bindImports(){
    bind('pfTarget',clearPreview,'change');
    bind('pfReport',e=>loadFile('sber',e.target.files[0]),'change');
    bind('pfFile',e=>loadFile('quik',e.target.files[0]),'change');
    bind('pfUnlink',unlink);
    bind('pfLink',async()=>{
      const ticket=session;
      const [handle]=await window.showOpenFilePicker({multiple:false,types:[{description:'Файл QUIK',accept:{'application/json':['.json']}}]});
      const file=await handle.getFile();if(ticket===session)await loadFile('quik',file,handle);
    });
  }
  function linkStatus(problem){
    const stale=Math.abs(Date.now()-Date.parse(link.updatedAt))>90000;
    $('pfLinkState').textContent='QUIK · '+Object.keys(link.map).map(id=>accounts[id]).join(' и ')+' · запись '+date(link.updatedAt)+' '+link.updatedAt.slice(11)+
      (problem?' · '+problem:stale?' · Файл устарел, проверьте терминал.':' · Проверка каждые 15 с');
    $('pfLinkState').classList.toggle('pf-warning',!!problem||stale);
  }
  async function poll(){
    if(!link||link.polling||busy||sync?.blocked||panel.hidden||document.hidden)return;
    const ref=link;ref.polling=true;
    try{
      const file=await ref.handle.getFile();
      if(file.size>20*1024*1024)throw new Error();
      const snapshots=M.quik(await file.text());
      if(ref!==link)return;
      const batch=Object.entries(ref.map).map(([id,code])=>[id,snapshots.find(s=>s.accountId===code)]);
      const {updatedAt}=snapshots[0];
      if(updatedAt<ref.updatedAt||batch.some(([id,s])=>!s||s.asOf<state[id].asOf))throw new Error();
      if(updatedAt===ref.updatedAt)return linkStatus();
      if(batch.some(([id,s])=>!s.holdings.length&&state[id].holdings.length))return linkStatus('Пустой состав. Проверьте его и подключите файл заново.');
      // Avoid uploading a fresh ciphertext for every heartbeat from the file.
      const duplicate=batch.every(([id,s])=>{
        const a=state[id];
        return a.source==='QUIK'&&a.asOf===s.asOf&&a.cash===s.cash&&
          JSON.stringify(a.holdings)===JSON.stringify(s.holdings)&&JSON.stringify(a.warnings)===JSON.stringify(s.warnings)&&
          s.trades.every(t=>a.trades.some(old=>old.id===t.id&&old.date===t.date))&&
          Date.parse(updatedAt)-Date.parse(a.updatedAt)<300000;
      });
      if(duplicate){ref.updatedAt=updatedAt;return linkStatus();}
      if(await edit(d=>{for(const [id,s] of batch)M.ingest(d,id,'quik',s,true);})&&ref===link){ref.updatedAt=updatedAt;linkStatus();}
    }catch{if(ref===link)linkStatus('Не удалось обновить счёт. Проверьте файл и подключение.');}
    finally{ref.polling=false;}
  }
  async function quotes(){
    quoteRequest?.abort();
    quoteLoading=false;
    const rows=M.valuation(state).rows;
    const label=$('pfQuoteState');
    if(!rows.length||demo){label.textContent=demo?'В примере используются условные цены.':'';$('pfRefresh').disabled=true;renderFreshness();return;}
    const req=quoteRequest=new AbortController();
    label.textContent='Загружаю цены Мосбиржи…';lastRefresh=Date.now();quoteLoading=true;renderFreshness();
    try{
      const result=await PortfolioQuotes.refresh(rows,{signal:req.signal});
      if(req.signal.aborted)return;
      result.forEach((q,i)=>{if(q)prices.set(M.priceKey(rows[i]),q);});
      const count=result.filter(Boolean).length;
      if(count)quoteSuccess=Date.now();
      label.textContent='Найдено цен '+count+' из '+rows.length+' · '+new Date().toLocaleTimeString('ru-RU')+'. Отсутствующие или более старые цены не заменяют имеющиеся.';
      render();
    }catch{if(!req.signal.aborted)label.textContent='Биржа недоступна, оставлены последние цены.';}
    finally{if(!req.signal.aborted){quoteLoading=false;renderFreshness();}}
  }
  function renderFreshness(){
    if(!state)return;
    const expanded=$('pfFreshness').querySelector('details')?.open;
    PortfolioFreshness.render($('pfFreshness'),{data:state,filter,valuation:M.valuation(state,filter,prices),checkedAt:quoteSuccess,loading:quoteLoading,demo,now:Date.now()});
    const detail=$('pfFreshness').querySelector('details');
    if(expanded&&detail)detail.open=true;
  }
  function renderHoldings(){
    const v=M.valuation(state,filter,prices),ids=M.ids.filter(id=>filter==='all'||filter===id);
    const distribution=Object.entries(v.sums).filter(([,n])=>n!==0);
    const weights=v.total>0&&distribution.every(([,n])=>n>=0)&&v.complete;
    $('pfTransfer').disabled=!v.complete||v.total<0;
    $('pfRefresh').disabled=demo||!M.valuation(state).rows.length;
    $('pfSummary').innerHTML=`<div class="pf-total">${v.active?money(v.total):'—'}</div>
      ${!v.active?'<p>Загрузите отчёт или добавьте позиции вручную.</p>':!v.complete?'<p class="pf-warning">Оценка неполная. Укажите недостающие цены и остатки рублей.</p>':''}
      ${weights?`<div class="pf-bar" aria-hidden="true">${distribution.map(([k,n])=>`<i class="pf-${k}" style="width:${100*n/v.total}%"></i>`).join('')}</div>`:''}
      ${distribution.map(([k,n])=>`<div class="pf-share"><span><i class="swatch pf-${k}"></i>${names[k]}</span><b>${money(n)}</b>${weights?'<span>'+percent(100*n/v.total)+'</span>':''}</div>`).join('')}
      ${ids.map(id=>{
        const a=state[id];
        return a.asOf?`<p class="hint">${accounts[id]} · ${esc(a.source)} · остатки на ${date(a.asOf)} · рубли ${money(a.cash)}<br>${a.warnings.map(esc).join(' ')}</p>`:'';
      }).join('')}`;
    $('pfPositions').innerHTML=table(['Позиция','Шт.','Цена, ₽','Стоимость','Доля',''],
      v.rows.map(h=>`<tr><td><strong>${esc(h.symbol)}</strong><small>${esc(h.name)} · ${accounts[h.id]}</small></td>
        <td>${h.quantity}</td><td>${h.price===null?'—':h.price.toLocaleString('ru-RU',{maximumFractionDigits:5})}<small>${esc(h.source)} · ${timeLabel(h.date)}</small></td>
        <td>${money(h.value)}</td><td>${weights?percent(h.value/v.total*100):'—'}</td>
        <td><button data-id="${h.id}" data-remove="${h.index}" aria-label="Удалить ${esc(h.symbol)}">×</button></td></tr>`),'Нет позиций в ценных бумагах.');
    const trades=ids.flatMap(id=>state[id].trades.map(t=>({...t,id}))).sort((a,b)=>b.date.localeCompare(a.date));
    $('pfTrades').innerHTML=table(['Дата','Сделка','Бумага','Шт.','Сумма','Комиссия'],
      trades.map(t=>`<tr><td>${date(t.date)}<small>${accounts[t.id]}</small></td><td>${t.side==='buy'?'Покупка':'Продажа'}</td><td>${esc(t.symbol)}</td><td>${t.quantity}</td><td>${money(t.amount)}</td><td>${money(t.fee)}</td></tr>`),'В загруженных данных нет сделок.');
  }
  function renderPlan(){
    const p=state.plan,v=M.valuation(state,'all',prices),todayISO=today();
    const r=M.calculate(state,todayISO,v.complete?v.total:null),finished=todayISO>=p.end;
    const flows=M.ids.flatMap(id=>state[id].flows.map((f,i)=>({...f,id,i}))).sort((a,b)=>b.date.localeCompare(a.date));
    $('pfLedger').innerHTML=table(['Дата','Счёт','Перевод',''],flows.map(f=>`<tr><td>${date(f.date)}<small>${esc(f.source)}</small></td><td>${accounts[f.id]}</td><td>${money(f.amount)}${f.excluded?'<small>Исключён</small>':''}</td>
      <td><button data-id="${f.id}" data-flow="${f.i}">${f.source==='Сбер'?f.excluded?'Учитывать':'Исключить':'Удалить'}</button></td></tr>`),
      'Здесь появятся переводы по обоим счетам.');
    $('pfVerify').textContent=state.checked===todayISO?'Снять подтверждение':'Все переводы сверены по сегодня';
    $('pfVerified').textContent=state.checked?'История проверена по '+date(state.checked):'Сверьте оба счёта с начала плана. Отсутствие записи ещё не означает пропуск.';
    $('pfPlanLabel').textContent=date(p.start)+' – '+date(p.end)+' · '+money(p.monthly)+' в месяц'+(p.indexed?' с индексацией':' без индексации')+'. Цель — '+money(p.goal)+' в месяц в ценах '+monthLabel(p.start)+'.';
    const current=r.schedule.find(x=>x.due.slice(0,7)===todayISO.slice(0,7));
    const next=current?.due===todayISO&&current.remaining>0?current:r.next;
    const pendingCheck=!r.reviewed&&!!r.overdue;
    const diff=v.total-r.planValue;
    const overview=$('pfOverview');
    overview.hidden=!v.active;
    overview.innerHTML=`<div><span>${v.complete?'Всего на счетах':'Частичная оценка'}</span><strong>${money(v.total)}</strong></div>
      <div><span>${next?'Взнос к '+date(next.due):'По графику'}</span><b>${next?money(next.remaining):'Нет платежей'}</b></div>`;
    const bar=Math.min(100,Math.max(0,100*r.paid/(r.planned||1)));
    $('pfProgress').innerHTML=`<div class="pf-line"><h3>Взносы к ${date(todayISO)}</h3><span>${money(r.paid)} из ${money(r.planned)}</span></div>
      ${r.planned?`<div class="pf-bar"><i class="pf-stock" style="width:${bar}%"></i></div>`:''}
      <div class="pf-metrics">
      ${metric(pendingCheck?'Разница до сверки':r.gap>0?'Не хватает по графику':r.gap<0?'Сверх графика':'Взносы по графику',pendingCheck?'Сверить':money(Math.abs(r.gap)),pendingCheck?'Подтвердите историю переводов':r.gap>0?'По наступившим датам':'С учётом выводов',pendingCheck||r.gap>0?'pf-warning':'ok')}
      ${metric('Ближайший взнос',next?money(next.remaining):'—',next?date(next.due):'Нет предстоящих платежей')}
      ${metric('Плановый капитал',money(r.planValue),'При ставке '+percent(p.acc)+' годовых')}
      ${metric('Отклонение капитала',!v.complete?'—':(diff>0?'+':'')+money(diff),'По загруженным остаткам',v.complete?(diff>=0?'ok':'pf-warning'):'')}
      </div>`;
    let advice='';
    if(pendingCheck){
      advice+='Для точного сравнения добавьте недостающие переводы и подтвердите историю по обоим счетам. ';
    }else if(r.gap>.005){
      const extra=Math.ceil(100*r.gap/(r.count||1))/100;
      advice+='Чтобы вернуться к графику, внесите '+money(r.gap)+' сейчас'+(r.count>1?' или добавляйте по '+money(extra)+' к следующим '+r.count+' взносам':'')+'. ';
    }else if(r.overdue)advice+='По сумме взносов отставания нет. ';
    if(next&&next.due!==todayISO)advice+='Ближайший остаток по графику — '+money(next.remaining)+' к '+date(next.due)+'.';
    if(next?.due===todayISO)advice+='Сегодня день взноса. Его остаток уже включён в разницу по графику.';
    const under=v.complete&&r.target!==null&&r.projected<r.target;
    let goalAdvice;
    if(r.target===null)goalAdvice='При доходности на пенсии не выше инфляции положительная бессрочная выплата снижает покупательную способность капитала. Измените условия цели или проверьте вариант с расходованием капитала на первой вкладке.';
    else if(!v.complete)goalAdvice='Загрузите остатки, цены и рубли по всем своим счетам для расчёта корректировки.';
    else if(!under)goalAdvice='При этих ставках и взносах цель покрыта. Перепроверьте результат при более низкой доходности и более высокой инфляции.';
    else if(r.next)goalAdvice='Для цели увеличьте взнос на '+date(r.next.due)+' до '+money(Math.ceil(r.next.remaining+r.needed))+' (добавить '+money(Math.ceil(r.needed))+'). Сохраняйте прибавку '+(p.indexed?'с той же ежегодной индексацией':'каждый месяц')+' или внесите разово '+money(Math.ceil(r.lump))+' сейчас и вернитесь к обычным взносам. Если сумма велика, сравните более позднюю дату и меньший доход.';
    else goalAdvice='Плановых платежей впереди нет. Для покрытия цели сейчас не хватает '+money(Math.ceil(r.lump))+'. Проверьте другой срок или размер выплаты.';
    const dated=M.ids.some(id=>state[id].asOf&&state[id].asOf<todayISO);
    $('pfAdvice').innerHTML=`<h3>Как вернуться к графику</h3>
      <div class="chart-projection">${advice||'Запланированных переводов пока нет.'}</div>
      <h3>Хватит ли денег на пенсию</h3>
      <div class="pf-metrics">
      ${metric('Капитал для цели',r.target===null?'Недостижимо':fmt(r.target),'В рублях на дату цели')}
      ${metric('По текущему плану',r.projected===null?'—':fmt(r.projected),'Остатки и будущие взносы')}
      ${metric('Доход в месяц',r.income===null?'—':fmt(r.income),'В ценах '+monthLabel(p.start),under?'pf-warning':'ok')}
      ${metric('Капитал сейчас',v.complete?money(v.total/r.priceNow):'—','В ценах '+monthLabel(p.start))}
      </div>
      ${dated||pendingCheck?'<p class="pf-warning">Предварительный расчёт. '+(dated?'Обновите даты остатков. ':'')+(pendingCheck?'Сверьте переводы.':'')+'</p>':''}
      <div class="chart-projection">${goalAdvice}</div>
      <p class="hint">${finished?'Срок цели наступил. Пересмотрите даты. ':''}Расчёт цели от текущего портфеля уже учитывает отставание. Коррекции не складываются. Используются только добавленные счета. Ставки постоянны, доход не гарантирован. Проверьте состав и цены перед принятием решений.</p>`;
    const rows=r.schedule.filter(x=>x.due.slice(0,7)<=todayISO.slice(0,7)||x===r.next).reverse();
    $('pfCalendar').innerHTML=table(['Срок','План','Факт и даты','Отклонение'],rows.map(x=>`<tr>
      <td>${date(x.due)}<small class="${x.late||x.remaining&&x.due<=todayISO?'pf-warning':''}">${x.state}${x.late&&x.state!=='С опозданием'?' · позже срока':''}</small></td>
      <td>${money(x.amount)}</td><td>${x.flows.length?money(x.paid):'—'}${x.flows.map(f=>`<small>${date(f.date)} · ${accounts[f.id]} · ${money(f.amount)}</small>`).join('')}</td>
      <td>${x.due>todayISO||x.state==='Нет данных'?'—':money(x.paid-x.amount)}</td></tr>`),'Выберите период накопления.');
    $('pfAllocation').textContent=state.weights?
      M.rebalance(v,state.weights,next?.remaining||0).map(([k,x])=>names[k]+' — '+money(x)).join(' · ')||'Для распределения нужны полная оценка без отрицательных остатков и будущий взнос.':
      'Расчёт распределит ближайший взнос пропорционально недостающим суммам без продажи активов и учёта лотов.';
    renderCPI();
  }
  function renderCPI(){
    const p=state.plan;
    const keys=Object.keys(CPI.months).reverse(),last=CPI.latest;
    const yoy=keys.length>=12?percent((CPI.factor(keys[11]+'-01',12,0)-1)*100):'—';
    const current=today().slice(0,7),missing=[];
    for(let i=0;i<Math.max(1,last?M.month(current)-M.month(last):12);i++)missing.push(M.shift(current+'-01',-i).slice(0,7));
    const message={loading:'Проверяем обновления…',cached:'Сеть недоступна, использована локальная копия.',offline:'ИПЦ недоступен. Все месяцы рассчитаны по сценарию.',online:'Загружена последняя доступная таблица.'};
    $('pfInflationInfo').innerHTML=`<div class="pf-metrics">${metric('К предыдущему месяцу',last?percent(100*(CPI.months[last]-1)):'—',last?monthLabel(last):'Нет данных')+metric('За 12 месяцев',yoy,'По последнему ИПЦ')}</div>
      <p>${message[CPI.status]} ${last?'Факт с '+monthLabel(keys.at(-1))+' по '+monthLabel(last)+'. ':''}Для остальных месяцев, включая ${monthLabel(current)}, используется сценарий ${percent(p.inflation)} в год.</p>
      <p class="hint">ИПЦ по всей России. Каждый прошедший месяц берётся целиком со своего первого числа. Текущий месяц ещё не завершён. <a href="${esc(CPI.source)}" target="_blank" rel="noreferrer">Таблица Росстата</a></p>`;
    $('pfMonths').innerHTML=table(['Месяц','Изменение за месяц','Основа'],[...missing,...keys].map(k=>`<tr><td>${monthLabel(k)}</td><td>${percent(100*((CPI.months[k]||Math.pow(1+p.inflation/100,1/12))-1))}</td><td>${CPI.months[k]?'Росстат':'Оценка'}</td></tr>`),'');
  }
  function render(){
    if(!state)return;
    renderHoldings();renderPlan();renderFreshness();
  }
  ['pointerdown','keydown','input','wheel','pointermove'].forEach(event=>document.addEventListener(event,()=>{if(!panel.hidden)lastActive=Date.now();},{passive:true}));
  function tick(){
    if(!state)return;
    if(Date.now()-lastActive>=900000)return lock();
    if(panel.hidden||document.hidden)return;
    if(day!==today()){
      day=today();
      for(const id of ['pfDate','pfFlowDate'])$(id).max=day;
      render();CPI.refresh();
    }
    if(!demo&&Date.now()-lastRefresh>900000)quotes();
    else renderFreshness();
    poll();
  }
  setInterval(tick,15000);
  document.addEventListener('visibilitychange',tick);
  window.addEventListener('calculator-tab',tick);
  window.addEventListener('cpi-ready',render);
  window.addEventListener('pagehide',lock);
  lock();
})();
