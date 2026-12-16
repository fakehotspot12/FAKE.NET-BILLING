'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const freeradius = require('../src/freeradius-core');
const freeradiusSql = require('../src/freeradius-sql');
const freeradiusSessions = require('../src/freeradius-sessions');
const { createDefaultStore } = require('../src/store');

function boosterFixture() {
  const data=createDefaultStore();
  data.radiusProfiles=[
    {id:'main',name:'Basic',groupName:'Basic',serviceType:'pppoe',active:true,useMikrotikProfile:true,mikrotikGroup:'pool-basic',price:100000},
    {id:'boost',name:'Fast',groupName:'Fast',serviceType:'pppoe',active:true,useMikrotikProfile:true,mikrotikGroup:'pool-fast',price:300000},
    {id:'hotspot',serviceType:'hotspot',active:true,useMikrotikProfile:true,mikrotikGroup:'hotspot'},
    {id:'manual',serviceType:'pppoe',active:true,rateLimit:'30M/30M'}
  ];
  data.radiusNas=[{id:'nas',name:'NAS',address:'192.0.2.10',secret:'unit',active:true}];
  return data;
}
test('Hotspot online NAS binding also protects new manual assignments while existing users keep authenticating',()=>{
 const data=boosterFixture(),profile=data.radiusProfiles.find(p=>p.id==='hotspot');
 const legacy=freeradius.addRadiusUser(data,{username:'old-voucher',serviceType:'hotspot',profileId:profile.id,nasId:'other',paymentStatus:'paid'});
 const before=freeradius.freeradiusRows(structuredClone(data));
 data.settings.hotspotVoucherOnline={packages:{hotspot:{nasId:'nas',enabled:true}}};
 assert.equal(freeradius.profileAssignmentNasId(data,profile),'nas');assert.deepEqual(freeradius.freeradiusRows(data),before);
 for(const nasId of ['','other'])assert.throws(()=>freeradius.addRadiusUser(data,{username:'new-voucher',serviceType:'hotspot',profileId:profile.id,nasId}),/NAS/);
 freeradius.updateRadiusUser(data,legacy.id,{...legacy,note:'updated'});assert.equal(legacy.nasId,'other');
 assert.equal(freeradius.addRadiusUser(data,{username:'new-voucher',serviceType:'hotspot',profileId:profile.id,nasId:'nas'}).nasId,'nas');
});
test('profile NAS locks are optional, validated and preserved on profile updates',()=>{
 const data=boosterFixture();data.radiusNas.push({id:'other',name:'Other',address:'192.0.2.11',secret:'unit',active:true});
 const open=freeradius.addProfile(data,{name:'Open',serviceType:'pppoe',price:120000});assert.equal(open.nasId,'');
 const locked=freeradius.addProfile(data,{name:'Locked',serviceType:'pppoe',nasId:'nas',price:150000});assert.equal(locked.nasId,'nas');
 assert.throws(()=>freeradius.addProfile(data,{name:'Bad',nasId:'absent'}),/NAS/);
 freeradius.updateProfile(data,locked.id,{...locked,name:'Renamed'});assert.equal(locked.nasId,'nas');assert.equal(locked.price,150000);
 const original=structuredClone(locked);assert.throws(()=>freeradius.updateProfile(data,locked.id,{...locked,nasId:'absent'}),/NAS/);assert.deepEqual(locked,original);
 freeradius.updateProfile(data,locked.id,{...locked,nasId:'all'});assert.equal(locked.nasId,'');
});
test('new PPP and hotspot assignments reject a foreign or missing NAS before changing data',()=>{
 for(const serviceType of ['pppoe','hotspot']){
  const data=boosterFixture(),profile=data.radiusProfiles.find(p=>p.serviceType===serviceType);profile.nasId='nas';
  for(const nasId of ['','other'])assert.throws(()=>freeradius.addRadiusUser(data,{username:'new',password:'unit',serviceType,profileId:profile.id,nasId}),/NAS/);
  assert.equal(data.radiusUsers.length,0);
  assert.equal(freeradius.addRadiusUser(data,{username:'new',password:'unit',serviceType,profileId:profile.id,nasId:'nas'}).profileId,profile.id);
 }
});
test('assigning a profile lock leaves legacy network policy and booster intact until the user assignment changes',()=>{
 const data=boosterFixture();data.radiusNas.push({id:'other',name:'Other',address:'192.0.2.11',secret:'unit',active:true});
 const user=freeradius.addRadiusUser(data,{username:'legacy',password:'unit',profileId:'main',nasId:'other',boosterEnabled:true,boosterProfileId:'boost'});
 const before=freeradius.freeradiusRows(structuredClone(data));
 for(const id of ['main','boost']){const profile=data.radiusProfiles.find(p=>p.id===id);freeradius.updateProfile(data,id,{...profile,nasId:'nas'});}
 assert.deepEqual(freeradius.freeradiusRows(data),before);
 freeradius.updateRadiusUser(data,user.id,{...user,password:'updated'});assert.equal(user.password,'updated');assert.equal(user.nasId,'other');assert.equal(user.boosterEnabled,true);
 const snapshot=structuredClone(user);assert.throws(()=>freeradius.updateRadiusUser(data,user.id,{...user,nasId:''}),/NAS/);assert.deepEqual(user,snapshot);
 assert.throws(()=>freeradius.addRadiusUser(data,{username:'another',profileId:'manual',nasId:'other',boosterEnabled:true,boosterProfileId:'boost'}),/NAS/);
});
test('changing a hotspot profile lock protects enabled online packages and unfulfilled checkouts',()=>{
 const data=boosterFixture(),profile=data.radiusProfiles.find(p=>p.id==='hotspot');
 data.settings.hotspotVoucherOnline={packages:{hotspot:{enabled:true,nasId:'other'}}};
 assert.throws(()=>freeradius.updateProfile(data,profile.id,{...profile,nasId:'nas'}),/online/);assert.equal(profile.nasId,undefined);
 data.settings.hotspotVoucherOnline.packages.hotspot.enabled=false;
 data.hotspotVoucherOrders=[{profileId:'hotspot',nasId:'other',status:'pending'}];
 assert.throws(()=>freeradius.updateProfile(data,profile.id,{...profile,nasId:'nas'}),/pesanan/);
 data.hotspotVoucherOrders[0].status='expired';freeradius.updateProfile(data,profile.id,{...profile,nasId:'nas'});assert.equal(profile.nasId,'nas');
});
test('PPP booster changes only the effective RADIUS group, never billing profile or another user',()=>{
 const data=boosterFixture(),user=freeradius.addRadiusUser(data,{username:'one',password:'unit',profileId:'main',nasId:'nas',boosterEnabled:true,boosterProfileId:'boost'});
 const other=freeradius.addRadiusUser(data,{username:'two',password:'unit',profileId:'main',nasId:'nas'});
 assert.equal(user.profileId,'main');assert.equal(other.boosterEnabled,false);
 assert.deepEqual(freeradius.freeradiusRows(data).radusergroup.map(row=>[row.username,row.groupname]),[['one','boost'],['two','main']]);
 assert.equal(data.radiusProfiles[0].price,100000);
 assert.equal(freeradius.effectiveRadiusProfile(data,user).mikrotikGroup,'pool-fast');
 const next=freeradius.updateRadiusUser(data,user.id,{...user,boosterEnabled:false});
 assert.equal(next.profileId,'main');assert.equal(next.boosterProfileId,'');
 assert.equal(freeradius.effectiveRadiusProfile(data,next).mikrotikGroup,'pool-basic');
});
test('DHCP booster uses the same per-user policy and restricted states always win',()=>{
 const data=boosterFixture(),user=freeradius.addRadiusUser(data,{username:'AA:BB:CC:DD:EE:FF',accessType:'DHCP',profileId:'main',nasId:'nas',boosterEnabled:true,boosterProfileId:'boost'});
 assert.equal(freeradius.effectiveRadiusProfile(data,user).id,'boost');
 Object.assign(data.settings.radius,{isolationPool:'expired',isolationMikrotikGroup:'isolated'});
 for(const status of ['isolated','terminated','disabled','pending']){
  user.status=status;
  const rows=freeradius.freeradiusRows(data);
  assert(!rows.radusergroup.some(r=>r.groupname==='boost'));
  assert.equal(freeradius.effectiveRadiusProfile(data,user).id,'main');
  if(['isolated','terminated'].includes(status))assert(rows.radreply.some(r=>r.attribute==='Framed-Pool'&&r.value==='expired'));
 }
});
test('booster rejects invalid, inactive, foreign-service and unlinked profiles before mutating a user',()=>{
 const data=boosterFixture(),base={username:'one',password:'unit',profileId:'main',nasId:'nas',boosterEnabled:true};
 data.radiusProfiles.push({id:'off',serviceType:'pppoe',active:false,useMikrotikProfile:true,mikrotikGroup:'off'});
 for(const id of ['','absent','main','hotspot','manual','off'])assert.throws(()=>freeradius.addRadiusUser(data,{...base,boosterProfileId:id}),/booster|Booster/);
 assert.equal(data.radiusUsers.length,0);
 assert.throws(()=>freeradius.addRadiusUser(data,{...base,boosterProfileId:'boost',staticIp:'192.0.2.5'}),/statis/);
 assert.throws(()=>freeradius.addRadiusUser(data,{...base,boosterProfileId:'boost',nasId:''}),/NAS/);
 data.radiusProfiles[1].nasId='other';
 assert.throws(()=>freeradius.addRadiusUser(data,{...base,boosterProfileId:'boost'}),/NAS/);
});
test('failed booster update is atomic and a referenced booster profile cannot be disabled or deleted',()=>{
 const data=boosterFixture(),user=freeradius.addRadiusUser(data,{username:'one',password:'unit',profileId:'main',nasId:'nas',boosterEnabled:true,boosterProfileId:'boost'});
 const original=structuredClone(user);
 assert.throws(()=>freeradius.updateRadiusUser(data,user.id,{...user,username:'changed',staticIp:'192.0.2.9'}),/statis/);
 assert.deepEqual(user,original);
 assert.throws(()=>freeradius.deleteProfile(data,'boost'),/booster/);
 assert.throws(()=>freeradius.updateProfile(data,'boost',{name:'changed',active:false}),/booster/);
 assert.equal(data.radiusProfiles.find(p=>p.id==='boost').active,true);
});
test('invalid legacy booster metadata fails closed to the base profile without touching source data',()=>{
 const data=boosterFixture(),user=freeradius.addRadiusUser(data,{username:'one',profileId:'main',nasId:'nas'});
 for(const values of [{boosterEnabled:true,boosterProfileId:'missing'},{boosterEnabled:'true',boosterProfileId:'boost'},{boosterEnabled:true,boosterProfileId:'boost',staticIp:'192.0.2.2'}]){
  Object.assign(user,values);assert.equal(freeradius.effectiveRadiusProfile(data,user).id,'main');
 }
});

