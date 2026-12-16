'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const auth = require('../src/auth');
const { createGatewayRecovery, restartLocalGateway, createGatewaySetupAccess } = require('../src/whatsapp-recovery');
const settings = { baseUrl: 'http://127.0.0.1:8895', sender: 'default' };

function harness(initial = 'STARTING', overrides = {}) {
  let clock = 1000000;
  const state = { status: initial, sessionCalls: 0, serviceCalls: 0, audits: [] };
  const recovery = createGatewayRecovery({
    keyFor: value => value.baseUrl,
    getStatus: async () => ({ status: state.status }),
    connectSession: async () => { state.sessionCalls++; },
    restartService: async () => { state.serviceCalls++; state.status = 'WORKING'; },
    isConnected: value => value?.status === 'WORKING',
    needsQr: value => value?.status === 'SCAN_QR_CODE',
    onFinished: async (result, actor) => state.audits.push({ result, actor }),
    now: () => clock,
    wait: async ms => { clock += ms; },
    sessionWaitMs: 3000,
    serviceWaitMs: 3000,
    pollMs: 1000,
    ...overrides
  });
  return { state, recovery, advance: ms => { clock += ms; } };
}

test('UI recovery never restarts an online or QR-ready gateway', async () => {
  for (const status of ['WORKING', 'SCAN_QR_CODE']) {
    const { state, recovery } = harness(status);
    assert.equal(recovery.start(settings).accepted, true);
    await recovery.waitForIdle(settings);
    assert.equal(recovery.status(settings).phase, status === 'WORKING' ? 'connected' : 'qr');
    assert.equal(state.sessionCalls + state.serviceCalls, 0);
    assert.equal(recovery.status(settings).retryAfterSeconds, 0);
  }
});

test('setup tokens expire, bind to the login and connection, and never enable the gateway', () => {
  let now=0;
  const setup=createGatewaySetupAccess({now:()=>now,ttlMs:100});
  const config={enabled:false,...settings},before=structuredClone(config);
  const token=setup.issue('owner',config);
  assert(setup.allows('owner',token,config));
  assert(!setup.allows('other',token,config));
  assert(!setup.allows('owner','a'.repeat(43),config));
  assert(!setup.allows('owner','é'.repeat(43),config));
  assert(!setup.allows('owner',token,{...config,sender:'other'}));
  assert(!setup.allows('owner',token,{...config,enabledSince:'new'}));
  assert.deepEqual(config,before);
  now=100;assert(!setup.allows('owner',token,config));
  const next=setup.issue('owner',config);setup.revoke('owner');assert(!setup.allows('owner',next,config));
});

test('setup grants are memory-bounded and repeated setup invalidates the previous token', () => {
  const setup=createGatewaySetupAccess();
  const token=setup.issue('owner',settings),next=setup.issue('owner',settings);
  assert(!setup.allows('owner',token,settings));assert(setup.allows('owner',next,settings));
  for(let i=0;i<199;i++)setup.issue('user-'+i,settings);
  assert.throws(()=>setup.issue('full',settings),/penuh/);
});

test('a QR status with an unavailable image escalates once and verifies the image after recovery', async () => {
  let available=false;
  const {state,recovery}=harness('SCAN_QR_CODE',{
    qrReady:async()=>available,
    restartService:async()=>{state.serviceCalls++;available=true;}
  });
  recovery.start(settings);
  await recovery.waitForIdle(settings);
  assert.equal(state.sessionCalls,1);assert.equal(state.serviceCalls,1);
  assert.equal(recovery.status(settings).phase,'qr');
  assert.equal(recovery.start(settings).phase,'cooldown');
});

test('an invalid QR never reports readiness and exits with a bounded failure', async () => {
  const {state,recovery}=harness('SCAN_QR_CODE',{qrReady:async()=>false,restartService:async()=>{state.serviceCalls++;}});
  recovery.start(settings);await recovery.waitForIdle(settings);
  assert.equal(recovery.status(settings).phase,'failed');assert.equal(state.serviceCalls,1);
});

