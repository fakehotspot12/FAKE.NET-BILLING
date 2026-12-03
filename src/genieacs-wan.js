'use strict';

const crypto = require('node:crypto');
const PROTECTED_WAN_VLANS = new Set([100]);
const LAN_KEYS = Array.from({ length: 4 }, (_, index) => `LAN${index + 1}`);
const SSID_KEYS = Array.from({ length: 8 }, (_, index) => `SSID${index + 1}`);
const BINDING_KEYS = [...LAN_KEYS, ...SSID_KEYS];
const WAN_VLAN_PATHS = [
  'X_HW_VLAN',
  'VLANID',
  'VLANIDMark',
  'X_FH_VLANID',
  'X_ZTE-COM_VLANID',
  'X_CT-COM_VLANID',
  'X_CT-COM_VLANIDMark',
  'X_CMCC_VLANIDMark',
  'X_CMCC_VLANID',
  'X_GC_VLANIDMark',
  'X_GC_VLANID'
];
const PATH_BINDING_PARAMETERS = [
  'X_FH_LanInterface',
  'X_ZTE-COM_LanInterface',
  'X_CT-COM_LanInterface',
  'X_CMCC_LanInterface',
  'X_GC_LanInterface',
  'X_CU_LanInterface'
];

function cleanText(value = '') {
  return String(value ?? '').trim();
}

function rawValue(value) {
  if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, '_value')) {
    return value._value;
  }
  return value === undefined || value === null || typeof value === 'object' ? '' : value;
}

function pathValue(source = {}, path = '') {
  const value = cleanText(path).split('.').filter(Boolean).reduce((node, part) => {
    if (!node || typeof node !== 'object') return undefined;
    return node[part];
  }, source);
  return rawValue(value);
}

function firstValue(source = {}, paths = []) {
  for (const path of paths) {
    const value = pathValue(source, path);
    if (value !== '') return value;
  }
  return '';
}

function validVlanNumber(value) {
  const match = cleanText(value).match(/(\d{1,4})/);
  const number = Number(match && match[1]);
  return Number.isInteger(number) && number >= 1 && number <= 4094 ? number : null;
}

function numericEntries(source = {}) {
  if (!source || typeof source !== 'object') return [];
  return Object.entries(source)
    .filter(([key, value]) => /^\d+$/.test(String(key)) && value && typeof value === 'object')
    .sort(([left], [right]) => Number(left) - Number(right));
}

function truthy(value) {
  return ['1', 'true', 'yes', 'on', 'up', 'active', 'enabled', 'connected'].includes(cleanText(value).toLowerCase());
}

function deviceIdentityText(device = {}) {
  return [
    device?._id,
    device?._deviceId?._Manufacturer,
    device?._deviceId?._ProductClass,
    device?._deviceId?._SerialNumber,
    pathValue(device, 'InternetGatewayDevice.DeviceInfo.Manufacturer'),
    pathValue(device, 'InternetGatewayDevice.DeviceInfo.ModelName'),
    pathValue(device, 'InternetGatewayDevice.DeviceInfo.ProductClass')
  ].filter(Boolean).join(' ').toLowerCase();
}

function hasXponWanPath(device = {}) {
  const wanRoot = device?.InternetGatewayDevice?.WANDevice;
  return numericEntries(wanRoot).some(([, wanDevice]) => numericEntries(wanDevice.WANConnectionDevice)
    .some(([, connectionDevice]) => Boolean(connectionDevice['X_CT-COM_WANEponLinkConfig'])));
}

function compatibleWanBridgeReady(device = {}) {
  return numericEntries(device.InternetGatewayDevice?.WANDevice).some(([, w]) => numericEntries(w.WANConnectionDevice).some(([, c]) =>
    ['WANPPPConnection', 'WANIPConnection'].some(kind => numericEntries(c[kind]).some(([, n]) => {
      const vlan = wanVlan(n, c);
      const supported = cleanText(rawValue(n.PossibleConnectionTypes));
      return vlan !== null && !PROTECTED_WAN_VLANS.has(vlan)
        && (!supported || /(?:^|,)\s*(?:IP|PPPoE)_Bridged\s*(?:,|$)/i.test(supported))
        && n.ConnectionType?._writable === true
        && n['X_CT-COM_ServiceList']?._writable === true
        && n['X_CT-COM_LanInterface']?._writable === true
        && ['X_CT-COM_WANEponLinkConfig', 'X_CT-COM_WANGponLinkConfig'].some(key => c[key]?.VLANIDMark?._writable === true);
    }))));
}

function ctcomLinkObject(device = {}, connectionPath = '') {
  const keys = ['X_CT-COM_WANEponLinkConfig', 'X_CT-COM_WANGponLinkConfig'];
  const target = connectionPath.split('.').filter(Boolean).reduce((n, key) => n?.[key], device);
  const local = keys.filter(key => target?.[key]);
  if (local.length === 1) return local[0];
  if (local.length > 1) throw new Error('Jalur VLAN GPON/EPON pada WAN ini belum pasti; periksa ulang modem');
  const found = new Set();
  for (const [, w] of numericEntries(device.InternetGatewayDevice?.WANDevice)) for (const [, c] of numericEntries(w.WANConnectionDevice)) {
    for (const key of keys) if (c[key]) found.add(key);
  }
  if (found.size !== 1) throw new Error('Jalur VLAN GPON/EPON belum terbaca pasti; periksa ulang modem');
  return [...found][0];
}

function wanFamilyHints(device = {}) {
  const hints = new Set();
  const wanRoot = device?.InternetGatewayDevice?.WANDevice;
  for (const [, wanDevice] of numericEntries(wanRoot)) {
    for (const [, connectionDevice] of numericEntries(wanDevice.WANConnectionDevice)) {
      if (connectionDevice['X_CT-COM_WANEponLinkConfig'] || connectionDevice['X_CT-COM_WANGponLinkConfig']) hints.add('ctcom');
      for (const objectType of ['WANPPPConnection', 'WANIPConnection']) {
        for (const [, connection] of numericEntries(connectionDevice[objectType])) {
          const keys = Object.keys(connection || {}).join(' ');
          if (/X_HW_/i.test(keys)) hints.add('huawei');
          if (/X_FH_/i.test(keys)) hints.add('fiberhome');
          if (/X_CMCC_/i.test(keys)) hints.add('cmcc');
          if (/X_GC_/i.test(keys)) hints.add('gc');
          if (/X_CT-COM_/i.test(keys)) hints.add('ctcom');
          if (/X_ZTE-COM_/i.test(keys)) hints.add('zte');
        }
      }
    }
  }
  return hints;
}

