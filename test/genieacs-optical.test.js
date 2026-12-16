'use strict';
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const test = require('node:test'), assert = require('node:assert/strict');
const genie = require('../src/genieacs');
const root = path.join(__dirname, '..');
const vp = fs.readFileSync(path.join(root, 'deploy/genieacs/virtual-parameters/RXPower.js'), 'utf8');
const bootstrap = fs.readFileSync(path.join(root, 'deploy/genieacs/bootstrap.js'), 'utf8');
const rawPath = 'InternetGatewayDevice.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig.RXPower';
function device(value, parameter = rawPath, virtual) {
  const raw = { _id: 'synthetic-zte', _deviceId: { _Manufacturer: 'ZTE', _ProductClass: 'F609' } };
  let current = raw;
  for (const key of parameter.split('.').slice(0, -1)) current = current[key] ||= {};
  current[parameter.split('.').at(-1)] = { _value: value };
  if (virtual !== undefined) raw.VirtualParameters = { RXPower: { _value: virtual } };
  return raw;
}
function evaluateVp(raw, args = []) {
  const reads = [];
  const result = new Function('declare', 'commit', 'args', vp)((parameter, freshness = {}) => {
    reads.push({ parameter, freshness });
    if (parameter === rawPath && freshness.value) return { path: rawPath, value: [raw] };
    if (parameter === rawPath.replace('.1.', '.*.')) return [{ path: rawPath, value: [raw] }];
    return [];
  }, () => {}, args);
  return { value: result.value[0] === '' ? null : Number(result.value[0]), reads };
}
function backfill(value) {
  const {evaluateCachedVirtualParameters} = require('../deploy/genieacs/bootstrap');
  const result = evaluateCachedVirtualParameters(device(value), [{name:'RXPower',script:vp}]);
  assert.deepEqual(result.errors, []);
  return result.set['VirtualParameters.RXPower']._value;
}

test('ZTE unsigned optical counters use logarithmic 0.1-uW conversion consistently in billing, VP and installer', () => {
  for (const [raw, expected] of [[46, -23.37], [77, -21.14], [127, -18.96], [233, -16.33], [255, -15.93], [312, -15.06]]) {
    assert.equal(genie.normalizeDevice(device(raw), {}).rxPowerValue, expected, String(raw));
    assert.equal(evaluateVp(raw).value, expected, String(raw));
    assert.equal(Number(backfill(raw)), expected, String(raw));
  }
});
test('a stale but negative ZTE virtual value does not mask the raw optical counter', () => {
  const result = genie.normalizeDevice(device(46, rawPath, '-4.8'), {});
  assert.equal(result.rxPowerValue, -23.37); assert.equal(result.rxPowerParameter, rawPath);
});
test('native negative dBm, explicit units and hundredths are not converted as positive counters', () => {
  for (const [raw, expected] of [['-21.61', -21.61], ['-23,37 dBm', -23.37], [-2137, -21.37]]) {
    assert.equal(genie.normalizeDevice(device(raw), {}).rxPowerValue, expected);
    assert.equal(evaluateVp(raw).value, expected); assert.equal(Number(backfill(raw)), expected);
  }
});
test('invalid optical readings remain unknown rather than becoming zero or fabricated attenuation', () => {
  for (const raw of ['', 'N/A', 0, 65535, 32767, -255, '-99999']) {
    assert.equal(genie.normalizeDevice(device(raw), {}).rxPowerValue, null, String(raw));
    assert.equal(evaluateVp(raw).value, null, String(raw)); assert.equal(backfill(raw), '', String(raw));
  }
});
test('RX virtual reads existing cached leaves without adding forced periodic CPE polling', () => {
  const result = evaluateVp(46), cached = result.reads.filter(row => row.freshness.value);
  assert.equal(cached.length, 1); assert.equal(cached[0].parameter, rawPath);
  assert.equal(cached[0].freshness.value, 1);
  assert(result.reads.every(row => Object.keys(row.freshness).length > 0));
  assert.doesNotMatch(vp, /clear\(|setParameterValues|setParameter|Date\.now/);
});
test('VP commits discovered paths and cached values before inspecting delayed GenieACS declarations', () => {
  let commits = 0;
  const result = new Function('declare', 'commit', vp)((parameter, freshness) => {
    if (freshness.path) return parameter === rawPath.replace('.1.', '.*.') ? [{ path: rawPath }] : [];
    assert.equal(parameter, rawPath);
    return { path: rawPath, get value() { return commits >= 2 ? [46] : undefined; } };
  }, () => { commits++; });
  assert.equal(result.value[0], '-23.37'); assert.equal(commits, 2);
});
test('raw GPON aliases remain readable if virtual cache needs rebuilding', () => {
  for (const family of ['X_CMCC_GponInterfaceConfig', 'X_FH_EponInterfaceConfig', 'X_HW_GponInterfaceConfig']) {
    const parameter = `InternetGatewayDevice.WANDevice.1.${family}.RXPower`;
    assert.equal(genie.normalizeDevice(device(156, parameter), {}).rxPowerValue, -18.07);
  }
});

test('newer native Huawei RX supersedes a months-old virtual value without changing units', () => {
  const path = 'InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig.RXPower';
  const raw = device(-33, path, '-15');
  raw.VirtualParameters.RXPower._timestamp = '2026-09-07T13:08:22.627Z';
  raw.InternetGatewayDevice.WANDevice[1].X_GponInterafceConfig.RXPower._timestamp = '2026-12-16T04:47:41.117Z';
  const row = genie.normalizeDevice(raw, {});
  assert.equal(row.rxPowerValue, -33);
  assert.equal(row.rxPowerParameter, path);
  assert.equal(row.rxPowerAt, '2026-12-16T04:47:41.117Z');
});
test('RX freshness keeps a newer valid VP and ignores invalid or future native samples', () => {
  const path = 'InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig.RXPower';
  const raw = device(-33, path, '-19');
  raw.VirtualParameters.RXPower._timestamp = '2026-12-16T05:00:00Z';
  const native = raw.InternetGatewayDevice.WANDevice[1].X_GponInterafceConfig.RXPower;
  for (const timestamp of ['2026-09-01T00:00:00Z', '2099-01-01T00:00:00Z', 'invalid']) {
    native._timestamp = timestamp;
    assert.equal(genie.normalizeDevice(raw, {}).rxPowerValue, -19);
  }
  native._timestamp = '2026-12-16T06:00:00Z'; native._value = 0;
  assert.equal(genie.normalizeDevice(raw, {}).rxPowerValue, -19);
});
test('explicit VP refresh requests only known RX leaves and propagates requested freshness', () => {
  const requestedAt = 1797390000000;
  const { reads, value } = evaluateVp(46, [{ value: requestedAt }]);
  assert.equal(value, -23.37);
  assert.deepEqual(reads.filter(row => row.freshness.value), [{ parameter: rawPath, freshness: { value: requestedAt } }]);
  assert(reads.filter(row => row.freshness.path).every(row => row.freshness.path === 1));
  const { hardenInformProvisionScript } = require('../deploy/genieacs/bootstrap');
  const script = hardenInformProvisionScript('const daily = Date.now() - 86400000;');
  assert.equal(script.match(/declare\("VirtualParameters\.RXPower"/g).length, 1);
  assert.equal(hardenInformProvisionScript(script), script);
  assert.match(script, /15 \* 60 \* 1000/);
});
