'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

function publicSource(filename) {
  return fs.readFileSync(path.join(__dirname, '..', 'public', filename), 'utf8');
}

function sourceFile(...segments) {
  const file = segments.join('/');
  if (['install.sh', 'deploy/bin/fakenet-billing-update'].includes(file)) return require('./helpers/install-payload').payloadSource(file);
  return fs.readFileSync(path.join(__dirname, '..', ...segments), 'utf8');
}
test('public subweb previews follow logo changes and read branding once per page', async t => {
  const http = require('node:http'), crypto = require('node:crypto');
  let calls = 0, branding = { businessName: 'Example & Partners', appSubtitle: 'Internet', logoUrl: '/uploads/profile/first.webp' };
  const backend = http.createServer((req, res) => {
    calls++;
    assert.equal(req.url, '/api/branding');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ branding }));
  });
  await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
  const previous = { base: process.env.BILLING_BASE_URL, kind: process.env.SUBWEB_KIND };
  process.env.BILLING_BASE_URL = `http://127.0.0.1:${backend.address().port}`;
  process.env.SUBWEB_KIND = 'all';
  const { server } = require('../src/subweb-server').__test;
  t.after(async () => {
    for (const [key, value] of [['BILLING_BASE_URL', previous.base], ['SUBWEB_KIND', previous.kind]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    server.closeAllConnections(); backend.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => backend.close(resolve));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const page of ['/wifiku', '/isolir', '/voucher']) {
    const before = calls;
    const response = await fetch(base + page, { headers: { 'X-Forwarded-Host': 'portal.example.test', 'X-Forwarded-Proto': 'https' } });
    const html = await response.text(), revision = crypto.createHash('sha1').update(branding.logoUrl).digest('hex').slice(0, 16);
    assert.equal(response.status, 200);
    assert.equal(calls - before, 1);
    assert(html.includes('<meta property="og:title" content="Example &amp; Partners">'));
    assert(html.includes(`content="https://portal.example.test/branding-preview.png?v=${revision}"`));
    assert(!html.includes('__FAKENET_META_'));
  }
  branding = { ...branding, businessName: 'Replacement Company', logoUrl: '/uploads/profile/second.webp' };
  const html = await (await fetch(base + '/wifiku')).text();
  assert(html.includes('Replacement Company'));
  assert(html.includes(crypto.createHash('sha1').update(branding.logoUrl).digest('hex').slice(0, 16)));
  assert(!html.includes(crypto.createHash('sha1').update('/uploads/profile/first.webp').digest('hex').slice(0, 16)));
});
test('API timeouts remain active together with page cancellation and never replay an aborted request',async()=>{
 const vm=require('node:vm'),source=publicSource('app.js'),body=source.slice(source.indexOf('async function api(path,'),source.indexOf('\nasync function downloadFile('));
 for(const mode of['timeout','page','external','success']){
  const page=new AbortController(),external=new AbortController();let calls=0;
  const sandbox={state:{auth:{id:'user'},csrfToken:'x'},pageRequestController:page,AbortController,setTimeout,clearTimeout,searchApiUrl:()=>null,readSearchApiCache:()=>null,truthyParam:()=>false,apiRequiresCsrf:()=>false,writeSearchApiCache:()=>{},clearSearchApiCache:()=>{},recordLogDetectionEvent:()=>{},fetch:async(path,options)=>{calls++;if(mode==='success')return{ok:true,status:200,json:async()=>({ok:true})};return new Promise((resolve,reject)=>{const cancel=()=>reject(Object.assign(Error('aborted'),{name:'AbortError'}));if(options.signal.aborted)cancel();else options.signal.addEventListener('abort',cancel,{once:true});});}};
  vm.runInNewContext(body+'\nglobalThis.callApi=api;',sandbox);const pending=sandbox.callApi('/api/monitoring/olt',{timeoutMs:15,...(mode==='external'?{signal:external.signal}:{})});
  if(mode==='success')assert.equal((await pending).ok,true);else{const rejected=assert.rejects(pending,{name:'AbortError'});if(mode==='page')page.abort();if(mode==='external')external.abort();await rejected;}assert.equal(calls,1);
 }
});

test('GenieACS lists omit VLAN labels without removing WAN and WiFi controls', () => {
  const app = publicSource('app.js');
  const begin = app.indexOf('async function renderGenieAcs(');
  assert(begin > 0);
  const end = app.indexOf('\nasync function ', begin + 1);
  const list = app.slice(begin, end > begin ? end : undefined);
  assert.doesNotMatch(list, /VLAN Internet/);
  assert.match(list, /data-genie-wan=/); assert.match(list, /data-genie-wifi=/);
  assert.match(sourceFile('src', 'genieacs-wan.js'), /vlan/i);
});

