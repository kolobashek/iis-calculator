// Run: NODE_PATH=<directory containing playwright> node tests/portfolio-batch.cjs
// --fixtures-only validates the invented reports without starting a browser.
// Every contract, security and amount below is fictional. No live market/network data.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { parse } = require('../portfolio-sber.js');

const root = path.resolve(__dirname, '..');
const password = 'Учебный пакет 2026!';
const fixedNow = '2026-03-20T12:00:00.000Z';
const row = (values, header = false) => '<tr>' + values.map(value =>
  '<' + (header ? 'th' : 'td') + '>' + value + '</' + (header ? 'th' : 'td') + '>'
).join('') + '</tr>';
const table = (title, headers, rows) => '<p>' + title + '</p><table>' +
  row(headers, true) + rows.map(values => row(values)).join('') + '</table>';
const localDate = date => date.split('-').reverse().join('.');
const decimal = value => String(value).replace('.', ',');

const alpha = {
  contract: 'DEMO-A001', symbol: 'BATCHA', isin: 'RU000BATCH001', name: 'Учебная акция Альфа',
  asOf: '2026-02-28', quantity: 12, price: 110, cash: 2479.33,
  // Two equal same-day payments are two real transfers, not duplicate rows.
  flows: [['2026-01-10', 1000], ['2026-01-10', 1000], ['2026-02-15', 1800]],
  trades: [['2026-01-15', 'Покупка', 12, 110, 1320, .66, .01, 'DEMO-TRADE-A1']]
};
const beta = {
  contract: 'DEMO-B002', symbol: 'BATCHB', isin: 'RU000BATCH002', name: 'Учебная акция Бета',
  asOf: '2026-02-28', quantity: 20, price: 25, cash: 599.93,
  flows: [['2026-01-20', 500], ['2026-02-15', 700], ['2026-02-20', -100]],
  trades: [
    ['2026-01-21', 'Покупка', 22, 25, 550, .04, .01, 'DEMO-TRADE-B1'],
    ['2026-02-20', 'Продажа', 2, 25, 50, .01, .01, 'DEMO-TRADE-B2']
  ]
};
const alphaUpdated = {
  ...alpha, asOf: '2026-03-20', quantity: 17, price: 120, cash: 2879.03,
  flows: [...alpha.flows, ['2026-03-15', 1000]],
  trades: [...alpha.trades, ['2026-03-16', 'Покупка', 5, 120, 600, .29, .01, 'DEMO-TRADE-A2']]
};

function makeReport(spec) {
  const movementRows = spec.flows.map(([date, amount]) => [
    localDate(date), amount > 0 ? 'Пополнение брокерского счёта' : 'Вывод денежных средств',
    'RUB', amount > 0 ? decimal(amount) : '', amount < 0 ? decimal(-amount) : ''
  ]);
  // Trade settlement and broker fees must not become external contributions.
  for (const [date, side, , , amount, brokerFee, exchangeFee] of spec.trades) {
    movementRows.push([localDate(date), side + ' ценных бумаг', 'RUB',
      side === 'Продажа' ? decimal(amount) : '', side === 'Покупка' ? decimal(amount) : '']);
    movementRows.push([localDate(date), 'Комиссия за сделку', 'RUB', '', decimal(brokerFee + exchangeFee)]);
  }
  const html = '<!doctype html><meta charset="utf-8">' +
    '<h3>Отчет брокера за период с 01.01.2026 по ' + localDate(spec.asOf) + '</h3>' +
    '<p>Договор ' + spec.contract + ' от 01.01.2020</p>' +
    '<script>window.batchReportExecuted=true</script>' +
    '<img src="https://report-content.invalid/pixel" onerror="window.batchReportExecuted=true">' +
    table('Портфель Ценных Бумаг',
      ['Наименование', 'ISIN ценной бумаги', 'Валюта рыночной цены', 'Количество, шт', 'Номинал', 'Рыночная цена', 'Рыночная стоимость, без НКД', 'НКД',
        'Количество, шт', 'Номинал', 'Рыночная цена', 'Рыночная стоимость, без НКД', 'НКД'],
      [[spec.name, spec.isin, 'RUB', 0, 1, 0, 0, 0, spec.quantity, 1, spec.price, spec.quantity * spec.price, 0]]) +
    table('Сводная информация по движению денежных средств за период',
      ['Описание', 'Сумма', 'Валюта'], [['Исходящий остаток', decimal(spec.cash), 'RUB']]) +
    table('Движение денежных средств за период',
      ['Дата', 'Описание операции', 'Валюта', 'Сумма зачисления', 'Сумма списания'], movementRows) +
    table('Сделки купли/продажи ценных бумаг',
      ['Дата заключения', 'Наименование ЦБ', 'Код ЦБ', 'Валюта', 'Вид', 'Количество, шт.', 'Цена', 'Сумма', 'Комиссия Брокера', 'Комиссия Биржи', 'Номер сделки'],
      spec.trades.map(([date, side, quantity, price, amount, fee, exchange, id]) =>
        [localDate(date), spec.name, spec.isin, 'RUB', side, quantity, price, amount, decimal(fee), decimal(exchange), id])) +
    table('Справочник ценных бумаг', ['Код', 'ISIN', 'Тикер', 'Наименование', 'Категория'],
      [[spec.isin, spec.isin, spec.symbol, spec.name, 'Акции']]);
  return Buffer.from(html);
}
const file = (name, spec) => ({ name, mimeType: 'text/html', buffer: makeReport(spec) });
const files = {
  a: file('sber-demo-a.html', alpha),
  b: file('sber-demo-b.html', beta),
  updated: file('sber-demo-a-march.html', alphaUpdated)
};

