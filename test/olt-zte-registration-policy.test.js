'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const registration = require('../src/olt-zte-registration');
const pnp = require('../src/olt-zte-pnp');
const policy = require('../src/olt-onu-policy');
const {fixture, response, key} = require('./helpers/olt-registration-fixture');

async function seeded(automatic = true) {
  const f = fixture();
  const commands = [];
  const options = {explicitDevAccess: true, transportOptions: {transports: {commands: async request => {
    commands.push(...request.commands);
    return response(request.commands, f.model);
  }}}};
  await pnp.read(f.data, f.device, f.actor, key, options);
  pnp.savePreset(f.data, f.device, f.actor, {ponKey: key, vlanMode: 'selected', vlans: [100,101,102], bandwidthMode: 'auto60', onuType: '', requestedEnabled: automatic, presetRevision: ''});
  if (automatic) {
    const plan = await registration.prepare(f.data, f.device, f.actor, {kind: 'automation', ponKey: key, enabled: true}, options);
    registration.activate(f.data, f.device, f.actor, {token: plan.token, revision: plan.revision, confirmId: f.device.id, confirmTarget: key, confirmImpact: true});
  }
  commands.length = 0;
  return {...f, options, commands};
}

async function process(f, extra = {}) {
  return registration.processJob(f.data, f.device, f.actor, key, f.model.onu.serialNumber, {...f.options, automatic: true, persist: async job => registration.record(f.device, job), ...extra});
}

test('fresh automatic discovery releases only obsolete services policy after a native empty lookup', async () => {
  for (const acs of ['inherit', 'manual', 'disabled']) {
    const f = await seeded(), serial = f.model.onu.serialNumber;
    policy.save(f.device, serial, {services: 'manual', acs, ...(acs === 'manual' ? {acsUrl: 'http://192.0.2.40:7547/'} : {})});
    registration.record(f.device, {id: 'former', ponKey: '1/1/7', serialNumber: serial, status: 'verified'});
    const previous = policy.get(f.device, serial), unrelated = 'HWTC11223344';
    policy.save(f.device, unrelated, {services: 'manual', acs: 'disabled'});
    const before = structuredClone(f.device.onuOverrides[unrelated]);
    let releases = 0;
    const job = await process(f, {releaseManualServices: async (device, item, proof) => {
      releases++;
      assert.equal(f.model.registered, false);
      assert.equal(proof.nativeAbsent, true);
      assert.equal(proof.serialNumber, serial);
      assert.equal(proof.ponKey, key);
      assert.equal(proof.revision, policy.registrationRevision(device, serial));
      assert(f.commands.includes('show gpon onu by sn ' + serial));
      assert(!f.commands.some(command => /^onu \d/.test(command)));
    }});
    assert.equal(job.status, 'verified', job.message);
    assert.equal(releases, 1);
    assert.equal(policy.get(f.device, serial).services, 'inherit');
    assert.equal(policy.get(f.device, serial).acs, previous.acs);
    assert.equal(policy.get(f.device, serial).acsUrl, previous.acsUrl);
    assert.deepEqual(f.device.onuOverrides[unrelated], before);
    assert.deepEqual(f.model.onu.services.map(row => row.vlan), [100,101,102]);
    assert.equal(f.commands.filter(command => /^onu \d/.test(command)).length, 1);
    assert(!f.commands.some(command => /^no onu|^reboot|shutdown/.test(command)));
  }
});

test('confirmed manual registration also recovers an obsolete manual tag when automation is off', async () => {
  const f = await seeded(false), serial = f.model.onu.serialNumber;
  policy.save(f.device, serial, {services: 'manual'});
  const plan = await registration.prepare(f.data, f.device, f.actor, {kind: 'manual', ponKey: key, serialNumber: serial}, f.options);
  let releases = 0;
  const job = await registration.executeManual(f.data, f.device, f.actor, {token: plan.token, revision: plan.revision, confirmId: f.device.id, confirmTarget: serial, confirmImpact: true}, {...f.options, releaseManualServices: async () => { releases++; }, persist: async row => registration.record(f.device, row)});
  assert.equal(job.status, 'verified', job.message);
  assert.equal(job.automatic, false);
  assert.equal(releases, 1);
});

