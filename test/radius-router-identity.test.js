'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const radius = require('../src/freeradius-core');

function makeData(preserveRouterIdentity) {
  return {
    settings: { radius: { preserveRouterIdentity } },
    radiusUsers: [],
    radiusProfiles: [],
    radiusNas: [],
    monitoringTargets: [],
    customers: []
  };
}

function passwordRows(data) {
  return radius.freeradiusRows(data).radcheck
    .filter((row) => row.attribute === 'Cleartext-Password')
    .map(({ username, value }) => ({ username, password: value }));
}

const credentials = [
  { username: 'Member', password: ' Secret ' },
  { username: 'member', password: '' },
  { username: 'MEMBER', password: ' \t ' },
  { username: ' Member', password: ' leading' },
  { username: 'Member ', password: 'trailing ' },
  { username: ' Member ', password: ' both ' },
  { username: 'Member Site', password: 'embedded space\t' }
];

test('usernameKey is exact only for the strict boolean opt-in', () => {
  const values = [undefined, null, '', ' Member \t', 'MEMBER', ' \t ', 0, false];
  const defaults = [undefined, {}, { settings: {} }, { settings: { radius: {} } }];
  for (const flag of [undefined, null, false, 'true', 'false', 1, 0, {}]) {
    defaults.push(makeData(flag));
  }
  for (const data of defaults) {
    for (const value of values) {
      assert.equal(radius.usernameKey(data, value), String(value ?? '').trim().toLowerCase());
    }
  }
  for (const value of values) {
    assert.equal(radius.usernameKey(makeData(true), value), String(value ?? ''));
  }
});

test('normal PPPoE create, duplicate checks, updates and exports stay unchanged', () => {
  for (const flag of [undefined, false, 'true', 1]) {
    const data = makeData(flag);
    const user = radius.addRadiusUser(data, { username: ' Member ', password: ' Secret ' });
    assert.equal(user.username, 'Member');
    assert.equal(user.password, 'Secret');
    assert.throws(() => radius.addRadiusUser(data, { username: ' member ' }), /Username Radius sudah ada/);
    assert.throws(() => radius.addRadiusUser(data, { username: ' \t ' }), /Username Radius wajib diisi/);

    for (const password of ['', ' \t ', null, undefined]) {
      radius.updateRadiusUser(data, user.id, { username: ' ', password });
      assert.equal(user.username, 'Member');
      assert.equal(user.password, 'Secret');
    }
    radius.updateRadiusUser(data, user.id, { username: ' Renamed ', password: ' New Secret ' });
    assert.equal(user.username, 'Renamed');
    assert.equal(user.password, 'New Secret');
    user.password = ' persisted secret ';
    assert.equal(radius.publicRadiusUser(data, user).password, 'persisted secret');
    assert.deepEqual(passwordRows(data), [{ username: 'Renamed', password: 'persisted secret' }]);
  }
});

test('opt-in PPPoE keeps case and whitespace variants separate and rejects exact duplicates', () => {
  const data = makeData(true);
  const users = credentials.map((input) => radius.addRadiusUser(data, input));
  assert.equal(new Set(users.map((user) => user.id)).size, credentials.length);
  assert.deepEqual(users.map(({ username, password }) => ({ username, password })), credentials);
  for (const input of credentials) {
    assert.throws(() => radius.addRadiusUser(data, input), /Username Radius sudah ada/);
  }
  assert.equal(data.radiusUsers.length, credentials.length);
});

test('opt-in PPPoE requires a nonblank username without trimming valid identities', () => {
  const data = makeData(true);
  for (const input of [{}, ...[undefined, null, '', ' ', '\t\r\n'].map((username) => ({ username }))]) {
    assert.throws(() => radius.addRadiusUser(data, input), /Username Radius wajib diisi/);
  }
  assert.equal(data.radiusUsers.length, 0);
  const user = radius.addRadiusUser(data, { username: ' \tMember\t ' });
  assert.equal(user.username, ' \tMember\t ');
  assert.equal(user.password, '');
});

