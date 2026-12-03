'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTemplate, buildReferenceTemplate, installFreshTemplate, isTemplateKey } = require('../deploy/genieacs/ui-template');

test('Other WAN tables cover sparse WANDevice and connection indices without hiding WiFi or moving native parameters', () => {
  const { patchOtherWanTemplate } = require('../deploy/genieacs/ui-template');
  const source = require('../deploy/genieacs/ui-reference.json'), before = structuredClone(source);
  const rows = patchOtherWanTemplate(source);
  assert.deepEqual(source, before);
  assert.deepEqual(patchOtherWanTemplate(rows), rows);
  assert.equal(new Set(rows.map(row => row._id)).size, rows.length);
  const fallback = rows.filter(row => row._id.startsWith('ui.device.22.'));
  for (const parameter of ['InternetGatewayDevice.WANDevice', 'WANConnectionDevice', 'WANPPPConnection', 'WANIPConnection', 'Device.PPP.Interface', 'Device.IP.Interface']) {
    assert(fallback.some(row => row.value === parameter), parameter);
  }
  assert(rows.some(row => row._id === 'ui.device.25.components.1.type' && row.value === "'all-parameters'"));
  assert(!rows.some(row => /^ui\.device\.(?:2[6-9]|[3-9]\d)\./.test(row._id)));
  for (const row of source.filter(row => /WLANConfiguration|Hosts\.Host|VirtualParameters\./.test(row.value) && !row._id.startsWith('ui.device.22.'))) {
    assert(rows.some(current => current._id === row._id && current.value === row.value), row._id);
  }
  for (const row of source.filter(row => !row._id.startsWith('ui.device.'))) assert(rows.some(current => current._id === row._id && current.value === row.value));
  for (const row of fallback.filter(row => row._id.endsWith('.parameter'))) assert(!/\.[0-9]+(?:\.|$)/.test(row.value));
});

test('native WAN inventory is not gated by vendor names or fixed indices; vendor controls remain in closed advanced sections', () => {
  const { patchOtherWanTemplate, patchNativeWanTemplate } = require('../deploy/genieacs/ui-template');
  const before = patchOtherWanTemplate(require('../deploy/genieacs/ui-reference.json'));
  const source = structuredClone(before), rows = patchNativeWanTemplate(before);
  assert.deepEqual(before, source);
  assert.deepEqual(patchNativeWanTemplate(rows), rows);
  assert.equal(new Set(rows.map(row => row._id)).size, rows.length);
  assert.equal(rows.find(row => row._id === 'ui.device.22.filter').value, 'COALESCE(DeviceID.Manufacturer <> "MikroTik", TRUE)');
  assert(rows.some(row => row._id === 'ui.device.4.components.99.element.tag' && row.value === '"details"'));
  assert(!rows.some(row => row._id.startsWith('ui.device.4.components.99.') && row._id.endsWith('.open')));
  for (const row of source.filter(row => /\.parameter$/.test(row._id))) {
    assert(rows.some(current => current.value === row.value), row._id + ': vendor field lost');
  }
  for (const row of source.filter(row => !row._id.startsWith('ui.device.') || /WLANConfiguration|Hosts\.Host|VirtualParameters\./.test(row.value))) {
    assert(rows.some(current => current._id === row._id && current.value === row.value), row._id);
  }
  assert(rows.some(row => row._id === 'ui.device.25.components.1.type' && row.value === "'all-parameters'"));
  const conflict = [...before, { _id: 'ui.device.4.components.99.type', value: '"tags"' }];
  assert.throws(() => patchNativeWanTemplate(conflict), /sudah digunakan/);
});