function detectWanVendor(device = {}) {
  const text = deviceIdentityText(device);
  if (text.includes('fiberhome') || text.includes('fiber home') || text.includes('fhtt') || text.includes('000ac2')) {
    return { id: 'fiberhome', label: 'FiberHome', bridgeSupported: true, wanWriteSupported: true };
  }
  const hints = wanFamilyHints(device);
  const nativeZte = hints.has('zte') || Boolean(device.InternetGatewayDevice?.['X_ZTE-COM_PortBinding']);
  // ProductClass and GPON serials are also reused by compatible firmware.
  // Classify the writable WAN protocol, not the authenticity of its casing.
  const primaryIdentity = [device._deviceId?._Manufacturer, device._deviceId?._ProductClass].filter(Boolean).join(' ');
  const primaryZte = /\b(?:zte|ztge)\b|\bf\d{3}\w*\b/i.test(primaryIdentity);
  const huaweiIdentity = !primaryZte && (text.includes('huawei') || text.includes('00259e') || /\b(?:hg|eg|hs)\d+/i.test(text));
  if (huaweiIdentity) return { id: 'huawei', label: 'Huawei', bridgeSupported: true, wanWriteSupported: true };
  const compatibleCtcom = hints.has('ctcom') && !nativeZte && !hints.has('huawei') && !hints.has('fiberhome') && !huaweiIdentity;
  if (compatibleCtcom || (text.includes('zte') || text.includes('ztge')) && (hasXponWanPath(device) || text.includes('xpon') || text.includes('epon')) && !nativeZte) {
    return { id: 'zte-xpon', label: 'XPON CT-COM', bridgeSupported: compatibleWanBridgeReady(device), wanWriteSupported: true };
  }
  if ((nativeZte || text.includes('zte') || text.includes('ztge')) && /\bf(?:670l?|679l)\b/i.test(text)) {
    const tableRows = numericEntries(device.InternetGatewayDevice?.['X_ZTE-COM_PortBinding']);
    const portBindingRows = tableRows
      .filter(([, row]) => row.LANInterface?._writable === true && row.WANInterface?._writable === true
        && Object.hasOwn(row.LANInterface, '_value') && Object.hasOwn(row.WANInterface, '_value'))
      .map(([index, row]) => ({ path: `InternetGatewayDevice.X_ZTE-COM_PortBinding.${index}`,
        lan: cleanText(rawValue(row.LANInterface)), wan: cleanText(rawValue(row.WANInterface)).replace(/\.$/, '') }));
    const portBindingCanAdd = device.InternetGatewayDevice?.['X_ZTE-COM_PortBinding']?._writable === true;
    const ready = portBindingRows.length === tableRows.length && (portBindingRows.length > 0 || portBindingCanAdd);
    return {
      id: 'zte',
      label: 'ZTE F67x',
      bridgeSupported: false,
      wanWriteSupported: ready,
      portBindingRows,
      portBindingCanAdd,
      wanWriteNote: ready ? '' : 'ZTE F67x memakai tabel PortBinding LANInterface/WANInterface yang harus dibaca dari modem sebelum Set WAN.'
    };
  }
  if (text.includes('zte') || text.includes('ztge') || /\bf(?:609|660|670l?|679l)\b/i.test(text)) {
    return { id: 'zte', label: 'ZTE', bridgeSupported: !/\bf(?:609|660|670l?|679l)\b/i.test(text), wanWriteSupported: true };
  }
  if (hints.has('huawei')) return { id: 'huawei', label: 'Huawei compatible', bridgeSupported: true, wanWriteSupported: true };
  if (hints.has('fiberhome')) return { id: 'fiberhome', label: 'FiberHome compatible', bridgeSupported: true, wanWriteSupported: true };
  if (hints.has('ctcom')) return { id: 'zte-xpon', label: 'XPON CT-COM', bridgeSupported: compatibleWanBridgeReady(device), wanWriteSupported: true };
  if (hints.has('cmcc') || hints.has('gc') || hints.has('zte')) {
    return { id: 'zte', label: 'XPON compatible', bridgeSupported: true, wanWriteSupported: true };
  }
  return { id: 'unknown', label: 'Belum dikenali', bridgeSupported: false, wanWriteSupported: false };
}

function wanVlan(connection = {}, connectionDevice = {}, vendor = {}) {
  const preferred = vendor.id === 'huawei'
    ? ['X_HW_VLAN']
    : (vendor.id === 'fiberhome' ? ['VLANID', 'X_FH_VLANID'] : []);
  const direct = firstValue(connection, [...preferred, ...WAN_VLAN_PATHS]);
  const xpon = firstValue(connectionDevice, [
    'X_CT-COM_WANEponLinkConfig.VLANIDMark',
    'X_CT-COM_WANGponLinkConfig.VLANIDMark'
  ]);
  const value = direct !== '' ? direct : xpon;
  // Zero is a reported untagged WAN, not a missing VLAN. Provisioning still
  // validates tagged VLANs separately before any configuration write.
  if (cleanText(value) === '0') return 0;
  const valid = validVlanNumber(value);
  if (valid !== null) return valid;
  const nameVlan = cleanText(firstValue(connection, ['Name'])).match(/(?:^|_)VID_(\d{1,4})(?:_|$)/i);
  return validVlanNumber(nameVlan?.[1]);
}

function wanServiceList(connection = {}) {
  return cleanText(firstValue(connection, [
    'X_HW_SERVICELIST',
    'X_HW_ServiceList',
    'X_FH_ServiceList',
    'X_ZTE-COM_ServiceList',
    'X_CT-COM_ServiceList',
    'X_CMCC_ServiceList',
    'X_GC_ServiceList',
    'ServiceList'
  ]));
}

function parsePathBindings(value = '') {
  const text = cleanText(value);
  const bindings = [];
  for (const match of text.matchAll(/LANEthernetInterfaceConfig\.(\d+)/gi)) bindings.push(`LAN${match[1]}`);
  for (const match of text.matchAll(/WLANConfiguration\.(\d+)/gi)) bindings.push(`SSID${match[1]}`);
  return [...new Set(bindings)].filter((item) => BINDING_KEYS.includes(item));
}

function rawPathBindings(connection = {}) {
  const text = cleanText(firstValue(connection, PATH_BINDING_PARAMETERS));
  return text.split(',').map((item) => cleanText(item)).filter(Boolean);
}