test('opt-in PPPoE public and RADIUS exports preserve persisted credentials exactly', () => {
  const data = makeData(true);
  const profile = radius.addProfile(data, { name: 'PPP profile', serviceType: 'pppoe' });
  for (const input of credentials) {
    radius.addRadiusUser(data, { ...input, profileId: profile.id, staticIp: '192.0.2.10' });
  }
  const persisted = JSON.parse(JSON.stringify(data));
  assert.deepEqual(persisted.radiusUsers.map((user) => {
    const { username, password } = radius.publicRadiusUser(persisted, user);
    return { username, password };
  }), credentials);
  assert.deepEqual(passwordRows(persisted), credentials);
  const rows = radius.freeradiusRows(persisted);
  const usernames = credentials.map((input) => input.username);
  assert.deepEqual(rows.radusergroup.map((row) => row.username), usernames);
  assert.deepEqual(rows.radreply.filter((row) => row.attribute === 'Framed-IP-Address')
    .map((row) => row.username), usernames);
});

test('all 1059 synthetic PPPoE credentials survive the confirmed identity collision pattern', () => {
  const data = makeData(true);
  data.settings.billing = { migrationHold: true };
  const settingsBefore = JSON.stringify(data.settings);
  const profile = radius.addProfile(data, { name: 'Imported PPP profile', serviceType: 'pppoe' });
  const nas = radius.addNas(data, { name: 'Imported NAS', address: '192.0.2.1', secret: 'test-secret' });
  const usernames = [];
  for (let index = 0; index < 12; index += 1) {
    usernames.push(`CaseMember${index}`, `casemember${index}`);
  }
  usernames.push('Leading', ' Leading', 'Trailing', 'Trailing ', ' Standalone ');
  while (usernames.length < 1059) usernames.push(`plain-member-${usernames.length}`);
  assert.equal(new Set(usernames).size, 1059);
  assert.equal(new Set(usernames.map((value) => value.toLowerCase())).size, 1059 - 12);
  assert.equal(new Set(usernames.map((value) => value.trim())).size, 1059 - 2);
  assert.equal(new Set(usernames.map((value) => value.trim().toLowerCase())).size, 1059 - 14);
  assert.equal(usernames.filter((value) => /\s/.test(value)).length, 3);

  const source = usernames.map((username, index) => ({
    username,
    password: index === 0 ? '0012345' : `Secret-${index}-Aa09+/=`
  }));
  for (const credential of source) {
    assert.ok(credential.password.trim());
    radius.addRadiusUser(data, {
      ...credential, profileId: profile.id, nasId: nas.id, status: 'active'
    });
  }
  const persisted = JSON.parse(JSON.stringify(data));
  const expectedIds = persisted.radiusUsers.map((user) => user.id);
  assert.equal(new Set(expectedIds).size, 1059);
  assert.deepEqual(persisted.radiusUsers.map(({ username, password }) => ({ username, password })), source);
  for (const [index, credential] of source.entries()) {
    const updated = radius.updateRadiusUser(persisted, expectedIds[index], {
      ...credential, profileId: profile.id, nasId: nas.id, status: 'active'
    });
    assert.equal(updated.id, expectedIds[index]);
    assert.equal(updated.username, credential.username);
    assert.equal(updated.password, credential.password);
  }
  assert.equal(persisted.radiusUsers.length, 1059);
  assert.deepEqual(persisted.radiusUsers.map((user) => {
    const { username, password } = radius.publicRadiusUser(persisted, user);
    return { username, password };
  }), source);
  assert.deepEqual(passwordRows(persisted), source);
  assert.deepEqual(radius.freeradiusRows(persisted).radusergroup.map((row) => row.username), usernames);
  assert.deepEqual(persisted.radiusUsers.map((user) => user.id), expectedIds);
  assert.equal(JSON.stringify(persisted.settings), settingsBefore);
});

