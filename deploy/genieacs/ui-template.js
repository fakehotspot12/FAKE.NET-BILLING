'use strict';

// Native GenieACS 1.2 components; no model-specific instance numbers or runtime data.
const VERSION = '2';
const responsiveStyle = '\n/* BILLING_ACS_RESPONSIVE_V2 */\n'
  + '.overview-chart-group{flex-wrap:wrap;align-items:flex-start}'
  + '#content{min-width:0}.page-overview{max-width:100%}'
  + '@media(max-width:700px){#header>nav{position:static;display:block;clear:both;max-width:100%;overflow-x:auto}'
  + '#header>nav>ul{display:flex;white-space:nowrap;margin:0 6px}#header>nav>ul>li{flex:0 0 auto}'
  + '#header>nav>ul>li>a{min-width:0;padding:8px 12px}'
  + '#header>.drawer-wrapper{width:calc(100% - 12px);margin-left:0;left:6px}'
  + '.page-overview .pie-chart{box-sizing:border-box;max-width:calc(100% - 16px);margin:8px}'
  + '.page-overview .pie-chart>.legend{margin:10px 0;white-space:normal}'
  + '.page-overview .pie-chart>svg{max-width:100%;height:auto}}\n';
const summonLeafPaths = [
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.Name',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.Enable',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.ConnectionType',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.Name',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.Enable',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.ConnectionType',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.ConnectionStatus',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.AddressingType',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.Channel',
  'InternetGatewayDevice.LANDevice.*.Hosts.Host.*.HostName',
  'InternetGatewayDevice.LANDevice.*.Hosts.Host.*.IPAddress',
  'InternetGatewayDevice.LANDevice.*.Hosts.Host.*.MACAddress',
  'InternetGatewayDevice.LANDevice.*.Hosts.Host.*.Active',
  'InternetGatewayDevice.LANDevice.*.Hosts.Host.*.InterfaceType',
  'Device.IP.Interface.*.Name', 'Device.IP.Interface.*.Enable', 'Device.IP.Interface.*.Status',
  'Device.IP.Interface.*.IPv4Address.*.IPAddress', 'Device.IP.Interface.*.IPv4Address.*.SubnetMask',
  'Device.WiFi.Radio.*.Name', 'Device.WiFi.Radio.*.Enable', 'Device.WiFi.Radio.*.OperatingFrequencyBand',
  'Device.WiFi.Radio.*.Channel', 'Device.WiFi.Radio.*.OperatingStandards',
  'Device.WiFi.SSID.*.Status', 'Device.WiFi.SSID.*.LowerLayers',
  'Device.WiFi.AccessPoint.*.SSIDReference', 'Device.WiFi.AccessPoint.*.Enable',
  'Device.Hosts.Host.*.HostName', 'Device.Hosts.Host.*.IPAddress', 'Device.Hosts.Host.*.PhysAddress',
  'Device.Hosts.Host.*.Active', 'Device.Hosts.Host.*.Layer1Interface'
];
const quote = value => JSON.stringify(value);
const component = (type, attrs = {}) => ({ type: quote(type), ...attrs });
const field = (label, parameter) => ({ label: quote(label), parameter });
const table = (label, parameter, columns, attrs = {}) => component('parameter-table', {
  label: label ? quote(label) : 'null', parameter, childParameters: columns, ...attrs
});
const container = (tag, components, style = '') => component('container', {
  element: { tag: quote(tag), attributes: { style: quote(style) } }, components
});
const scroll = child => container('div', [child], 'display:block;box-sizing:border-box;width:100%;min-width:0;max-width:100%;overflow-x:auto;');
const heading = label => container('h2', [quote(label)]);
const section = (label, children) => {
  const result = container('section', [heading(label), ...children],
    'box-sizing:border-box;width:100%;min-width:0;max-width:100%;margin:0 0 1.25rem;');
  result.element.attributes.class = quote('billing-acs-ui');
  return result;
};
const scopedStyle = '.billing-acs-ui table.table{width:max-content;min-width:100%;max-width:none;table-layout:auto}'
  + '.billing-acs-ui table.table th,.billing-acs-ui table.table td{white-space:nowrap}'
  + '.billing-acs-ui h2{font-size:18px;letter-spacing:0}'
  + '.billing-acs-ui table.table table.table{min-width:0}';