test('same-PON new discovery can recover a retired manual tag without replaying a recent verified job', async () => {
  const f = await seeded(), serial = f.model.onu.serialNumber;
  policy.save(f.device, serial, {services: 'manual'});
  registration.record(f.device, {id: 'old', ponKey: key, serialNumber: serial, status: 'verified'});
  const previous = f.device.onuRegistrationJobs.at(-1);
  const run = () => registration.tick(f.data, {...f.options, releaseManualServices: async () => {}, persist: async (device, row) => registration.record(device, row)});
  assert.equal((await run()).processed, 0);
  previous.updatedAt = new Date(Date.now() - 120001).toISOString();
  const now = Date.now;
  const later = now() + 2100;
  Date.now = () => later;
  try { assert.equal((await registration.tick(f.data, {...f.options, wakeDeviceId: f.device.id, releaseManualServices: async () => {}, persist: async (device, row) => registration.record(device, row)})).processed, 1); }
  finally { Date.now = now; }
  assert.equal(registration.jobs(f.device).at(-1).status, 'verified');
});

test('same-PON native registration and duplicate positions keep manual configuration protected', async () => {
  for (const addresses of [[key + ':1'], ['1/1/7:2', '1/1/8:3']]) {
    const f = await seeded(), serial = f.model.onu.serialNumber;
    policy.save(f.device, serial, {services: 'manual'});
    const before = structuredClone(f.device.onuOverrides);
    const job = await process(f, {releaseManualServices: async () => { throw Error('Must not release'); }, transportOptions: {transports: {commands: async request => {
      f.commands.push(...request.commands);
      const raw = response(request.commands, f.model);
      for (const row of raw.outputs) if (row.command === 'show gpon onu by sn ' + serial) row.stdout = addresses.map(address => 'gpon-onu_' + address).join('\n') + '\nOLT#';
      return raw;
    }}}});
    assert.equal(job.status, 'held');
    assert.match(job.message, /masih terdaftar/);
    assert.deepEqual(f.device.onuOverrides, before);
    assert.equal(f.model.registered, false);
    assert(!f.commands.some(command => /^onu \d|^no onu|^reboot/.test(command)));
  }
});

test('ambiguous or absent discovery cannot clear manual policy', async () => {
  for (const scenario of ['duplicate', 'absent', 'registered']) {
    const f = await seeded(), serial = f.model.onu.serialNumber;
    policy.save(f.device, serial, {services: 'manual'});
    if (scenario === 'registered') { f.model.registered = true; f.model.types.push({name: registration.TYPE, tcont: 1, gem: 16}); }
    const job = await process(f, {releaseManualServices: async () => { throw Error('Must not release'); }, transportOptions: {transports: {commands: async request => {
      f.commands.push(...request.commands);
      const raw = response(request.commands, f.model);
      for (const row of raw.outputs) if (row.command === 'show pon onu uncfg') {
        if (scenario === 'duplicate') row.stdout = row.stdout.replace('OLT#', 'gpon-olt_1/1/7 HG-SAMPLE ' + serial + ' N/A\nOLT#');
        if (scenario === 'absent') row.stdout = '%Code 70285 : No related information to show.\nOLT#';
      }
      return raw;
    }}}});
    assert.equal(job.status, 'held');
    assert.match(job.message, /Konfigurasi manual tetap dilindungi/);
    assert.equal(policy.get(f.device, serial).services, 'manual');
    assert(!f.commands.some(command => /^onu \d|^no onu|^reboot/.test(command)));
  }
});

test('failed or incomplete native lookup never releases policy or submits a write', async () => {
  for (const scenario of ['timeout', 'malformed']) {
    const f = await seeded(), serial = f.model.onu.serialNumber;
    policy.save(f.device, serial, {services: 'manual'});
    const job = await process(f, {releaseManualServices: async () => { throw Error('Must not release'); }, transportOptions: {transports: {commands: async request => {
      f.commands.push(...request.commands);
      if (request.commands.length === 3 && request.commands.at(-1) === 'show gpon onu by sn ' + serial) {
        if (scenario === 'timeout') return {success: false, submitted: false, error: 'CLI timeout', outputs: []};
        return {success: true, outputs: request.commands.map(command => ({command, stdout: 'incomplete'}))};
      }
      return response(request.commands, f.model);
    }}}});
    assert(['held','retrying'].includes(job.status));
    assert.equal(policy.get(f.device, serial).services, 'manual');
    assert.equal(f.model.registered, false);
    assert(!f.commands.some(command => /^onu \d|^no onu/.test(command)));
  }
});

