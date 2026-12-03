'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { radiusProfileRowsLocal, radiusPayloadLocal } = require('../src/server').__test;

function fixture() {
  return {
    radiusProfiles: [
      { id: 'ppp-a', name: 'Paket A', serviceType: 'pppoe' },
      { id: 'ppp-b', name: 'Paket B', serviceType: 'pppoe' },
      { id: 'hotspot', name: 'Voucher', serviceType: 'hotspot' }
    ],
    radiusUsers: [],
    settings: { billing: { migrationHold: true }, radius: { preserveRouterIdentity: true } }
  };
}

function counts(row) {
  return Object.fromEntries(['userCount', 'activeUserCount', 'suspendedUserCount', 'terminatedUserCount']
    .map((key) => [key, row[key]]));
}

test('profile usage includes every assigned account, not only online or paid accounts', () => {
  const data = fixture();
  data.radiusUsers = [
    { id: 'one', profileId: 'ppp-a', serviceType: 'pppoe', status: 'active', sessionOnline: false },
    { id: 'two', profileId: 'ppp-a', serviceType: 'pppoe', status: 'active', paymentStatus: 'unpaid' },
    { id: 'three', profileId: 'ppp-a', serviceType: 'pppoe', status: 'disabled' },
    { id: 'four', profileId: 'ppp-b', serviceType: 'pppoe', status: 'active' }
  ];
  const [a, b] = radiusProfileRowsLocal(data);
  assert.deepEqual(counts(a), { userCount: 3, activeUserCount: 2, suspendedUserCount: 0, terminatedUserCount: 0 });
  assert.deepEqual(counts(b), { userCount: 1, activeUserCount: 1, suspendedUserCount: 0, terminatedUserCount: 0 });
});

test('profile usage normalizes isolation and termination aliases consistently with user rows', () => {
  const data = fixture();
  const statuses = ['active', 'isolated', 'isolir', 'suspend', 'suspended', 'terminate', 'terminated', 'disabled', 'inactive', 'removed', 'cabut'];
  data.radiusUsers = statuses.map((status, index) => ({ id: String(index), profileId: 'ppp-a', serviceType: 'pppoe', status }));
  assert.deepEqual(counts(radiusProfileRowsLocal(data)[0]), {
    userCount: 11, activeUserCount: 1, suspendedUserCount: 4, terminatedUserCount: 2
  });
});

test('empty and unused profiles return numeric zeros without changing stored data', () => {
  assert.deepEqual(radiusProfileRowsLocal(), []);
  const data = fixture();
  const before = structuredClone(data);
  for (const row of radiusProfileRowsLocal(data)) {
    assert.deepEqual(counts(row), { userCount: 0, activeUserCount: 0, suspendedUserCount: 0, terminatedUserCount: 0 });
  }
  assert.deepEqual(data, before);
});

test('profile IDs and exact account records keep same-name and case-variant identities separate', () => {
  const data = fixture();
  data.radiusProfiles[1].name = data.radiusProfiles[0].name;
  data.radiusUsers = [
    { id: 'one', username: 'Member', profileId: 'ppp-a', serviceType: 'pppoe', status: 'active' },
    { id: 'two', username: 'member', profileId: 'ppp-a', serviceType: 'pppoe', status: 'active' },
    { id: 'three', username: 'Member ', profileId: 'ppp-b', serviceType: 'pppoe', status: 'disabled' },
    { id: 'orphan', profileId: 'deleted-profile', serviceType: 'pppoe', status: 'active' },
    { id: 'unassigned', serviceType: 'pppoe', status: 'active' }
  ];
  const rows = radiusProfileRowsLocal(data);
  assert.equal(rows.find((row) => row.id === 'ppp-a').userCount, 2);
  assert.equal(rows.find((row) => row.id === 'ppp-b').userCount, 1);
  assert.equal(rows.find((row) => row.id === 'ppp-b').activeUserCount, 0);
});

test('PPP and hotspot counts are independent and use current accounts only', () => {
  const data = fixture();
  data.radiusUsers = [
    { id: 'ppp', profileId: 'ppp-a', serviceType: 'pppoe', status: 'active' },
    { id: 'voucher', profileId: 'hotspot', serviceType: 'hotspot', status: 'active' },
    { id: 'wrong-service', profileId: 'ppp-a', serviceType: 'hotspot', status: 'active' }
  ];
  data.radiusVoucherRecords = [{ id: 'archived', profileId: 'hotspot', serviceType: 'hotspot' }];
  assert.equal(radiusProfileRowsLocal(data)[0].userCount, 1);
  assert.equal(radiusProfileRowsLocal(data, 'hotspot')[0].userCount, 1);
});

test('counts follow assignment and removal immediately rather than persisting stale statistics', () => {
  const data = fixture();
  data.radiusUsers = [{ id: 'one', profileId: 'ppp-a', serviceType: 'pppoe', status: 'active' }];
  assert.equal(radiusProfileRowsLocal(data)[0].userCount, 1);
  data.radiusUsers[0].profileId = 'ppp-b';
  const rows = radiusProfileRowsLocal(data);
  assert.equal(rows[0].userCount, 0);
  assert.equal(rows[1].userCount, 1);
  data.radiusUsers.pop();
  assert.equal(radiusProfileRowsLocal(data)[1].userCount, 0);
});

test('profiles payload counts all accounts before profile pagination and leaves migration holds intact', async () => {
  const data = fixture();
  data.radiusUsers = Array.from({ length: 1059 }, (_, index) => ({
    id: `user-${index}`, username: `account-${index}`, profileId: index < 509 ? 'ppp-a' : 'ppp-b',
    serviceType: 'pppoe', status: index < 1023 ? 'active' : 'disabled'
  }));
  const before = structuredClone(data);
  const payload = await radiusPayloadLocal(data, 'ppp-dhcp', { tab: 'profiles', page: 1, limit: 1 });
  assert.equal(payload.rows.length, 1);
  assert.equal(payload.rows[0].userCount, 509);
  assert.equal(payload.rows[0].activeUserCount, 509);
  assert.equal(payload.pagination.total, 2);
  const all = radiusProfileRowsLocal(data);
  assert.equal(all.reduce((total, row) => total + row.userCount, 0), 1059);
  assert.equal(all.reduce((total, row) => total + row.activeUserCount, 0), 1023);
  assert.deepEqual(data, before);
});
