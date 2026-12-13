// Opens the app with fixture data (no Pulse, no camera) and saves screenshots, to check the layout.
// Usage: npx electron scripts/smoke.js <output-dir>
// - COMPS_SMOKE_HISTORY=<path to a history.json> imports a copy of an old JSON price list, to check the move to SQLite.
const { app, ipcMain, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// A throwaway data folder, so the smoke run never touches your history or Pulse login.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'comps-smoke-'));
app.setPath('userData', userData);
if (process.env.COMPS_SMOKE_HISTORY) fs.copyFileSync(process.env.COMPS_SMOKE_HISTORY, path.join(userData, 'history.json'));
process.env.COMPS_LINK_PORT = process.env.COMPS_LINK_PORT || '47626'; // clear of a running copy of Comps on 47616
require('../src/main/main.js');
const store = require('../src/main/store.js');

const outDir = path.resolve(process.argv[process.argv.length - 1]);
// Real answers from Pulse's connector for the Japanese Light Dragonite, turned into the card details the window uses.
const K = require('../src/core/connector.js');
const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'light-dragonite-connector.json'), 'utf8'));
const { match } = K.productToMatch(recorded.products[0]);
const fixture = { ...K.detailsFrom(match, recorded.products), history: recorded.history, fetchedAt: recorded.fetchedAt };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ipcMain.removeHandler('camera:ask');
  ipcMain.handle('camera:ask', () => ({ ok: true, value: false }));
  // Similar cards' prices for the raw estimate: recorded ones for NM from PSA 8 and 7, none for other grades.
  const pairs = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'light-dragonite-pairs.json'), 'utf8'));
  // Card pictures come from Pulse's card pages; offline, a drawn stand-in shows the size it gets.
  const picture = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="447"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="#f6d365"/><stop offset="1" stop-color="#fda085"/></linearGradient></defs><rect width="320" height="447" rx="16" fill="url(#g)"/><text x="160" y="230" font-family="sans-serif" font-size="26" text-anchor="middle" fill="#1f2a44">Stand-in picture</text></svg>')}`;
  ipcMain.removeHandler('pulse:image');
  ipcMain.handle('pulse:image', () => ({ ok: true, value: picture }));
  ipcMain.removeHandler('pulse:pairs');
  ipcMain.handle('pulse:pairs', (_e, _match, rarity, grade, condition, value) => ({
    ok: true,
    value: pairs[`${condition}:${grade}`] || { scope: 'set', era: 'neo', rarity, min: value / 3, max: value * 3, pairs: [] },
  }));
});