test('loads the lightweight bootstrap before the full authenticated application', () => {
  const indexSource = publicSource('index.html');
  const bootstrapSource = publicSource('bootstrap.js');
  const bootStyleSource = publicSource('boot.css');
  const appSource = publicSource('app.js');

  assert.match(indexSource, /href="\/boot\.css\?ui=login-turnstile-layout-20261029"/);
  const bootstrapEntry = indexSource.match(/src="(\/bootstrap\.js\?[^"]+)"/);
  assert(bootstrapEntry, 'A versioned bootstrap must load before the application');
  assert.equal(new URL(bootstrapEntry[1], 'https://billing.example.test').searchParams.get('ui'), bootstrapSource.match(/const assetRevision = '([^']+)'/)[1]);
  assert.match(indexSource, /src="\/login-verification\.js\?v=fakenet-billing-__FAKENET_APP_VERSION__&ui=login-turnstile-layout-20261029"/);
  assert.doesNotMatch(indexSource, /<script[^>]+src="\/app\.js/);
  assert.doesNotMatch(indexSource, /<link[^>]+href="\/styles\.css/);
  assert.match(indexSource, /class="boot-app-pending"/);
  assert.doesNotMatch(indexSource, /Menyiapkan akses|boot-dashboard|boot-skeleton-card/);

  assert.match(bootstrapSource, /request\('\/api\/auth\/me'\)/);
  assert.match(bootstrapSource, /request\('\/api\/branding'\)/);
  assert.match(bootstrapSource, /request\('\/api\/auth\/login'/);
  assert.match(bootstrapSource, /preloadApplicationScript\(\)/);
  assert.match(bootstrapSource, /await loadApplicationStyle\(\)/);
  assert.match(bootstrapSource, /await loadApplicationScript\(\)/);
  assert.match(bootstrapSource, /window\.__FAKENET_BOOTSTRAP_AUTH__ = authPayload/);
  assert.match(bootstrapSource, /class="[^"]*boot-app-pending/);
  assert.doesNotMatch(bootstrapSource, /Memuat modul aplikasi|boot-dashboard|boot-skeleton-card/);

  assert.match(appSource, /const preloadedPayload = window\.__FAKENET_BOOTSTRAP_AUTH__/);
  assert.match(appSource, /preloadedPayload\?\.user/);
  assert.match(bootStyleSource, /body\.is-loading-auth \.content::before/);
  assert.match(bootStyleSource, /display: none !important/);
  assert.match(bootStyleSource, /\.boot-app-pending/);
});

test('versions the bootstrap entry point and matches fresh application asset revisions', () => {
  const html = publicSource('index.html');
  const bootstrap = publicSource('bootstrap.js');
  const entry = html.match(/src="(\/bootstrap\.js\?[^"]+)"/);
  assert(entry, 'The HTML must load a versioned bootstrap');
  const query = new URL(entry[1], 'https://billing.example.test').searchParams;
  const revision = bootstrap.match(/const assetRevision = '([^']+)'/)[1];
  assert.equal(query.get('v'), 'fakenet-billing-__FAKENET_APP_VERSION__');
  assert.equal(query.get('ui'), revision);
  assert.match(bootstrap, /const appScriptUrl = `\/app\.js\?v=fakenet-billing-\$\{appVersion\}&ui=\$\{assetRevision\}`/);
  assert.match(bootstrap, /const appStyleUrl = `\/styles\.css\?v=fakenet-billing-\$\{appVersion\}&ui=\$\{assetRevision\}`/);
});
test('OLT asset changes refresh the HTML, bootstrap and full application loader together', () => {
  const html = publicSource('index.html');
  const bootstrap = publicSource('bootstrap.js');
  const app = publicSource('app.js');
  const revision = bootstrap.match(/const assetRevision = '([^']+)'/)[1];
  const entry = new URL(html.match(/src="(\/bootstrap\.js\?[^"]+)"/)[1], 'https://billing.example.test');
  const loader = app.slice(app.indexOf('async function renderMonitoringOlt('), app.indexOf('async function render(options'));
  assert.equal(entry.searchParams.get('ui'), revision);
  assert.equal(loader.match(/const version = '([^']+)'/)[1], revision);
  assert.match(loader, /script\.src = path \+ '\?ui=' \+ version/);
});
test('ticket center has its own role-gated navigation and reuses the lazy OLT workflow',()=>{
 const html=publicSource('index.html'),app=publicSource('app.js'),olt=publicSource('olt.js'),style=publicSource('styles.css');
 assert.match(html,/data-view="monitoringTickets">Tiket Layanan/);assert.match(app,/monitoringTickets: 'olt:tickets:read'/);assert.match(app,/state.view === 'monitoringTickets'\) await renderMonitoringOlt\('tickets'\)/);assert.match(style,/\[data-view="monitoringTickets"\]/);assert.doesNotMatch(olt,/\['tickets','Tiket Gangguan'\]|open-ticket-center|openTicketCenter|Lihat Tiket/);assert.match(olt,/ticketFilters/);assert.match(olt,/loadTicketRows/);
});

