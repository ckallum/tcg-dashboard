# TCG Portal

A desktop app for pricing Pokémon cards: scan or search a card, get a label price for its condition, and see whether sending it to Black Label Grading would pay. Built for pricing a stack of cards before a card show.

Prices come from [PulseTCG](https://pulsetcg.io)'s official connector, "Pulse for AI", which TCG Portal signs in to with OAuth. Pulse identifies TCG Portal by `oauth-client.json` in this repo, published at <https://ckallum.com/tcg-dashboard/oauth-client.json> (see [Signing in to Pulse](#signing-in-to-pulse)). Recognising a card from a photo still uses Pulse's own scanner, through your login on Pulse's website.

## Running it

Needs Node 20 or later and macOS. (It should run on Windows and Linux too, but it has only been tried on a Mac.)

```bash
npm install
npm start
```

`npm start` opens TCG Portal as an app of its own (through macOS's `open`), so camera and screen-recording permission prompts name Electron and are remembered. Running it again while TCG Portal is open brings the open window to the front; only one copy runs at a time. Launched any other way, macOS checks the permission of whatever launched it (Terminal, an editor), which may refuse without asking. `npm run dev` starts it attached to the terminal instead, with logs shown there.

On first use:

1. Click **Connect Pulse** (top right). Pulse's sign-in opens in your browser; press **Connect** to approve TCG Portal, and the tab says when it's done. TCG Portal keeps the sign-in, encrypted in your keychain (macOS may ask once to let Electron use it). Click the button again to disconnect.
2. The first time you scan, TCG Portal asks you to sign in to Pulse's website for the scanner, in a window of its own.
3. For the **Camera** tab, allow camera access when macOS asks. An iPhone near your Mac also shows up as a camera (Continuity Camera).
4. For the **Window** tab, allow **Screen & System Audio Recording** for Electron in System Settings → Privacy & Security, then restart the app.

## Using it

The window has three panes. On the left you find cards and keep the price list; the centre holds the card, its label price and the grading ladder; on the right, an inspector shows the evidence behind them. The **Light / Dark / Auto** switch in the top bar sets the theme; Auto follows macOS.

- **Scan or search.** Camera: hold the card flat so it fills most of the frame, then click **Scan card** or press Space. Window: pick a window (a Whatnot stream, iPhone Mirroring) and scan it, or press ⌃⌥P from any app. Search: press ⌘K and type a name and number, such as `Dragonite 149 JP`. If the top match is wrong, press N or pick another under **Not this card?**
- **Label price.** Press 1 to 5 for the card's condition: Mint, NM, LP, MP or HP; each button shows that condition's price. The label price is Pulse's market price for the condition, rounded to a price you'd write on a sticker, with Pulse's 30-day change and sales count under it. Mint is priced as NM, since raw sales rarely separate them. Press C to copy it.
- **Your price.** Under the label price, **Ungraded sold** opens the card's sold listings on [Ungraded](https://www.ungraded.com), the UK marketplace for raw cards, in your browser (every condition shows, as Ungraded's search can't narrow to one). If a sale there, or anywhere, is a better guide than Pulse, press E or click **Your price** and type it in. The label price, the condition's button (marked "yours"), the grading ladder and the price list then use it, rounded like Pulse's, with Pulse's price kept beside it. It's saved with the card, so the next lookup of that card uses it too, for 30 days; after that Pulse's price takes over again. **Go back to Pulse's price**, in the same form, stops using it sooner.
- **No raw price?** When Pulse has no raw price for Mint, NM or LP, TCG Portal estimates one from the card's PSA prices for the grades that condition usually gets: NM from PSA 8 and 7, Mint from PSA 10 and 9, LP from PSA 6 and 5. The label price turns grey and says "estimated", and the condition's button and ladder row say "est." (see [Raw estimates](#raw-estimates)). If Pulse has no PSA price either, type one in under **Grading**, from Card Ladder or a slab's Pulse page, and the estimate uses it. Mint that can't be estimated from PSA 10 and 9 takes NM's estimate.
- **Grade it?** Each condition maps to the PSA grades it usually gets: Mint to PSA 9-10, NM to PSA 7-8 and LP to PSA 5-6. The ladder has a row for each, and places each grade by its profit after the Black Label fee (5% off) around one break-even line: right of the line pays. A grade worth far more than the rest pins to the edge with an arrow rather than squashing the others, and a hollow diamond is a grade with under 2 sales in the last 30 days, so its price rests on little. The sentence above the ladder is the call for the condition you've picked; click a row to switch. MP and HP aren't mapped to grades.
- **Inspector.** **Market** lists Pulse's price for every condition and slab grade, with its 7- and 30-day change and sales in the last 30 days, plus the PSA population; ↗ opens that grade's sales on Card Ladder. **Grading** holds the numbers the ladder uses and every tier's profit for the condition you're on. Each number has links to check it by hand in your browser. A figure you type in (press Enter or move to the next box) is kept with the card for 30 days and used in place of Pulse's, marked "Yours"; the raw one is the same as **Your price**. **Reset to Pulse's prices** drops them. When the label price is an estimate, Grading also shows how it was worked out. **Card Ladder** opens that grade's sales search (for example "Light Dragonite 149 psa 7"), where you're signed in to Card Ladder. The raw price adds **Ungraded**, and each slab with a Pulse page adds **Pulse**: that slab's page, whose **Other marketplaces** tab lists its sales on Alt, Goldin and Fanatics Collect. TCG Portal fetches none of these itself (see [Caveats](#caveats)). **Trends** charts Pulse's weekly price for the raw card or any slab grade over 3 months or a year, with your label price, or the ladder's value for a slab, as a dashed line; hover the line to read any week. A sold price you typed in shows on the raw chart as a diamond. Below it, every grade's 30-day and 1-year change with a sparkline; click a row to chart that grade.
  PSA 10 to 5 values default to Pulse's price for that slab. Lookups saved before TCG Portal used the connector keep their eBay sales, and show them in Market and Trends.
- **Price list.** Every lookup is saved with its prices, condition and label price. Click one to reopen it, and use **Refresh prices** for fresh numbers. **Export** writes a CSV price list in the order you checked the cards.
- **Bought.** The left pane's **Bought** switch lists what you've bought: what you paid, Pulse's value now, and the gain or loss, with totals at the top. Add to it with **Bought it** beside the label price (the card on screen, at the condition you're on), with **Won it** in the Whatnot script, or with **Add** for sealed products and anything TCG Portal hasn't looked up. Values come from the latest Pulse price TCG Portal has recorded for that card and grade; **Refresh** fetches today's for everything at once. Sealed products have no value yet. Hover a row and click × to remove it; **Export** writes the list as CSV.

## The Whatnot link

The [Whatnot Comps](https://github.com/ckallum/monkey-scripts) userscript recognises the card on a live stream with Pulse's scanner and asks TCG Portal for its prices. TCG Portal adds the card to the price list (one row per card per show), and the script's **Won it** logs your purchase under Bought. **Open in TCG Portal** in the script brings TCG Portal to the front with that card open.

A sold price you typed in for the card's condition also sets that row's label price; the script itself still shows Pulse's prices.

To pair them, click **Whatnot link** (top right) in TCG Portal, copy the pairing code, and paste it under **TCG Portal link** in the script's panel. TCG Portal listens on `127.0.0.1:47616`, so only your Mac can reach it, and refuses any call without the code; it sends no cross-site headers, so web pages can't read its answers either. **New code** unpairs the script until you paste the new one. TCG Portal has to be open, and connected to Pulse, for the script to get prices.

The routes, all JSON with an `X-Comps-Token` header: `GET /v1/ping`, `POST /v1/search` `{ text }`, `POST /v1/card` `{ match, grade, listing }`, `POST /v1/nm` `{ productIds }`, `POST /v1/purchase` and `POST /v1/open` `{ lookupId }`. They're in `src/main/main.js`; the server is `src/main/link.js`.

## Your data

TCG Portal keeps everything in one SQLite file, `comps.db`, in its data folder (`~/Library/Application Support/card-comps` on a Mac). SQLite is built into Electron, so there's nothing extra to install, and any SQLite tool can open the file.

| Table | What's in it |
|---|---|
| `lookups` | The price list: one row per card you priced, with its condition, label price, Pulse price and PSA 10 value |
| `snapshots` | Everything a lookup showed (matches, prices, price history, your grading edits), read when you reopen it |
| `price_points` | Every Pulse price TCG Portal has seen, per card, grade and day: the weekly history it charts (`pulse-history`) and the price on each day you looked (`pulse-market`). It keeps growing, so it outlasts Pulse's one-year view. Prices you type in are here too, as `own`, one per card, grade (raw or slab) and day |
| `purchases` | What you bought: card or sealed, grade, quantity, what you paid in all, the date, and where it came from (the Whatnot script or by hand). Its value is read from `price_points` |

On first launch TCG Portal imports the old `history.json` and renames it `history.json.imported`. The file's schema version is SQLite's `user_version`; later versions add tables through migrations in `src/main/store.js`.

## How a sale counts for a condition

A sale is used for NM, LP, MP or HP only if its eBay title:

- states that condition and no other: NM, Near Mint or Mint; LP, Lightly Played or Excellent; MP or Moderately Played; HP, Heavily Played, Damaged or DMG. "EX" is ignored because it's also a card type, and "HP" followed by a number is the card's hit points;
- is not a slab (PSA, BGS, CGC, ACE, SGC, TAG and so on);
- has the card's number on its own, so "4" doesn't match "14";
- says 1st Edition exactly when the card is 1st Edition;
- names the card's language when it isn't English, and names no other language when it is.

The rules live in `src/core/comps.js` and are covered by `test/comps.test.js`.

## Raw estimates

A card with no raw price gets one from its slab prices: for each PSA grade its condition maps to, the slab price times the share of a slab's price that similar cards' raw copies sell for. With two grades, the estimate is the mean of the two.

- **Similar cards** are the same rarity, in the same set, with a PSA price at that grade between a third and three times this card's. When the set has fewer than 3, TCG Portal looks across the set's era in the same language instead. Their raw prices come from Pulse's connector, for the 10 whose slab price is nearest.
- **The share** is the median raw ÷ slab price of the 7 of those nearest this card's slab price. Cheap slabs are mostly the cost of grading, so a common's raw copy sells for a much smaller share of its PSA 8 than a holo rare's: 29% for Psyduck against 78% for Light Arcanine in the Japanese Neo Destiny set.
- **Checked against a known price:** treating the Japanese Light Dragonite as if it had no raw price, its PSA 8 (£175) gives £129.59 and its PSA 7 (£115.05) £101.42, so the estimate is £115.51. Pulse's NM price for it was £129.98.

The logic is `rawShare` and `estimateRaw` in `src/core/grading.js`, with tests against those recorded prices in `test/grading.test.js`; the connector calls are `slabPairs` in `src/main/pulse-connector.js`.

## Grading maths

Profit at a grade = that slab's value − the raw price − the tier fee. For each condition, the tier is the cheapest whose cap covers the higher grade's value, or Super Express when the card is worth more than every cap. The tier table's expected figure weights the PSA 10 to 5 outcomes by the card's PSA population, and treats lower grades as selling for the raw price; Pulse's connector gives only the population total and gem rate, so new lookups have no expected figure. Black Label's tiers and dollar caps, the condition-to-grade map and the ladder's scale are in `src/core/grading.js`; the caps are converted at the day's ECB rate. The ladder's scale is the same for all three rows, so their positions compare: it covers the biggest profit or loss, unless one is more than 2.5 times the next, in which case that one pins to the edge.

Limits:

- Fees exclude postage, insurance and any upcharge.
- The condition-to-grade map is a rule of thumb. A centring or surface problem can drop a sharp-looking card a grade or two.
- The population odds are for every copy ever graded, not yours.

## Development

- `npm test` runs the unit tests for the pricing and grading logic.
- `npm run smoke -- <folder>` opens the app with recorded connector data for one card (`test/fixtures/light-dragonite-connector.json`, and `light-dragonite-pairs.json` for the raw estimate) and saves screenshots to the folder. Use it to check the layout without Pulse or a camera.
- `npx electron scripts/connector-probe.js <folder> "Dragonite 149 JP"` signs in to Pulse's connector (keeping the sign-in in `<folder>`) and prints a search, a card's details and its price history.

| Folder | What's in it |
|---|---|
| `src/core` | Pricing and grading logic, shared by the main process and the window |
| `src/main` | Electron main process: Pulse's connector and scanner, window capture, the SQLite store, the Whatnot link |
| `src/renderer` | The app window |

The font is Instrument Sans, under the SIL Open Font License. It's bundled in `src/renderer/fonts` with its licence, so the app works offline.

## Signing in to Pulse

Pulse doesn't register apps on the fly; it identifies an app by a public web address that hosts a description of it (an OAuth client ID metadata document). `oauth-client.json`, at the top of this repo, is that description, and GitHub Pages serves it at <https://ckallum.com/tcg-dashboard/oauth-client.json>. It has to stay at that path.

- `client_id` must equal the address the file is served from.
- `redirect_uris` is the port on your own Mac (47615) that TCG Portal listens on to receive the sign-in.
- There are no secrets in it: TCG Portal is a public client and proves each sign-in with PKCE.
- `market:read` is read-only access to Pulse's market data; `offline_access` lets TCG Portal stay signed in.
- `.nojekyll` stops GitHub Pages from processing the repo, so the file is served as it is.

The repo is named `tcg-dashboard` and the package `card-comps`. The package name sets the app's data folder, so changing it would leave the database and sign-ins behind.

## Caveats

- The scanner uses Pulse's website API, which is private to its own site. Pulse now guards its other website data with a security check; if it does the same to the scanner, scanning stops working.
- Pulse may log each scan in your Pulse scan history.
- Pulse's connector has no individual eBay listings, so TCG Portal can't show the sales behind a price; use the Card Ladder links for those.
- Pulse's sales from other marketplaces (Alt, Goldin, Fanatics Collect) are only on its website, which TCG Portal can't read past Pulse's security check, so they're links to each slab's Pulse page. Pulse's prices in TCG Portal don't count those sales.
- A raw estimate is only as good as the slab prices under it and how alike the similar cards are. A card that sells unusually well raw, or a slab price that rests on one sale, can put it well out; check Ungraded and type in a price when it matters.
- Ungraded's terms and robots.txt forbid automated access, so TCG Portal only links to it; type in a price you find there under **Your price**.