test('missing durable callback or concurrent policy edits fail closed', async () => {
  for (const scenario of ['missing', 'changed', 'denied']) {
    const f = await seeded(), serial = f.model.onu.serialNumber;
    policy.save(f.device, serial, {services: 'manual'});
    const releaseManualServices = scenario === 'missing' ? undefined : async () => {
      if (scenario === 'changed') policy.save(f.device, serial, {acs: 'disabled'});
      else throw Error('Izin berubah');
    };
    const job = await process(f, {releaseManualServices});
    assert.equal(job.status, 'held');
    assert.equal(policy.get(f.device, serial).services, 'manual');
    assert.equal(f.model.registered, false);
  }
});

test('a read timeout during manual-policy review resumes safely without retrying a submitted registration', async () => {
  const f = await seeded(), serial = f.model.onu.serialNumber;
  policy.save(f.device, serial, {services: 'manual'});
  let timeout = true, releases = 0;
  const options = {releaseManualServices: async () => { releases++; }, transportOptions: {transports: {commands: async request => {
    f.commands.push(...request.commands);
    if (timeout && request.commands.length === 3 && request.commands.at(-1) === 'show gpon onu by sn ' + serial) {
      timeout = false;
      return {success: false, submitted: false, error: 'CLI timeout', outputs: []};
    }
    return response(request.commands, f.model);
  }}}};
  const held = await process(f, options);
  assert.equal(held.status, 'retrying');
  assert.equal(held.diagnostic.phase, 'manual-policy-review');
  assert.equal(held.diagnostic.submitted, false);
  assert.equal(releases, 0);
  const now = Date.now;
  let later = now() + 6000;
  Date.now = () => later;
  let job;
  try {
    job = await process(f, {...options, recoveryJobId: held.id});
    for (let i = 0; i < 4 && job.status === 'retrying'; i++) {
      later = job.recovery.nextAt + 1;
      job = await process(f, {...options, recoveryJobId: held.id});
    }
  }
  finally { Date.now = now; }
  assert.equal(job.status, 'verified', job.message);
  assert.equal(releases, 1);
  assert.equal(f.commands.filter(command => /^onu \d/.test(command)).length, 1);
});

test('an existing manual ONU does not keep retrying ahead of the next fresh automatic arrival', async () => {
  const f = await seeded(), serial = f.model.onu.serialNumber;
  policy.save(f.device, serial, {services: 'manual'});
  const options = {...f.options, releaseManualServices: async () => { throw Error('Must not release'); }, persist: async (device, job) => registration.record(device, job), transportOptions: {transports: {commands: async request => {
    const raw = response(request.commands, f.model);
    for (const row of raw.outputs) if (row.command === 'show gpon onu by sn ' + serial) row.stdout = 'gpon-onu_1/1/7:2\nOLT#';
    return raw;
  }}}};
  assert.equal((await registration.tick(f.data, options)).processed, 1);
  assert.equal(registration.jobs(f.device).at(-1).status, 'held');
  f.model.onu.serialNumber = 'HWTC11223344';
  const now = Date.now, later = now() + 21000;
  Date.now = () => later;
  try { assert.equal((await registration.tick(f.data, options)).processed, 1); }
  finally { Date.now = now; }
  assert.equal(registration.jobs(f.device).at(-1).status, 'verified');
  assert.equal(policy.get(f.device, serial).services, 'manual');
});

test('normal inherited services add no policy callback or extra review session', async () => {
  const f = await seeded();
  let reviews = 0;
  const job = await process(f, {releaseManualServices: async () => { reviews++; }});
  assert.equal(job.status, 'verified', job.message);
  assert.equal(reviews, 0);
  assert.equal(f.commands.filter(command => command === 'show gpon onu by sn ' + f.model.onu.serialNumber).length, 7);
});

