'use strict';
const fs = require('node:fs'), path = require('node:path');
const test = require('node:test'), assert = require('node:assert/strict');
const genie = require('../src/genieacs');
const root = path.join(__dirname, '..');
const source = name => fs.readFileSync(path.join(root, 'deploy/genieacs/virtual-parameters', `${name}.js`), 'utf8');
const serialSource = source('getSerialNumber'), ipSource = source('IPTR069');
function evaluate(script, values) {
  let commits = 0;
  const reads = [];
  const result = new Function('declare', 'commit', 'args', script)((parameter, freshness, write) => {
    assert.equal(write, undefined, 'Identity VPs must never write CPE parameters');
    reads.push({ parameter, freshness });
    const issued = commits;
    if (freshness.path) {
      const matcher = new RegExp('^' + parameter.split('.').map(part => part === '*' ? '[^.]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\.') + '$');
      const paths = Object.keys(values).filter(key => matcher.test(key));
      return { [Symbol.iterator]: function* () {
        assert(commits > issued, 'Path declarations must be committed first');
        for (const key of paths) yield { path: key };
      } };
    }
    assert.equal(freshness.value, 1, 'Only epoch-cached parameter reads are allowed');
    assert(parameter === 'DeviceID.SerialNumber' || Object.hasOwn(values, parameter), `Do not query unsupported leaves: ${parameter}`);
    return { path: parameter, get value() {
      assert(commits > issued, 'Value declarations must be committed first');
      return [values[parameter] ?? ''];
    } };
  }, () => { commits++; }, [{}, { value: ['ignored-readonly-write'] }]);
  return { value: result.value[0], reads, commits, writable: result.writable };
}
function makeDevice(values, serial) {
  const doc = { _id: '00259E-MODEL-' + serial, _deviceId: { _SerialNumber: serial } };
  for (const [parameter, value] of Object.entries(values)) {
    let node = doc;
    const keys = parameter.split('.');
    for (const key of keys.slice(0, -1)) node = node[key] ||= {};
    node[keys.at(-1)] = { _value: value };
  }
  return doc;
}
function bootstrapFunction(name, argument) {
  const key = { serialText: 'getSerialNumber', managementIp: 'IPTR069' }[name];
  assert(key, 'Select a bundled identity reader');
  const doc = name === 'serialText' ? makeDevice({}, argument) : argument;
  const before = JSON.stringify(doc);
  const result = require('../deploy/genieacs/bootstrap').evaluateCachedVirtualParameters(doc, [{ name: key, script: source(key) }]);
  assert.deepEqual(result.errors, []);
  assert.equal(JSON.stringify(doc), before, 'Installer identity readers must not alter native CPE data');
  const value = result.set['VirtualParameters.' + key] || doc.VirtualParameters?.[key];
  assert(value, 'Identity reader must return a value, including unknown/empty');
  return value._value;
}
test('encoded GPON serials are readable consistently without changing raw device identity', () => {
  for (const [raw, expected] of [['48575443A08506AF', 'HWTCA08506AF'], ['48575443a08506af', 'HWTCA08506AF'], ['5A54454701234567', 'ZTEG01234567'], ['4648545401234567', 'FHTT01234567']]) {
    const doc = makeDevice({}, raw), before = JSON.stringify(doc);
    const row = genie.normalizeDevice(doc, {});
    assert.equal(row.serialNumber, expected); assert.equal(row.rawSerialNumber, raw);
    assert.equal(row.id, doc._id); assert.equal(JSON.stringify(doc), before);
    assert.equal(evaluate(serialSource, { 'DeviceID.SerialNumber': raw }).value, expected);
    assert.equal(bootstrapFunction('serialText', raw), expected);
  }
});
test('non-GPON serials, native vendor serials and arbitrary hex identifiers are preserved', () => {
  for (const raw of ['HWTCA08506AF', 'FHTT99B423C8', '1234567890123456', 'FFFFFFFF12345678', '48575443A085', '40EE150123456789', '']) {
    assert.equal(genie.normalizeDevice(makeDevice({}, raw), {}).serialNumber, raw);
    assert.equal(evaluate(serialSource, { 'DeviceID.SerialNumber': raw }).value, raw);
    assert.equal(bootstrapFunction('serialText', raw), raw);
  }
});
test('serial fallback reads the vendor value only if canonical serial leaves are unavailable', () => {
  const values = { 'InternetGatewayDevice.DeviceInfo.X_HW_SerialNumber': 'HWTCA08506AF' };
  assert.equal(evaluate(serialSource, values).value, 'HWTCA08506AF');
  assert.equal(genie.normalizeDevice(makeDevice(values, ''), {}).serialNumber, 'HWTCA08506AF');
});
test('serial identity never depends on path discovery or queries native objects when DeviceID is available', () => {
  const result = evaluate(serialSource, { 'DeviceID.SerialNumber': '4857544311223344' });
  assert.equal(result.value, 'HWTC11223344');
  assert.deepEqual(result.reads, [{ parameter: 'DeviceID.SerialNumber', freshness: { value: 1 } }]);
  assert.equal(result.commits, 1);
  assert.equal(result.writable, false);
});
test('IPTR069 retains a cached connection-request address when no management WAN is known', () => {
  for (const prefix of ['InternetGatewayDevice', 'Device']) {
    const values = { [`${prefix}.ManagementServer.ConnectionRequestURL`]: 'http://172.16.107.8:7547/opaque' };
    const result = evaluate(ipSource, values);
    assert.equal(result.value, '172.16.107.8');
    assert.equal(bootstrapFunction('managementIp', makeDevice(values, 'sample')), '172.16.107.8');
    assert(result.reads.every(row => row.freshness.path === 1 || row.freshness.value === 1));
  }
});