test('QR access errors do not restart the service', async () => {
  const {state,recovery}=harness('SCAN_QR_CODE',{qrReady:async()=>{throw Object.assign(Error('private'),{status:403});}});
  recovery.start(settings);await recovery.waitForIdle(settings);
  assert.equal(recovery.status(settings).phase,'failed');assert.match(recovery.status(settings).error,/Akses gateway ditolak/);
  assert.equal(state.serviceCalls+state.sessionCalls,0);
});

test('revoking setup or disabling the gateway cancels recovery before restarting services', async () => {
  let checks=0;
  const {state,recovery}=harness('STARTING',{authorize:async()=>++checks<3});
  recovery.start(settings);await recovery.waitForIdle(settings);
  assert.equal(recovery.status(settings).phase,'failed');
  assert.match(recovery.status(settings).error,/dibatalkan/);assert.equal(state.serviceCalls,0);
});

test('UI recovery first reconnects session without restarting the service', async () => {
  const { state, recovery } = harness('STOPPED', {
    connectSession: async () => { state.sessionCalls++; state.status = 'WORKING'; }
  });
  recovery.start(settings, { id: 'user-finance', name: 'Keuangan' });
  await recovery.waitForIdle(settings);
  assert.equal(state.sessionCalls, 1);
  assert.equal(state.serviceCalls, 0);
  assert.equal(recovery.status(settings).phase, 'connected');
  assert.equal(state.audits.length, 1);
  assert.equal(state.audits[0].actor.id, 'user-finance');
});

test('a stuck browser restarts only the gateway once then becomes connected', async () => {
  const { state, recovery } = harness();
  recovery.start(settings);
  await recovery.waitForIdle(settings);
  assert.equal(state.sessionCalls, 1);
  assert.equal(state.serviceCalls, 1);
  assert.equal(recovery.status(settings).serviceRestarted, true);
  assert.equal(recovery.status(settings).phase, 'connected');
});

test('QR is returned only when pairing is needed without a service restart', async () => {
  const { state, recovery } = harness('STOPPED', {
    connectSession: async () => { state.status = 'SCAN_QR_CODE'; }
  });
  recovery.start(settings);
  await recovery.waitForIdle(settings);
  assert.equal(recovery.status(settings).phase, 'qr');
  assert.equal(state.serviceCalls, 0);
});

test('concurrent clicks share one recovery and cooldown blocks repeat restarts', async () => {
  const { state, recovery, advance } = harness();
  const attempts = Array.from({ length: 20 }, () => recovery.start(settings));
  assert.equal(attempts.filter(result => result.accepted).length, 1);
  await recovery.waitForIdle(settings);
  assert.equal(recovery.start(settings).accepted, false);
  assert.equal(recovery.start(settings).phase, 'cooldown');
  assert.equal(recovery.start(settings).status, null);
  assert.equal(state.serviceCalls, 1);
  advance(300000);
  state.status = 'STARTING';
  assert.equal(recovery.start(settings).accepted, true);
  await recovery.waitForIdle(settings);
  assert.equal(state.serviceCalls, 2);
});

test('gateway authentication errors never restart the service or retry continuously', async () => {
  const { state, recovery } = harness('STARTING', {
    getStatus: async () => { throw Object.assign(new Error('sensitive provider detail'), { status: 401 }); }
  });
  recovery.start(settings);
  await recovery.waitForIdle(settings);
  assert.equal(state.sessionCalls + state.serviceCalls, 0);
  assert.equal(recovery.status(settings).phase, 'failed');
  assert.match(recovery.status(settings).error, /Akses gateway ditolak/);
  assert.equal(recovery.start(settings).accepted, false);
});

test('closing a pairing popup does not impose a restart cooldown on reopening QR', async () => {
  const { state, recovery } = harness('STOPPED', {
    connectSession: async () => { state.sessionCalls++; state.status = 'SCAN_QR_CODE'; }
  });
  recovery.start(settings);
  await recovery.waitForIdle(settings);
  assert.equal(recovery.start(settings).accepted, true);
  await recovery.waitForIdle(settings);
  assert.equal(recovery.status(settings).phase, 'qr');
  assert.equal(state.sessionCalls, 1);
  assert.equal(state.serviceCalls, 0);
});