function extraPathBindings(connection = {}) {
  return rawPathBindings(connection).filter((path) => {
    const lan = path.match(/LANEthernetInterfaceConfig\.(\d+)$/i);
    const wifi = path.match(/WLANConfiguration\.(\d+)$/i);
    return lan ? !BINDING_KEYS.includes(`LAN${lan[1]}`)
      : wifi ? !BINDING_KEYS.includes(`SSID${wifi[1]}`) : true;
  });
}

function wanBindings(connection = {}, vendor = {}, basePath = '') {
  if (vendor.portBindingRows) {
    return [...new Set(vendor.portBindingRows.filter(row => row.wan === basePath).flatMap(row => parsePathBindings(row.lan)))];
  }
  if (connection.X_HW_LANBIND && typeof connection.X_HW_LANBIND === 'object') {
    const bind = connection.X_HW_LANBIND || {};
    return BINDING_KEYS.filter((key) => {
      const param = key.startsWith('LAN') ? `Lan${key.slice(3)}Enable` : `${key}Enable`;
      return truthy(rawValue(bind[param]));
    });
  }
  return parsePathBindings(firstValue(connection, PATH_BINDING_PARAMETERS));
}

function protectedWan(vlan, serviceList = '', name = '') {
  return PROTECTED_WAN_VLANS.has(Number(vlan));
}

function connectionStatus(connection = {}) {
  return cleanText(firstValue(connection, ['ConnectionStatus', 'Status'])) || (truthy(pathValue(connection, 'Enable')) ? 'Enabled' : 'Disabled');
}

function wanMode(objectType = '', connection = {}, isProtected = false) {
  if (isProtected) return 'management';
  const type = cleanText(firstValue(connection, ['ConnectionType', 'ConnMode']));
  if (/bridg/i.test(type)) return 'bridge';
  if (objectType === 'WANPPPConnection') return 'pppoe';
  return 'ip';
}

function preferredBridgeObjectType(device = {}, vendor = detectWanVendor(device)) {
  const counts = { WANPPPConnection: 0, WANIPConnection: 0 };
  const wanRoot = device?.InternetGatewayDevice?.WANDevice;
  for (const [, wanDevice] of numericEntries(wanRoot)) {
    for (const [, connectionDevice] of numericEntries(wanDevice.WANConnectionDevice)) {
      for (const objectType of Object.keys(counts)) {
        for (const [, connection] of numericEntries(connectionDevice[objectType])) {
          const type = cleanText(firstValue(connection, ['ConnectionType', 'ConnMode']));
          if (/bridg/i.test(type)) counts[objectType] += 1;
        }
      }
    }
  }
  if (counts.WANPPPConnection > counts.WANIPConnection) return 'WANPPPConnection';
  if (counts.WANIPConnection > 0) return 'WANIPConnection';
  return 'WANIPConnection';
}

function bridgeTarget(device = {}, vendor = detectWanVendor(device)) {
  const objectType = preferredBridgeObjectType(device, vendor);
  const connectionType = objectType === 'WANPPPConnection' ? 'PPPoE_Bridged' : 'IP_Bridged';
  return {
    objectType,
    connectionType,
    label: `${objectType === 'WANPPPConnection' ? 'WAN PPP' : 'WAN IP'} · ${connectionType}`
  };
}

function wanDisplayLabel(row = {}) {
  const vlanText = row.vlan === 0 ? '0 (untagged)' : (row.vlan ?? 'belum terbaca');
  if (row.protected) return `WAN Management - VLAN ${vlanText}`;
  if (row.mode === 'pppoe') return `PPPoE - VLAN ${vlanText}`;
  if (row.mode === 'bridge') return `Bridge - VLAN ${vlanText}`;
  return `WAN IP - VLAN ${vlanText}`;
}

function wanParameterFamily(connection = {}, connectionDevice = {}, vendor = {}) {
  if (firstValue(connection, ['X_HW_VLAN', 'X_HW_SERVICELIST', 'X_HW_ServiceList']) !== ''
    || (connection.X_HW_LANBIND && typeof connection.X_HW_LANBIND === 'object')) return 'huawei';
  if (firstValue(connection, ['X_FH_VLANID', 'X_FH_ServiceList', 'X_FH_LanInterface']) !== '') return 'fiberhome';
  if (firstValue(connection, ['X_CMCC_VLANIDMark', 'X_CMCC_VLANID', 'X_CMCC_ServiceList', 'X_CMCC_LanInterface']) !== '') {
    return 'cmcc';
  }
  if (firstValue(connection, ['X_GC_VLANIDMark', 'X_GC_VLANID', 'X_GC_ServiceList', 'X_GC_LanInterface']) !== '') {
    return 'gc';
  }
  if (firstValue(connectionDevice, ['X_CT-COM_WANEponLinkConfig.VLANIDMark', 'X_CT-COM_WANGponLinkConfig.VLANIDMark']) !== '') {
    return 'ctcom';
  }
  if (firstValue(connection, ['X_CT-COM_VLANID', 'X_CT-COM_VLANIDMark', 'X_CT-COM_ServiceList', 'X_CT-COM_LanInterface']) !== '') return 'ctcom';
  if (firstValue(connection, ['X_ZTE-COM_VLANID', 'X_ZTE-COM_ServiceList', 'X_ZTE-COM_LanInterface']) !== '') return 'zte';
  if (vendor.id === 'huawei') return 'huawei';
  if (vendor.id === 'fiberhome') return 'fiberhome';
  if (vendor.id === 'zte-xpon') return 'ctcom';
  return vendor.id || 'unknown';
}

function preferredWanParameterFamily(device = {}, vendor = detectWanVendor(device)) {
  const wanRoot = device?.InternetGatewayDevice?.WANDevice;
  for (const [, wanDevice] of numericEntries(wanRoot)) {
    for (const [, connectionDevice] of numericEntries(wanDevice.WANConnectionDevice)) {
      for (const objectType of ['WANPPPConnection', 'WANIPConnection']) {
        for (const [, connection] of numericEntries(connectionDevice[objectType])) {
          const family = wanParameterFamily(connection, connectionDevice, vendor);
          if (family && family !== 'unknown' && family !== vendor.id) return family;
        }
      }
    }
  }
  if (vendor.id === 'huawei') return 'huawei';
  if (vendor.id === 'fiberhome') return 'fiberhome';
  if (vendor.id === 'zte-xpon') return 'ctcom';
  return vendor.id || 'unknown';
}

