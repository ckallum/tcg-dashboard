// The renderer's only door to the main process. Every call resolves to { ok, value } or { ok: false, error }.
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('api', {
  pulseStatus: call('pulse:status'), // Pulse's website session, used only by the scanner
  pulseSignIn: call('pulse:signIn'),
  scan: call('pulse:scan'),
  connectorStatus: call('connector:status'), // Pulse's official connector, for everything else
  connectorSignIn: call('connector:signIn'),
  connectorSignOut: call('connector:signOut'),
  search: call('pulse:search'),
  details: call('pulse:details'),
  history: call('pulse:history'),
  pairs: call('pulse:pairs'), // similar cards' prices, for estimating a missing raw price
  cardImage: call('pulse:image'), // a card's picture, from its Pulse page
  fx: call('fx:get'),
  captureSources: call('capture:sources'),
  captureWindow: call('capture:window'),
  openScreenSettings: call('capture:openScreenSettings'),
  askCamera: call('camera:ask'),
  openCameraSettings: call('camera:openSettings'),
  ownList: call('own:list'), // sold prices you type in
  ownSet: call('own:set'),
  ownClear: call('own:clear'),
  historyList: call('history:list'),
  historyGet: call('history:get'),
  historyUpsert: call('history:upsert'),
  historyRemove: call('history:remove'),
  historyExport: call('history:export'),
  purchasesList: call('purchases:list'),
  purchasesAdd: call('purchases:add'),
  purchasesRemove: call('purchases:remove'),
  purchasesRefresh: call('purchases:refresh'),
  purchasesExport: call('purchases:export'),
  linkInfo: call('link:info'),
  linkNewToken: call('link:newToken'),
  onHotkeyScan: (fn) => ipcRenderer.on('hotkey:scan', () => fn()),
  // From the Whatnot link: a price-list row added or updated, a purchase logged, a lookup to open.
  onLinkLookup: (fn) => ipcRenderer.on('link:lookup', (_e, row) => fn(row)),
  onLinkPurchase: (fn) => ipcRenderer.on('link:purchase', (_e, purchase) => fn(purchase)),
  onLinkOpen: (fn) => ipcRenderer.on('link:open', (_e, lookupId) => fn(lookupId)),
});