test('unreachable gateway can recover through the local service', async () => {
  const { state, recovery } = harness('STOPPED', {
    getStatus: async () => {
      if (!state.serviceCalls) throw new Error('fetch failed');
      return { status: 'WORKING' };
    },
    connectSession: async () => { throw new Error('fetch failed'); }
  });
  recovery.start(settings);
  await recovery.waitForIdle(settings);
  assert.equal(state.serviceCalls, 1);
  assert.equal(recovery.status(settings).phase, 'connected');
});

test('service errors are sanitized and do not start an endless recovery loop', async () => {
  const { state, recovery } = harness('STARTING', {
    restartService: async () => { state.serviceCalls++; throw new Error('/private/path SECRET'); }
  });
  recovery.start(settings);
  await recovery.waitForIdle(settings);
  assert.equal(state.serviceCalls, 1);
  assert.equal(recovery.status(settings).phase, 'failed');
  assert.doesNotMatch(recovery.status(settings).error, /SECRET|private/);
  assert.equal(recovery.start(settings).accepted, false);
});

test('a permanently disconnected gateway exits within bounded polling', async () => {
  const { state, recovery } = harness('STARTING', {
    restartService: async () => { state.serviceCalls++; }
  });
  recovery.start(settings);
  await recovery.waitForIdle(settings);
  assert.equal(recovery.status(settings).running, false);
  assert.equal(recovery.status(settings).phase, 'failed');
  assert.equal(state.serviceCalls, 1);
  assert.equal(state.audits.length, 1);
});

test('service recovery uses a fixed executable and service without a shell', async () => {
  const calls = [];
  await restartLocalGateway(settings.baseUrl, async (...args) => calls.push(args));
  assert.deepEqual(calls[0].slice(0, 2), ['/usr/bin/systemctl', ['restart', '--no-block', 'fakenet-billing-waha.service']]);
  assert.equal(calls[0][2].shell, undefined);
});

test('remote gateways and credential URLs cannot trigger a local service restart', async () => {
  let calls = 0;
  for (const url of ['http://gateway.example.test:8895', 'http://127.0.0.1.evil.test', 'ftp://127.0.0.1', 'http://user:pass@localhost:8895']) {
    await assert.rejects(restartLocalGateway(url, async () => { calls++; }));
  }
  assert.equal(calls, 0);
});

test('secretary shares admin management and recovery while other role boundaries remain unchanged', () => {
  const roles = Object.fromEntries(auth.publicRoles().map(role => [role.value, role.permissions]));
  for (const role of ['admin', 'owner', 'finance', 'secretary']) assert.ok(roles[role].includes('wa-gateway:recover'));
  assert.equal(roles.secretary.includes('wa-gateway:manage'), true);
  for (const role of ['technician', 'collector', 'reseller_voucher', 'viewer']) assert.equal(roles[role].includes('wa-gateway:recover'), false);
  const server = fs.readFileSync(path.join(__dirname, '..', 'src/server.js'), 'utf8');
  const section = server.slice(server.indexOf("if (pathname.startsWith('/api/wa-gateway/waha/'))"), server.indexOf("if (method === 'GET' && pathname === '/api/payment-gateway')"));
  assert.match(section, /requireAnyPermission\(req, res, \['wa-gateway:manage', 'wa-gateway:recover'\]\)/);
  assert.match(section, /: await requirePermission\(req, res, 'wa-gateway:manage'\)/);
  assert.doesNotMatch(section.slice(section.indexOf("pathname === '/api/wa-gateway/waha/recover'"), section.indexOf("pathname === '/api/wa-gateway/waha/start'")), /wahaLogoutSession|wahaDeleteSession/);
});

test('automatic recovery is disabled for disabled or remote gateways', async () => {
  let checks = 0;
  const { recovery } = harness('FAILED', { getStatus: async () => { checks++; return { status: 'FAILED' }; } });
  await recovery.observe({ ...settings, enabled: false });
  await recovery.observe({ ...settings, enabled: true, baseUrl: 'http://gateway.example.test:8895' });
  assert.equal(checks, 0);
});