function validateFixtures() {
  for (const [name, spec] of [['a', alpha], ['b', beta], ['updated', alphaUpdated]]) {
    const parsed = parse(files[name].buffer);
    assert.equal(parsed.accountId, spec.contract);
    assert.equal(parsed.asOf, spec.asOf);
    assert.equal(parsed.partial, false);
    assert.equal(parsed.hasFlows, true);
    assert.equal(parsed.cash, spec.cash);
    assert.equal(parsed.holdings.length, 1);
    assert.equal(parsed.holdings[0].symbol, spec.symbol);
    assert.equal(parsed.holdings[0].quantity, spec.quantity);
    assert.equal(parsed.holdings[0].price, spec.price);
    assert.deepEqual(parsed.flows.map(({ date, amount }) => [date, amount]), spec.flows);
    assert.equal(parsed.trades.length, spec.trades.length);
    assert.deepEqual(parsed.trades.map(trade => trade.id), spec.trades.map(trade => trade[7]));
    assert.equal(parsed.warnings.length, 0);
  }
}

const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml'
};
const server = http.createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    const filename = path.resolve(root, '.' + pathname);
    const extension = path.extname(filename);
    if (req.method !== 'GET' || !filename.startsWith(root + path.sep) || !mime[extension]) throw new Error();
    const data = await fs.readFile(filename);
    res.writeHead(200, { 'Content-Type': mime[extension], 'Cache-Control': 'no-store' }).end(data);
  } catch { res.writeHead(404).end(); }
});

const compact = text => String(text).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const moneyValue = text => Number(String(text).replace(/[\s\u00a0\u202f₽]/g, '').replace(',', '.'));
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < .005, `${actual} != ${expected}`);