test('ONU lists open the first physical PON and stay bounded to eight for every vendor', () => {
  const source = publicSource('olt.js');
  const style = publicSource('olt.css');
  assert.doesNotMatch(source, /onuSlots|focusedOnu|data-onu-focus|olt-onu-grid|olt-onu-slot/);
  assert.match(source, /device\?\.ponOverview/);
  assert.match(source, /view\.pon=ports\[0\]\?\.ponKey\|\|''/);
  assert.match(source, /if\(!globalSearch&&!searching&&\(!ports\.length\|\|!allPons&&!view\.pon\)\)\{latestDetails=null;[\s\S]*?return;\}/);
  assert.match(source, /const searching=Boolean\(view\.search\.trim\(\)\),allPons=searching\|\|view\.allPons&&crossPonStates\.has\(view\.status\)/);
  assert.doesNotMatch(source, /id="oltLimit"/);
  assert.match(source, /crossPonStates\.has\(view\.status\)\?`<button[^`]+>Hasil Filter</);
  assert.match(source, /view\.deviceId=event\.target\.value;view\.pon='';view\.page=1;view\.limit=8/);
  assert.match(source, /view\.pon=button\.dataset\.pon;view\.allPons=!view\.pon&&crossPonStates\.has\(view\.status\);view\.page=1;view\.limit=8/);
  assert.doesNotMatch(style, /olt-onu-grid|olt-onu-slot|olt-onu-selected/);
  assert.match(source, /Registrasi ONU/);
  assert.doesNotMatch(source, />Tambah Modem</);
});

test('per-ONU profiles are lazy-loaded with shared-upload consent and packaged for installs and updates',()=>{
 const app=publicSource('app.js'),ui=publicSource('olt.js'),bandwidth=publicSource('olt-bandwidth.js');
 assert.match(app,/\['\/olt-bandwidth\.js', 'FakenetOltBandwidth'\]/);assert.match(ui,/FakenetOltBandwidth\.open/);
 assert.match(bandwidth,/profileMode: 'catalogue'/);assert.match(bandwidth,/profileMode: 'native'/);assert.match(bandwidth,/confirmSharedUpload/);assert.match(bandwidth,/allocation\.sharedUpload/);
 assert.doesNotMatch(bandwidth,/setTimeout|setInterval/);
 for(const file of[['install.sh'],['deploy','bin','fakenet-billing-update']])assert(sourceFile(...file).includes('public/olt-bandwidth.js'));
});