test('automatic checks are single-flight and restart only after repeated failures', async () => {
  let checks = 0;
  const { recovery, state, advance } = harness('FAILED', {
    getStatus: async () => { checks++; return { status: state.status }; }
  });
  const enabled = { ...settings, enabled: true };
  const first = await recovery.observe(enabled);
  assert.equal(first.observing, true);
  await Promise.all(Array.from({ length: 20 }, () => recovery.observe(enabled)));
  assert.equal(checks, 1);
  assert.equal(state.sessionCalls, 0);
  advance(60000);
  assert.equal((await recovery.observe(enabled)).accepted, true);
  await recovery.waitForIdle(enabled);
  assert.equal(state.serviceCalls, 1);
  assert.equal(recovery.status(enabled).phase, 'connected');
});

test('automatic recovery leaves online and waiting-for-QR sessions alone', async () => {
  for (const status of ['WORKING', 'SCAN_QR_CODE']) {
    const { recovery, state, advance } = harness(status);
    for (let i = 0; i < 5; i++) {
      assert.equal((await recovery.observe({ ...settings, enabled: true })).ready, true);
      advance(60000);
    }
    assert.equal(state.sessionCalls + state.serviceCalls, 0);
  }
});

test('automatic recovery checks QR image readiness before declaring the gateway ready', async () => {
  let available = false;
  const { recovery, state, advance } = harness('SCAN_QR_CODE', {
    qrReady: async () => available,
    restartService: async () => { state.serviceCalls++; available = true; }
  });
  const enabled = { ...settings, enabled: true };
  assert.equal((await recovery.observe(enabled)).observing, true);
  advance(60000);
  assert.equal((await recovery.observe(enabled)).accepted, true);
  await recovery.waitForIdle(enabled);
  assert.equal(state.serviceCalls, 1);
  assert.equal(recovery.status(enabled).phase, 'qr');
  advance(60000);
  assert.equal((await recovery.observe(enabled)).ready, true);
  assert.equal(state.serviceCalls, 1);
});

test('QR authentication failures never cause automatic service restarts', async () => {
  const { recovery, state, advance } = harness('SCAN_QR_CODE', {
    qrReady: async () => { throw Object.assign(Error('private token'), { status: 403 }); }
  });
  for (let i = 0; i < 3; i++) {
    assert.equal((await recovery.observe({ ...settings, enabled: true })).reason, 'authentication');
    advance(60000);
  }
  assert.equal(state.serviceCalls + state.sessionCalls, 0);
});

test('the visible gateway panel keeps polling during automatic recovery and stops when detached', async () => {
  const script = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const code = script.slice(script.indexOf('function watchWaGatewayStatus('), script.indexOf('function bindWaConnectionActions('));
  const panel = { isConnected: true, querySelector: () => ({ getAttribute: () => 'true' }) };
  let tick, refreshes = 0, cleared = 0;
  const listeners = new Map();
  const sandbox = {
    document: { hidden: false, getElementById: () => panel, addEventListener: (key, fn) => listeners.set(key, fn), removeEventListener: key => listeners.delete(key) },
    window: { addEventListener: (key, fn) => listeners.set(key, fn), removeEventListener: key => listeners.delete(key) },
    setInterval: fn => { tick = fn; return 1; }, clearInterval: () => { cleared++; }
  };
  require('node:vm').runInNewContext(code + ';watchWaGatewayStatus(async () => { refreshes++; });', { ...sandbox, get refreshes() { return refreshes; }, set refreshes(value) { refreshes = value; } });
  await tick(); assert.equal(refreshes, 1);
  panel.isConnected = false; await tick();
  assert.equal(refreshes, 1); assert.equal(cleared, 1); assert.equal(listeners.size, 0);
});