function lanTable(label, parameter, columns, attrs = {}) {
  return table(null, 'InternetGatewayDevice.LANDevice', [
    table(label, parameter, columns, attrs)
  ]);
}

function wanTable(columns) {
  return table(null, 'InternetGatewayDevice.WANDevice', [
    table('Koneksi WAN', 'WANConnectionDevice', columns)
  ]);
}

function flatten(value, prefix = '', result = []) {
  if (typeof value === 'string') result.push({ _id: prefix, value });
  else for (const [key, child] of Object.entries(value)) flatten(child, prefix ? `${prefix}.${key}` : key, result);
  return result;
}

function buildTemplate(summonParameters = []) {
  const summary = component('parameter-list', { parameters: [
    field('Serial Number', 'DeviceID.SerialNumber'),
    field('Produsen', 'COALESCE(Device.DeviceInfo.Manufacturer, InternetGatewayDevice.DeviceInfo.Manufacturer)'),
    field('Model', 'DeviceID.ProductClass'),
    field('Firmware', 'COALESCE(Device.DeviceInfo.SoftwareVersion, InternetGatewayDevice.DeviceInfo.SoftwareVersion)'),
    field('Akun PPPoE', 'COALESCE(VirtualParameters.pppoeUsername, VirtualParameters.pppoeUsername2)'),
    field('IP PPPoE', 'VirtualParameters.pppoeIP'),
    field('VLAN Internet', 'VirtualParameters.wanVlan'),
    field('IP TR069', 'VirtualParameters.IPTR069'),
    field('Mode PON', 'VirtualParameters.getponmode'),
    field('Redaman (dBm)', 'VirtualParameters.RXPower'),
    field('Suhu (C)', 'VirtualParameters.gettemp'),
    field('Klien aktif', 'VirtualParameters.activedevices'),
    field('Uptime perangkat', 'VirtualParameters.getdeviceuptime'),
    field('Uptime PPPoE', 'VirtualParameters.getpppuptime'),
    field('MAC PPPoE', 'VirtualParameters.pppoeMac'),
    field('SN PON', 'VirtualParameters.getSerialNumber'),
    field('Terdaftar', 'DATE_STRING(Events.Registered)'),
    component('container', { label: quote('Inform terakhir'), element: quote('span.inform'), components: [
      component('parameter', { parameter: 'DATE_STRING(Events.Inform)' }),
      component('overview-dot', { chart: quote('online') }),
      component('summon-button', { parameters: [...new Set([...summonParameters, ...summonLeafPaths])] })
    ] })
  ] });
  const vlanColumn = field('VLAN', 'COALESCE(X_HW_VLAN, X_ZTE-COM_VLANID, X_FH_VLANID, X_CMCC_VLANIDMark, X_CMCC_VLANID, X_GC_VLANIDMark, X_GC_VLANID, X_CT-COM_VLANID, X_CT-COM_VLANIDMark, VLANID, VLANIDMark)');
  const pppColumns = [field('Nama', 'Name'), vlanColumn, field('Aktif', 'Enable'), field('Status', 'ConnectionStatus'),
    field('Username', 'Username'), field('IP', 'ExternalIPAddress'), field('Tipe', 'ConnectionType')];
  const ipColumns = [field('Nama', 'Name'), vlanColumn, field('Aktif', 'Enable'), field('Status', 'ConnectionStatus'),
    field('IP', 'ExternalIPAddress'), field('Tipe', 'ConnectionType'), field('Mode IP', 'AddressingType')];
  const hostColumns = [field('Nama perangkat', 'HostName'), field('IP', 'IPAddress'), field('MAC', 'MACAddress'),
    field('Aktif', 'Active'), field('Antarmuka', 'InterfaceType')];
  const wifiColumns = [field('SSID', 'SSID'), field('Aktif', 'Enable'), field('Status', 'Status'),
    field('Standar', 'Standard'), field('Kanal', 'Channel'), field('Keamanan', 'BeaconType')];
  const wifiPasswords = [field('SSID', 'SSID'), field('KeyPassphrase', 'KeyPassphrase'),
    field('Huawei Key', 'X_HW_PreSharedKey'), table('Pre-Shared Key', 'PreSharedKey', [
      field('KeyPassphrase', 'KeyPassphrase'), field('PreSharedKey', 'PreSharedKey')
    ])];
  const device = [
    section('Ringkasan Perangkat', [container('style', [quote(scopedStyle)]), component('tags'), scroll(summary)]),
    section('WAN PPPoE dan IP', [scroll(wanTable([
      table('PPPoE', 'WANPPPConnection', pppColumns), table('IP / Bridge', 'WANIPConnection', ipColumns)
    ])), scroll(table('PPP (TR181)', 'Device.PPP.Interface', [field('Nama', 'Name'), field('Aktif', 'Enable'),
      field('Status', 'Status'), field('Username', 'Username'), field('Antarmuka', 'LowerLayers')])),
    scroll(table('IP (TR181)', 'Device.IP.Interface', [field('Nama', 'Name'), field('Aktif', 'Enable'),
      field('Status', 'Status'), table('IPv4', 'IPv4Address', [field('IP', 'IPAddress'), field('Mask', 'SubnetMask')])]))]),
    section('WiFi', [scroll(lanTable('SSID (TR098)', 'WLANConfiguration', wifiColumns)),
      scroll(table('Radio (TR181)', 'Device.WiFi.Radio', [field('Nama', 'Name'), field('Aktif', 'Enable'),
        field('Band', 'OperatingFrequencyBand'), field('Kanal', 'Channel'), field('Standar', 'OperatingStandards')])),
      scroll(table('SSID (TR181)', 'Device.WiFi.SSID', [field('SSID', 'SSID'), field('Nama', 'Name'),
        field('Aktif', 'Enable'), field('Status', 'Status'), field('Radio', 'LowerLayers')])),
      scroll(table('Access Point (TR181)', 'Device.WiFi.AccessPoint', [field('SSID', 'SSIDReference'),
        field('Aktif', 'Enable'), field('Keamanan', 'Security.ModeEnabled')]))]),
    section('Perangkat LAN / WiFi', [scroll(lanTable('Klien (TR098)', 'Hosts.Host', hostColumns)),
      scroll(table('Klien (TR181)', 'Device.Hosts.Host', [field('Nama perangkat', 'HostName'), field('IP', 'IPAddress'),
        field('MAC', 'PhysAddress'), field('Aktif', 'Active'), field('Antarmuka', 'Layer1Interface')])),
      scroll(lanTable('Port LAN', 'LANEthernetInterfaceConfig', [field('Aktif', 'Enable'), field('Status', 'Status'),
        field('MAC', 'MACAddress'), field('Kecepatan', 'MaxBitRate')]))]),
    container('details', [container('summary', [quote('Kredensial perangkat dan WiFi')]),
      scroll(component('parameter-list', { parameters: [field('User admin', 'VirtualParameters.userAdmin'),
        field('Password admin', 'VirtualParameters.userPassword'), field('Super admin', 'VirtualParameters.superAdmin'),
        field('Password super admin', 'VirtualParameters.superPassword'), field('Username PPPoE', 'VirtualParameters.pppoeUsername'),
        field('Password PPPoE', 'VirtualParameters.pppoePassword')] })),
      scroll(wanTable([table('Kredensial PPPoE', 'WANPPPConnection', [field('Username', 'Username'), field('Password', 'Password')])])),
      scroll(table('Kredensial PPP (TR181)', 'Device.PPP.Interface', [field('Username', 'Username'), field('Password', 'Password')])),
      scroll(lanTable('Kunci WiFi (TR098)', 'WLANConfiguration', wifiPasswords)),
      scroll(table('Kunci WiFi (TR181)', 'Device.WiFi.AccessPoint', [field('SSID', 'SSIDReference'),
        field('KeyPassphrase', 'Security.KeyPassphrase'), field('PreSharedKey', 'Security.PreSharedKey')]))
    ], 'width:100%;min-width:0;max-width:100%;margin-bottom:1.25rem;'),
    section('Fault Perangkat', [scroll(component('device-faults'))]),
    section('Aksi Perangkat', [scroll(component('device-actions'))]),
    section('Semua Parameter', [scroll(component('all-parameters', { limit: '100' }))])
  ];
  const index = [
    component('device-link', { ...field('Serial Number', 'DeviceID.SerialNumber'), components: [component('parameter')] }),
    field('Model', 'DeviceID.ProductClass'), field('PPPoE', 'VirtualParameters.pppoeUsername'),
    field('VLAN Internet', 'VirtualParameters.wanVlan'),
    field('IP TR069', 'VirtualParameters.IPTR069'), field('Redaman (dBm)', 'VirtualParameters.RXPower'),
    field('Suhu (C)', 'VirtualParameters.gettemp'), field('Klien aktif', 'VirtualParameters.activedevices'),
    component('container', { ...field('Inform terakhir', 'DATE_STRING(Events.Inform)'), element: quote('span.inform'), components: [
      component('parameter'), component('overview-dot', { chart: quote('online') })
    ] }), component('tags', { ...field('Tag', 'Tags'), unsortable: 'true', writable: 'false' })
  ];
  const filters = [field('Serial Number', 'DeviceID.SerialNumber'), field('Model', 'DeviceID.ProductClass'),
    field('PPPoE', 'VirtualParameters.pppoeUsername')].map(value => ({ ...value, type: quote('string') }));
  filters.push({ ...field('Tag', 'Tags'), type: quote('tag') });
  const slices = {
    online: { label: quote('Inform < 10 menit'), color: quote('#249867'), filter: 'Events.Inform > NOW() - 600000' },
    stale: { label: quote('Inform 10 menit - 24 jam'), color: quote('#be8421'),
      filter: 'Events.Inform <= NOW() - 600000 AND Events.Inform > NOW() - 86400000' },
    offline: { label: quote('Inform > 24 jam / belum ada'), color: quote('#b24b50'),
      filter: 'Events.Inform <= NOW() - 86400000 OR Events.Inform IS NULL' }
  };
  const slice = (label, color, filter) => ({ label: quote(label), color: quote(color), filter });
  const chart = (label, slices) => ({ label: quote(label), slices });
  const available = p => `${p} IS NOT NULL AND ${p} <> "" AND ${p} <> "N/A" AND ${p} <> "-"`;
  const missing = p => `${p} IS NULL OR ${p} = "" OR ${p} = "N/A" OR ${p} = "-"`;
  const vendor = 'DeviceID.Manufacturer';
  const isHuawei = `${vendor} LIKE "Huawei%" OR ${vendor} LIKE "HUAWEI%" OR ${vendor} LIKE "EcomTech%"`;
  const isZte = `${vendor} LIKE "ZTE%"`;
  const isFh = `${vendor} LIKE "FiberHome%" OR ${vendor} LIKE "FIBERHOME%"`;
  const pon = 'VirtualParameters.getponmode', rx = 'VirtualParameters.RXPower', temp = 'VirtualParameters.gettemp', active = 'VirtualParameters.activedevices';
  // VPs may be strings. Fixed-width decimal matches keep negative dBm ordering
  // correct and stay below the native query synthesizer's complexity limit.
  const decimal = (p, width, sign = '') => `(${p} LIKE ${quote(sign + '_'.repeat(width))} OR ${p} LIKE ${quote(sign + '_'.repeat(width) + '.%')})`;
  const opticalNormal = `(${rx} > -27 AND ${rx} < 0) OR ${decimal(rx,1,'-')} OR (${decimal(rx,2,'-')} AND ${rx} < "-27")`;
  const opticalWeak = `(${rx} >= -70 AND ${rx} <= -27) OR (${decimal(rx,2,'-')} AND ${rx} >= "-27" AND ${rx} < "-71")`;
  const tempCool = `(${temp} >= 0 AND ${temp} < 45) OR ${decimal(temp,1)} OR (${decimal(temp,2)} AND ${temp} < "45")`;
  const tempWarm = `(${temp} >= 45 AND ${temp} < 60) OR (${decimal(temp,2)} AND ${temp} >= "45" AND ${temp} < "60")`;
  const tempHot = `(${temp} >= 60 AND ${temp} < 200) OR (${decimal(temp,2)} AND ${temp} >= "60") OR ${temp} LIKE "1__%"`;
  const charts = {
    online: chart('Inform Perangkat', slices),
    manufacturer: chart('Produsen Perangkat', {
      huawei: slice('Huawei', '#249867', isHuawei), zte: slice('ZTE', '#287db6', isZte),
      fiberhome: slice('FiberHome', '#be8421', isFh),
      other: slice('Lainnya / belum terbaca', '#7b8490', `(${vendor} IS NULL) OR NOT ((${isHuawei}) OR (${isZte}) OR (${isFh}))`)
    }),
    optical: chart('Redaman Optik', {
      normal: slice('Di atas -27 dBm', '#249867', opticalNormal),
      weak: slice('-27 dBm atau lebih lemah', '#b24b50', opticalWeak),
      unknown: slice('Belum terukur / tidak valid', '#7b8490', `(${missing(rx)}) OR NOT ((${opticalNormal}) OR (${opticalWeak}))`)
    }),
    temperature: chart('Suhu Perangkat', {
      normal: slice('Di bawah 45 C', '#249867', tempCool), warm: slice('45 - 59 C', '#be8421', tempWarm),
      hot: slice('60 C ke atas', '#b24b50', tempHot),
      unknown: slice('Belum terukur', '#7b8490', `(${missing(temp)}) OR NOT ((${tempCool}) OR (${tempWarm}) OR (${tempHot}))`)
    }),
    clients: chart('Klien Terkoneksi', {
      none: slice('0 klien', '#7b8490', `${active} = "0" OR ${active} = 0`),
      present: slice('Ada klien aktif', '#287db6', `(${available(active)}) AND ${active} <> "0" AND ${active} <> 0`),
      unknown: slice('Belum terbaca', '#be8421', missing(active))
    }),
    access: chart('Jenis Akses', {
      gpon: slice('GPON', '#287db6', `${pon} LIKE "%GPON%"`),
      epon: slice('EPON', '#249867', `${pon} LIKE "%EPON%"`),
      other: slice('Lainnya / belum terbaca', '#7b8490', `(${pon} IS NULL) OR NOT (${pon} LIKE "%GPON%" OR ${pon} LIKE "%EPON%")`)
    }),
    registered: chart('Registrasi ACS', {
      recent: slice('7 hari terakhir', '#287db6', 'Events.Registered > NOW() - 604800000'),
      previous: slice('Lebih dari 7 hari', '#249867', 'Events.Registered <= NOW() - 604800000'),
      unknown: slice('Belum tercatat', '#7b8490', 'Events.Registered IS NULL')
    })
  };
  return flatten({ ui: { device, index, filters, overview: {
    charts,
    groups: {
      monitoring: {label: quote('Pemantauan Perangkat'), charts: ['online','optical','temperature','clients'].map(quote)},
      inventory: {label: quote('Inventaris ACS'), charts: ['manufacturer','access','registered'].map(quote)}
    }
  } } });
}