test('opt-in PPPoE updates by ID preserve other case and whitespace identities', () => {
  const data = makeData(true);
  const users = credentials.map((input) => radius.addRadiusUser(data, input));
  for (const [index, user] of users.entries()) {
    const others = data.radiusUsers.filter((item) => item.id !== user.id);
    const before = JSON.stringify(others);
    const password = index === 0 ? '' : index === 1 ? ' \t ' : ` Updated ${index} `;
    const updated = radius.updateRadiusUser(data, user.id, { username: user.username, password });
    assert.equal(updated, user);
    assert.equal(user.password, password);
    assert.equal(JSON.stringify(others), before);
    radius.updateRadiusUser(data, user.id, { note: 'Updated by ID' });
    assert.equal(user.username, credentials[index].username);
    assert.equal(user.password, password);
  }
  assert.deepEqual(passwordRows(data), users.map(({ username, password }) => ({ username, password })));
});

test('opt-in PPPoE can rename exactly and set empty or whitespace passwords explicitly', () => {
  const data = makeData(true);
  const user = radius.addRadiusUser(data, { username: 'Before', password: 'Original' });
  radius.updateRadiusUser(data, user.id, { username: ' After ', password: ' New Secret ' });
  assert.equal(user.username, ' After ');
  assert.equal(user.password, ' New Secret ');
  for (const password of ['', ' \t ', null, undefined]) {
    radius.updateRadiusUser(data, user.id, { password });
    assert.equal(user.username, ' After ');
    assert.equal(user.password, String(password ?? ''));
    assert.equal(radius.publicRadiusUser(data, user).password, String(password ?? ''));
    assert.deepEqual(passwordRows(data), [{ username: ' After ', password: String(password ?? '') }]);
  }
});

test('opt-in PPPoE rejects duplicate or explicitly blank usernames on update without changing users', () => {
  const data = makeData(true);
  radius.addRadiusUser(data, { username: 'Member', password: 'First' });
  const user = radius.addRadiusUser(data, { username: 'member', password: 'Second' });
  const before = JSON.stringify(data.radiusUsers);
  assert.throws(() => radius.updateRadiusUser(data, user.id, {
    username: 'Member', password: 'Changed'
  }), /Username Radius sudah ada/);
  for (const username of ['', ' \t ', null, undefined]) {
    assert.throws(() => radius.updateRadiusUser(data, user.id, {
      username, password: 'Changed'
    }), /Username Radius wajib diisi/);
  }
  assert.throws(() => radius.updateRadiusUser(data, 'missing-id', { username: 'Member' }), /User Radius tidak ditemukan/);
  assert.equal(JSON.stringify(data.radiusUsers), before);
});

test('hotspot normalization and duplicate checks stay unchanged even with opt-in', () => {
  for (const flag of [undefined, true]) {
    const data = makeData(flag);
    const profile = radius.addProfile(data, { name: 'Hotspot profile', serviceType: 'hotspot' });
    const input = { username: ' Voucher ', password: ' Secret ', serviceType: 'pppoe', profileId: profile.id };
    const user = radius.addRadiusUser(data, input);
    assert.equal(user.serviceType, 'hotspot');
    assert.equal(user.username, 'Voucher');
    assert.equal(user.password, 'Voucher');
    assert.throws(() => radius.addRadiusUser(data, { ...input, username: ' voucher ' }), /Username Radius sudah ada/);
    radius.updateRadiusUser(data, user.id, { ...input, username: ' Renamed ', password: '' });
    assert.equal(user.username, 'Renamed');
    assert.equal(user.password, 'Renamed');
    radius.updateRadiusUser(data, user.id, { ...input, username: ' ', password: 'Ignored' });
    assert.equal(user.username, 'Renamed');
    assert.equal(user.password, 'Renamed');
    user.password = 'legacy password';
    assert.equal(radius.publicRadiusUser(data, user).password, 'Renamed');
    assert.deepEqual(passwordRows(data), [{ username: 'Renamed', password: 'Renamed' }]);
  }
});