async function run() {
  validateFixtures();
  if (process.argv.includes('--fixtures-only')) {
    console.log('Batch fixtures passed: fictional contracts, positions, 6 transfers, 3 trades, incremental update.');
    return;
  }
  const { chromium } = require('playwright');
  let browser;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    assert.equal((await fetch(origin + '/index.html')).status, 200, 'Local preview must be ready');
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const context = await browser.newContext({ locale: 'ru-RU', timezoneId: 'Asia/Krasnoyarsk', viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [], external = [];
    page.on('pageerror', error => errors.push(error.message));
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      external.push(url.href);
      return route.abort();
    });
    // Keep contribution/calendar assertions stable across dates and reloads.
    // Timers and Web Crypto remain real; only the current wall-clock time is fixed.
    await context.addInitScript(stamp => {
      const NativeDate = Date, now = NativeDate.parse(stamp);
      globalThis.Date = class extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
      };
    }, fixedNow);

    const text = async selector => compact(await page.locator(selector).textContent());
    const count = selector => page.locator(selector + ' tbody tr').count();
    const total = async () => moneyValue(await page.locator('#pfSummary .pf-total').textContent());
    async function readState() {
      return page.evaluate(() => {
        const clean = text => String(text).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
        const rows = id => Array.from(document.querySelectorAll('#' + id + ' tbody tr'), tr =>
          Array.from(tr.cells, cell => clean(cell.textContent)));
        return {
          summary: clean(document.getElementById('pfSummary').textContent),
          overview: clean(document.getElementById('pfOverview').textContent),
          plan: clean(document.getElementById('pfPlanLabel').textContent),
          progress: clean(document.getElementById('pfProgress').textContent),
          positions: rows('pfPositions'), ledger: rows('pfLedger'), trades: rows('pfTrades')
        };
      });
    }
    async function preview(batch, sequential = false) {
      await page.locator('#pfConnect').evaluate(details => { details.open = true; });
      assert.equal(await page.locator('#pfReport').evaluate(input => input.multiple), true,
        'The new batch UI must expose a multiple-file #pfReport');
      const before = await readState();
      if (sequential) {
        for (const [i, file] of batch.entries()) {
          await page.setInputFiles('#pfReport', file);
          await page.locator('#pfImportRows article').nth(i).waitFor();
        }
      } else await page.setInputFiles('#pfReport', batch);
      await page.locator('#pfPreview').waitFor({ state: 'visible' });
      await page.locator('#pfImportRows').waitFor({ state: 'visible' });
      await page.locator('#pfApply').waitFor({ state: 'visible' });
      const listed = await text('#pfImportRows');
      for (const selected of batch) assert.ok(listed.includes(selected.name), `Preview is missing ${selected.name}`);
      for (const hint of ['A001', 'B002']) assert.ok(listed.includes(hint), `Preview is missing contract hint ${hint}`);
      assert.deepEqual(await readState(), before, 'Choosing files must not change saved balances/history');
      return before;
    }
    async function apply(expected) {
      await page.click('#pfApply');
      await page.locator('#pfApply').waitFor({ state: 'hidden' });
      await page.locator('#pfImportResult').waitFor({ state: 'visible' });
      const result = await page.locator('#pfImportResult').evaluate(element => ({
        flows: element.dataset.newFlows, trades: element.dataset.newTrades,
        accounts: element.dataset.changedAccounts, message: element.textContent.trim()
      }));
      assert.equal(result.flows, String(expected.flows), 'Incorrect new-transfer count in import result');
      assert.equal(result.trades, String(expected.trades), 'Incorrect new-trade count in import result');
      assert.equal(result.accounts, String(expected.accounts), 'Incorrect changed-account count in import result');
      assert.ok(result.message.length > 10, 'Import should explain its outcome');
      assert.equal(await page.evaluate(() => window.batchReportExecuted), undefined, 'Report HTML must remain inert');
      assert.ok(!external.some(url => url.includes('report-content.invalid')), 'Imported images must not be fetched');
    }
    async function checkAccounts(updated = false) {
      const expected = updated ? { iis: 4919.03, broker: 1099.93, all: 6018.96 } : { iis: 3799.33, broker: 1099.93, all: 4899.26 };
      for (const [account, symbol, quantity] of [['iis', 'BATCHA', updated ? 17 : 12], ['broker', 'BATCHB', 20]]) {
        await page.selectOption('#pfFilter', account);
        close(await total(), expected[account]);
        assert.equal(await count('#pfPositions'), 1);
        const position = page.locator('#pfPositions tbody tr');
        assert.ok((await position.textContent()).includes(symbol), `${symbol} moved to the wrong account`);
        assert.equal(Number(await position.locator('td').nth(1).textContent()), quantity);
        assert.equal(await count('#pfTrades'), account === 'iis' ? updated ? 2 : 1 : 2);
      }
      await page.selectOption('#pfFilter', 'all');
      close(await total(), expected.all);
      close(await page.evaluate(() => parseMoney(document.getElementById('startCap').value)), expected.all);
      assert.equal(await count('#pfPositions'), 2);
      assert.equal(await count('#pfTrades'), updated ? 4 : 3);
      assert.equal(await count('#pfLedger'), updated ? 7 : 6);
      const rows = await page.locator('#pfLedger tbody tr').evaluateAll(rows => rows.map(tr => ({
        account: tr.cells[1].textContent, amount: Number(tr.cells[2].textContent.replace(/[\s\u00a0\u202f₽]/g, '').replace(',', '.'))
      })));
      assert.equal(rows.filter(row => row.account.includes('ИИС') && row.amount === 1000).length, updated ? 3 : 2,
        'Equal legitimate transfers must survive, including a later payment');
      close(rows.reduce((sum, row) => sum + row.amount, 0), updated ? 5900 : 4900);
      assert.equal(rows.filter(row => row.amount < 0).length, 1, 'Withdrawal must stay a withdrawal');
      assert.equal(rows.filter(row => row.account.includes('Брокерский')).length, 3);
      assert.equal(await page.locator('#pfOverview').isVisible(), true);
      assert.ok((await text('#pfOverview')).includes(String(Math.floor(expected.all)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')));
      const progress = (await text('#pfProgress')).replace(/\s/g, '');
      assert.ok(progress.includes((updated ? '5900' : '4900') + '₽из3000'), 'Actual contributions must feed the shared January–March plan');
    }

    await page.goto(origin + '/index.html#portfolio');
    await page.fill('#pfPassword', password);
    await page.fill('#pfRepeat', password);
    await page.click('#pfOpen');
    await page.locator('#pfConnect').waitFor();
    await page.locator('#pfSettings').evaluate(details => { details.open = true; });
    for (const [id, value] of Object.entries({
      pfStart: '2026-01-15', pfEnd: '2027-01-15', pfInitial: '0', pfMonthly: '1000',
      pfGoal: '80', pfInflation: '0', pfAcc: '0', pfPension: '12'
    })) await page.fill('#' + id, value);
    await page.uncheck('#pfIndexed');
    await page.locator('#pfPlanForm button[type=submit], #pfPlanForm button:not([type])').first().click();
    await page.waitForFunction(() => !document.getElementById('pfSettings').open);
    assert.match(await text('#pfPlanLabel'), /15\.01\.2026.*15\.01\.2027.*1 000.*80/);

    await preview([files.a, files.b]);
    if (process.env.PF_SHOTS) {
      await page.locator('#pfPreview').screenshot({path: path.join(process.env.PF_SHOTS, 'pf-batch.png')});
      await page.setViewportSize({width: 375, height: 812});
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.locator('#pfPreview').screenshot({path: path.join(process.env.PF_SHOTS, 'pf-batch-mobile.png')});
    }
    assert.equal(await count('#pfPositions'), 0);
    assert.equal(await count('#pfLedger'), 0);
    await apply({ flows: 6, trades: 3, accounts: 2 });
    if (process.env.PF_SHOTS) {
      await page.evaluate(() => window.scrollTo(0,0));
      await page.screenshot({path: path.join(process.env.PF_SHOTS, 'pf-batch-after.png')});
      await page.setViewportSize({width: 1280, height: 900});
    }
    await checkAccounts();
    const first = await readState();

    await preview([files.a, files.b]);
    await apply({ flows: 0, trades: 0, accounts: 0 });
    await checkAccounts();
    assert.deepEqual(await readState(), first, 'Repeating a batch must not duplicate operations or alter balances');

    await preview([files.b, files.a]);
    await apply({ flows: 0, trades: 0, accounts: 0 });
    await checkAccounts();
    assert.deepEqual(await readState(), first, 'Report order must not override established contract bindings');

    await preview([files.b, files.updated], true);
    await apply({ flows: 1, trades: 1, accounts: 1 });
    await checkAccounts(true);
    const updated = await readState();
    assert.match(updated.plan, /15\.01\.2026.*15\.01\.2027.*1 000.*80/);
    assert.equal(await page.evaluate(pass => [localStorage, sessionStorage].some(storage =>
      Object.values(storage).some(value => value.includes(pass) || /DEMO-[AB]00[12]|RU000BATCH00[12]|DEMO-TRADE-/.test(value))), password), false,
      'Neither report data nor the entered password should be stored in plaintext');

    await page.reload();
    await page.locator('#pfSummary').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#pfPassword').isVisible(), false, 'A recent session should resume automatically after reload');
    await checkAccounts(true);
    assert.deepEqual(await readState(), updated, 'Automatic session restoration must retain the saved batch and plan');
    await preview([files.updated, files.b]);
    await apply({ flows: 0, trades: 0, accounts: 0 });
    assert.deepEqual(await readState(), updated, 'Deduplication and bindings must survive a page reload');
    await page.click('#investmentTab');
    await page.fill('#startCap','150000');
    await page.click('#portfolioTab');
    await page.click('#pfRecalc');
    await page.locator('#pfRecalc:enabled').waitFor();
    close(await page.evaluate(() => parseMoney(document.getElementById('startCap').value)), 150000);
    await page.locator('#pfSettings').evaluate(details => { details.open = true; });
    await page.fill('#pfStart', '2026-03-15');
    await page.click('#pfPlanForm .pf-main');
    await page.click('#pfSuggestStart');
    assert.equal(await page.inputValue('#pfStart'), '2026-01-15');
    assert.match(await text('#pfPlanLabel'), /15\.03\.2026/, 'Suggested backdating must await Save');
    await page.click('#pfPlanForm .pf-main');
    await page.waitForSelector('#pfEarly[hidden]', {state:'attached'});
    assert.match(await text('#pfPlanLabel'), /15\.01\.2026/);

    assert.deepEqual(errors, [], 'No uncaught browser errors');
    console.log('Portfolio batch passed: two contracts, preview without mutation, balances/flows/trades, repeat, reversed order, incremental update, automatic session restoration.');
  } finally {
    await browser?.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