const isTemplateKey = id => /^ui\.(?:device|index|filters|overview)\./.test(id);

function patchOtherWanTemplate(sourceRows = []) {
  const rows = sourceRows.map(row => ({ ...row }));
  if (rows.some(row => row._id.endsWith('.element.attributes.class') && row.value.includes('billing-acs-other-wan'))) return rows;
  const allRoot = 'ui.device.22';
  if (!rows.some(row => row._id === allRoot + '.components.1.type' && row.value === "'all-parameters'")) {
    throw Error('Layout All parameters belum dikenali; konfigurasi UI tidak diubah');
  }
  if (rows.some(row => /^ui\.device\.(?:24|25)(?:\.|$)/.test(row._id))) throw Error('Slot UI fallback WAN sudah digunakan');
  const category = rows.find(row => row._id === 'ui.overview.charts.ont-type.slices.6_Other.filter');
  if (!category?.value) throw Error('Filter kategori Other belum tersedia');
  const other = `COALESCE((${category.value}), TRUE)`;
  const wanComponents = new Set();
  for (const row of rows) {
    const match = row._id.match(/^(ui\.device\.(?:[3-9]|1[0-2])\.components\.\d+)\./);
    if (match && (row._id.endsWith('.parameter') && /^InternetGatewayDevice\.WANDevice(?:\.|$)/.test(row.value)
      || /\.parameters\.0\.label$/.test(row._id) && /^['"]WAN(?:[ -]|')/i.test(row.value))) wanComponents.add(match[1]);
  }
  for (const prefix of wanComponents) {
    const filter = rows.find(row => row._id === prefix + '.filter');
    const previous = filter?.value;
    const value = previous ? `(${previous}) AND NOT (${other})` : `NOT (${other})`;
    if (filter) filter.value = value;
    else rows.push({ _id: prefix + '.filter', value });
  }
  for (const row of rows) if (row._id.startsWith(allRoot + '.')) row._id = row._id.replace(allRoot + '.', 'ui.device.25.');
  const fallback = buildTemplate().filter(row => row._id.startsWith('ui.device.1.')).map(row => ({
    ...row, _id: row._id.replace('ui.device.1.', allRoot + '.')
  }));
  fallback.push({ _id: allRoot + '.filter', value: other });
  fallback.find(row => row._id === allRoot + '.element.attributes.class').value = '"billing-acs-ui billing-acs-other-wan"';
  return [...rows, ...fallback];
}