function summarizeWanConnections(device = {}, preferredUsername = '') {
  const vendor = detectWanVendor(device);
  const rows = [];
  const wanRoot = device?.InternetGatewayDevice?.WANDevice;
  for (const [wanDeviceIndex, wanDevice] of numericEntries(wanRoot)) {
    for (const [connectionIndex, connectionDevice] of numericEntries(wanDevice.WANConnectionDevice)) {
      for (const objectType of ['WANPPPConnection', 'WANIPConnection']) {
        for (const [instance, connection] of numericEntries(connectionDevice[objectType])) {
          const basePath = `InternetGatewayDevice.WANDevice.${wanDeviceIndex}.WANConnectionDevice.${connectionIndex}.${objectType}.${instance}`;
          const vlan = wanVlan(connection, connectionDevice, vendor);
          const serviceList = wanServiceList(connection);
          const name = cleanText(firstValue(connection, ['Name']));
          const locked = protectedWan(vlan, serviceList, name);
          const mode = wanMode(objectType, connection, locked);
          const connectionType = cleanText(firstValue(connection, ['ConnectionType', 'ConnMode']));
          const username = objectType === 'WANPPPConnection' ? cleanText(firstValue(connection, ['Username'])) : '';
          const status = connectionStatus(connection);
          const bindings = wanBindings(connection, vendor, basePath);
          const parameterFamily = wanParameterFamily(connection, connectionDevice, vendor);
          const editable = !locked && ['pppoe', 'bridge'].includes(mode);
          const bindingEditable = !locked
            && ['pppoe', 'bridge', 'ip'].includes(mode)
            && vlan !== null && vlan > 0
            && parameterFamily !== 'unknown';
          rows.push({
            id: basePath,
            basePath,
            wanDeviceIndex: Number(wanDeviceIndex),
            connectionIndex: Number(connectionIndex),
            instance: Number(instance),
            objectType,
            connectionType,
            mode,
            vlan,
            username,
            serviceList,
            name,
            status,
            active: truthy(firstValue(connection, ['Enable'])) || /^(?:connected|up)$/i.test(status),
            connected: /^(?:connected|up)$/i.test(status),
            bindings,
            bindingExtraPaths: vendor.portBindingRows
              ? vendor.portBindingRows.filter(row => row.wan === basePath).flatMap(row => extraPathBindings({ 'X_ZTE-COM_LanInterface': row.lan }))
              : extraPathBindings(connection),
            parameterFamily,
            natEnabled: truthy(firstValue(connection, ['NATEnabled'])),
            addressingType: cleanText(firstValue(connection, ['AddressingType'])),
            protected: locked,
            editable,
            bindingEditable,
            lockReason: locked ? 'WAN provisioning GenieACS dilindungi' : '',
            vendor: vendor.label
          });
        }
      }
    }
  }

  const preferred = cleanText(preferredUsername).toLowerCase();
  const pppRows = rows.filter((row) => row.mode === 'pppoe' && !row.protected);
  const primary = pppRows.sort((left, right) => {
    const score = (row) => (
      (preferred && row.username.toLowerCase() === preferred ? 100 : 0)
      + (/internet/i.test(`${row.serviceList} ${row.name}`) ? 30 : 0)
      + (row.connected ? 20 : 0)
      + (row.active ? 10 : 0)
    );
    return score(right) - score(left);
  })[0] || null;
  const fallbackVlan = validVlanNumber(pathValue(device, 'VirtualParameters.wanVlan'));
  if (primary && primary.vlan === null && fallbackVlan !== null) {
    primary.vlan = fallbackVlan;
  }
  rows.forEach((row) => {
    row.primary = Boolean(primary && row.id === primary.id);
    row.label = wanDisplayLabel(row);
    const object = row.basePath.split('.').reduce((node, key) => node?.[key], device);
    const parent = device.InternetGatewayDevice?.WANDevice?.[row.wanDeviceIndex]?.WANConnectionDevice?.[row.connectionIndex];
    // A display fallback may depend on which account the UI selected. The
    // deletion identity must always reflect this connection's native VLAN.
    const revisionVlan = wanVlan(object, parent, vendor);
    const identityKnown = Boolean(row.name || row.username || row.serviceList || row.connectionType);
    row.editable = row.editable && identityKnown && revisionVlan !== null;
    row.bindingEditable = row.bindingEditable && identityKnown && revisionVlan !== null;
    row.deletable = !row.protected && revisionVlan !== null && identityKnown && object?._writable === true;
    row.deleteReason = row.protected ? 'WAN VLAN 100 dilindungi'
      : revisionVlan === null ? 'VLAN native WAN belum terbaca; periksa ulang modem'
      : !identityKnown ? 'Identitas WAN belum lengkap; VLAN turunan belum cukup untuk menghapus koneksi'
      : object?._writable === false ? 'Modem tidak mengizinkan penghapusan WAN ini'
        : object?._writable !== true ? 'Izin hapus WAN belum terbaca dari modem' : '';
    row.deleteRevision = crypto.createHash('sha256').update(JSON.stringify([
      device._id, device._deviceId?._SerialNumber, row.basePath, row.mode, revisionVlan,
      row.username, row.name, row.serviceList, row.bindings, row.protected, object?._writable
    ])).digest('hex');
  });
  const managementRows = rows.filter((row) => row.protected).sort((left, right) => {
    const score = (row) => (row.connected ? 20 : 0) + (row.active ? 10 : 0) + (row.vlan ? 1 : 0);
    return score(right) - score(left)
      || left.wanDeviceIndex - right.wanDeviceIndex
      || left.connectionIndex - right.connectionIndex
      || left.instance - right.instance;
  });
  const management = managementRows[0] || null;
  rows.sort((left, right) => {
    if (left.protected !== right.protected) return left.protected ? -1 : 1;
    if (left.protected && right.protected) {
      return managementRows.indexOf(left) - managementRows.indexOf(right);
    }
    return left.wanDeviceIndex - right.wanDeviceIndex
      || left.connectionIndex - right.connectionIndex
      || left.instance - right.instance;
  });
  return { vendor, rows, primary, management };
}