test('keeps the login viewport dark through bootstrap and authenticated app handoff', () => {
  const html = publicSource('index.html');
  const bootCss = publicSource('boot.css');
  const appCss = publicSource('styles.css');

  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /apple-mobile-web-app-status-bar-style" content="black-translucent"/);
  assert.match(bootCss, /html:has\(body\.is-bootstrap-login\)[\s\S]*?background:\s*#020a22/);
  assert.match(appCss, /html:has\(body\.is-login\)[\s\S]*?background:\s*#020a22/);
});

test('uses the compact navigation and bounded paging contract', () => {
  const html = publicSource('index.html');
  const appSource = publicSource('app.js');

  for (const group of ['main', 'customers', 'partners', 'radius', 'finance', 'monitoring', 'settings-menu', 'admin']) {
    assert.match(html, new RegExp(`data-nav-group="${group}"`));
  }
  assert.match(html, /class="nav-group nav-section"/);
  assert.match(html, /data-open-full-menu/);
  assert.match(html, /data-view="financeCash" data-related-views="externalIncomes,expenses,reportsTransactions,reportsFinanceRecap">Kas & Rekap/);
  assert.match(html, /data-related-views="reportsMonthlyBilling"/);
  assert.match(html, /data-view="billingSettings">Pengaturan Billing/);
  assert.doesNotMatch(html, /data-view="radiusSettings">Isolir Radius/);
  assert.doesNotMatch(html, /data-view="reportsInventoryStock">Stok Inventaris/);
  assert.equal((html.match(/class="bottom-item/g) || []).length, 5);
  assert.match(appSource, /const PAGER_LIMIT_OPTIONS = \[10, 25, 50, 100\]/);
  assert.match(appSource, /const MONITORING_MAP_CANVAS_THRESHOLD = 320/);
  assert.match(appSource, /async function addLeafletRowsInChunks/);
  assert.doesNotMatch(appSource, /const PAGER_LIMIT_OPTIONS = \[[^\]]*['"]all['"]/);
  assert.match(appSource, /mobile-card-table/);
  assert.match(appSource, /if \(!view \|\| !Object\.prototype\.hasOwnProperty\.call\(viewPermissions, view\)\) return false/);
});

test('opens mobile navigation as a bottom sheet instead of a side drawer', () => {
  const appSource = publicSource('app.js');
  const styles = publicSource('styles.css');

  assert.match(appSource, /document\.body\.classList\.add\('is-menu-full'\)/);
  assert.match(appSource, /new Set\(\['partners', 'monitoring', 'settings-menu', 'admin'\]\)/);
  assert.match(appSource, /function syncBottomNavigationState\(\)/);
  assert.match(appSource, /const sameGroupOpen = menuIsMobile\(\)/);
  assert.match(appSource, /const sameFullMenuOpen = menuIsMobile\(\)/);
  assert.match(styles, /body\.is-authenticated \.sidebar[\s\S]*?bottom:\s*calc\(82px \+ env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(styles, /body\.is-authenticated \.sidebar[\s\S]*?transform:\s*translateY\(calc\(100% \+ 110px\)\)/);
  assert.match(styles, /grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(styles, /body\.is-authenticated\.is-menu-open \.sidebar[\s\S]*?transform:\s*translateY\(0\)/);
  assert.match(styles, /body\.is-authenticated \.menu-backdrop[\s\S]*?inset:\s*0/);
  assert.match(styles, /body\.is-authenticated\.is-menu-open \.topbar,[\s\S]*?body\.is-authenticated\.is-menu-open \.content[\s\S]*?transform:\s*none/);
  assert.match(styles, /body\.is-authenticated \.sidebar \.nav-submenu[\s\S]*?display:\s*grid[\s\S]*?max-height:\s*none/);
  assert.match(styles, /body\.is-authenticated \.sidebar[\s\S]*?overflow-x:\s*hidden/);
  assert.match(styles, /body\.is-authenticated\.is-menu-full \.sidebar \.nav-section\[data-nav-group="admin"\]/);
  assert.match(styles, /\.bottom-item\.is-open::after/);
  assert.doesNotMatch(styles, /body\.is-authenticated \.sidebar[\s\S]*?translate3d\(calc\(-100%/);
  assert.match(styles, /Mobile compact summary blocks across pages - start/);
  assert.match(styles, /Inventory and network asset compact mobile cards - start/);
  assert.match(styles, /Global refresh action positioning - start/);
  assert.match(styles, /Tablet dashboard containment - start/);
  assert.match(styles, /Browser audit mobile containment - start/);
  assert.match(styles, /@media \(min-width: 761px\) and \(max-width: 900px\)[\s\S]*?\.dashboard-status-row,[\s\S]*?\.dashboard-radbill-lower-grid[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/);
});

test('keeps monitoring maps mobile-safe and lightweight for large datasets', () => {
  const appSource = publicSource('app.js');
  const styles = publicSource('styles.css');

  assert.match(appSource, /monitoringMapUseLightweightMode/);
  assert.match(appSource, /const lazyPopup = typeof popupHtml === 'function'/);
  assert.match(appSource, /mobileLightweightMap \? 40 : MONITORING_MAP_CHUNK_SIZE/);
  assert.match(appSource, /const listedCustomerLimit = compactMapList \? 24 : 80/);
  assert.match(appSource, /preferCanvas:\s*lightweightMap/);
  assert.match(appSource, /addLeafletRowsInChunks\(customerMarkers/);
  assert.match(appSource, /addLeafletRowsInChunks\(points/);
  assert.match(appSource, /fiberNetworkInteractionToggle/);
  assert.match(styles, /\.monitoring-map-toolbar \.filters[\s\S]*?display:\s*grid/);
  assert.match(styles, /\.monitoring-fiber-grid[\s\S]*?grid-template-columns:\s*minmax\(220px,\s*0\.74fr\)/);
  assert.match(styles, /\.monitoring-map-canvas[\s\S]*?height:\s*clamp\(420px,\s*58vh,\s*620px\)/);
});

test('keeps one monitoring map implementation and complete partner titles', () => {
  const appSource = publicSource('app.js');
  const functionNames = [...appSource.matchAll(/^(?:async )?function\s+([A-Za-z0-9_]+)/gm)].map((match) => match[1]);
  const duplicates = functionNames.filter((name, index) => functionNames.indexOf(name) !== index);

  assert.deepEqual([...new Set(duplicates)], []);
  for (const view of ['partnerCustomers', 'partnerPackages', 'partnerInvoices', 'partnerPayments', 'partnerPppoe', 'partnerRadius', 'partnerReports', 'partnerSettlement']) {
    assert.match(appSource, new RegExp(`${view}: 'Mitra`));
  }
});

test('assigns icons to every sidebar view and all partner navigation actions', () => {
  const html = publicSource('index.html');
  const styles = publicSource('styles.css');
  const sidebarViews = [...new Set([...html.matchAll(/data-view="([^"]+)"/g)].map((match) => match[1]))];

  sidebarViews.forEach((view) => {
    assert.match(styles, new RegExp(`\\[data-view=["']${view}["']\\][^{]*\\{[^}]*--menu-icon`), `missing icon for ${view}`);
  });
  for (const view of ['partnerReports', 'partnerCustomers', 'partnerInvoices', 'partnerSettlement', 'partnerPppoe', 'partnerPackages', 'partnerRadius', 'partnerPayments']) {
    assert.match(styles, new RegExp(`\\[data-partner-view=["']${view}["']\\][^{]*\\{[^}]*--menu-icon`), `missing partner icon for ${view}`);
  }
  assert.match(styles, /\.partner-compact-nav \[data-partner-view\]::before[\s\S]*?mask:\s*var\(--menu-icon\)/);
});

test('routes every partner menu and disposes old map instances during navigation', () => {
  const appSource = publicSource('app.js');

  assert.match(appSource, /cleanupLeafletMaps\(app\);[\s\S]*?const normalizedRenderView/);
  for (const view of ['partnerCustomers', 'partnerPackages', 'partnerInvoices', 'partnerPayments', 'partnerPppoe', 'partnerRadius']) {
    assert.match(appSource, new RegExp(`state\\.view === '${view}'`), `missing render route for ${view}`);
  }
  assert.match(appSource, /state\.view === 'partnerReports'\) await renderPartnerReport\('report'\)/);
  assert.match(appSource, /state\.view === 'partnerSettlement'\) await renderPartnerReport\('settlement'\)/);
});

test('uses a declared request key and server paging for online customer monitoring', () => {
  const appSource = publicSource('app.js');

  assert.match(appSource, /async function renderMonitoringCustomers[\s\S]*?const requestKey = JSON\.stringify\(requestParams\)/);
  assert.match(appSource, /monitoringCustomersRequestKey !== requestKey/);
  assert.match(appSource, /const endpoint = `\/api\/monitoring\/customers\?\$\{queryString\(requestParams\)\}`/);
  assert.match(appSource, /const serverPagination = payload\.pagination/);
  assert.match(appSource, /const serverRows = Array\.isArray\(payload\.rows\)/);
});

test('declares the billing row date before rendering customer invoices', () => {
  const appSource = publicSource('app.js');
  const styles = publicSource('styles.css');

  assert.match(appSource, /const dueDateLabel = dateText\(invoice\.dueDate \|\| invoice\.invoiceDate\) \|\| '-';[\s\S]*?const rowDateLabel = partnerPaymentView[\s\S]*?invoice\.paidAt \? dateTimeText\(invoice\.paidAt\) : '-'[\s\S]*?: dueDateLabel;/);
  assert.match(appSource, /<td class="nowrap">\$\{escapeHtml\(rowDateLabel\)\}<\/td>/);
  assert.match(styles, /\.monitoring-billing-view \.billing-table\s*\{\s*min-width:\s*1080px/);
  assert.match(styles, /@media \(min-width: 761px\)[\s\S]*?\.monitoring-billing-view \.billing-action-button[\s\S]*?width:\s*30px/);
  assert.match(styles, /\.report-combined-tabs > div:first-child[\s\S]*?overflow:\s*visible[\s\S]*?width:\s*100%/);
});

test('keeps public security responses minimal and protected', () => {
  const serverSource = sourceFile('src', 'server.js');
  const subwebSource = sourceFile('src', 'subweb-server.js');

  assert.match(serverSource, /pathname === '\/api\/health'[\s\S]*?sendJson\(res, 200, \{ ok: true \}\)/);
  assert.match(serverSource, /function validateCsrfRequest\(/);
  assert.match(serverSource, /auth\.validateCsrfToken\(req, csrfHeaderValue\(req\)\)/);
  assert.match(serverSource, /if \(!validateCsrfRequest\(req, res, pathname\)\) return/);
  assert.doesNotMatch(serverSource, /endpoint:\s*'payment-gateway-webhook'/);
  assert.doesNotMatch(serverSource, /callbackUrl:\s*data\.settings\?\.paymentGateway/);
  for (const header of ['X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy']) {
    assert.match(serverSource, new RegExp(header));
    assert.match(subwebSource, new RegExp(header));
  }
  assert.match(serverSource, /sendJson\(res, 500, \{ error: 'Server error' \}\)/);
  assert.match(subwebSource, /sendJson\(res, 500, \{ ok: false, error: 'Subweb error' \}\)/);
});

test('trusts forwarding headers only from local or marked internal proxies', () => {
  const {
    requestClientIp,
    requestIsHttps,
    requestOrigin
  } = require('../src/server').__test;
  const cloudflareRequest = {
    headers: {
      host: '127.0.0.1:8891',
      'x-forwarded-host': 'billing.example.net',
      'x-forwarded-proto': 'https',
      'cf-ray': 'test-ray',
      'cf-connecting-ip': '203.0.113.20'
    },
    socket: { remoteAddress: '127.0.0.1', encrypted: false }
  };
  assert.equal(requestClientIp(cloudflareRequest), '203.0.113.20');
  assert.equal(requestIsHttps(cloudflareRequest), true);
  assert.equal(requestOrigin(cloudflareRequest), 'https://billing.example.net');

  const privateCloudflareRequest = {
    ...cloudflareRequest,
    socket: { remoteAddress: '172.18.0.4', encrypted: false }
  };
  assert.equal(requestClientIp(privateCloudflareRequest), '203.0.113.20');
  assert.equal(requestIsHttps(privateCloudflareRequest), true);
  assert.equal(requestOrigin(privateCloudflareRequest), 'https://billing.example.net');

  const spoofedDirectRequest = {
    headers: {
      host: 'billing.example.net',
      'x-forwarded-host': 'attacker.example',
      'x-forwarded-proto': 'https',
      'cf-ray': 'spoofed-ray',
      'cf-connecting-ip': '198.51.100.9'
    },
    socket: { remoteAddress: '198.51.100.40', encrypted: false }
  };
  assert.equal(requestClientIp(spoofedDirectRequest), '198.51.100.40');
  assert.equal(requestIsHttps(spoofedDirectRequest), false);
  assert.equal(requestOrigin(spoofedDirectRequest), 'http://billing.example.net');
});

test('limits repeated public voucher orders by phone', () => {
  const { publicVoucherOrderRateLimit } = require('../src/server').__test;
  const request = { headers: {}, socket: { remoteAddress: '198.51.100.41' } };
  for (let index = 0; index < 6; index += 1) {
    assert.equal(publicVoucherOrderRateLimit(request, '081234567890').allowed, true);
  }
  assert.equal(publicVoucherOrderRateLimit(request, '081234567890').allowed, false);
});

test('does not share WifiKu OTP cooldown between customers behind one IP', () => {
  const { wifiKuOtpRateLimit } = require('../src/server').__test;
  const request = { headers: {}, socket: { remoteAddress: '198.51.100.88' } };
  assert.equal(wifiKuOtpRateLimit(request, '081200000001').allowed, true);
  assert.equal(wifiKuOtpRateLimit(request, '081200000002').allowed, true);
  const repeatedPhone = wifiKuOtpRateLimit(request, '081200000001');
  assert.equal(repeatedPhone.allowed, false);
  assert.ok(repeatedPhone.waitSeconds > 0);
});

test('keeps WifiKu OTP optional and bypasses its limiter for direct login mode', () => {
  const { createDefaultStore } = require('../src/store');
  const { sanitizeWifiKuSettings, wifiKuSettings } = require('../src/server').__test;
  assert.equal(createDefaultStore().settings.wifiKu.requireOtp, false);
  const disabled = sanitizeWifiKuSettings({ requireOtp: false }, { requireOtp: true });
  const enabled = sanitizeWifiKuSettings({ requireOtp: true }, disabled);
  assert.equal(wifiKuSettings({ settings: { wifiKu: disabled } }).requireOtp, false);
  assert.equal(wifiKuSettings({ settings: { wifiKu: enabled } }).requireOtp, true);

  const serverSource = sourceFile('src', 'server.js');
  const routeStart = serverSource.indexOf("pathname === '/api/public/wifiku/request-otp'");
  const routeEnd = serverSource.indexOf("pathname === '/api/public/wifiku/login'", routeStart);
  const requestRoute = serverSource.slice(routeStart, routeEnd);
  assert.ok(requestRoute.indexOf('if (!settings.requireOtp)') >= 0);
  assert.ok(requestRoute.indexOf('if (!settings.requireOtp)') < requestRoute.indexOf('wifiKuOtpRateLimit(req, phone)'));
});

test('keeps ONT WiFi passwords out of the regular WifiKu portal payload', () => {
  const { genieAcsDeviceWithoutWifiPasswords } = require('../src/server').__test;
  const sanitized = genieAcsDeviceWithoutWifiPasswords({
    id: 'onu-1',
    wifiNetworks: [{ ssid: 'Rumah', password: 'sangat-rahasia', passwordParameter: 'wifi.password' }]
  });

  assert.equal(sanitized.wifiNetworks[0].password, undefined);
  assert.equal(sanitized.wifiNetworks[0].ssid, 'Rumah');
  assert.equal(sanitized.wifiNetworks[0].passwordParameter, 'wifi.password');
});

test('hides WifiKu 5 GHz client details when the modem has no 5 GHz network', () => {
  const wifiKuSource = publicSource('wifiku.js');
  assert.match(wifiKuSource, /if \(wifiNetworkAvailable\(device, '5g'\)\) return rows/);
  assert.match(wifiKuSource, /counts\.hasWifi5 \? `<span>5G/);
  assert.match(wifiKuSource, /hasWifi5\s*\? `2\.4G \$\{clients\.count24\} \/ 5G/);
});

test('keeps GenieACS list compact and loads recent activation data lazily', () => {
  const appSource = publicSource('app.js');
  assert.doesNotMatch(appSource, /genieClientBreakdown\(row\)/);
  assert.match(appSource, /const recentRequest = \(options\.refresh/);
  assert.match(appSource, /Memuat antrian aktivasi/);
  assert.match(appSource, /\/api\/genieacs\/devices\/client-counts/);
  assert.match(appSource, /data-genie-client-id/);
  assert.match(appSource, /row\.clientCountAccurate === true/);
});

test('keeps the PPP delete reason body for single-user removals', () => {
  const serverSource = sourceFile('src', 'server.js');
  const routeStart = serverSource.indexOf('const radiusPppUserMatch = pathname.match');
  const routeEnd = serverSource.indexOf('const radiusPppProfileMatch = pathname.match', routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart, 'PPP user route was not found');

  const routeSource = serverSource.slice(routeStart, routeEnd);
  assert.match(routeSource, /const payload = await readBody\(req\)/);
  assert.doesNotMatch(routeSource, /method === 'DELETE' \? \{\}/);
});

test('keeps only one submit status across repeated modal openings', () => {
  const appSource = publicSource('app.js');
  const openModalStart = appSource.indexOf('function openModal(title, body, onSubmit)');
  const openModalEnd = appSource.indexOf("modal?.addEventListener('close'", openModalStart);
  assert.ok(openModalStart >= 0 && openModalEnd > openModalStart, 'openModal implementation was not found');

  const openModalSource = appSource.slice(openModalStart, openModalEnd);
  assert.match(openModalSource, /form\.querySelectorAll\(':scope > \.modal-submit-status'\)\.forEach\(\(status\) => status\.remove\(\)\)/);
  assert.match(openModalSource, /finally \{[\s\S]*?setSubmitStatus\(''\)/);
  assert.doesNotMatch(openModalSource, /if \(modal\.open\) setSubmitStatus\(''\)/);
});

test('protects new public voucher status links with an access token', () => {
  const { hotspotVoucherOrderPublicAccessAllowed } = require('../src/server').__test;
  assert.equal(hotspotVoucherOrderPublicAccessAllowed({ reference: 'legacy-order' }, new URL('https://billing.example/status')), true);
  assert.equal(hotspotVoucherOrderPublicAccessAllowed(
    { publicAccessToken: 'valid-token' },
    new URL('https://billing.example/status?access_token=valid-token')
  ), true);
  assert.equal(hotspotVoucherOrderPublicAccessAllowed(
    { publicAccessToken: 'valid-token' },
    new URL('https://billing.example/status?access_token=invalid-token')
  ), false);

  const voucherSource = publicSource('hotspot-voucher.js');
  assert.match(voucherSource, /result\.order\?\.id \|\| result\.order\?\.reference/);
  assert.match(voucherSource, /access_token:\s*voucherOrderAccessToken/);
  assert.match(voucherSource, /\?access_token=\$\{encodeURIComponent\(voucherOrderAccessToken\)\}/);
});

test('keeps runtime secrets and updater backups root-only', () => {
  const installer = sourceFile('install.sh');
  const updater = sourceFile('deploy', 'bin', 'fakenet-billing-update');
  const storeSource = sourceFile('src', 'store.js');

  assert.match(installer, /chmod 600 \"\$file\"/);
  assert.match(installer, /APP_ADMIN_PASSWORD \"\$app_admin_password\"/);
  assert.match(installer, /APP_ADMIN_NAME '\"Admin Billing\"'/);
  assert.match(updater, /umask 077/);
  assert.match(updater, /chmod 600 \"\$backup_file\"/);
  assert.match(updater, /normalize_spaced_env_value APP_ADMIN_NAME/);
  assert.match(storeSource, /writeFile\(tempPath,[\s\S]*?\{ mode: 0o600 \}\)/);
});

test('does not report an update as successful when GenieACS parameter sync fails', () => {
  const installer = sourceFile('install.sh');
  const updater = sourceFile('deploy', 'bin', 'fakenet-billing-update');

  for (const source of [installer, updater]) {
    assert.match(source, /for attempt in 1 2 3/);
    assert.match(source, /sinkron Virtual Parameters GenieACS gagal setelah 3 percobaan/);
    assert.doesNotMatch(source, /node "\$bootstrap" \|\| echo "Peringatan: sinkron Virtual Parameters/);
  }
  assert.match(installer, /bootstrap GenieACS gagal setelah .* instalasi dihentikan/);
  assert.match(updater, /SKIP_GENIEACS_SYNC=1/);
  assert.doesNotMatch(updater, /bash "\$APP_DIR\/install\.sh" repair \|\| true/);
});

test('backs up and preserves existing GenieACS configuration during updates', () => {
  const bootstrap = sourceFile('deploy', 'genieacs', 'bootstrap.js');
  const updater = sourceFile('deploy', 'bin', 'fakenet-billing-update');

  assert.match(updater, /for resource in virtualParameters presets provisions config/);
  assert.match(updater, /device-virtual-parameters\.json/);
  assert.match(updater, /devices\/\?projection=_id,VirtualParameters/);
  assert.match(bootstrap, /unmanagedMissing/);
  assert.match(bootstrap, /unmanagedChanged/);
  assert.match(bootstrap, /installVirtualParametersViaNbi/);
  assert.doesNotMatch(bootstrap, /GENIEACS_LEGACY_CLEANUP/);
  const installer = sourceFile('install.sh');
  const detection = installer.slice(
    installer.indexOf('external_genieacs_detected()'),
    installer.indexOf('cleanup_fakenet_genieacs_services()')
  );
  assert.match(detection, /external_genieacs_unit_exists && return 0/);
  assert.match(detection, /fakenet_genieacs_unit_exists && return 1/);
});

test('keeps safe performance contracts for dashboard and hot queries', () => {
  const appSource = publicSource('app.js');
  const serverSource = sourceFile('src', 'server.js');
  const storeSource = sourceFile('src', 'store.js');

  assert.match(appSource, /function scheduleDashboardExtraPanels/);
  assert.match(appSource, /requestIdleCallback\(run, \{ timeout: 700 \}\)/);
  assert.match(appSource, /cancelDashboardExtraPanelsWork\(\)/);
  assert.match(appSource, /scheduleDashboardExtraPanels\(renderToken, canViewFinance, canViewActivity\)/);
  assert.match(serverSource, /DASHBOARD_RUNTIME_CACHE_TTL_SECONDS[\s\S]*?\|\| 30/);
  assert.match(serverSource, /REPORT_RUNTIME_CACHE_TTL_SECONDS[\s\S]*?\|\| 90/);
  assert.match(serverSource, /SEARCH_RUNTIME_CACHE_TTL_SECONDS[\s\S]*?\|\| 35/);
  for (const indexName of [
    'app_customers_status_created_json_idx',
    'app_invoices_period_status_json_idx',
    'app_payments_status_paid_at_json_idx',
    'app_wa_messages_status_created_json_idx',
    'app_activity_type_at_json_idx'
  ]) {
    assert.match(storeSource, new RegExp(indexName));
  }
});
