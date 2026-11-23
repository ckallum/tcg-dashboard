// Checks Pulse's connector end to end: signs in in your browser (unless an earlier run already did), then prints a
// search, a card's details and its price history. Keeps its sign-in in its own folder, never the app's.
// Usage: npx electron scripts/connector-probe.js <data-folder> "Dragonite 149 JP"
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const [dataDir, query = 'Dragonite 149 JP'] = process.argv.slice(2).filter((a) => !a.startsWith('-') && !a.endsWith('.js'));
fs.mkdirSync(dataDir, { recursive: true });
app.setPath('userData', path.resolve(dataDir));
const pulse = require('../src/main/pulse-connector.js');
const log = (...args) => process.stdout.write(`${args.join(' ')}\n`);

app.whenReady().then(async () => {
  try {
    if (!(await pulse.status()).connected) {
      log('Opening Pulse sign-in in your browser...');
      await pulse.signIn();
    }
    log('Signed in.');
    const results = await pulse.search(query);
    log(`search "${query}":`, JSON.stringify(results.slice(0, 3), null, 1));
    if (results.length) {
      const d = await pulse.details(results[0].match);
      log('details:', JSON.stringify({ prices: d.prices, pop: d.pop, slug: d.slug, nmMarket: d.market.nm }, null, 1));
      const h = await pulse.history(results[0].match.product_id, '90d');
      log(`history: ${h.length} points, last`, JSON.stringify(h.slice(-2)));
    }
  } catch (err) {
    log('ERROR', err.status, err.message);
  }
  app.exit(0);
});