function buildReferenceTemplate() {
  return patchNativeWanTemplate(patchOtherWanTemplate(require('./ui-reference.json')));
}

function patchNativeWanTemplate(sourceRows = []) {
  const rows = sourceRows.map(row => ({ ...row }));
  if (rows.some(row => row._id === 'ui.device.22.element.attributes.class' && row.value.includes('billing-acs-native-wan'))) return rows;
  const marker = rows.find(row => row._id === 'ui.device.22.element.attributes.class');
  if (!marker?.value.includes('billing-acs-other-wan')) throw Error('Panel WAN utama belum dikenali; UI tidak diubah');
  const reference = new Map(require('./ui-reference.json').map(row => [row._id, row.value]));
  const groups = new Map();
  for (const row of rows) {
    const match = row._id.match(/^(ui\.device\.(?:[3-9]|1[0-2]))\.components\.(\d+)\./);
    if (!match) continue;
    const isWan = row._id.endsWith('.parameter') && /^InternetGatewayDevice\.WANDevice(?:\.|$)/.test(row.value)
      || /\.parameters\.0\.label$/.test(row._id) && /^['"]WAN(?:[ -]|')/i.test(row.value);
    if (isWan) {
      if (!groups.has(match[1])) groups.set(match[1], new Set());
      groups.get(match[1]).add(Number(match[2]));
    }
  }
  const moved = new Set(), additions = [];
  for (const [vendor, indices] of groups) {
    const destination = vendor + '.components.99';
    if (rows.some(row => row._id.startsWith(destination + '.'))) throw Error('Slot pengaturan WAN lanjutan sudah digunakan');
    additions.push(...flatten(container('details', [container('summary', [quote('Pengaturan WAN lanjutan')])], 'width:100%;min-width:0;max-width:100%;margin-bottom:1rem;'), destination));
    let index = 1;
    for (const originalIndex of [...indices].sort((a, b) => a - b)) {
      const prefix = vendor + '.components.' + originalIndex + '.';
      for (const row of rows.filter(row => row._id.startsWith(prefix))) {
        moved.add(row._id);
        // Undo only the fallback suppression introduced by our earlier patch.
        if (row._id === prefix + 'filter' && !reference.has(row._id)) continue;
        additions.push({ ...row, _id: destination + '.components.' + index + '.' + row._id.slice(prefix.length), value: reference.get(row._id) ?? row.value });
      }
      index++;
    }
  }
  marker.value = '"billing-acs-ui billing-acs-other-wan billing-acs-native-wan"';
  const filter = rows.find(row => row._id === 'ui.device.22.filter');
  if (!filter) throw Error('Filter panel WAN belum tersedia');
  filter.value = 'COALESCE(DeviceID.Manufacturer <> "MikroTik", TRUE)';
  return [...rows.filter(row => !moved.has(row._id)), ...additions];
}