function prepareWanDeletion(device = {}, payload = {}) {
  const targetWan = cleanText(payload.targetWan);
  if (!/^InternetGatewayDevice\.WANDevice\.[1-9]\d*\.WANConnectionDevice\.[1-9]\d*\.(?:WANPPPConnection|WANIPConnection)\.[1-9]\d*$/.test(targetWan)) {
    throw new Error('Pilih satu koneksi WAN existing yang akan dihapus');
  }
  const summary = summarizeWanConnections(device);
  const target = summary.rows.find(row => row.id === targetWan);
  if (!target) throw new Error('WAN tidak ditemukan; periksa ulang daftar WAN');
  if (!target.deletable) throw new Error(target.deleteReason || 'WAN ini tidak dapat dihapus');
  if (payload.confirm !== true) throw new Error('Konfirmasi penghapusan WAN diperlukan');
  if (!/^[a-f0-9]{64}$/.test(String(payload.expectedRevision || '')) || payload.expectedRevision !== target.deleteRevision) {
    throw new Error('Identitas atau pengaturan WAN berubah; periksa ulang sebelum menghapus');
  }
  const object = targetWan.split('.').reduce((node, key) => node?.[key], device);
  const keys = ['Name', 'Username', 'ConnectionType', ...WAN_VLAN_PATHS,
    'X_HW_SERVICELIST', 'X_HW_ServiceList', 'X_ZTE-COM_ServiceList', 'X_FH_ServiceList',
    'X_CT-COM_ServiceList', 'X_CMCC_ServiceList', 'X_GC_ServiceList', 'ServiceList'];
  const readParameters = keys.filter(key => Object.hasOwn(object?.[key] || {}, '_value')).map(key => targetWan + '.' + key);
  const parentPath = targetWan.split('.').slice(0, -2).join('.');
  const parent = parentPath.split('.').reduce((node, key) => node?.[key], device);
  for (const branch of ['X_CT-COM_WANEponLinkConfig', 'X_CT-COM_WANGponLinkConfig']) {
    if (Object.hasOwn(parent?.[branch]?.VLANIDMark || {}, '_value')) readParameters.push(parentPath + '.' + branch + '.VLANIDMark');
  }
  if (!readParameters.length) throw new Error('Identitas WAN belum lengkap untuk penghapusan');
  return { targetWan, target, readParameters, protectedWans: summary.rows.filter(row => row.protected).map(row => row.id) };
}

function availableWanBindings(device = {}) {
  const lanRoot = device?.InternetGatewayDevice?.LANDevice?.['1']?.LANEthernetInterfaceConfig;
  const wifiRoot = device?.InternetGatewayDevice?.LANDevice?.['1']?.WLANConfiguration;
  const lans = numericEntries(lanRoot).map(([index, config]) => ({
    key: `LAN${index}`,
    label: `LAN${index}`,
    type: 'lan',
    active: pathValue(config, 'Enable') === '' ? true : truthy(pathValue(config, 'Enable'))
  })).filter((item) => BINDING_KEYS.includes(item.key));
  const ssids = numericEntries(wifiRoot).map(([index, config]) => {
    const ssid = cleanText(pathValue(config, 'SSID'));
    return {
      key: `SSID${index}`,
      label: ssid ? `SSID${index} - ${ssid}` : `SSID${index}`,
      type: 'ssid',
      active: pathValue(config, 'Enable') === '' ? true : truthy(pathValue(config, 'Enable')),
      ssid
    };
  }).filter((item) => BINDING_KEYS.includes(item.key));
  return [...lans, ...ssids];
}

function normalizeBindingKeys(value = []) {
  const items = Array.isArray(value) ? value : String(value || '').split(/[\s,]+/);
  return [...new Set(items.map((item) => cleanText(item).toUpperCase()))]
    .filter((item) => BINDING_KEYS.includes(item));
}

function bindingPathValue(keys = [], extraPaths = []) {
  const selectedPaths = normalizeBindingKeys(keys).map((key) => {
    if (key.startsWith('LAN')) return `InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.${key.slice(3)}`;
    return `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${key.slice(4)}`;
  });
  return [...new Set([
    ...(Array.isArray(extraPaths) ? extraPaths.map((item) => cleanText(item)).filter(Boolean) : []),
    ...selectedPaths
  ])].join(',');
}

function bindingParameterValues(basePath = '', vendor = {}, keys = [], extraPaths = []) {
  const selected = new Set(normalizeBindingKeys(keys));
  if (vendor.portBindingRows) {
    const existing = vendor.portBindingRows.filter(row => row.wan === basePath);
    if (existing.length > 1) throw new Error('Binding WAN memiliki beberapa baris; periksa tabel PortBinding modem sebelum menyimpan');
    if (!selected.size && !existing.length) return [];
    const target = existing[0] || vendor.portBindingRows.find(row => !row.wan && !row.lan);
    if (!target) {
      const error = new Error('Tidak ada baris PortBinding kosong pada modem; tabel binding perlu ditambah sebelum konfigurasi WAN');
      error.requiresPortBindingAllocation = vendor.portBindingCanAdd === true;
      throw error;
    }
    return [
      [`${target.path}.LANInterface`, bindingPathValue([...selected], extraPaths), 'xsd:string'],
      [`${target.path}.WANInterface`, selected.size ? basePath : '', 'xsd:string']
    ];
  }
  const family = vendor.parameterFamily || vendor.id;
  if (family === 'huawei') {
    return BINDING_KEYS.map((key) => {
      const param = key.startsWith('LAN') ? `Lan${key.slice(3)}Enable` : `${key}Enable`;
      return [`${basePath}.X_HW_LANBIND.${param}`, selected.has(key) ? 1 : 0, 'xsd:unsignedInt'];
    });
  }
  const suffix = family === 'fiberhome'
    ? 'X_FH_LanInterface'
    : (family === 'zte-xpon' || family === 'ctcom'
      ? 'X_CT-COM_LanInterface'
      : (family === 'cmcc'
        ? 'X_CMCC_LanInterface'
        : (family === 'gc' ? 'X_GC_LanInterface' : 'X_ZTE-COM_LanInterface')));
  return [[`${basePath}.${suffix}`, bindingPathValue([...selected], extraPaths), 'xsd:string']];
}

function bindingEnableParameterValues(device = {}, vendor = {}, keys = []) {
  const selected = normalizeBindingKeys(keys);
  const values = [];
  const lanRoot = device?.InternetGatewayDevice?.LANDevice?.['1']?.LANEthernetInterfaceConfig || {};
  const wifiRoot = device?.InternetGatewayDevice?.LANDevice?.['1']?.WLANConfiguration || {};
  for (const key of selected) {
    if (key.startsWith('LAN')) {
      const index = key.slice(3);
      if (!lanRoot[index]) continue;
      const base = `InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.${index}`;
      values.push([`${base}.Enable`, true, 'xsd:boolean']);
      if ((vendor.parameterFamily || vendor.id) === 'huawei') values.push([`${base}.X_HW_L3Enable`, true, 'xsd:boolean']);
    } else {
      const index = key.slice(4);
      if (!wifiRoot[index]) continue;
      values.push([`InternetGatewayDevice.LANDevice.1.WLANConfiguration.${index}.Enable`, true, 'xsd:boolean']);
    }
  }
  return values;
}