app.on('browser-window-created', (_event, win) => {
  win.webContents.on('did-finish-load', async () => {
    if (!win.webContents.getURL().endsWith('index.html')) return; // the hidden Pulse window
    const wc = win.webContents;
    wc.setBackgroundThrottling(false); // keep timers running when the window is hidden or the screen is locked
    const run = (code) => wc.executeJavaScript(code, true);
    const key = (keyCode) => {
      wc.sendInputEvent({ type: 'keyDown', keyCode });
      wc.sendInputEvent({ type: 'char', keyCode });
      wc.sendInputEvent({ type: 'keyUp', keyCode });
    };
    const shot = async (name) => {
      await sleep(700); // let the panels fade in and the ladder points settle
      // capturePage can return the last frame painted, so ask for a fresh one; with the display asleep no frame
      // comes, so don't wait more than a second for it.
      wc.invalidate();
      await run('Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), new Promise((r) => setTimeout(r, 1000))])');
      fs.writeFileSync(path.join(outDir, name), (await win.capturePage()).toPNG());
    };
    try {
      await sleep(500);
      await shot('0-empty.png');
      await run(`renderLoading(${JSON.stringify(match)}); true;`);
      await shot('1-loading.png');
      await run(`
        state.matches = [${JSON.stringify(match)}, { product_id: 'card:neo4|14/105|Holo|null|null|null', card_name: 'Light Dragonite', set_name: 'Neo Destiny', card_number: '14/105', language: 'English' }];
        state.selected = 0;
        state.slugs = { [state.matches[0].product_id]: ${JSON.stringify(fixture.slug)} };
        state.details = { [state.matches[0].product_id]: ${JSON.stringify(fixture)} };
        state.condition = 'nm';
        state.lookup = { id: 'smoke', at: new Date().toISOString(), how: 'search "Light Dragonite JP"' };
        render();
        saveLookup();
        true;
      `);
      await run(`showPage('buy'); true;`);
      await shot('2-nm.png');
      // Six other matches: three listed, the rest behind "+3 more".
      await run(`
        const extra = [1, 2, 3, 4, 5].map((n) => ({ product_id: 'card:neo' + n + '|' + n + '/105|Holo|null|null|null', card_name: 'Light Dragonite', set_name: 'Neo set ' + n, card_number: n + '/105', language: 'English' }));
        state.matches = [...state.matches, ...extra];
        render();
        true;`);
      await shot('2a-matches.png');
      const matches = { listed: await run(`[...document.querySelectorAll('.others .chip')].map((c) => c.textContent)`) };
      await run(`document.querySelector('.chip.more').click(); true;`);
      matches.expanded = await run(`document.querySelectorAll('.others .chip').length`);
      matches.picture = await run(`Boolean(document.querySelector('#card-head img.card-img'))`);
      await run(`state.matches = state.matches.slice(0, 2); state.showAllMatches = false; render(); true;`);
      await run(`document.querySelector('#card-head img.card-img').click(); true;`);
      await shot('2f-picture.png');
      await run(`$('dialog').close(); true;`);
      fs.writeFileSync(path.join(outDir, 'matches.json'), JSON.stringify(matches, null, 2));
      // The Buy page: an asking price under, then over, the NM price, with postage on top.
      await run(`$('buy-ask').value = '95'; $('buy-extra').value = '5'; onBuyInput(); true;`);
      await shot('2b-buy.png');
      const buy = { under: await run(`document.querySelector('#buy-verdict').textContent`) };
      await run(`$('buy-ask').value = '140'; onBuyInput(); true;`);
      await shot('2c-pass.png');
      buy.over = await run(`document.querySelector('#buy-verdict').textContent`);
      buy.table = await run(`[...document.querySelectorAll('#buy-table tbody tr')].map((r) => r.textContent)`);
      buy.psa = await run(`document.querySelector('#buy-psa').textContent`);
      await run(`$('buy-ask').value = ''; $('buy-extra').value = ''; onBuyInput(); true;`);
      // A price on 1 sale in 30 days: the count turns amber instead of a sentence saying so.
      await run(`{ const d = current().details; d.market.nm = { ...d.market.nm, sales30: 1 }; render(); } true;`);
      await shot('2g-thin.png');
      buy.thin = { note: await run(`document.querySelector('.price-trend').textContent`), amber: await run(`Boolean(document.querySelector('.price-trend .thin'))`), verdict: await run(`document.querySelector('#buy-verdict').textContent`) };
      await run(`{ const d = current().details; d.market.nm = { ...d.market.nm, sales30: 2 }; render(); } true;`);
      // The Grade page: PSA against ACE for NM, the ladder both ways, and the tiers.
      await run(`showPage('grade'); true;`);
      await shot('2d-grade.png');
      buy.where = await run(`document.querySelector('#verdict').textContent`);
      buy.cards = await run(`[...document.querySelectorAll('.where-card')].map((c) => c.textContent)`);
      await run(`document.querySelector('[data-company="ace"]').click(); showTab('tiers'); true;`);
      await shot('2e-grade-ace-tiers.png');
      buy.aceLadder = await run(`[...document.querySelectorAll('.rung .pt-t')].map((t) => t.textContent)`);
      fs.writeFileSync(path.join(outDir, 'pages.json'), JSON.stringify(buy, null, 2));
      await run(`document.querySelector('[data-company="psa"]').click(); showPage('buy'); true;`);
      key('3'); // LP, by keyboard
      await shot('3-lp-key.png');
      key('1'); // Mint
      await run(`showPage('grade'); showTab('grading'); true;`);
      await shot('4-mint-grading.png');
      key('4'); // MP: not judged for grading
      await run(`showPage('buy'); showTab('market'); true;`);
      await shot('5-mp-market.png');
      key('2');
      await shot('6-nm-market.png');
      await run(`showTab('trends'); true;`);
      await shot('7-trends.png');
      await run(`pickSeries('psa9');
        const r = document.querySelector('.ch-hover').getBoundingClientRect();
        document.querySelector('.ch-hover').dispatchEvent(new MouseEvent('mousemove', { clientX: r.left + r.width * 0.62, clientY: r.top + 20, bubbles: true }));
        true;`);
      await shot('8-trends-psa9-hover.png');
      await run(`setPeriod('3m'); true;`);
      await shot('9-trends-3m.png');
      await run(`setPeriod('1y'); applyTheme('dark'); showTab('market'); true;`);
      await shot('10-dark.png');
      await run(`showTab('trends'); true;`);
      await shot('11-dark-trends.png');
      await run(`applyTheme('light'); true;`);
      if (process.env.COMPS_SMOKE_HISTORY) {
        await run(`openSaved(state.history[state.history.length - 1]); true;`);
        await sleep(300);
        await run(`showTab('market'); true;`);
        await shot('12b-oldest-saved.png');
      }
      // The Whatnot link, called the way the userscript calls it.
      const token = fs.readFileSync(path.join(userData, 'link-token'), 'utf8').trim();
      const linkCall = async (method, route, body, code = token) => {
        const res = await fetch(`http://127.0.0.1:${process.env.COMPS_LINK_PORT}${route}`, {
          method,
          headers: { 'X-Comps-Token': code, 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, body: await res.json() };
      };
      store.recordPrices(match.product_id, 'nm', [{ date: new Date().toISOString().slice(0, 10), value: 129.98 }], 'pulse-market');
      const link = {
        ping: await linkCall('GET', '/v1/ping'),
        wrongCode: await linkCall('GET', '/v1/ping', null, 'not-the-code'),
        cardWithoutPulse: await linkCall('POST', '/v1/card', { match, grade: 'nm', listing: { title: 'Light Dragonite NM', url: 'https://www.whatnot.com/live/abc' } }),
        historyWithoutPulse: await linkCall('POST', '/v1/history', { productId: match.product_id, grade: 'psa9' }),
        historyBadGrade: await linkCall('POST', '/v1/history', { productId: match.product_id, grade: 'psa11' }),
        purchase: await linkCall('POST', '/v1/purchase', {
          kind: 'card', productId: match.product_id, name: 'Light Dragonite', set: match.set_name, number: match.card_number, language: 'Japanese',
          grade: 'nm', priceGbp: 98.4, listing: 'Light Dragonite No.149 Neo Destiny NM', url: 'https://www.whatnot.com/live/abc',
        }),
      };
      fs.writeFileSync(path.join(outDir, 'link.json'), JSON.stringify(link, null, 2));
      await run(`showList('bought'); true;`);
      await shot('13-bought.png');
      await run(`showLink(); true;`);
      await shot('14-link.png');
      await run(`$('dialog').close(); boughtIt(); true;`);
      await shot('15-bought-it.png');
      // Your price: E opens the form (without typing the E), a sold price reprices NM, and Grading and Trends show it.
      await run(`$('dialog').close(); showList('lookups'); showTab('market'); true;`);
      await sleep(200); // a key sent before the window settles is lost
      key('E');
      await shot('16-your-price-form.png');
      const ownForm = await run(`({ open: Boolean($('own-input')), value: $('own-input') && $('own-input').value, focused: document.activeElement && document.activeElement.id })`);
      if (!ownForm.open) await run(`editOwn(); true;`); // keep going, so the rest still gets checked
      await run(`$('own-input').value = '118.5'; $('own-input').form.requestSubmit(); true;`);
      await sleep(300);
      await shot('17-your-price.png');
      const own = {
        form: ownForm,
        label: await run(`document.querySelector('.price-value').textContent`),
        note: await run(`document.querySelector('.price-note').textContent`),
        nmButton: await run(`document.querySelector('.cond.active small').textContent`),
        saved: store.ownPrices(match.product_id),
        links: await run(`[...document.querySelectorAll('.price-links a')].map((a) => a.href)`),
      };
      await run(`showPage('grade'); showTab('grading'); true;`);
      await shot('18-grading-links.png');
      own.gradingLinks = await run(`[...document.querySelectorAll('#panel-grading .src-links a')].map((a) => a.textContent + ' ' + a.href)`);
      await run(`showTab('trends'); pickSeries('raw'); true;`);
      await shot('19-trends-own.png');
      own.chartMarks = await run(`document.querySelectorAll('#panel-trends .ch-own').length`);
      await run(`editOwn(); true;`);
      await shot('20-your-price-edit.png');
      own.editValue = await run(`$('own-input').value`);
      await run(`clearOwn(); true;`);
      await sleep(300);
      own.afterClear = { label: await run(`document.querySelector('.price-value').textContent`), saved: store.ownPrices(match.product_id) };
      fs.writeFileSync(path.join(outDir, 'own.json'), JSON.stringify(own, null, 2));
      // No raw price on Pulse: NM is estimated from the card's PSA 8 and 7 prices and similar cards'.
      await run(`
        const d = JSON.parse(JSON.stringify(state.details[state.matches[0].product_id]));
        for (const c of ['nm', 'lp', 'mp', 'hp']) d.prices[c] = { value: null, lowData: true, lastSold: null };
        d.pairs = {};
        state.details[state.matches[0].product_id] = d;
        Object.assign(state, { condition: 'nm', gradeInputs: null });
        showPage('buy');
        render();
        true;`);
      await sleep(400);
      await shot('21-estimate.png');
      const texts = (sel) => `[...document.querySelectorAll('${sel}')].map((el) => el.textContent)`;
      const estimate = {
        label: await run(`document.querySelector('.price-value').textContent`),
        title: await run(`document.querySelector('.price-label').textContent`),
        note: await run(`document.querySelector('.price-note').textContent`),
        buttons: await run(texts('.cond small')),
        ladderRaw: await run(texts('.rung-name > span:last-child')),
        workings: await run(texts('#buy-psa .tiers td')),
      };
      // A PSA price typed in Grading is kept as yours.
      await run(`showPage('grade'); showTab('grading'); const i = $('grade-input-5'); i.value = '60'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change')); true;`);
      await sleep(400);
      estimate.psa5 = { saved: store.ownPrices(match.product_id), src: await run(`document.querySelector('label[for=grade-input-5] .src').textContent`) };
      await shot('22-estimate-psa5.png');
      key('1'); // Mint: no PSA 10 or 9 comparisons recorded
      await sleep(400);
      estimate.mintNote = await run(`document.querySelector('.price-note').textContent`);
      key('2');
      await run(`showPage('buy'); showTab('market'); true;`);
      await shot('23-estimate-market.png');
      estimate.market = await run(texts('.market-table tbody tr td:nth-child(2)'));
      fs.writeFileSync(path.join(outDir, 'estimate.json'), JSON.stringify(estimate, null, 2));
      win.setSize(1120, 760);
      await shot('12-narrow.png');
      const checks = await run(`({
        condition: state.condition,
        label: document.querySelector('.price-value').textContent,
        verdict: document.querySelector('#verdict').textContent,
        rungs: [...document.querySelectorAll('.rung')].map((r) => ({
          on: r.classList.contains('on'),
          call: r.querySelector('.pill-v').textContent,
          points: [...r.querySelectorAll('.pt')].map((p) => ({ cls: p.className, left: p.style.left, text: p.querySelector('.pt-t').textContent })),
        })),
        scale: document.querySelector('.lad-scale').textContent,
        history: document.querySelectorAll('#history-list li').length,
        openCard: document.querySelector('.card-name') && document.querySelector('.card-name').textContent,
        savedSales: document.querySelectorAll('#panel-market .sales tr').length,
        cardLadder: [...document.querySelectorAll('#panel-grading .cl-link')].map((a) => a.href),
        conditions: [...document.querySelectorAll('.cond small')].map((c) => c.textContent),
        market: [...document.querySelectorAll('.market-table tbody tr')].map((r) => r.textContent),
        trends: {
          chips: [...document.querySelectorAll('.series-chip')].map((c) => c.textContent),
          rows: [...document.querySelectorAll('.grade-trends tbody tr')].map((r) => r.textContent),
          facts: [...document.querySelectorAll('#panel-trends .fact')].map((f) => f.textContent),
          hint: document.querySelector('.price-trend') && document.querySelector('.price-trend').textContent,
        },
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      })`);
      fs.writeFileSync(path.join(outDir, 'checks.json'), JSON.stringify(checks, null, 2));
    } catch (err) {
      fs.writeFileSync(path.join(outDir, 'error.txt'), String(err && err.stack ? err.stack : err));
    }
    app.exit(0);
  });
  win.webContents.on('console-message', (e) => {
    if (e.level === 'warning' || e.level === 'error') fs.appendFileSync(path.join(outDir, 'console.txt'), `${e.level}: ${e.message}\n`);
  });
});