test('policy revision is JSONB-order stable and stale release preserves every override', () => {
  const f = fixture(), serial = f.model.onu.serialNumber;
  policy.save(f.device, serial, {services: 'manual', acs: 'disabled'});
  const revision = policy.registrationRevision(f.device, serial);
  f.device.onuOverrides[serial] = Object.fromEntries(Object.entries(f.device.onuOverrides[serial]).reverse());
  assert.equal(policy.registrationRevision(f.device, serial), revision);
  assert.throws(() => policy.releaseRegistrationServices(f.device, serial, 'wrong'), /berubah/);
  policy.releaseRegistrationServices(f.device, serial, revision);
  assert.equal(policy.get(f.device, serial).services, 'inherit');
  assert.equal(policy.get(f.device, serial).acs, 'disabled');
  assert.throws(() => policy.releaseRegistrationServices(f.device, serial, revision), /berubah/);
});

let stored, saves = 0;
const store = require('../src/store');
const serverPath = require.resolve('../src/server');
const server = new Module(serverPath, module);
server.filename = serverPath;
server.paths = Module._nodeModulePaths(path.dirname(serverPath));
const originalRequire = server.require.bind(server);
server.require = name => name === './store' ? {...store, loadStore: async () => stored, peekStore: () => stored, saveStore: async data => { stored = data; saves++; return data; }} : originalRequire(name);
server._compile(fs.readFileSync(serverPath, 'utf8') + '\nmodule.exports.releaseManualServices=releaseOltRegistrationManualServices;module.exports.persistRegistration=persistOltRegistration;', serverPath);

test('durable release audits once and rechecks actor, mode, connection, preset, revision and proof expiry', async () => {
  for (const scenario of ['valid', 'role', 'inactive', 'connection', 'preset', 'catalogue', 'mode', 'policy', 'expired', 'future', 'serial', 'native', 'status', 'address']) {
    const f = await seeded(), serial = f.model.onu.serialNumber;
    policy.save(f.device, serial, {services: 'manual', acs: 'disabled'});
    stored = structuredClone(f.data); saves = 0;
    const job = {id: 'new-enrollment', actorId: f.actor.id, serialNumber: serial, ponKey: key, status: 'preparing', address: '', automatic: true, presetRevision: pnp.presets(f.device)[key].revision, catalogueRevision: require('../src/olt-zte-catalogue').selectionRevision(f.device)};
    const proof = {serialNumber: serial, ponKey: key, connection: registration.connection(f.device), revision: policy.registrationRevision(f.device, serial), nativeAbsent: true, checkedAt: Date.now()};
    const current = stored.oltDevices.find(row => row.id === f.device.id);
    if (scenario === 'role') stored.users.find(row => row.id === f.actor.id).role = 'finance';
    if (scenario === 'inactive') stored.users.find(row => row.id === f.actor.id).active = false;
    if (scenario === 'connection') current.host = '192.0.2.241';
    if (scenario === 'preset') current.onuPnpPresets[key].revision = require('node:crypto').randomUUID();
    if (scenario === 'catalogue') job.catalogueRevision = 'changed';
    if (scenario === 'mode') current.onuRegistration[key].enabled = false;
    if (scenario === 'policy') policy.save(current, serial, {acs: 'manual', acsUrl: 'http://192.0.2.40:7547/'});
    if (scenario === 'expired') proof.checkedAt -= 30001;
    if (scenario === 'future') proof.checkedAt += 10000;
    if (scenario === 'serial') proof.serialNumber = 'HWTC11223344';
    if (scenario === 'native') proof.nativeAbsent = false;
    if (scenario === 'status') job.status = 'configuring';
    if (scenario === 'address') job.address = key + ':1';
    if (scenario === 'valid') {
      const result = await server.exports.releaseManualServices(f.device, job, proof);
      assert.equal(result.services, 'inherit');
      assert.equal(saves, 1);
      assert.equal(policy.get(stored.oltDevices[0], serial).acs, 'disabled');
      assert.equal(stored.activity[0].meta.action, 'olt-registration-manual-policy-release');
      await assert.rejects(server.exports.releaseManualServices(f.device, job, proof));
      assert.equal(saves, 1);
    } else {
      await assert.rejects(server.exports.releaseManualServices(f.device, job, proof), undefined, scenario);
      assert.equal(saves, 0, scenario);
      assert.equal(current.onuOverrides[serial].services, 'manual', scenario);
    }
  }
});