test('a live dedicated TR069 WAN outranks a connection-request URL on PPPoE', () => {
  const ppp = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1';
  const management = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANIPConnection.1';
  const values = {
    'InternetGatewayDevice.ManagementServer.ConnectionRequestURL': 'http://172.16.50.80:7547/',
    [`${ppp}.ExternalIPAddress`]: '172.16.50.80', [`${ppp}.ConnectionStatus`]: 'Connected',
    [`${ppp}.Name`]: '1_TR069_INTERNET_R_VID_101', [`${ppp}.X_HW_SERVICELIST`]: 'INTERNET',
    [`${management}.ExternalIPAddress`]: '172.16.181.213', [`${management}.ConnectionStatus`]: 'Connected',
    [`${management}.Enable`]: true, [`${management}.ConnectionType`]: 'IP_Routed',
    [`${management}.Name`]: '2_TR069_R_VID_100', [`${management}.X_HW_SERVICELIST`]: 'TR069'
  };
  assert.equal(evaluate(ipSource, values).value, '172.16.181.213');
  assert.equal(bootstrapFunction('managementIp', makeDevice(values, 'sample')), '172.16.181.213');
});

test('a routed DHCP management WAN wins over a shared OMCI PPPoE WAN, even with combined service flags', () => {
  const ppp = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1';
  const management = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.3.WANIPConnection.1';
  const values = {
    'InternetGatewayDevice.ManagementServer.ConnectionRequestURL': 'http://172.16.50.53:7547/',
    [`${ppp}.ExternalIPAddress`]: '172.16.50.53', [`${ppp}.ConnectionStatus`]: 'Connected',
    [`${ppp}.X_CT-COM_ServiceList`]: 'INTERNET_VoIP_TR069',
    [`${management}.ExternalIPAddress`]: '172.16.187.245', [`${management}.ConnectionStatus`]: 'Connected',
    [`${management}.ConnectionType`]: 'IP_Routed', [`${management}.X_CT-COM_ServiceList`]: 'INTERNET_TR069_VoIP'
  };
  assert.equal(evaluate(ipSource, values).value, '172.16.187.245');
});

test('connecting, disabled and bridged WANs never replace the working request endpoint', () => {
  const base = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.4.WANIPConnection.1';
  for (const state of [
    { ConnectionStatus: 'Connecting' }, { ConnectionStatus: 'Disconnected' }, { Status: 'Down' },
    { Enable: false }, { Enable: '0' }, { Enable: 'false' }, { ConnectionType: 'IP_Bridged' }
  ]) {
    const values = {
      'InternetGatewayDevice.ManagementServer.ConnectionRequestURL': 'http://172.16.50.118:7547/',
      [`${base}.ExternalIPAddress`]: '172.16.187.230', [`${base}.X_CT-COM_ServiceList`]: 'TR069'
    };
    for (const [key, value] of Object.entries(state)) values[`${base}.${key}`] = value;
    assert.equal(evaluate(ipSource, values).value, '172.16.50.118');
  }
});

test('shared Internet/TR069 service remains the same IP when no separate active management WAN exists', () => {
  const base = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1';
  const values = {
    'InternetGatewayDevice.ManagementServer.ConnectionRequestURL': 'http://172.16.51.99:7547/',
    [`${base}.ExternalIPAddress`]: '172.16.51.99', [`${base}.ConnectionStatus`]: 'Connected',
    [`${base}.X_CT-COM_ServiceList`]: 'INTERNET_VoIP_TR069'
  };
  assert.equal(evaluate(ipSource, values).value, '172.16.51.99');
});

test('a shared PPPoE WAN never replaces a distinct management endpoint with sparse native metadata', () => {
  const ip = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANIPConnection.1';
  const ppp = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.2';
  const values = {
    'InternetGatewayDevice.ManagementServer.ConnectionRequestURL': 'http://172.16.187.157:7547/',
    [`${ip}.ExternalIPAddress`]: '172.16.187.157',
    [`${ppp}.ExternalIPAddress`]: '172.16.50.114', [`${ppp}.ConnectionStatus`]: 'Connected',
    [`${ppp}.X_ZTE-COM_ServiceList`]: 'INTERNET_VoIP_TR069'
  };
  assert.equal(evaluate(ipSource, values).value, '172.16.187.157');
});

