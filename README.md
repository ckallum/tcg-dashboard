# TCG Portal

A desktop app for pricing Pokémon cards: scan or search a card, get a label price for its condition, check an asking price against it, and see whether grading it would pay, with PSA (through Black Label Grading) or ACE. Built for pricing cards on a Whatnot stream or before a card show.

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

TCG Portal has two pages, switched at the top left or with B and G. **Buy** is for pricing a card as you look at it: its value in each condition, and whether an asking price is worth paying. **Grade** is for later: whether grading pays, and with PSA or ACE. Both share the left pane, where you find cards and keep the price list, and the card at the top of the centre with its label price. On the right, an inspector shows the evidence behind each page. The **Light / Dark / Auto** switch in the top bar sets the theme; Auto follows macOS.

### Finding a card and its price

- **Scan or search.** Camera: hold the card flat so it fills most of the frame, then click **Scan card** or press Space. Window: pick a window (a Whatnot stream, iPhone Mirroring) and scan it, or press ⌃⌥P from any app. Search: press ⌘K and type a name and number, such as `Dragonite 149 JP`. If the top match is wrong, press N or pick another under **Not this card?**, which lists the next three, with the rest behind **+ more**. Click the card's picture to see it larger.
- **Label price.** Press 1 to 5 for the card's condition: Mint, NM, LP, MP or HP; each button shows that condition's price. The label price is Pulse's market price for the condition, rounded to a price you'd write on a sticker, with Pulse's 30-day change and sales count under it. Mint is priced as NM, since raw sales rarely separate them. Press C to copy it.
- **Your price.** Under the label price, **Ungraded sold** opens the card's sold listings on [Ungraded](https://www.ungraded.com), the UK marketplace for raw cards, in your browser (every condition shows, as Ungraded's search can't narrow to one). If a sale there, or anywhere, is a better guide than Pulse, press E or click **Your price** and type it in. The label price, the condition's button (marked "yours"), both pages and the price list then use it, rounded like Pulse's, with Pulse's price kept beside it. It's saved with the card, so the next lookup of that card uses it too, for 30 days; after that Pulse's price takes over again. **Go back to Pulse's price**, in the same form, stops using it sooner.
- **No raw price?** When Pulse has no raw price for Mint, NM or LP, TCG Portal estimates one from the card's PSA prices for the grades that condition usually gets: NM from PSA 8 and 7, Mint from PSA 10 and 9, LP from PSA 6 and 5. The label price turns grey and says "estimated", the condition's button says "est.", and the Buy page shows how it was worked out (see [Raw estimates](#raw-estimates)). If Pulse has no PSA price either, type one in under **Numbers** on the Grade page, from Card Ladder or a slab's Pulse page, and the estimate uses it. Mint that can't be estimated from PSA 10 and 9 takes NM's estimate.

### Buy

- **Buy it?** Type the asking price (press A to jump there) and any postage and fees on top. TCG Portal adds them up and compares the total with the label price for the condition you're on: **Buy** when it leaves at least your margin, **Thin margin** when it's under the price but short of your margin, and **Pass** when it's over. Your margin (20% to start) is the share of the price you want to keep when you sell the card on; change it beside the heading, and it's remembered. Before you type a price, it says the most to pay for your margin. The asking price is kept with the lookup, and **Bought it** starts from what it all came to.
- **Every condition.** The table below gives each condition's price, how your asking price compares with it, and the most to pay for your margin, so you can see what the same listing is worth if the card turns out LP rather than NM. Click a row to switch condition.
- **As a PSA grade.** Under the table are the PSA grades the condition usually gets and their prices, with the raw price as a share of each. When the raw price is an estimate, or Pulse's rests on under 2 sales in 30 days, it also shows what similar cards' PSA and raw prices put it at, and how.
- **Inspector.** **Market** lists Pulse's price for every condition and slab grade, with its 7- and 30-day change and sales in the last 30 days, plus the PSA population; ↗ opens that grade's sales on Card Ladder. ACE grades below 10 appear when Pulse has a price for them. Where Pulse has none, an estimate or a price you typed shows instead, marked. **Trends** charts Pulse's weekly price for the raw card or any slab grade over 3 months or a year, with your label price, or the value the Grade page uses for a slab, as a dashed line; hover the line to read any week. A price you typed in shows as a diamond. Below it, every grade's 30-day and 1-year change with a sparkline; click a row to chart that grade.

### Grade

- **Where to grade?** For the condition you're on, PSA through Black Label against ACE: each one's cheapest fitting tier, its fee and turnaround, and the profit at the two grades the condition usually gets (Mint 10 and 9, NM 8 and 7, LP 6 and 5), with each company's PSA or ACE population and gem rate from Pulse. The call above them is **Grade it with** one when it profits at every grade it has a price for, **Only worth it if it gets** the higher grade when one profits only there, or **Not worth grading**; the winner's card is outlined. Tick **ACE Select member** if you are one, to use ACE's Core and Value tiers.
- **Every condition.** The ladder has a row for Mint, NM and LP, and places each grade by its profit after the fee around one break-even line: right of the line pays. The switch above it shows PSA (Black Label, 5% off) or ACE. A grade worth far more than the rest pins to the edge with an arrow rather than squashing the others, and a hollow diamond is a grade with under 2 sales in the last 30 days, so its price rests on little. Click a row to switch condition; MP and HP aren't mapped to grades.
- **Numbers.** The raw price and every PSA and ACE 10 to 5 value the page uses, each defaulting to Pulse's price, with links to check it by hand in your browser: **Card Ladder** opens that grade's sales search (for example "Light Dragonite 149 psa 7"), where you're signed in to Card Ladder; the raw price adds **Ungraded**, and each slab with a Pulse page adds **Pulse**, whose **Other marketplaces** tab lists its sales on Alt, Goldin and Fanatics Collect. TCG Portal fetches none of these itself (see [Caveats](#caveats)). A figure you type in (press Enter or move to the next box) is kept with the card for 30 days and used in place of Pulse's, marked "Yours"; the raw one is the same as **Your price**. **Reset to Pulse's prices** drops them.
- **Tiers.** Every Black Label tier and every ACE tier, with its fee, turnaround and the profit at the condition's grades. The tier each company would use is highlighted; PSA tiers whose cap is under the card's value, and ACE's member tiers unless you've ticked ACE Select member, are greyed.

Lookups saved before TCG Portal used the connector keep their eBay sales, and show them in Market and Trends.

### Lists

- **Price list.** Every lookup is saved with its prices, condition, label price and the asking price you typed. Click one to reopen it, and use **Refresh prices** for fresh numbers. **Export** writes a CSV price list in the order you checked the cards.
- **Bought.** The left pane's **Bought** switch lists what you've bought: what you paid, Pulse's value now, and the gain or loss, with totals at the top. Add to it with **Bought it** beside the label price (the card on screen, at the condition you're on), with **Won it** in the Whatnot script, or with **Add** for sealed products and anything TCG Portal hasn't looked up. Values come from the latest Pulse price TCG Portal has recorded for that card and grade; **Refresh** fetches today's for everything at once. Sealed products have no value yet. Hover a row and click × to remove it; **Export** writes the list as CSV.

## The Whatnot link

The [Whatnot Comps](https://github.com/ckallum/monkey-scripts) userscript recognises the card on a live stream with Pulse's scanner and asks TCG Portal for its prices. TCG Portal adds the card to the price list (one row per card per show), and the script's **Won it** logs your purchase under Bought. **Open in TCG Portal** in the script brings TCG Portal to the front with that card open.

A sold price you typed in for the card's condition also sets that row's label price; the script itself still shows Pulse's prices.

To pair them, click **Whatnot link** (top right) in TCG Portal, copy the pairing code, and paste it under **TCG Portal link** in the script's panel. TCG Portal listens on `127.0.0.1:47616`, so only your Mac can reach it, and refuses any call without the code; it sends no cross-site headers, so web pages can't read its answers either. **New code** unpairs the script until you paste the new one. TCG Portal has to be open, and connected to Pulse, for the script to get prices.

The routes, all JSON with an `X-Comps-Token` header: `GET /v1/ping`, `POST /v1/search` `{ text }`, `POST /v1/card` `{ match, grade, listing }`, `POST /v1/nm` `{ productIds }`, `POST /v1/history` `{ productId, grade, period }`, `POST /v1/purchase` and `POST /v1/open` `{ lookupId }`. They're in `src/main/main.js`; the server is `src/main/link.js`.

## Your data

TCG Portal keeps everything in one SQLite file, `comps.db`, in its data folder (`~/Library/Application Support/card-comps` on a Mac). SQLite is built into Electron, so there's nothing extra to install, and any SQLite tool can open the file.

| Table | What's in it |
|---|---|
| `lookups` | The price list: one row per card you priced, with its condition, label price, Pulse price and PSA 10 value |
| `snapshots` | Everything a lookup showed (matches, prices, price history, the asking price, your grading edits), read when you reopen it |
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

Profit at a grade = that slab's value − the raw price − the tier fee.

- **PSA, through Black Label:** for each condition, the tier is the cheapest whose cap covers the higher grade's value, or Super Express when the card is worth more than every cap. Fees are 5% off; the dollar caps are converted at the day's ECB rate.
- **ACE:** its prices from [acegrading.com/pricing](https://acegrading.com/pricing) on 30 November 2026. ACE lists no value caps (its compensation cover differs by tier), so the tier is the cheapest you can use: Basic (£18, 30 business days), or Core (£12, 75 days) if you're an AceSelect member.
- **Which to use:** a company that profits at every grade it has a price for wins, the one making more on average if both do. Otherwise one that profits at the higher grade gets "only worth it if it gets" that grade, the one making more there if both do. Otherwise neither is worth it.

Black Label's and ACE's tiers, the condition-to-grade map, the comparison and the ladder's scale are in `src/core/grading.js`. The ladder's scale is the same for all three rows, so their positions compare: it covers the biggest profit or loss, unless one is more than 2.5 times the next, in which case that one pins to the edge.

Limits:

- Fees exclude postage, insurance and any upcharge.
- The condition-to-grade map is a rule of thumb, and the same map is used for ACE, whose standards may not match PSA's. A centring or surface problem can drop a sharp-looking card a grade or two.
- Pulse has ACE prices for fewer cards and grades than PSA; type in what you find on Card Ladder or a slab's Pulse page.
- The population figures are for every copy ever graded, not yours.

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
- Pulse's connector has no card pictures. A scanned card comes with one; for a card found by search, TCG Portal reads the picture named on the card's public Pulse page for link previews (one request per card, which Pulse's robots.txt allows) and keeps it with the lookup. Pulse's pictures are 320 × 447 pixels.
- Pulse's connector has no individual eBay listings, so TCG Portal can't show the sales behind a price; use the Card Ladder links for those.
- Pulse's sales from other marketplaces (Alt, Goldin, Fanatics Collect) are only on its website, which TCG Portal can't read past Pulse's security check, so they're links to each slab's Pulse page. Pulse's prices in TCG Portal don't count those sales.
- A raw estimate is only as good as the slab prices under it and how alike the similar cards are. A card that sells unusually well raw, or a slab price that rests on one sale, can put it well out; check Ungraded and type in a price when it matters.
- Ungraded's terms and robots.txt forbid automated access, so TCG Portal only links to it; type in a price you find there under **Your price**.