test('durable manual review saves diagnostics only and checks latest policy, actor, connection and preset',async()=>{
 for(const scenario of ['valid','retrying','configuring','registering','preparing','address','value','revision','connection','old-address','role','preset','mode','changed-policy']){
  const f=await seeded(),serial=f.model.onu.serialNumber;policy.save(f.device,serial,{services:'manual',acs:'disabled'});
  const job={id:'relocation-review',actorId:f.actor.id,serialNumber:serial,ponKey:key,status:'relocating',address:'',automatic:true,presetRevision:pnp.presets(f.device)[key].revision,catalogueRevision:require('../src/olt-zte-catalogue').selectionRevision(f.device),manualRegistrationReview:{connection:registration.connection(f.device),revision:policy.registrationRevision(f.device,serial),oldAddress:'1/1/8:7'}};
  stored=structuredClone(f.data);saves=0;const current=stored.oltDevices[0];
  if(['retrying','configuring','registering','preparing'].includes(scenario))job.status=scenario;
  if(scenario==='address')job.address=key+':1';
  if(scenario==='value')job.value={address:key+':1'};
  if(scenario==='revision')job.manualRegistrationReview.revision='stale';
  if(scenario==='connection')current.host='192.0.2.241';
  if(scenario==='old-address')job.manualRegistrationReview.oldAddress=key+':1';
  if(scenario==='role')stored.users[0].role='finance';
  if(scenario==='preset')current.onuPnpPresets[key].revision='changed';
  if(scenario==='mode')current.onuRegistration[key].enabled=false;
  if(scenario==='changed-policy')policy.save(current,serial,{acs:'manual',acsUrl:'http://192.0.2.41:7547/'});
  if(['valid','retrying'].includes(scenario)){
   await server.exports.persistRegistration(f.device,job);assert.equal(saves,1);assert.equal(policy.get(stored.oltDevices[0],serial).services,'manual');
   assert.equal(registration.jobs(stored.oltDevices[0]).at(-1).status,job.status);
  }else{await assert.rejects(server.exports.persistRegistration(f.device,job),undefined,scenario);assert.equal(saves,0,scenario);}
 }
});

test('durable release after relocation requires a matching verified encrypted-backup audit',async()=>{
 for(const scenario of ['valid','missing','unverified','backup','destination','revision']){
  const f=await seeded(),serial=f.model.onu.serialNumber;policy.save(f.device,serial,{services:'manual',acs:'disabled'});
  const revision=policy.registrationRevision(f.device,serial),job={id:'verified-relocation',actorId:f.actor.id,serialNumber:serial,ponKey:key,status:'preparing',address:'',automatic:true,presetRevision:pnp.presets(f.device)[key].revision,catalogueRevision:require('../src/olt-zte-catalogue').selectionRevision(f.device),manualRegistrationReview:{connection:registration.connection(f.device),revision,oldAddress:'1/1/8:7'},relocation:{oldAddress:'1/1/8:7',destination:key,status:'verified',backupId:Date.now()+'-'+require('node:crypto').randomUUID()}};
  stored=structuredClone(f.data);saves=0;const current=stored.oltDevices[0],record={...structuredClone(job),status:'relocating'};
  if(scenario==='unverified')record.relocation.status='prepared';
  if(scenario==='backup')record.relocation.backupId='different';
  if(scenario==='destination')record.relocation.destination='1/1/12';
  if(scenario==='revision')record.manualRegistrationReview.revision='changed';
  if(scenario!=='missing')registration.record(current,record);
  const proof={serialNumber:serial,ponKey:key,connection:registration.connection(f.device),revision,nativeAbsent:true,checkedAt:Date.now()};
  if(scenario==='valid'){
   await server.exports.releaseManualServices(f.device,job,proof);assert.equal(saves,1);assert.equal(policy.get(stored.oltDevices[0],serial).services,'inherit');assert.equal(policy.get(stored.oltDevices[0],serial).acs,'disabled');
  }else{await assert.rejects(server.exports.releaseManualServices(f.device,job,proof),undefined,scenario);assert.equal(saves,0,scenario);}
 }
});