test('the profile remains authoritative for PPPoE identity preservation', () => {
  const data = makeData(true);
  const ppp = radius.addProfile(data, { name: 'PPP profile', serviceType: 'pppoe' });
  const hotspot = radius.addProfile(data, { name: 'Hotspot profile', serviceType: 'hotspot' });
  const user = radius.addRadiusUser(data, {
    username: ' Member ', password: ' Secret ', serviceType: 'hotspot', profileId: ppp.id
  });
  assert.equal(user.serviceType, 'pppoe');
  assert.equal(user.username, ' Member ');
  assert.equal(user.password, ' Secret ');
  radius.updateRadiusUser(data, user.id, {
    username: ' Voucher ', password: 'Ignored', serviceType: 'pppoe', profileId: hotspot.id
  });
  assert.equal(user.serviceType, 'hotspot');
  assert.equal(user.username, 'Voucher');
  assert.equal(user.password, 'Voucher');
  radius.updateRadiusUser(data, user.id, {
    username: ' PPP Again ', password: '', serviceType: 'hotspot', profileId: ppp.id
  });
  assert.equal(user.serviceType, 'pppoe');
  assert.equal(user.username, ' PPP Again ');
  assert.equal(user.password, '');
});

test('identity opt-in leaves profile, static-IP, NAS and status rules intact', () => {
  const data = makeData(true);
  assert.throws(() => radius.addProfile(data, { name: 'Bad profile', rateLimit: 'invalid' }), /Rate Limit tidak valid/);
  assert.throws(() => radius.addProfile(data, { name: 'Bad queue', queueType: 'unknown' }), /Queue Type .* tidak didukung/);
  const profile = radius.addProfile(data, { name: 'PPP profile', serviceType: 'pppoe', rateLimit: '10M/10M' });
  assert.throws(() => radius.addRadiusUser(data, {
    username: 'Bad IP', profileId: profile.id, staticIp: '192.0.2.255'
  }), /IP static tidak valid/);
  assert.throws(() => radius.addNas(data, { name: 'Missing address' }), /IP\/host NAS wajib diisi/);
  radius.addNas(data, { name: 'Valid NAS', address: '192.0.2.1/32', secret: 'secret' });
  radius.addNas(data, { name: 'Invalid NAS', address: 'not-an-ip', secret: 'secret' });
  radius.addNas(data, { name: 'Inactive NAS', address: '192.0.2.2', secret: 'secret', active: false });
  for (const status of ['active', 'disabled', 'pending', 'isolated', 'terminated']) {
    radius.addRadiusUser(data, { username: ` ${status} `, password: ' Secret ', profileId: profile.id, status });
  }
  let rows = radius.freeradiusRows(data);
  assert.deepEqual(rows.nas.map((row) => row.nasname), ['192.0.2.1']);
  assert.deepEqual(passwordRows(data).map((row) => row.username), [' active ', ' isolated ', ' terminated ']);
  assert.deepEqual(rows.radcheck.filter((row) => row.attribute === 'Auth-Type')
    .map((row) => [row.username, row.value]), [[' isolated ', 'Reject'], [' terminated ', 'Reject']]);
  assert.deepEqual(rows.radusergroup.map((row) => row.username), [' active ']);
  assert.ok(rows.radgroupreply.some((row) => row.attribute === 'Mikrotik-Rate-Limit' && row.value === '10M/10M'));

  data.settings.radius.isolationPool = 'isolated-pool';
  rows = radius.freeradiusRows(data);
  assert.equal(rows.radcheck.some((row) => row.attribute === 'Auth-Type'), false);
  assert.deepEqual(rows.radreply.filter((row) => row.attribute === 'Framed-Pool')
    .map((row) => [row.username, row.value]), [[' isolated ', 'isolated-pool'], [' terminated ', 'isolated-pool']]);
});