test('installer disables unbounded FreeRADIUS detail accounting when SQL is enabled', () => {
  const installer = fs.readFileSync(path.join(__dirname, '..', 'install.sh'), 'utf8');

  assert.match(installer, /detail disabled by fakenet-billing: accounting is persisted in SQL/);
  assert.match(installer, /\^\[\[:space:\]\]\*detail/);
});

test('installer keeps simultaneous-use checks limited to fresh accounting sessions', () => {
  const installer = fs.readFileSync(path.join(__dirname, '..', 'install.sh'), 'utf8');

  assert.match(installer, /configure_freeradius_stale_session_queries/);
  assert.match(installer, /RADIUS_SESSION_STALE_MINUTES:-10/);
  assert.match(installer, /COALESCE\(a\.AcctUpdateTime, a\.AcctStartTime\) > CURRENT_TIMESTAMP/);
});

test('FreeRADIUS NAS rows only contain valid IP addresses', () => {
  const data = createDefaultStore();
  data.radiusNas.push({
    id: 'site-fake',
    name: 'FAKE.NET',
    address: '172.16.125.254',
    aliases: ['FAKE.NET', '172.16.125.254/32', '10.1.13.6'],
    clientAliases: ['10.201.201.0', 'not-an-ip'],
    secret: 'radius-secret',
    active: true
  });

  const rows = freeradius.freeradiusRows(data);
  assert.deepEqual(rows.nas.map((row) => row.nasname), ['172.16.125.254', '10.201.201.0']);

  const built = freeradiusSql.__test.buildSql(rows, {
    nasnames: ['172.16.125.254', 'FAKE.NET']
  });
  assert.doesNotMatch(built.sql, /DELETE FROM nas WHERE nasname IN \('FAKE\.NET'\)/);

  const unsafe = freeradiusSql.__test.buildSql({
    ...rows,
    nas: [...rows.nas, {
      nasname: 'KAMPUNG.NET',
      shortname: 'KAMPUNG.NET',
      type: 'mikrotik',
      ports: 3799,
      secret: 'radius-secret',
      server: '',
      community: '',
      description: 'Alias yang tidak valid'
    }, {
      ...rows.nas[0],
      nasname: '172.16.125.254/32'
    }]
  }, {});
  assert.deepEqual(unsafe.currentManaged.nasnames, ['172.16.125.254', '10.201.201.0']);
  assert.doesNotMatch(unsafe.sql, /'KAMPUNG\.NET'/);
  const nasInsert = unsafe.sql.match(/INSERT INTO nas .*? VALUES\n([\s\S]*?);/);
  assert.ok(nasInsert);
  assert.equal((nasInsert[1].match(/\('172\.16\.125\.254'/g) || []).length, 1);
  assert.equal((nasInsert[1].match(/\('10\.201\.201\.0'/g) || []).length, 1);
  assert.doesNotMatch(nasInsert[1], /172\.16\.125\.254\/32/);
  assert.doesNotMatch(nasInsert[1], /10\.1\.13\.6/);
});

test('hotspot radius users always use username as password', () => {
  const data = createDefaultStore();
  const profile = freeradius.addProfile(data, {
    name: 'Voucher Hotspot',
    serviceType: 'hotspot'
  });

  const created = freeradius.addRadiusUser(data, {
    username: 'p4EdAv',
    password: 'rseU55',
    serviceType: 'pppoe',
    profileId: profile.id
  }, { username: 'admin', name: 'Admin' });

  assert.equal(created.serviceType, 'hotspot');
  assert.equal(created.password, 'p4EdAv');

  const updated = freeradius.updateRadiusUser(data, created.id, {
    username: 'p4EdAv2',
    password: 'another-random',
    profileId: profile.id,
    serviceType: 'hotspot'
  }, { username: 'admin', name: 'Admin' });

  assert.equal(updated.password, 'p4EdAv2');

  data.radiusUsers.push({
    id: 'legacy-hotspot',
    username: 'legacy001',
    password: 'old-random-pass',
    profileId: profile.id,
    serviceType: 'pppoe',
    status: 'active'
  });

  const publicUser = freeradius.publicRadiusUser(data, data.radiusUsers.at(-1));
  assert.equal(publicUser.serviceType, 'hotspot');
  assert.equal(publicUser.password, 'legacy001');
  assert.equal(freeradius.freeradiusRows(data).radcheck.find((row) => (
    row.username === 'legacy001' && row.attribute === 'Cleartext-Password'
  ))?.value, 'legacy001');
});

test('terminated PPP keeps isolation portal access while terminated Hotspot stays blocked', () => {
  const data = createDefaultStore();
  data.settings.radius.isolationMikrotikGroup = 'EXPIRED';
  data.settings.radius.isolationPool = 'pool-isolir';
  data.radiusUsers.push(
    {
      id: 'terminated-ppp',
      username: 'terminated@ppp.test',
      password: 'secret',
      serviceType: 'pppoe',
      status: 'terminated',
      terminationSource: 'manual'
    },
    {
      id: 'terminated-hotspot',
      username: 'terminated-hotspot',
      password: 'terminated-hotspot',
      serviceType: 'hotspot',
      status: 'terminated'
    }
  );

  const rows = freeradius.freeradiusRows(data);

  assert.ok(rows.radcheck.some((row) => row.username === 'terminated@ppp.test' && row.attribute === 'Cleartext-Password'));
  assert.ok(rows.radreply.some((row) => row.username === 'terminated@ppp.test' && row.attribute === 'Mikrotik-Group' && row.value === 'EXPIRED'));
  assert.ok(rows.radreply.some((row) => row.username === 'terminated@ppp.test' && row.attribute === 'Framed-Pool' && row.value === 'pool-isolir'));
  assert.equal(rows.radcheck.some((row) => row.username === 'terminated-hotspot'), false);
});

test('isolated PPP falls back to disabled account when isolation network is not configured', () => {
  const data = createDefaultStore();
  data.settings.radius.isolationRateLimit = '';
  data.settings.radius.isolationMikrotikGroup = '';
  data.settings.radius.isolationPool = '';
  const profile = freeradius.addProfile(data, {
    name: 'Paket Bulanan',
    serviceType: 'pppoe',
    rateLimit: '10M/10M'
  });
  freeradius.addRadiusUser(data, {
    username: 'isolated-user',
    password: 'secret',
    serviceType: 'pppoe',
    profileId: profile.id,
    status: 'isolated'
  }, { username: 'admin', name: 'Admin' });

  const rows = freeradius.freeradiusRows(data);

  assert.ok(rows.radcheck.some((row) => (
    row.username === 'isolated-user' && row.attribute === 'Auth-Type' && row.value === 'Reject'
  )));
  assert.equal(rows.radreply.some((row) => row.username === 'isolated-user' && row.attribute === 'Mikrotik-Rate-Limit'), false);
  assert.equal(rows.radusergroup.some((row) => row.username === 'isolated-user'), false);
});

test('ppp static IP must be a usable host address', () => {
  const data = createDefaultStore();

  const dynamic = freeradius.addRadiusUser(data, {
    username: 'dynamic-user',
    password: 'secret',
    serviceType: 'pppoe',
    staticIp: ''
  }, { username: 'admin', name: 'Admin' });
  assert.equal(dynamic.staticIp, '');

  const valid = freeradius.addRadiusUser(data, {
    username: 'valid-user',
    password: 'secret',
    serviceType: 'pppoe',
    staticIp: '172.16.7.254'
  }, { username: 'admin', name: 'Admin' });
  assert.equal(valid.staticIp, '172.16.7.254');

  assert.throws(() => freeradius.addRadiusUser(data, {
    username: 'broadcast-user',
    password: 'secret',
    serviceType: 'pppoe',
    staticIp: '172.16.7.255'
  }, { username: 'admin', name: 'Admin' }), /IP static tidak valid/);

  assert.throws(() => freeradius.updateRadiusUser(data, valid.id, {
    username: 'valid-user',
    password: 'secret',
    serviceType: 'pppoe',
    staticIp: '172.16.7.0'
  }, { username: 'admin', name: 'Admin' }), /IP static tidak valid/);
});

test('linked MikroTik profile inherits RouterOS rate limit without Radius override', () => {
  const data = createDefaultStore();
  const profile = freeradius.addProfile(data, {
    name: 'Paket RouterOS',
    serviceType: 'pppoe',
    useMikrotikProfile: true,
    mikrotikGroup: 'Paket RouterOS',
    rateLimit: 'unlimited unlimited',
    burstLimit: 'unlimited unlimited'
  });
  freeradius.addRadiusUser(data, {
    username: 'linked-profile-user',
    password: 'secret',
    serviceType: 'pppoe',
    profileId: profile.id
  }, { username: 'admin', name: 'Admin' });

  assert.equal(profile.rateLimit, '');
  assert.equal(profile.burstLimit, '');
  const rows = freeradius.freeradiusRows(data);
  const groupName = freeradius.profileGroupName(profile);
  assert.ok(rows.radgroupreply.some((row) => (
    row.groupname === groupName
      && row.attribute === 'Mikrotik-Group'
      && row.value === 'Paket RouterOS'
  )));
  assert.equal(rows.radgroupreply.some((row) => (
    row.groupname === groupName && row.attribute === 'Mikrotik-Rate-Limit'
  )), false);

  profile.rateLimit = 'unlimited unlimited';
  assert.equal(freeradius.mikrotikRateLimit(profile), '');
  assert.equal(freeradius.freeradiusRows(data).radgroupreply.some((row) => (
    row.groupname === groupName && row.attribute === 'Mikrotik-Rate-Limit'
  )), false);
});

test('linked Hotspot profile inherits RouterOS profile while manual Hotspot keeps Radius limit', () => {
  const data = createDefaultStore();
  const linked = freeradius.addProfile(data, {
    name: 'Hotspot RouterOS',
    serviceType: 'hotspot',
    useMikrotikProfile: true,
    mikrotikGroup: 'Hotspot RouterOS',
    rateLimit: 'unlimited unlimited'
  });
  const manual = freeradius.addProfile(data, {
    name: 'Hotspot Manual 10M',
    serviceType: 'hotspot',
    useMikrotikProfile: false,
    rateLimit: '10M/10M'
  });

  const rows = freeradius.freeradiusRows(data).radgroupreply;
  const linkedGroup = freeradius.profileGroupName(linked);
  const manualGroup = freeradius.profileGroupName(manual);
  assert.ok(rows.some((row) => (
    row.groupname === linkedGroup
      && row.attribute === 'Mikrotik-Group'
      && row.value === 'Hotspot RouterOS'
  )));
  assert.equal(rows.some((row) => (
    row.groupname === linkedGroup && row.attribute === 'Mikrotik-Rate-Limit'
  )), false);
  assert.ok(rows.some((row) => (
    row.groupname === manualGroup
      && row.attribute === 'Mikrotik-Rate-Limit'
      && row.value === '10M/10M'
  )));
});

test('manual Hotspot and PPP profiles emit valid RouterOS rate limits', () => {
  const data = createDefaultStore();
  const hotspot = freeradius.addProfile(data, {
    name: 'Hotspot Manual',
    serviceType: 'hotspot',
    rateLimit: '10m / 10m'
  });
  const ppp = freeradius.addProfile(data, {
    name: 'PPP Manual Burst',
    serviceType: 'pppoe',
    rateLimit: '10M/20M',
    burstLimit: '20M/40M',
    burstThreshold: '8M/16M',
    burstTime: '16s/16s',
    minRate: '2M/4M',
    priority: 5
  });

  assert.equal(freeradius.mikrotikRateLimit(hotspot), '10M/10M');
  assert.equal(
    freeradius.mikrotikRateLimit(ppp),
    '10M/20M 20M/40M 8M/16M 16s/16s 5 2M/4M'
  );
});

test('manual profile fills a valid burst time and rejects malformed limits', () => {
  const data = createDefaultStore();
  const customPriority = freeradius.addProfile(data, {
    name: 'PPP Priority',
    serviceType: 'pppoe',
    rateLimit: '10M/10M',
    priority: 4
  });
  assert.equal(
    freeradius.mikrotikRateLimit(customPriority),
    '10M/10M 10M/10M 10M/10M 1s 4'
  );

  assert.throws(() => freeradius.addProfile(data, {
    name: 'Hotspot Invalid',
    serviceType: 'hotspot',
    rateLimit: '10 Mbps'
  }), /Rate Limit tidak valid/);
  assert.throws(() => freeradius.addProfile(data, {
    name: 'PPP Invalid Burst',
    serviceType: 'pppoe',
    rateLimit: '10M/10M',
    burstTime: 'secepatnya'
  }), /Burst Time tidak valid/);
});

test('manual profiles can select a shared RouterOS queue carrier', () => {
  const data = createDefaultStore();
  const hotspot = freeradius.addProfile(data, {
    name: 'Hotspot CAKE',
    serviceType: 'hotspot',
    rateLimit: '10M/10M',
    queueType: 'cake-default'
  });
  const ppp = freeradius.addProfile(data, {
    name: 'PPP PCQ',
    serviceType: 'pppoe',
    rateLimit: '20M/20M',
    queueType: 'pcq-default'
  });
  const rows = freeradius.freeradiusRows(data).radgroupreply;

  assert.equal(freeradius.queueCarrierGroupName(hotspot), 'FBQ-HS-cake-default');
  assert.equal(freeradius.queueTypeRouterValue(hotspot), 'cake-default');
  assert.equal(freeradius.queueCarrierGroupName(ppp), 'FBQ-PPP-pcq-default');
  assert.equal(freeradius.queueTypeRouterValue(ppp), 'pcq-upload-default/pcq-download-default');
  assert.ok(rows.some((row) => (
    row.groupname === freeradius.profileGroupName(hotspot)
      && row.attribute === 'Mikrotik-Group'
      && row.value === 'FBQ-HS-cake-default'
  )));
  assert.ok(rows.some((row) => (
    row.groupname === freeradius.profileGroupName(ppp)
      && row.attribute === 'Mikrotik-Group'
      && row.value === 'FBQ-PPP-pcq-default'
  )));
});

test('linked profiles ignore queue selection and unsupported service choices are rejected', () => {
  const data = createDefaultStore();
  const linked = freeradius.addProfile(data, {
    name: 'Linked PPP',
    serviceType: 'pppoe',
    useMikrotikProfile: true,
    mikrotikGroup: 'Paket RouterOS',
    queueType: 'cake-default'
  });
  assert.equal(linked.queueType, '');
  assert.equal(freeradius.queueCarrierGroupName(linked), '');

  assert.throws(() => freeradius.addProfile(data, {
    name: 'Hotspot PCQ Pair',
    serviceType: 'hotspot',
    rateLimit: '10M/10M',
    queueType: 'pcq-default'
  }), /Queue Type .* tidak didukung/);
});

test('stale session cleanup only closes an older duplicate with a fresh replacement', () => {
  const query = freeradiusSessions.__test.closeSupersededSessionsQuery();

  assert.match(query, /WHEN NULLIF\(trim\(radacct\.callingstationid\), ''\) IS NOT NULL/);
  assert.match(query, /THEN lower\(trim\(radacct\.callingstationid\)\)/);
  assert.match(query, /ELSE concat_ws\('\|'/);
  assert.match(query, /active_rank > 1/);
  assert.match(query, /replacement_started_at > ranked\.acctstarttime/);
  assert.match(query, /replacement_updated_at >=/);
  assert.match(query, /ranked\.updated_at </);
  assert.match(query, /acctstoptime = GREATEST\(previous\.acctstarttime, ranked\.updated_at\)/);
  assert.match(query, /Stale-Replaced/);
});

test('stale session cleanup closes sessions from a retired NAS without touching configured NAS addresses', () => {
  const query = freeradiusSessions.__test.closeRetiredNasSessionsQuery();

  assert.match(query, /EXISTS \(SELECT 1 FROM nas\)/);
  assert.match(query, /NOT EXISTS \(/);
  assert.match(query, /FROM nas configured/);
  assert.match(query, /configured\.nasname::text/);
  assert.match(query, /host\(stale\.nasipaddress\)/);
  assert.match(query, /Stale-Retired-NAS/);
});

test('session NAS addresses are normalized before matching a configured NAS', () => {
  const active = freeradiusSessions.__test.normalizeSession({
    username: 'hotspot-test',
    nasipaddress: '172.16.125.254/32',
    framedipaddress: '10.10.10.20/32'
  });
  const history = freeradiusSessions.__test.normalizeUsageHistory({
    username: 'hotspot-test',
    nasipaddress: '2001:db8::1/128',
    framedipaddress: '2001:db8::10/128'
  });

  assert.equal(active.nasIpAddress, '172.16.125.254');
  assert.equal(active.framedIpAddress, '10.10.10.20');
  assert.equal(history.nasIpAddress, '2001:db8::1');
  assert.equal(history.framedIpAddress, '2001:db8::10');
});

test('daily usage can be read from recorded radius delta snapshots', () => {
  const recordQuery = freeradiusSessions.__test.recordUsageDeltasQuery(new Set(['acctinputgigawords', 'acctoutputgigawords']), {
    timeZone: 'Asia/Makassar'
  });
  const dailyQuery = freeradiusSessions.__test.recordedDailyUsageQuery('pelanggan@fake.net', '2026-07-30', 7);

  assert.match(recordQuery, /CREATE TABLE IF NOT EXISTS fakenet_radius_usage_daily/);
  assert.match(recordQuery, /CREATE TABLE IF NOT EXISTS fakenet_radius_usage_state/);
  assert.match(recordQuery, /ON CONFLICT \(username, day\) DO UPDATE SET/);
  assert.match(recordQuery, /delta_total_octets > 0/);
  assert.match(recordQuery, /timezone\('Asia\/Makassar', updated_at\)/);
  assert.match(dailyQuery, /LEFT JOIN fakenet_radius_usage_daily usage_rows/);
  assert.match(dailyQuery, /usage_rows\.username = 'pelanggan@fake.net'/);
  assert.match(dailyQuery, /generate_series\('2026-07-24'::date, '2026-07-30'::date/);
});