function vendorParameterNames(vendor = {}, mode = 'pppoe') {
  const family = vendor.parameterFamily || vendor.id;
  if (family === 'huawei') {
    return {
      vlan: 'X_HW_VLAN',
      vlanEnable: '',
      serviceList: 'X_HW_SERVICELIST',
      serviceValue: mode === 'bridge' ? 'OTHER' : 'INTERNET'
    };
  }
  if (family === 'fiberhome') {
    return {
      vlan: 'VLANID',
      vlanEnable: 'VLANEnable',
      serviceList: 'X_FH_ServiceList',
      serviceValue: mode === 'bridge' ? 'OTHER' : 'INTERNET'
    };
  }
  if (family === 'cmcc') {
    return {
      vlan: 'X_CMCC_VLANIDMark',
      vlanEnable: '',
      serviceList: 'X_CMCC_ServiceList',
      serviceValue: mode === 'bridge' ? 'OTHER' : 'INTERNET'
    };
  }
  if (family === 'gc') {
    return {
      vlan: 'X_GC_VLANIDMark',
      vlanEnable: '',
      serviceList: 'X_GC_ServiceList',
      serviceValue: mode === 'bridge' ? 'OTHER' : 'INTERNET'
    };
  }
  if (family === 'zte-xpon' || family === 'ctcom') {
    return {
      vlan: '',
      vlanEnable: '',
      serviceList: 'X_CT-COM_ServiceList',
      serviceValue: mode === 'bridge' ? 'OTHER' : 'INTERNET'
    };
  }
  return {
    vlan: 'X_ZTE-COM_VLANID',
    vlanEnable: 'X_ZTE-COM_VLANEnable',
    serviceList: 'X_ZTE-COM_ServiceList',
    serviceValue: mode === 'bridge' ? 'OTHER' : 'INTERNET'
  };
}

function zteVlanEnableValue(device = {}, basePath = '') {
  const key = 'X_ZTE-COM_VLANEnable';
  const node = basePath.split('.').reduce((n, part) => n?.[part], device)?.[key];
  let type = cleanText(node?._type);
  if (!type) {
    const types = new Set();
    for (const [, w] of numericEntries(device.InternetGatewayDevice?.WANDevice)) for (const [, c] of numericEntries(w.WANConnectionDevice)) {
      for (const kind of ['WANPPPConnection', 'WANIPConnection']) for (const [, n] of numericEntries(c[kind])) {
        if (n[key]?._type) types.add(cleanText(n[key]._type));
      }
    }
    if (types.size > 1) throw new Error('Tipe tagging VLAN WAN belum pasti; baca ulang parameter WAN modem');
    type = [...types][0] || 'xsd:unsignedInt';
  }
  if (!['xsd:boolean', 'xsd:unsignedInt', 'xsd:int'].includes(type)) throw new Error('Tipe tagging VLAN modem belum didukung: ' + type);
  return [`${basePath}.${key}`, type === 'xsd:boolean' ? true : 1, type];
}

function connectionParameterValues(plan = {}) {
  const { vendor, mode, vlan, username, password, basePath, connectionBasePath } = plan;
  const params = vendorParameterNames(vendor, mode);
  const connectionType = mode === 'bridge'
    ? (plan.objectType === 'WANPPPConnection' ? 'PPPoE_Bridged' : 'IP_Bridged')
    : mode === 'pppoe' && plan.existing?.mode === 'pppoe' && ['PPPoE_Routed', 'IP_Routed'].includes(plan.existing.connectionType)
      ? plan.existing.connectionType : 'IP_Routed';
  const values = [
    [`${basePath}.ConnectionType`, connectionType, 'xsd:string'],
    [`${basePath}.NATEnabled`, mode === 'bridge' ? false : true, 'xsd:boolean'],
    [`${basePath}.${params.serviceList}`, params.serviceValue, 'xsd:string']
  ];
  if (params.vlan) values.push([`${basePath}.${params.vlan}`, vlan, 'xsd:unsignedInt']);
  if (params.vlanEnable) values.push(params.vlanEnable === 'X_ZTE-COM_VLANEnable'
    ? zteVlanEnableValue(plan.device, basePath)
    : [`${basePath}.${params.vlanEnable}`, true, 'xsd:boolean']);
  if ((vendor.parameterFamily || vendor.id) === 'zte-xpon' || (vendor.parameterFamily || vendor.id) === 'ctcom') {
    values.push([`${connectionBasePath}.${ctcomLinkObject(plan.device, connectionBasePath)}.VLANIDMark`, vlan, 'xsd:unsignedInt']);
  }
  if (mode === 'pppoe') {
    values.push(
      [`${basePath}.Username`, username, 'xsd:string'],
      [`${basePath}.ConnectionTrigger`, 'AlwaysOn', 'xsd:string']
    );
    if (password) values.push([`${basePath}.Password`, password, 'xsd:string']);
  } else if (plan.objectType === 'WANIPConnection' && vendor.id !== 'zte') {
    values.push(
      [`${basePath}.AddressingType`, 'DHCP', 'xsd:string'],
      [`${basePath}.ConnectionTrigger`, 'AlwaysOn', 'xsd:string']
    );
  }
  if (plan.isNew) {
    const suffix = mode === 'bridge' ? `OTHER_B_VID_${vlan}` : `INTERNET_R_VID_${vlan}`;
    values.push([`${basePath}.Name`, `${plan.connectionIndex}_${suffix}`, 'xsd:string']);
  }
  return values;
}

function nextWanConnectionIndex(device = {}, wanDeviceIndex = 1) {
  const root = device?.InternetGatewayDevice?.WANDevice?.[String(wanDeviceIndex)]?.WANConnectionDevice;
  const indexes = numericEntries(root).map(([index]) => Number(index));
  return indexes.length ? Math.max(...indexes) + 1 : 1;
}