test('equally ranked management WANs require exact endpoint evidence instead of selecting the first row', () => {
  const values = {};
  for (const [index, ip] of [[2, '10.100.1.2'], [4, '10.100.1.4']]) {
    const base = `InternetGatewayDevice.WANDevice.1.WANConnectionDevice.${index}.WANIPConnection.1`;
    values[`${base}.ExternalIPAddress`] = ip;
    values[`${base}.ConnectionStatus`] = 'Connected';
    values[`${base}.X_CT-COM_ServiceList`] = 'TR069';
  }
  assert.equal(evaluate(ipSource, values).value, '');
  values['InternetGatewayDevice.ManagementServer.ConnectionRequestURL'] = 'http://10.100.1.4:7547/';
  assert.equal(evaluate(ipSource, values).value, '10.100.1.4');
});

test('native Internet-only service flags override a misleading TR069 WAN name', () => {
  const base = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1';
  const values = {
    [`${base}.ExternalIPAddress`]: '172.16.50.80', [`${base}.ConnectionStatus`]: 'Connected',
    [`${base}.Name`]: '1_TR069_INTERNET_R_VID_101', [`${base}.X_HW_SERVICELIST`]: 'INTERNET'
  };
  assert.equal(evaluate(ipSource, values).value, '');
});
test('missing connection-request URLs fall back only to an explicitly identified routed TR069 WAN', () => {
  for (const connection of ['WANIPConnection', 'WANPPPConnection']) {
    const base = `InternetGatewayDevice.WANDevice.2.WANConnectionDevice.4.${connection}.3`;
    const unrelated = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1';
    const values = {
      [`${base}.ExternalIPAddress`]: '10.100.1.9', [`${base}.Name`]: '4_TR069_R_VID_100',
      [`${base}.X_HW_SERVICELIST`]: 'TR069', [`${base}.ConnectionType`]: 'IP_Routed',
      [`${unrelated}.ExternalIPAddress`]: '172.16.142.88', [`${unrelated}.Name`]: 'INTERNET',
      'Device.IP.Interface.1.IPv4Address.1.IPAddress': '192.168.100.1', 'Device.IP.Interface.1.Name': 'LAN'
    };
    assert.equal(evaluate(ipSource, values).value, '10.100.1.9');
    values[`${base}.ConnectionType`] = 'IP_Bridged';
    assert.equal(evaluate(ipSource, values).value, '');
  }
});
test('TR181 explicitly named management interfaces can supply TR069 IP without selecting LAN', () => {
  const values = { 'Device.IP.Interface.7.IPv4Address.2.IPAddress': '10.90.1.2', 'Device.IP.Interface.7.Alias': 'cwmp' };
  assert.equal(evaluate(ipSource, values).value, '10.90.1.2');
});
test('invalid, unknown or absent management addresses remain unknown, not PPP/LAN or stale VP', () => {
  for (const url of ['', 'http://0.0.0.0:7547/', 'http://127.0.0.1/', 'http://999.10.10.1/', 'http://cpe.example.test/', 'not a url']) {
    const values = { 'InternetGatewayDevice.ManagementServer.ConnectionRequestURL': url, 'VirtualParameters.IPTR069': '10.99.99.99' };
    assert.equal(evaluate(ipSource, values).value, '');
    assert.equal(bootstrapFunction('managementIp', makeDevice(values, 'sample')), '');
  }
  assert.equal(evaluate(ipSource, {}).value, '');
});
test('TR069 URL supports bracketed IPv6 and does not expose loopback or unspecified addresses', () => {
  for (const [host, expected] of [['fd12:3456::8', 'fd12:3456::8'], ['::', ''], ['::1', '']]) {
    assert.equal(evaluate(ipSource, { 'Device.ManagementServer.ConnectionRequestURL': `http://[${host}]:7547/` }).value, expected);
  }
});
test('serial search covers both readable VP and raw device serial without widening writes or polling', () => {
  const query = genie._internal.searchQuery('HWTCA08506AF');
  assert(query.$or.some(row => row['VirtualParameters.getSerialNumber._value']));
  assert(query.$or.some(row => row['_deviceId._SerialNumber']));
  const fields = genie._internal.deviceListProjection();
  assert(fields.includes('InternetGatewayDevice.DeviceInfo.X_HW_SerialNumber'));
  for (const script of [serialSource, ipSource]) {
    assert.doesNotMatch(script, /Date\.now|clear\(|setParameterValues|declare\([^\n]*null,/);
    assert.equal(evaluate(script, {}).writable, false);
  }
});

test('existing raw-serial member bindings still match after serial display normalization', () => {
  for (const bound of ['48575443A08506AF', 'HWTCA08506AF', '48575443a08506af']) {
    const score = genie._internal.deviceCandidateScore({ id: 'device', serialNumber: 'HWTCA08506AF' }, { boundSerialNumbers: [bound] });
    assert(score.reasons.includes('bound-serial'));
    assert.equal(score.score, 25);
  }
});