function patchResponsiveUi(publicDirs, fs = require('node:fs')) {
  const path = require('node:path'), changed = [];
  for (const directory of [...new Set(publicDirs)]) {
    if (!fs.existsSync(directory)) continue;
    for (const name of fs.readdirSync(directory).filter(name => /^app-[A-Z0-9]+\.css$/i.test(name))) {
      const file = path.join(directory, name), source = fs.readFileSync(file, 'utf8');
      if (source.includes('BILLING_ACS_RESPONSIVE_V2')) continue;
      if (!source.includes('.overview-chart-group') || !source.includes('#header>nav')) continue;
      const backup = file + '.billing-responsive.bak';
      if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
      fs.writeFileSync(file, source + responsiveStyle); changed.push(name);
    }
  }
  return changed;
}

async function installFreshTemplate({ initialized, read, put, remove, summonParameters = [] }) {
  if (!initialized) return { installed: false, reason: 'existing-ui' };
  const before = await read();
  if (!Array.isArray(before)) throw Error('Snapshot UI GenieACS tidak valid');
  const previous = before.filter(row => isTemplateKey(row._id));
  const rows = buildReferenceTemplate(), expected = new Map(rows.map(row => [row._id, row.value]));
  try {
    // A scalar element and its new element.tag children cannot coexist in the UI cache.
    for (const row of previous) await remove(row._id);
    for (const row of rows) await put(row._id, { value: row.value });
    const actual = (await read()).filter(row => isTemplateKey(row._id));
    if (actual.length !== rows.length || actual.some(row => expected.get(row._id) !== row.value)) {
      throw Error('Verifikasi template UI GenieACS gagal');
    }
    return { installed: true, version: VERSION, entries: rows.length };
  } catch (error) {
    let rollbackFailed = false;
    for (const row of rows) {
      try { await remove(row._id); } catch { rollbackFailed = true; }
    }
    for (const row of previous) {
      try { await put(row._id, { value: row.value }); } catch { rollbackFailed = true; }
    }
    try {
      const restored = (await read()).filter(row => isTemplateKey(row._id));
      const oldValues = new Map(previous.map(row => [row._id, row.value]));
      if (restored.length !== previous.length || restored.some(row => oldValues.get(row._id) !== row.value)) rollbackFailed = true;
    } catch { rollbackFailed = true; }
    throw Error(`Pemasangan template UI GenieACS gagal${rollbackFailed ? '; pemulihan UI perlu diperiksa' : '; UI awal dipulihkan'}: ${error.message}`);
  }
}

module.exports = { VERSION, buildTemplate, buildReferenceTemplate, patchOtherWanTemplate, patchNativeWanTemplate, installFreshTemplate, isTemplateKey, summonLeafPaths, patchResponsiveUi, responsiveStyle };