function automaticWanTarget(summary = {}, mode = 'pppoe', vlan = null, preferredUsername = '') {
  const candidates = (summary.rows || []).filter((row) => row.editable && row.mode === mode);
  if (!candidates.length) return null;
  const preferred = cleanText(preferredUsername).toLowerCase();
  return candidates.find((row) => Number(row.vlan) === Number(vlan))
    || (preferred ? candidates.find((row) => row.username.toLowerCase() === preferred) : null)
    || (mode === 'pppoe' && summary.primary?.mode === mode ? summary.primary : null)
    || candidates.find((row) => row.connected)
    || candidates.find((row) => row.active)
    || candidates[0];
}

function defaultWanTarget(summary = {}, mode = '') {
  const normalizedMode = cleanText(mode).toLowerCase();
  const candidates = (summary.rows || []).filter((row) => (
    row.editable
    && (!normalizedMode || row.mode === normalizedMode)
  ));
  if (normalizedMode === 'pppoe' && summary.primary?.editable) {
    return summary.primary;
  }
  if (!normalizedMode && summary.primary?.editable) {
    return summary.primary;
  }
  return candidates[0] || null;
}

function prepareWanProvision(device = {}, payload = {}) {
  const summary = summarizeWanConnections(device, payload.preferredUsername || payload.username);
  const vendor = summary.vendor;
  if (vendor.id === 'unknown') throw new Error('Vendor/model modem belum didukung untuk konfigurasi WAN otomatis');
  if (vendor.wanWriteSupported === false) throw new Error(vendor.wanWriteNote || `Set WAN otomatis belum didukung untuk ${vendor.label}`);
  const mode = cleanText(payload.mode || 'pppoe').toLowerCase();
  if (!['pppoe', 'bridge'].includes(mode)) throw new Error('Mode WAN harus PPPoE atau Bridge');
  if (mode === 'bridge' && !vendor.bridgeSupported) throw new Error(`Bridge otomatis belum didukung untuk ${vendor.label}`);
  const vlan = Number(payload.vlan);
  if (!Number.isInteger(vlan) || vlan < 1 || vlan > 4094) throw new Error('VLAN wajib angka 1 sampai 4094');
  if (PROTECTED_WAN_VLANS.has(vlan)) throw new Error(`VLAN ${vlan} dilindungi untuk provisioning GenieACS`);
  const username = cleanText(payload.username);
  const password = String(payload.password ?? '');
  if (mode === 'pppoe' && !username) throw new Error('Username PPPoE wajib diisi');
  const bindings = normalizeBindingKeys(payload.bindings);

  const available = new Set(availableWanBindings(device).map((item) => item.key));
  const unavailable = bindings.filter((key) => !available.has(key));
  if (unavailable.length) throw new Error(`Binding tidak tersedia pada modem: ${unavailable.join(', ')}`);

  const requestedTarget = cleanText(payload.targetWan || 'auto').toLowerCase();
  if (requestedTarget === 'new' && payload.createWan !== true) {
    throw new Error('Tambah WAN baru harus melalui tombol Tambah WAN Baru.');
  }
  const automaticTarget = requestedTarget === 'auto'
    ? automaticWanTarget(summary, mode, vlan, payload.preferredUsername || username)
    : null;
  const targetWan = automaticTarget?.id
    || (['auto', 'new'].includes(requestedTarget) ? 'new' : cleanText(payload.targetWan));
  const existing = targetWan === 'new' ? null : summary.rows.find((row) => row.id === targetWan);
  if (targetWan !== 'new' && !existing) throw new Error('Target WAN tidak ditemukan');
  if (existing?.protected) throw new Error('WAN provisioning GenieACS tidak boleh diubah');
  if (existing && !existing.editable) throw new Error('Identitas atau mode WAN belum lengkap untuk diedit; periksa ulang modem');
  if (existing && existing.mode !== mode) throw new Error('Mode target WAN tidak sesuai');
  const isNew = !existing;
  if (isNew && mode === 'pppoe' && !password) throw new Error('Password PPPoE wajib diisi untuk WAN baru');

  const conflicts = summary.rows.filter((row) => (
    row.id !== existing?.id
    && row.bindings.some((key) => bindings.includes(key))
  ));
  const protectedConflict = conflicts.find((row) => row.protected);
  if (protectedConflict) {
    throw new Error(`${protectedConflict.bindings.filter((key) => bindings.includes(key)).join(', ')} terikat ke WAN management dan tidak boleh dipindahkan`);
  }
  if (conflicts.length && payload.moveBindings !== true) {
    const keys = [...new Set(conflicts.flatMap((row) => row.bindings.filter((key) => bindings.includes(key))))];
    throw new Error(`${keys.join(', ')} masih terikat ke WAN lain. Aktifkan konfirmasi pemindahan binding.`);
  }

  const wanDeviceIndex = existing?.wanDeviceIndex || 1;
  const objectType = existing?.objectType
    || (mode === 'pppoe' ? 'WANPPPConnection' : preferredBridgeObjectType(device, vendor));
  const sharedParent = !existing && vendor.id === 'zte'
    ? numericEntries(device.InternetGatewayDevice?.WANDevice?.[wanDeviceIndex]?.WANConnectionDevice)
      .find(([, row]) => row[objectType]?._writable === true) : null;
  const connectionIndex = existing?.connectionIndex || (sharedParent ? Number(sharedParent[0]) : nextWanConnectionIndex(device, wanDeviceIndex));
  const instance = existing?.instance || (sharedParent ? Math.max(0, ...numericEntries(sharedParent[1][objectType]).map(([index]) => Number(index))) + 1 : 1);
  const connectionRootPath = `InternetGatewayDevice.WANDevice.${wanDeviceIndex}.WANConnectionDevice`;
  const connectionBasePath = `${connectionRootPath}.${connectionIndex}`;
  const objectRootPath = `${connectionBasePath}.${objectType}`;
  const basePath = existing?.basePath || `${objectRootPath}.${instance}`;
  const parameterFamily = existing?.parameterFamily || preferredWanParameterFamily(device, vendor);
  const planVendor = { ...vendor, parameterFamily };
  const plan = {
    device,
    vendor: planVendor,
    mode,
    vlan,
    username,
    password,
    bindings,
    targetWan,
    existing,
    isNew,
    createConnectionDevice: isNew && !sharedParent,
    wanDeviceIndex,
    connectionIndex,
    instance,
    objectType,
    connectionRootPath,
    connectionBasePath,
    objectRootPath,
    basePath,
    conflicts,
    parameterValues: [],
    activationValues: [],
    enableBindingValues: [],
    bindingValues: []
  };
  plan.parameterValues = connectionParameterValues(plan);
  plan.activationValues = [[`${basePath}.Enable`, true, 'xsd:boolean']];
  plan.enableBindingValues = bindingEnableParameterValues(device, planVendor, bindings);
  plan.bindingValues = bindingParameterValues(basePath, planVendor, bindings, existing?.bindingExtraPaths || []);
  plan.cleanupValues = conflicts.flatMap((row) => bindingParameterValues(
    row.basePath,
    { ...vendor, parameterFamily: row.parameterFamily || parameterFamily },
    row.bindings.filter((key) => !bindings.includes(key)),
    row.bindingExtraPaths || []
  ));
  return plan;
}