function fixture(options = {}) {
  const original = [
    { _id: 'ui.device.0.type', value: '"tags"' },
    { _id: 'ui.device.99.type', value: '"parameter"' },
    { _id: 'ui.device.0.element', value: '"div"' },
    { _id: 'cwmp.auth', value: 'AUTH("kept", "kept")' },
    { _id: 'ui.custom.value', value: '"kept"' }
  ];
  const config = new Map(original.map(row => [row._id, { ...row }]));
  let reads = 0, writes = 0, failures = 0;
  return { config, original, options: {
    initialized: true,
    read: async () => {
      reads++;
      if (reads === 2 && options.invalidReadback) return [];
      return [...config.values()];
    },
    put: async (id, body) => {
      if (++writes === 30 && options.writeFails && !failures++) throw Error('Fixture unavailable');
      for (const key of config.keys()) assert(!(id.startsWith(key + '.') || key.startsWith(id + '.')), 'Scalar/object prefix conflict: ' + id);
      config.set(id, { _id: id, ...body });
    },
    remove: async id => {
      if (id === 'ui.device.99.type' && options.deleteFails && !failures++) throw Error('Fixture unavailable');
      config.delete(id);
    }
  } };
}

test('generic UI is deterministic, scoped, bounded and ends with all parameters', () => {
  const rows = buildTemplate(['Device.DeviceInfo.*']);
  assert.deepEqual(rows, buildTemplate(['Device.DeviceInfo.*']));
  assert(rows.length > 300 && rows.length < 1200);
  assert.equal(new Set(rows.map(row => row._id)).size, rows.length);
  assert(rows.every(row => isTemplateKey(row._id) && typeof row.value === 'string'));
  assert(rows.some(row => row.value === '"Semua Parameter"' && row._id.startsWith('ui.device.7.')));
  assert(rows.some(row => row.value === '"all-parameters"' && row._id.startsWith('ui.device.7.')));
  assert(rows.some(row => row.value === '100' && row._id.endsWith('.limit')));
  assert.deepEqual(rows.filter(row => /^ui\.filters\.\d+\.type$/.test(row._id)).map(row => row.value),
    ['"string"', '"string"', '"string"', '"tag"']);
  assert(!JSON.stringify(rows).match(/https?:|192\.168\.|172\.16\.|@|<script/i));
});
test('native nested WAN/WiFi/client tables do not assume model, instance number, SSID band or cached count', () => {
  const rows = buildTemplate(), paths = rows.filter(row => row._id.endsWith('.parameter')).map(row => row.value);
  for (const root of ['InternetGatewayDevice.WANDevice', 'WANConnectionDevice', 'WANPPPConnection', 'WANIPConnection',
    'InternetGatewayDevice.LANDevice', 'WLANConfiguration', 'Hosts.Host', 'Device.WiFi.Radio', 'Device.WiFi.SSID', 'Device.Hosts.Host']) {
    assert(paths.includes(root), root);
  }
  assert(!paths.some(value => /\.[0-9]+(?:\.|$)|\.\*/.test(value)));
  assert(paths.includes('Active'));
  assert(paths.includes('HostName'));
  assert(paths.includes('VirtualParameters.activedevices'));
  assert(!paths.includes('TotalAssociations'));
});
test('sensitive credentials stay out of the device list and in a closed details section', () => {
  const rows = buildTemplate();
  assert(!rows.filter(row => row._id.startsWith('ui.index.')).some(row => /password|passphrase|presharedkey/i.test(row.value)));
  const secretType = rows.find(row => row.value === '"Kredensial perangkat dan WiFi"')._id;
  const base = secretType.split('.').slice(0, 3).join('.');
  assert(rows.some(row => row._id === base + '.element.tag' && row.value === '"details"'));
  assert(!rows.some(row => row._id.startsWith(base + '.') && row._id.endsWith('.open')));
  for (const row of rows.filter(row => /password|passphrase|presharedkey/i.test(row.value))) {
    assert(row._id.startsWith(base + '.'), row._id);
  }
});
test('existing ACS UI is untouched without even a snapshot or login request', async () => {
  const fail = async () => { throw Error('Must not touch existing UI'); };
  assert.deepEqual(await installFreshTemplate({ initialized: false, read: fail, put: fail, remove: fail }),
    { installed: false, reason: 'existing-ui' });
});
test('fresh install verifies the full template while preserving non-template config and auth', async () => {
  const f = fixture(), result = await installFreshTemplate(f.options);
  assert(result.installed);
  assert.equal(result.entries, buildReferenceTemplate().length);
  assert(!f.config.has('ui.device.99.type'));
  for (const row of f.original.filter(row => !isTemplateKey(row._id))) assert.deepEqual(f.config.get(row._id), row);
});
for (const failure of ['writeFails', 'deleteFails', 'invalidReadback']) test('failed fresh UI ' + failure + ' restores its snapshot', async () => {
  const f = fixture({ [failure]: true });
  await assert.rejects(installFreshTemplate(f.options), /UI awal dipulihkan/);
  assert.deepEqual([...f.config.values()].sort((a,b) => a._id.localeCompare(b._id)),
    [...f.original].sort((a,b) => a._id.localeCompare(b._id)));
});
test('invalid snapshot fails before making any config changes', async () => {
  let writes = 0;
  await assert.rejects(installFreshTemplate({ initialized: true, read: async () => ({}), put: async () => writes++ }), /Snapshot/);
  assert.equal(writes, 0);
});
test('fresh dashboard covers production monitoring capabilities without copying site data or device-instance assumptions',()=>{
 const rows=buildTemplate(),charts=[...new Set(rows.filter(row=>row._id.startsWith('ui.overview.charts.')).map(row=>row._id.split('.')[3]))];
 assert.deepEqual(charts,['online','manufacturer','optical','temperature','clients','access','registered']);
 for(const name of ['getSerialNumber','getpppuptime','pppoeMac','pppoePassword'])assert(rows.some(row=>row.value==='VirtualParameters.'+name));
 assert(rows.some(row=>row.value==='DATE_STRING(Events.Registered)'));assert(!JSON.stringify(rows).match(/FAKE\.NET|172\.16\.|fakenet@/));
});
test('chart expressions stay compact enough for native query synthesis and mobile CSS patches are idempotent',()=>{
 const {patchResponsiveUi,responsiveStyle}=require('../deploy/genieacs/ui-template'),rows=buildTemplate();
 for(const row of rows.filter(row=>row._id.endsWith('.filter')))assert(row.value.length<2200,row._id+' too complex');
 const files=new Map([['/fixture/app-TEST.css','.overview-chart-group{}#header>nav{}']]),api={existsSync:key=>key==='/fixture'||files.has(key),readdirSync:()=>['app-TEST.css'],readFileSync:key=>files.get(key),copyFileSync:(a,b)=>files.set(b,files.get(a)),writeFileSync:(key,value)=>files.set(key,value)};
 assert.deepEqual(patchResponsiveUi(['/fixture'],api),['app-TEST.css']);assert(files.get('/fixture/app-TEST.css').endsWith(responsiveStyle));assert.deepEqual(patchResponsiveUi(['/fixture'],api),[]);assert.equal(files.get('/fixture/app-TEST.css.billing-responsive.bak'),'.overview-chart-group{}#header>nav{}');
});
test('production-equivalent template includes overview, full device listing, vendor panels and safe summon without copying runtime configuration',()=>{
 const rows=buildReferenceTemplate(),keys=new Set(rows.map(row=>row._id));assert(rows.length>3900&&rows.length<4300);assert.equal(keys.size,rows.length);assert(rows.every(row=>isTemplateKey(row._id)&&typeof row.value==='string'));
 assert(rows.filter(row=>/^ui.index.\d+.label$/.test(row._id)).length>=17);
 for(const word of ['WANPPPConnection','WANIPConnection','WLANConfiguration','Hosts.Host','VirtualParameters.RXPower','VirtualParameters.userAdmin'])assert(rows.some(row=>row.value.includes(word)),word);
 assert(rows.some(row=>row.value.includes('all-parameters')&&row._id.startsWith('ui.device.25.')));
 for(const row of rows.filter(row=>row._id.endsWith('.parameters')&&row._id.includes('ui.device')))assert(!['Device','InternetGatewayDevice','VirtualParameters'].includes(row.value.replace(/^['"]|['"]$/g,'')));
 assert(!JSON.stringify(rows).match(/pastebin|172\.16\.|192\.168\.|fakehotspot|radboox|AUTH\(|billing123|secretKey/i));
});