test('recovery stops after gateway credentials or activation change, including automatic recovery', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/server.js'), 'utf8');
  const start = source.indexOf('  authorize: async (settings, actor) => {', source.indexOf('const waGatewayRecovery ='));
  const end = source.indexOf('\n  onFinished:', start);
  const code = '({' + source.slice(start, end) + '}).authorize';
  const original = { ...settings, enabled: true, token: 'old-token', enabledSince: '2026-12-16T08:00:00Z' };
  let current = { ...original };
  const authorize = require('node:vm').runInNewContext(code, {
    loadStore: async () => current, waConnectionSettings: data => data,
    wahaBaseUrl: settings => settings.baseUrl, wahaSessionName: settings => settings.sender,
    auth: { requestUser: () => ({ id: 'admin' }), hasPermission: () => true },
    waSetupAllowed: () => false
  });
  for (const actor of [{ request: {} }, { username: 'wa-auto-recovery' }]) {
    current = { ...original }; assert.equal(await authorize(original, actor), true);
    current = { ...original, token: 'new-token' }; assert.equal(await authorize(original, actor), false);
    current = { ...original, enabledSince: '2026-12-16T09:00:00Z' }; assert.equal(await authorize(original, actor), false);
    current = { ...original, enabled: false }; assert.equal(await authorize(original, actor), false);
  }
});

test('saving template edits never submits stale activation, connection, schedule or unrelated templates', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const start = source.indexOf('function openWaGatewayTemplatesModal('), end = source.indexOf('function waBroadcastModalBody(', start);
  let submit; const requests = [];
  const definitions = [{ key: 'invoiceIssued', label: 'Tagihan' }];
  const sandbox = {
    WA_BILLING_TEMPLATE_DEFINITIONS: definitions, WA_INVOICE_VARIABLES: [],
    waGatewayTemplateModalBody: () => '', openModal: (title, body, fn) => { submit = fn; },
    modalBody: { querySelector: () => null, querySelectorAll: () => [] },
    api: async (url, options) => requests.push({ url, body: JSON.parse(options.body) }),
    setToast: () => {}, renderWaGateway: () => {}
  };
  const context = require('node:vm').createContext(sandbox);
  require('node:vm').runInContext(source.slice(start, end), context);
  context.openWaGatewayTemplatesModal({ enabled: false, provider: 'waha', quietStart: '08:00', templates: { invoiceIssued: 'old', voucherIssued: 'old-voucher' } });
  await submit({ invoiceIssued: 'new' });
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [{ url: '/api/wa-gateway', body: { templates: { invoiceIssued: 'new' } } }]);
});

test('normal startup gets a two-minute grace before automatic recovery', async () => {
  const { recovery, state, advance } = harness('STARTING');
  const enabled = { ...settings, enabled: true };
  await recovery.observe(enabled);
  advance(60000);
  assert.equal((await recovery.observe(enabled)).observing, true);
  assert.equal(state.sessionCalls, 0);
  advance(60000);
  assert.equal((await recovery.observe(enabled)).accepted, true);
  await recovery.waitForIdle(enabled);
  assert.equal(state.serviceCalls, 1);
});

test('automatic recovery respects the manual recovery cooldown after failure', async () => {
  const { recovery, state, advance } = harness('FAILED', { restartService: async () => { state.serviceCalls++; } });
  const enabled = { ...settings, enabled: true };
  await recovery.observe(enabled);
  advance(60000);
  await recovery.observe(enabled);
  await recovery.waitForIdle(enabled);
  advance(60000);
  assert.equal((await recovery.observe(enabled)).accepted, false);
  assert.equal(state.serviceCalls, 1);
});

test('bad gateway credentials do not trigger automatic session or service restarts', async () => {
  const { recovery, state, advance } = harness('FAILED', {
    getStatus: async () => { throw Object.assign(new Error('secret'), { status: 403 }); }
  });
  for (let i = 0; i < 3; i++) {
    assert.equal((await recovery.observe({ ...settings, enabled: true })).reason, 'authentication');
    advance(60000);
  }
  assert.equal(state.sessionCalls + state.serviceCalls, 0);
});

test('automatic recovery is checked by the existing sender and never starts another timer', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'src/server.js'), 'utf8');
  const sender = server.slice(server.indexOf('async function runWaGatewaySender'), server.indexOf('async function runWaGatewaySender') + 1300);
  assert.match(sender, /if \(settings.enabled !== true \|\| provider !== 'waha'\) return [^;]+;\s+await waGatewayRecovery\.observe/);
  const module = fs.readFileSync(path.join(__dirname, '..', 'src/whatsapp-recovery.js'), 'utf8');
  assert.doesNotMatch(module, /setInterval|logout|method:\s*['"]DELETE/);
});