function prepareWanBinding(device = {}, payload = {}) {
  const summary = summarizeWanConnections(device, payload.preferredUsername || '');
  const vendor = summary.vendor;
  if (vendor.id === 'unknown') throw new Error('Vendor/model modem belum didukung untuk binding WAN otomatis');
  if (vendor.wanWriteSupported === false) {
    throw new Error(vendor.wanWriteNote || `Binding WAN otomatis belum didukung untuk ${vendor.label}`);
  }
  const targetWan = cleanText(payload.targetWan);
  const existing = summary.rows.find((row) => row.id === targetWan);
  if (!existing) throw new Error('Pilih WAN yang sudah ada untuk menyimpan binding');
  if (existing.protected || !existing.bindingEditable) throw new Error('Binding WAN GenieACS tidak dapat diubah');

  const bindings = normalizeBindingKeys(payload.bindings);
  const available = new Set(availableWanBindings(device).map((item) => item.key));
  const unavailable = bindings.filter((key) => !available.has(key));
  if (unavailable.length) throw new Error(`Binding tidak tersedia pada modem: ${unavailable.join(', ')}`);

  const conflicts = summary.rows.filter((row) => (
    row.id !== existing.id
    && row.bindings.some((key) => bindings.includes(key))
  ));
  const protectedConflict = conflicts.find((row) => row.protected);
  if (protectedConflict) {
    const conflictKeys = protectedConflict.bindings.filter((key) => bindings.includes(key));
    throw new Error(`${conflictKeys.join(', ')} terikat ke WAN management dan tidak boleh dipindahkan`);
  }
  if (conflicts.length && payload.moveBindings !== true) {
    const keys = [...new Set(conflicts.flatMap((row) => row.bindings.filter((key) => bindings.includes(key))))];
    throw new Error(`${keys.join(', ')} masih terikat ke WAN lain. Aktifkan konfirmasi pemindahan binding.`);
  }

  const parameterFamily = existing.parameterFamily || preferredWanParameterFamily(device, vendor);
  const planVendor = { ...vendor, parameterFamily };
  return {
    device,
    vendor: planVendor,
    bindingOnly: true,
    mode: existing.mode,
    vlan: existing.vlan,
    username: existing.username,
    password: '',
    bindings,
    targetWan: existing.id,
    existing,
    isNew: false,
    wanDeviceIndex: existing.wanDeviceIndex,
    connectionIndex: existing.connectionIndex,
    instance: existing.instance,
    objectType: existing.objectType,
    connectionRootPath: `InternetGatewayDevice.WANDevice.${existing.wanDeviceIndex}.WANConnectionDevice`,
    connectionBasePath: existing.basePath.split(`.${existing.objectType}.`)[0],
    objectRootPath: existing.basePath.replace(/\.\d+$/, ''),
    basePath: existing.basePath,
    conflicts,
    parameterValues: [],
    activationValues: [],
    enableBindingValues: bindingEnableParameterValues(device, planVendor, bindings),
    bindingValues: bindingParameterValues(existing.basePath, planVendor, bindings, existing.bindingExtraPaths || []),
    cleanupValues: conflicts.flatMap((row) => bindingParameterValues(
      row.basePath,
      { ...vendor, parameterFamily: row.parameterFamily || parameterFamily },
      row.bindings.filter((key) => !bindings.includes(key)),
      row.bindingExtraPaths || []
    ))
  };
}

function rebaseNewWanPlan(plan = {}, indexes = {}) {
  if (!plan.isNew) return plan;
  const connectionIndex = Number(indexes.connectionIndex || plan.connectionIndex);
  const instance = Number(indexes.instance || plan.instance || 1);
  if (!Number.isInteger(connectionIndex) || connectionIndex < 1 || !Number.isInteger(instance) || instance < 1) {
    throw new Error('Instance WAN baru dari modem tidak valid');
  }
  plan.connectionIndex = connectionIndex;
  plan.instance = instance;
  plan.connectionBasePath = `${plan.connectionRootPath}.${connectionIndex}`;
  plan.objectRootPath = `${plan.connectionBasePath}.${plan.objectType}`;
  plan.basePath = `${plan.objectRootPath}.${instance}`;
  plan.parameterValues = connectionParameterValues(plan);
  plan.activationValues = [[`${plan.basePath}.Enable`, true, 'xsd:boolean']];
  plan.bindingValues = bindingParameterValues(plan.basePath, plan.vendor, plan.bindings);
  return plan;
}

function publicWanPlan(plan = {}) {
  return {
    bindingOnly: plan.bindingOnly === true,
    mode: plan.mode,
    vlan: plan.vlan,
    username: plan.username,
    bindings: plan.bindings,
    targetWan: plan.targetWan,
    basePath: plan.basePath,
    objectType: plan.objectType,
    connectionType: plan.mode === 'bridge'
      ? (plan.objectType === 'WANPPPConnection' ? 'PPPoE_Bridged' : 'IP_Bridged')
      : 'IP_Routed',
    isNew: plan.isNew,
    vendor: plan.vendor?.label || '',
    movedBindingsFrom: (plan.conflicts || []).map((row) => row.basePath)
  };
}

module.exports = {
  BINDING_KEYS,
  PROTECTED_WAN_VLANS,
  availableWanBindings,
  bridgeTarget,
  defaultWanTarget,
  detectWanVendor,
  prepareWanBinding,
  prepareWanDeletion,
  prepareWanProvision,
  publicWanPlan,
  rebaseNewWanPlan,
  summarizeWanConnections,
  _internal: {
    bindingParameterValues,
    bindingEnableParameterValues,
    connectionParameterValues,
    defaultWanTarget,
    normalizeBindingKeys,
    protectedWan,
    automaticWanTarget,
    preferredBridgeObjectType,
    preferredWanParameterFamily,
    wanBindings,
    wanParameterFamily,
    wanVlan
  }
};
