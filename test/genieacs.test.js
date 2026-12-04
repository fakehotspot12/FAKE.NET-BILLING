'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const genieAcs = require('../src/genieacs');
const genieAcsWan = require('../src/genieacs-wan');
const genieAcsWifi = require('../src/genieacs-wifi');

test('projected ACS data cannot pollute prototypes and retains ordinary WAN/WiFi parameters', () => {
  const attack = JSON.parse('{"_id":"security-unit","__proto__":{"acsAuditPolluted":true},"InternetGatewayDevice":{"constructor":{"prototype":{"acsAuditPolluted":true}},"WANDevice":{"1":{"Name":{"_value":"WAN"}}}}}');
  try {
    const rows = genieAcs._internal.mergeProjectedRows([[attack], [{ _id: 'security-unit', Device: { WiFi: { SSID: { 1: { SSID: { _value: 'Private WiFi' } } } } } }]]);
    assert.equal(({}).acsAuditPolluted, undefined);
    assert.equal(Object.hasOwn(rows[0], '__proto__'), false);
    assert.equal(Object.hasOwn(rows[0].InternetGatewayDevice, 'constructor'), false);
    assert.equal(rows[0].InternetGatewayDevice.WANDevice[1].Name._value, 'WAN');
    assert.equal(rows[0].Device.WiFi.SSID[1].SSID._value, 'Private WiFi');
    let nested = { _value: 'leaf' };for(let i=0;i<70;i++)nested={Parameter:nested};
    assert.throws(() => genieAcs._internal.mergeProjectedRows([[{ _id: 'deep', Device: nested }]]), /terlalu dalam/);
  } finally { delete Object.prototype.acsAuditPolluted; }
});

test('ACS response limits are streamed and applied by default before a large allocation', async () => {
  const saved = global.fetch, cfg = { enabled: true, baseUrl: 'http://192.0.2.245:7557' };
  let cancelled = false, status;
  try {
    global.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(Buffer.from('123456'));controller.enqueue(Buffer.from('123456')); }, cancel() { cancelled = true; } }));
    await assert.rejects(genieAcs._internal.requestJson(cfg, '/devices/', { maxResponseBytes: 8, onResponseStatus: value => { status = value; } }), /melebihi batas/);
    assert(cancelled);assert.equal(status, 200);
    global.fetch = async () => new Response('{}', { headers: { 'content-length': String(65 * 1024 * 1024) } });
    await assert.rejects(genieAcs._internal.requestJson(cfg, '/devices/'), /melebihi batas/);
  } finally { global.fetch = saved; }
});

test('request authorization is rechecked before every ACS write and remains isolated across async callers', async () => {
  const saved = global.fetch, cfg = { enabled: true, baseUrl: 'http://192.0.2.244:7557' };let calls = 0;
  try {
    global.fetch = async () => { calls++;return new Response('{}'); };
    await assert.rejects(genieAcs.withRequestAuthorization(async () => { throw Object.assign(Error('Revoked'), { status: 403 }); }, () => genieAcs._internal.requestJson(cfg, '/devices/id/tasks', { method: 'POST', body: {} })), { status: 403 });
    assert.equal(calls, 0);
    const owners = [];
    await Promise.all(['one','two'].map(owner => genieAcs.withRequestAuthorization(async () => { owners.push(owner); }, async () => { await new Promise(resolve => setTimeout(resolve, 2));return genieAcs._internal.requestJson(cfg, '/devices/id/tasks', { method: 'POST', body: {} }); })));
    assert.deepEqual(owners.sort(), ['one','two']);assert.equal(calls, 2);
    await genieAcs.withRequestAuthorization(async () => { throw Error('Reads must not be blocked'); }, () => genieAcs._internal.requestJson(cfg, '/devices/'));
    assert.equal(calls, 3);
  } finally { global.fetch = saved; }
});

test('client-count cache isolates ACS tokens and authorizes cached identities before returning them', async () => {
  const saved = global.fetch, cfg = { enabled: true, baseUrl: 'http://192.0.2.243:7557', token: 'first-token' };let calls = 0;
  const raw = ['allowed','foreign'].map(_id => ({ _id, _deviceId: { _SerialNumber: _id }, _lastInform: '2000-01-01T00:00:00Z' }));
  try {
    global.fetch = async () => { calls++;return new Response(JSON.stringify(raw)); };
    const all = await genieAcs.getClientCounts(cfg, ['allowed','foreign']);assert.equal(all.length, 2);
    const before = calls, scoped = await genieAcs.getClientCounts(cfg, ['allowed','foreign'], { authorizeDevice: device => device.id === 'allowed' });
    assert.deepEqual(scoped.map(row => row.id), ['allowed']);assert.equal(calls, before);
    const second = await genieAcs.getClientCounts({ ...cfg, token: 'second-token' }, ['allowed','foreign']);
    assert.equal(second.length, 2);assert(calls > before);
  } finally { global.fetch = saved; }
});

test('unknown RX values never become good optics or a zero-dBm contribution', async () => {
  const saved = global.fetch;
  try {
    global.fetch = async () => new Response(JSON.stringify([{ _id: 'no-optics', _lastInform: new Date().toISOString() }]));
    const value = await genieAcs.listDevices({ enabled: true, baseUrl: 'http://192.0.2.242:7557' }, { limit: 10 });
    assert.equal(value.summary.redamanCount, 0);assert.equal(value.summary.redamanAverage, null);assert.equal(value.summary.redamanGoodCount, 0);
  } finally { global.fetch = saved; }
});

test('builds a compact GenieACS paging projection and suffix exclusion query', () => {
  const settings = genieAcs.normalizeSettings({
    usernameParameters: ['VirtualParameters.pppoeUsername'],
    rxPowerParameters: ['VirtualParameters.RXPower'],
    excludeUsernameSuffixes: ['@internal']
  });
  const projection = genieAcs._internal.deviceSummaryProjection(settings);
  const query = genieAcs._internal.usernameSuffixExclusionQuery(settings);

  assert.match(projection, /_id/);
  assert.match(projection, /_lastInform/);
  assert.match(projection, /WANPPPConnection\.1\.Username/);
  assert.doesNotMatch(projection, /DeviceInfo\.Manufacturer/);
  assert.ok(Array.isArray(query.$nor));
  assert.ok(query.$nor.length >= 1);
  assert.equal(query.$nor[0]['InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.Username._value'].$regex, '@internal$');
});

test('normalizes GenieACS device wifi and optical parameters', () => {
  const lastInform = new Date().toISOString();
  const device = genieAcs.normalizeDevice({
    _id: 'dev-1',
    _deviceId: {
      _Manufacturer: 'FiberHome',
      _ProductClass: 'HG6245D',
      _SerialNumber: 'FH123'
    },
    _lastInform: lastInform,
    InternetGatewayDevice: {
      WANDevice: {
        1: {
          WANConnectionDevice: {
            1: {
              WANPPPConnection: {
                1: { Username: { _value: 'pppoe-test' } }
              }
            }
          },
          X_HW_EponInterfaceConfig: {
            RXPower: { _value: '-21.37' }
          }
        }
      },
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: {
              SSID: { _value: 'FAKE-2G' },
              PreSharedKey: {
                1: { KeyPassphrase: { _value: 'password2g', _writable: true } }
              },
              TotalAssociations: { _value: '3' }
            },
            5: {
              SSID: { _value: 'FAKE-5G' },
              PreSharedKey: {
                1: { KeyPassphrase: { _value: 'password5g', _writable: true } }
              },
              TotalAssociations: { _value: '2' }
            }
          }
        }
      }
    }
  }, {});

  assert.equal(device.username, 'pppoe-test');
  assert.equal(device.rxPowerText, '-21,37 dBm');
  assert.equal(device.ssid24, 'FAKE-2G');
  assert.equal(device.ssid5, 'FAKE-5G');
  assert.equal(device.lastInform, lastInform);
  assert.equal(device.wifiClients24, 3);
  assert.equal(device.wifiClients5, 2);
  assert.equal(device.hasWifi24, true);
  assert.equal(device.hasWifi5, true);
  assert.equal(device.wifiClientsTotal, 5);
  assert.equal(device.wifiNetworks.length, 2);
  assert.equal(device.wifiNetworks[0].ssidParameter, 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID');
  assert.equal(device.wifiNetworks[0].passwordParameter, 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.KeyPassphrase');
});

test('reads current ONT WiFi passwords from alternate vendor parameters', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'wifi-password-variants',
    InternetGatewayDevice: {
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: {
              SSID: { _value: 'Rumah-2G' },
              Enable: { _value: true },
              PreSharedKey: {
                1: {
                  KeyPassphrase: { _value: '********', _writable: true },
                  PreSharedKey: { _value: 'rahasia2g', _writable: true }
                }
              }
            },
            5: {
              SSID: { _value: 'Rumah-5G' },
              Enable: { _value: true },
              X_HW_PreSharedKey: { _value: 'rahasia5g', _writable: true }
            }
          }
        }
      }
    }
  }, {});

  const wifi24 = device.wifiNetworks.find((network) => network.band === '2.4G');
  const wifi5 = device.wifiNetworks.find((network) => network.band === '5G');
  assert.equal(wifi24.password, 'rahasia2g');
  assert.equal(wifi24.passwordParameter, 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.PreSharedKey');
  assert.equal(wifi5.password, 'rahasia5g');
  assert.equal(wifi5.passwordParameter, 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.X_HW_PreSharedKey');
});

test('falls back to raw FL327D GPON RX power when virtual value is zero', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'fl327d-gpon',
    _deviceId: {
      _Manufacturer: 'MHAR',
      _ProductClass: 'FL327D',
      _SerialNumber: 'FL327D001'
    },
    VirtualParameters: {
      RXPower: { _value: '0' }
    },
    InternetGatewayDevice: {
      WANDevice: {
        1: {
          'X_CT-COM_GponInterfaceConfig': {
            RXPower: { _value: '-22' }
          }
        }
      }
    }
  }, {});

  assert.equal(device.rxPowerValue, -22);
  assert.equal(device.rxPowerText, '-22 dBm');
  assert.equal(device.rxPowerParameter, 'InternetGatewayDevice.WANDevice.1.X_CT-COM_GponInterfaceConfig.RXPower');
});

test('ignores stale positive virtual RX power and normalizes the raw optical source', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'positive-rx-backfill',
    VirtualParameters: {
      RXPower: { _value: '45' }
    },
    InternetGatewayDevice: {
      WANDevice: {
        1: {
          'X_CT-COM_GponInterfaceConfig': {
            RXPower: { _value: '45' }
          }
        }
      }
    }
  }, {});

  assert.ok(device.rxPowerValue < 0);
  assert.equal(device.rxPowerParameter, 'InternetGatewayDevice.WANDevice.1.X_CT-COM_GponInterfaceConfig.RXPower');
});

test('does not classify FL327D 802.11 host history as active LAN clients', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'fl327d-host-history',
    VirtualParameters: {
      activedevices: { _value: '2' },
      LANActiveClients: { _value: '48' }
    },
    InternetGatewayDevice: {
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: { SSID: { _value: 'FL-2G' }, TotalAssociations: { _value: '1' } },
            5: { SSID: { _value: 'FL-5G' }, TotalAssociations: { _value: '1' } }
          },
          Hosts: {
            Host: {
              1: {
                Active: { _object: false, _writable: false },
                IPAddress: { _value: '192.168.1.2' },
                MACAddress: { _value: 'AA:BB:CC:00:00:01' },
                InterfaceType: { _value: '802.11' }
              },
              2: {
                Active: { _object: false, _writable: false },
                IPAddress: { _value: '10.10.10.20' },
                MACAddress: { _value: 'AA:BB:CC:00:00:02' },
                InterfaceType: { _value: '802.11' }
              }
            }
          }
        }
      }
    }
  }, {});

  assert.equal(device.wifiClients24, 1);
  assert.equal(device.wifiClients5, 1);
  assert.equal(device.lanClients, 0);
  assert.equal(device.activeWifiClients, 2);
  assert.equal(device.clientsTotal, 2);
});

test('keeps numeric zero as a valid active LAN counter', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'numeric-zero-lan',
    VirtualParameters: {
      LANActiveClients: { _value: 0 },
      LANClients: { _value: 48 },
      activedevices: { _value: 2 }
    },
    InternetGatewayDevice: {
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: { SSID: { _value: 'FL-2G' }, TotalAssociations: { _value: 1 } },
            5: { SSID: { _value: 'FL-5G' }, TotalAssociations: { _value: 1 } }
          }
        }
      }
    }
  }, {});

  assert.equal(device.lanClients, 0);
  assert.equal(device.clientsTotal, 2);
});

test('keeps GenieACS bootstrap and LAN virtual parameters safe for FL327D', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'genieacs.js'), 'utf8');
  const bootstrap = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'genieacs', 'bootstrap.js'), 'utf8');
  const lanActive = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'genieacs', 'virtual-parameters', 'LANActiveClients.js'), 'utf8');
  const lanClients = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'genieacs', 'virtual-parameters', 'LANClients.js'), 'utf8');

  assert.match(bootstrap, /X_CT-COM_GponInterfaceConfig\.RXPower/);
  assert.match(bootstrap, /function evaluateCachedVirtualParameters/);
  assert.match(bootstrap, /Cache backfill cannot write native parameters/);
  assert.match(bootstrap, /installVirtualParametersViaNbi/);
  assert.match(bootstrap, /GENIEACS_BOOTSTRAP_DRY_RUN/);
  assert.match(bootstrap, /verifyVirtualParameterDefinitions/);
  assert.doesNotMatch(bootstrap, /deleteMany\(\{ _id: \{ \$in: names \} \}\)/);
  assert.match(bootstrap, /disableDestructiveRootClearPresets/);
  assert.match(bootstrap, /Preset clear root destruktif dinonaktifkan/);
  const backfill = bootstrap.slice(
    bootstrap.indexOf('function backfillVirtualParameterValuesViaMongo()'),
    bootstrap.indexOf('async function installVirtualParameters(')
  );
  assert.doesNotMatch(backfill, /\$unset|const unset/);
  assert.match(backfill, /evaluateCachedVirtualParameters/);
  assert.match(backfill, /\{\$set: result\.set\}/);
  assert.match(bootstrap, /X_ZTE-COM_WANPONInterfaceConfig\.RXPower/);
  assert.match(bootstrap, /Device\.Optical\.Interface\.\*\.RXPower/);
  assert.doesNotMatch(source, /name: 'refreshObject', objectName: ''/);
  assert.match(source, /WANPPPConnection\.\*\.Username/);
  assert.match(source, /Promise\.all\(projectionChunks\(projection\)/);
  assert.match(source, /Client details open from the last Inform snapshot immediately/);
  assert.doesNotMatch(lanActive, /Date\.now/);
  assert.match(lanActive, /LANEthernetInterfaceConfig\.\*\.AssociatedDeviceNumberOfEntries/);
  assert.doesNotMatch(lanActive, /Hosts\.Host/);
  assert.doesNotMatch(lanClients, /Date\.now/);
  assert.match(lanClients, /LANEthernetInterfaceConfig\.\*\.AssociatedDeviceNumberOfEntries/);
  assert.doesNotMatch(lanClients, /Hosts\.Host/);
});

test('detects provisions that clear a GenieACS device root', () => {
  const { destructiveRootClearProvisionNames } = require('../deploy/genieacs/bootstrap');
  const detected = destructiveRootClearProvisionNames([
    { _id: 'safe', script: 'declare("InternetGatewayDevice.DeviceInfo.UpTime", { value: 1 });' },
    { _id: 'clear-igd', script: 'clear("InternetGatewayDevice", Date.now());' },
    { _id: 'clear-device', script: "clear('Device', now);" }
  ]);
  assert.deepEqual([...detected].sort(), ['clear-device', 'clear-igd']);
});

test('hardens only the heavy GenieACS overview summon buttons', () => {
  const { safeSummonButtonBases, safeSummonButtonParameters } = require('../deploy/genieacs/bootstrap');
  const joined = safeSummonButtonParameters.join('\n');

  assert.deepEqual([...safeSummonButtonBases].sort(), [
    'ui.device.1.components.0.parameters.0.components.2',
    'ui.index.2'
  ]);
  assert.doesNotMatch(joined, /Hosts\.Host\.\*|AssociatedDevice\.\*/);
  assert.equal(safeSummonButtonParameters.some(name => ['Device', 'InternetGatewayDevice', 'VirtualParameters'].includes(name)), false);
  assert.match(joined, /WLANConfiguration\.\*\.PreSharedKey\.\*/);
  assert.match(joined, /WLANConfiguration\.\*\.KeyPassphrase/);
  assert.match(joined, /WANPPPConnection\.\*\.Username/);
  assert.match(joined, /WLANConfiguration\.\*\.TotalAssociations/);
  assert.match(joined, /X_HW_Security\.X_HW_FirewallLevel/);
});

test('keeps Huawei firewall UI section pointed to the editable firewall level', () => {
  const bootstrap = fs.readFileSync(path.join(__dirname, '../deploy/genieacs/bootstrap.js'), 'utf8');

  assert.match(bootstrap, /hardenHuaweiFirewallLevelUiViaMongo/);
  assert.match(bootstrap, /ui\.device\.3\.components\.15\.parameters\.0\.components\.0\.parameters\.0/);
  assert.match(bootstrap, /ui\.device\.3\.components\.15\.parameters\.1\.parameter/);
  assert.match(bootstrap, /InternetGatewayDevice\.X_HW_Security\.X_HW_FirewallLevel/);
});

test('patches GenieACS firewall editor to use dropdown options', () => {
  const bootstrap = fs.readFileSync(path.join(__dirname, '../deploy/genieacs/bootstrap.js'), 'utf8');

  assert.match(bootstrap, /patchGenieacsFirewallDropdownUi/);
  assert.match(bootstrap, /FAKENET_FIREWALL_DROPDOWN_PATCH/);
  assert.match(bootstrap, /High/);
  assert.match(bootstrap, /Medium/);
  assert.match(bootstrap, /Low/);
  assert.match(bootstrap, /Disable/);
  assert.match(bootstrap, /User-Defined/);
  assert.match(bootstrap, /InternetGatewayDevice\.X_HW_Security\.X_HW_FirewallLevel/);
});

test('hardens unsafe inform refresh timestamps without changing its interval', () => {
  const { hardenInformProvisionScript } = require('../deploy/genieacs/bootstrap');
  const hardened = hardenInformProvisionScript([
    'const informInterval = 200;',
    'const daily = Date.now(86400000);',
    'const minutes = Date.now(300000);',
    'const update = Date.now(60000);',
    'const hourly = Date.now(3590000);',
    'declare("InternetGatewayDevice.ManagementServer.ConnectionRequestPassword", {value: update}, {value: "secret"});'
  ].join('\n'));

  assert.match(hardened, /const informInterval = 200;/);
  assert.match(hardened, /const daily = Date\.now\(\) - 86400000;/);
  assert.match(hardened, /const minutes = Date\.now\(\) - 300000;/);
  assert.match(hardened, /const update = Date\.now\(\) - 86400000;/);
  assert.match(hardened, /const hourly = Date\.now\(\) - 3590000;/);
  assert.doesNotMatch(hardened, /Date\.now\(\d+\)/);
  assert.equal((hardened.match(/FAKENET_ACTIVE_CLIENTS_BEGIN/g) || []).length, 1);
  assert.equal((hardened.match(/VirtualParameters\.gettemp/g) || []).length, 1);
  assert.match(hardened, /VirtualParameters\.IPTR069/);
  assert.match(hardened, /VirtualParameters\.getponmode/);
  assert.doesNotMatch(hardened, /LANDevice\.\*\.Hosts\.Host\.\*/);
  assert.equal(hardenInformProvisionScript(hardened), hardened);
});

test('normalizes WAN VLAN from virtual parameter fallback', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'fd511gd-1',
    _deviceId: {
      _Manufacturer: 'CDTC',
      _ProductClass: 'FD511GD',
      _SerialNumber: 'FD511GD001'
    },
    VirtualParameters: {
      pppoeUsername: { _value: 'member@isp.test' },
      wanVlan: { _value: '131' }
    }
  }, {});
  const pending = genieAcs._internal.recentPppState({
    VirtualParameters: {
      wanVlan: { _value: '131' }
    }
  }, {
    username: device.username,
    usernameParameter: 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.Username',
    ipAddress: device.ipAddress,
    online: true
  });
  const summary = genieAcsWan.summarizeWanConnections({
    _deviceId: {
      _Manufacturer: 'CDTC',
      _ProductClass: 'FD511GD'
    },
    VirtualParameters: {
      wanVlan: { _value: 'VID_131' }
    },
    InternetGatewayDevice: {
      WANDevice: {
        1: {
          WANConnectionDevice: {
            1: {
              WANPPPConnection: {
                1: {
                  Username: { _value: 'member@isp.test' },
                  Enable: { _value: '1' },
                  ConnectionStatus: { _value: 'Connected' }
                }
              }
            }
          }
        }
      }
    }
  }, 'member@isp.test');

  assert.equal(device.wanVlan, '131');
  assert.equal(pending.vlan, 131);
  assert.equal(summary.primary.vlan, 131);
});

test('normalizes CDATA SSID from virtual parameter fallback when raw SSID is missing', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'cdata-ssid-1',
    _deviceId: {
      _Manufacturer: 'CDTC',
      _ProductClass: 'FD511GD',
      _SerialNumber: 'FDSSID001'
    },
    VirtualParameters: {
      wifiSsid24: { _value: 'NYNET-2G' },
      wifiSsid5: { _value: 'NYNET-5G' }
    },
    InternetGatewayDevice: {
      LANDevice: {
        1: {
          WLANConfiguration: {
            2: {
              TotalAssociations: { _value: '2' },
              Enable: { _value: '1' }
            },
            5: {
              TotalAssociations: { _value: '1' },
              Enable: { _value: '1' }
            }
          }
        }
      }
    }
  }, {});

  assert.equal(device.ssid24, 'NYNET-2G');
  assert.equal(device.ssid5, 'NYNET-5G');
  assert.equal(device.wifiNetworks.length, 2);
  assert.equal(device.wifiNetworks.find((item) => item.band === '2.4G').ssidParameter, 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.SSID');
  assert.equal(device.wifiNetworks.find((item) => item.band === '5G').ssidParameter, 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.SSID');
});

test('reads CDATA GC WAN VLAN and primary SSID from raw parameters', () => {
  const device = {
    _id: 'cdata-gc-1',
    _deviceId: {
      _Manufacturer: 'CDTC',
      _ProductClass: 'FD511GD',
      _SerialNumber: 'FDGC001'
    },
    InternetGatewayDevice: {
      WANDevice: {
        1: {
          WANConnectionDevice: {
            1: {
              WANPPPConnection: {
                1: {
                  Username: { _value: 'NY002' },
                  Enable: { _value: true },
                  ConnectionStatus: { _value: 'Connected' },
                  ConnectionType: { _value: 'IP_Routed' },
                  X_GC_ServiceList: { _value: 'INTERNET' },
                  X_GC_VLANIDMark: { _value: '101' }
                }
              }
            }
          }
        }
      },
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: { SSID: { _value: 'Rumah ku' }, Enable: { _value: true } },
            5: { SSID: { _value: 'Rumah ku 5G' }, Enable: { _value: true } }
          }
        }
      }
    }
  };
  const normalized = genieAcs.normalizeDevice(device, {});
  const summary = genieAcsWan.summarizeWanConnections(device, 'NY002');

  assert.equal(normalized.wanVlan, '101');
  assert.equal(normalized.ssid24, 'Rumah ku');
  assert.equal(normalized.ssid5, 'Rumah ku 5G');
  assert.equal(summary.primary.vlan, 101);
  assert.equal(summary.primary.parameterFamily, 'gc');
});

test('keeps Fazlink Realtek XPON single-band WiFi indexes out of 5G tab', () => {
  const device = genieAcs.normalizeDevice({
    _id: '48352E-xPON+1GE+1FE+WIFI-48352E33E4AA',
    _deviceId: {
      _Manufacturer: 'Realtek',
      _ProductClass: 'xPON+1GE+1FE+WIFI',
      _SerialNumber: '48352E33E4AA'
    },
    VirtualParameters: {
      wifiSsid24: { _value: 'AZAM' },
      wifiSsid5: { _value: 'FTTH4-33E4AE' }
    },
    InternetGatewayDevice: {
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: {
              SSID: { _value: 'AZAM' },
              Enable: { _value: true },
              TotalAssociations: { _value: 7 }
            },
            5: {
              SSID: { _value: 'FTTH4-33E4AE' },
              Enable: { _value: false },
              TotalAssociations: { _value: 0 }
            }
          }
        }
      }
    }
  }, {});

  assert.equal(device.ssid24, 'AZAM');
  assert.equal(device.ssid5, '');
  assert.equal(device.wifiClients5, 0);
  assert.equal(device.hasWifi5, false);
  assert.equal(device.wifiNetworks.every((item) => item.band === '2.4G'), true);
});

test('keeps ZTE F609 single-band even when a stale virtual 5G counter exists', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'ZTE-F609-single-band',
    _deviceId: {
      _Manufacturer: 'ZTE',
      _ProductClass: 'F609',
      _SerialNumber: 'ZTEF609001'
    },
    VirtualParameters: {
      wifiSsid24: { _value: 'Rumah ZTE' },
      wifiClients5: { _value: 9 }
    },
    InternetGatewayDevice: {
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: {
              SSID: { _value: 'Rumah ZTE' },
              Enable: { _value: true },
              TotalAssociations: { _value: 2 }
            }
          }
        }
      }
    }
  }, {});

  assert.equal(device.hasWifi24, true);
  assert.equal(device.hasWifi5, false);
  assert.equal(device.wifiClients24, 2);
  assert.equal(device.wifiClients5, 0);
  assert.equal(device.connectedClients.some((row) => row.type === '5G'), false);
});

test('uses actual client rows and excludes hotspot SSIDs from the active total', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'customer-with-hotspot-ssid',
    _deviceId: { _Manufacturer: 'FiberHome', _ProductClass: 'HG6245N' },
    VirtualParameters: {
      activedevices: { _value: 12 },
      LANActiveClients: { _value: 4 }
    },
    InternetGatewayDevice: {
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: {
              SSID: { _value: 'Rumah Pelanggan' },
              Enable: { _value: true },
              TotalAssociations: { _value: 2 },
              AssociatedDevice: {
                1: { AssociatedDeviceMACAddress: { _value: 'AA:AA:AA:AA:AA:01' } },
                2: { AssociatedDeviceMACAddress: { _value: 'AA:AA:AA:AA:AA:02' } }
              }
            },
            2: {
              SSID: { _value: 'WIFIMURAH_0800000000' },
              Enable: { _value: true },
              TotalAssociations: { _value: 2 },
              AssociatedDevice: {
                1: { AssociatedDeviceMACAddress: { _value: 'BB:BB:BB:BB:BB:01' } },
                2: { AssociatedDeviceMACAddress: { _value: 'BB:BB:BB:BB:BB:02' } }
              }
            }
          },
          Hosts: {
            Host: {
              1: {
                Active: { _value: true },
                MACAddress: { _value: 'AA:AA:AA:AA:AA:01' },
                Layer2Interface: { _value: 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1' }
              },
              2: {
                Active: { _value: true },
                MACAddress: { _value: 'AA:AA:AA:AA:AA:02' },
                Layer2Interface: { _value: 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1' }
              },
              3: {
                Active: { _value: true },
                MACAddress: { _value: 'BB:BB:BB:BB:BB:01' },
                Layer2Interface: { _value: 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2' }
              },
              4: {
                Active: { _value: true },
                MACAddress: { _value: 'CC:CC:CC:CC:CC:01' },
                Layer2Interface: { _value: 'InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.1' }
              }
            }
          }
        }
      }
    }
  }, {});
  const count = genieAcs._internal.clientCountPayload(device);

  assert.equal(device.connectedClients.length, 3);
  assert.equal(device.connectedClients.some((row) => row.macAddress === 'BB:BB:BB:BB:BB:01'), false);
  assert.deepEqual(count, {
    id: 'customer-with-hotspot-ssid',
    total: 3,
    wifi24: 2,
    wifi5: 0,
    lan: 1,
    hasWifi5: false
  });
});

test('normalizes GenieACS temperature from virtual and raw parameters', () => {
  const virtualTemp = genieAcs.normalizeDevice({
    _id: 'temp-virtual',
    VirtualParameters: {
      gettemp: { _value: '45' }
    }
  }, {});
  const rawTemp = genieAcs.normalizeDevice({
    _id: 'temp-raw',
    InternetGatewayDevice: {
      WANDevice: {
        1: {
          X_CMCC_EponInterfaceConfig: {
            TransceiverTemperature: { _value: '14060' }
          }
        }
      }
    }
  }, {});
  const invalidTemp = genieAcs.normalizeDevice({
    _id: 'temp-invalid',
    VirtualParameters: {
      gettemp: { _value: '0' }
    }
  }, {});

  assert.equal(virtualTemp.temperatureText, '45 C');
  assert.equal(virtualTemp.temperatureValue, 45);
  assert.equal(virtualTemp.temperatureParameter, 'VirtualParameters.gettemp');
  assert.equal(rawTemp.temperatureText, '54 C');
  assert.equal(invalidTemp.temperatureText, '-');
  assert.equal(invalidTemp.temperatureValue, null);
});

test('detects recent GenieACS rows that need Virtual Parameter refresh', () => {
  const now = Date.parse('2026-08-15T10:00:00.000Z');

  assert.equal(genieAcs._internal.recentlyInformed({
    lastInform: '2026-08-15T09:59:00.000Z'
  }, now), true);
  assert.equal(genieAcs._internal.recentlyInformed({
    lastInform: '2026-08-14T00:00:00.000Z'
  }, now), false);
  assert.equal(genieAcs._internal.needsVirtualParameterRefresh({
    id: 'device-temp-empty',
    temperatureValue: null,
    rxPowerValue: -21
  }), true);
  assert.equal(genieAcs._internal.needsVirtualParameterRefresh({
    id: 'device-rx-empty',
    temperatureValue: 45,
    rxPowerValue: null
  }), true);
  assert.equal(genieAcs._internal.needsVirtualParameterRefresh({
    id: 'device-ok',
    temperatureValue: 45,
    rxPowerValue: -21
  }), false);
  assert.equal(genieAcs._internal.needsVirtualParameterRefresh({
    id: 'device-positive-rx',
    temperatureValue: 45,
    rxPowerValue: 45
  }), true);
});

test('normalizes connected WiFi and LAN clients from GenieACS parameters', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'client-detail-1',
    InternetGatewayDevice: {
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: {
              SSID: { _value: 'Rumah-2G' },
              TotalAssociations: { _value: '1' },
              AssociatedDevice: {
                1: {
                  AssociatedDeviceMACAddress: { _value: 'aa-bb-cc-00-00-01' },
                  AssociatedDeviceIPAddress: { _value: '192.168.1.11' },
                  AssociatedDeviceHostName: { _value: 'HP Android' }
                }
              }
            },
            5: {
              SSID: { _value: 'Rumah-5G' },
              TotalAssociations: { _value: '1' },
              AssociatedDevice: {
                1: {
                  AssociatedDeviceMACAddress: { _value: 'AA:BB:CC:00:00:02' },
                  AssociatedDeviceIPAddress: { _value: '192.168.1.12' },
                  AssociatedDeviceHostName: { _value: 'Laptop' }
                }
              }
            }
          },
          Hosts: {
            Host: {
              1: {
                Active: { _value: '1' },
                IPAddress: { _value: '192.168.1.11' },
                MACAddress: { _value: 'AA:BB:CC:00:00:01' },
                HostName: { _value: 'HP Android' },
                Layer1Interface: { _value: 'WLAN' }
              },
              2: {
                Active: { _value: '1' },
                IPAddress: { _value: '192.168.1.20' },
                MACAddress: { _value: 'AA:BB:CC:00:00:20' },
                HostName: { _value: 'STB TV' },
                Layer1Interface: { _value: 'Ethernet' }
              }
            }
          }
        }
      }
    }
  }, {});

  assert.equal(device.wifiClients24, 1);
  assert.equal(device.wifiClients5, 1);
  assert.equal(device.lanClients, 1);
  assert.equal(device.clientsTotal, 3);
  assert.deepEqual(device.connectedClients.map((row) => row.type), ['2.4G', '5G', 'LAN']);
  assert.deepEqual(device.connectedClients.map((row) => row.ipAddress), ['192.168.1.11', '192.168.1.12', '192.168.1.20']);
});

test('fills connected WiFi client names from host table by MAC address', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'client-host-merge',
    InternetGatewayDevice: {
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: {
              SSID: { _value: 'Rumah-2G' },
              TotalAssociations: { _value: '1' },
              AssociatedDevice: {
                1: {
                  AssociatedDeviceMACAddress: { _value: 'AA:BB:CC:00:00:10' },
                  AssociatedDeviceIPAddress: { _value: '192.168.1.10' }
                }
              }
            }
          },
          Hosts: {
            Host: {
              1: {
                Active: { _value: '1' },
                IPAddress: { _value: '192.168.1.10' },
                MACAddress: { _value: 'AA:BB:CC:00:00:10' },
                HostName: { _value: 'iPhone Kinoy' },
                Layer1Interface: { _value: 'WLAN' }
              }
            }
          }
        }
      }
    }
  }, {});

  assert.equal(device.connectedClients.length, 1);
  assert.equal(device.connectedClients[0].type, '2.4G');
  assert.equal(device.connectedClients[0].name, 'iPhone Kinoy');
});

test('uses active WiFi host rows when the associated-device table is absent', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'client-host-only-wifi',
    InternetGatewayDevice: {
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: {
              SSID: { _value: 'Rumah-2G' },
              TotalAssociations: { _value: '1' }
            }
          },
          Hosts: {
            Host: {
              1: {
                Active: { _value: '1' },
                IPAddress: { _value: '192.168.1.31' },
                MACAddress: { _value: 'AA:BB:CC:00:00:31' },
                HostName: { _value: 'OPPO-A12' },
                Layer1Interface: { _value: 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1' }
              },
              2: {
                Active: { _value: '0' },
                IPAddress: { _value: '192.168.1.32' },
                MACAddress: { _value: 'AA:BB:CC:00:00:32' },
                HostName: { _value: 'Perangkat Lama' },
                Layer1Interface: { _value: 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1' }
              }
            }
          }
        }
      }
    }
  }, {});

  assert.equal(device.connectedClients.length, 1);
  assert.equal(device.connectedClients[0].type, '2.4G');
  assert.equal(device.connectedClients[0].name, 'OPPO-A12');
  assert.equal(device.connectedClients[0].ipAddress, '192.168.1.31');
});

test('uses vendor class as the active device name when host name is empty', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'client-vendor-class-name',
    InternetGatewayDevice: {
      LANDevice: {
        1: {
          Hosts: {
            Host: {
              1: {
                Active: { _value: '1' },
                IPAddress: { _value: '192.168.1.40' },
                MACAddress: { _value: 'AA:BB:CC:00:00:40' },
                HostName: { _value: 'unknown' },
                VendorClassID: { _value: 'android-dhcp-13' },
                Layer1Interface: { _value: 'Ethernet' }
              }
            }
          }
        }
      }
    }
  }, {});

  assert.equal(device.connectedClients.length, 1);
  assert.equal(device.connectedClients[0].type, 'LAN');
  assert.equal(device.connectedClients[0].name, 'android-dhcp-13');
});

test('classifies ZTE host rows from WLAN association instead of defaulting them to LAN', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'zte-host-wlan-association',
    _deviceId: {
      _Manufacturer: 'ZTE',
      _ProductClass: 'F609',
      _SerialNumber: 'ZTEF609CLIENT'
    },
    InternetGatewayDevice: {
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: {
              SSID: { _value: 'Rumah-ZTE' },
              TotalAssociations: { _value: '1' },
              AssociatedDevice: {
                1: {
                  AssociatedDeviceMACAddress: { _value: 'AA:BB:CC:11:22:33' },
                  AssociatedDeviceIPAddress: { _value: '192.168.1.23' }
                },
                2: {
                  AssociatedDeviceMACAddress: { _value: 'AA:BB:CC:11:22:99' },
                  AssociatedDeviceIPAddress: { _value: '192.168.1.99' }
                }
              }
            }
          },
          Hosts: {
            Host: {
              1: {
                Active: { _value: '1' },
                IPAddress: { _value: '192.168.1.23' },
                MACAddress: { _value: 'AA:BB:CC:11:22:33' },
                HostName: { _value: 'ZTE-WLAN-Phone' }
              },
              2: {
                Active: { _value: '1' },
                IPAddress: { _value: '192.168.1.24' },
                MACAddress: { _value: 'AA:BB:CC:11:22:44' },
                HostName: { _value: 'Belum terklasifikasi' }
              },
              3: {
                Active: { _value: '1' },
                IPAddress: { _value: '192.168.1.25' },
                MACAddress: { _value: 'AA:BB:CC:11:22:55' },
                HostName: { _value: 'STB' },
                Layer2Interface: { _value: 'InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.1' }
              }
            }
          }
        }
      }
    }
  }, {});

  assert.equal(device.hasWifi5, false);
  assert.equal(device.connectedClients.length, 2);
  assert.deepEqual(device.connectedClients.map((row) => row.type), ['2.4G', 'LAN']);
  assert.equal(device.connectedClients[0].name, 'ZTE-WLAN-Phone');
  assert.equal(device.connectedClients.some((row) => row.name === 'Belum terklasifikasi'), false);
  assert.equal(device.connectedClients.some((row) => row.ipAddress === '192.168.1.99'), false);
});

test('does not inflate active client total from stale host table entries', () => {
  const hosts = {};
  for (let index = 1; index <= 30; index += 1) {
    hosts[index] = {
      Active: { _value: '1' },
      IPAddress: { _value: `192.168.100.${index}` },
      MACAddress: { _value: `AA:BB:CC:00:00:${String(index).padStart(2, '0')}` },
      HostName: { _value: `Client ${index}` },
      Layer1Interface: { _value: 'WLAN' }
    };
  }
  hosts[30].Layer1Interface = { _value: 'Ethernet' };

  const device = genieAcs.normalizeDevice({
    _id: 'stale-hosts',
    InternetGatewayDevice: {
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: {
              SSID: { _value: 'Rumah-2G' },
              TotalAssociations: { _value: '5' },
              AssociatedDevice: {
                1: { AssociatedDeviceMACAddress: { _value: 'AA:BB:CC:00:00:01' }, AssociatedDeviceIPAddress: { _value: '192.168.100.1' } },
                2: { AssociatedDeviceMACAddress: { _value: 'AA:BB:CC:00:00:02' }, AssociatedDeviceIPAddress: { _value: '192.168.100.2' } },
                3: { AssociatedDeviceMACAddress: { _value: 'AA:BB:CC:00:00:03' }, AssociatedDeviceIPAddress: { _value: '192.168.100.3' } },
                4: { AssociatedDeviceMACAddress: { _value: 'AA:BB:CC:00:00:04' }, AssociatedDeviceIPAddress: { _value: '192.168.100.4' } },
                5: { AssociatedDeviceMACAddress: { _value: 'AA:BB:CC:00:00:05' }, AssociatedDeviceIPAddress: { _value: '192.168.100.5' } }
              }
            },
            5: {
              SSID: { _value: 'Rumah-5G' },
              TotalAssociations: { _value: '3' },
              AssociatedDevice: {
                1: { AssociatedDeviceMACAddress: { _value: 'AA:BB:CC:00:00:06' }, AssociatedDeviceIPAddress: { _value: '192.168.100.6' } },
                2: { AssociatedDeviceMACAddress: { _value: 'AA:BB:CC:00:00:07' }, AssociatedDeviceIPAddress: { _value: '192.168.100.7' } },
                3: { AssociatedDeviceMACAddress: { _value: 'AA:BB:CC:00:00:08' }, AssociatedDeviceIPAddress: { _value: '192.168.100.8' } }
              }
            }
          },
          Hosts: { Host: hosts }
        }
      }
    }
  }, {});

  assert.equal(device.hostClientsTotal, 30);
  assert.equal(device.wifiClients24, 5);
  assert.equal(device.wifiClients5, 3);
  assert.equal(device.lanClients, 1);
  assert.equal(device.connectedClients.length, 9);
  assert.equal(device.clientsTotal, 9);
});

test('uses built-in GenieACS parameters and normalizes ZTE RX power', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'zte-1',
    _deviceId: {
      _Manufacturer: 'ZTE',
      _ProductClass: 'F670L',
      _SerialNumber: 'ZTE123'
    },
    InternetGatewayDevice: {
      WANDevice: {
        1: {
          'X_ZTE-COM_WANPONInterfaceConfig': {
            RXPower: { _value: '233' }
          },
          WANConnectionDevice: {
            2: {
              WANPPPConnection: {
                1: { Username: { _value: 'pelanggan-zte@fake.net' } }
              }
            }
          }
        }
      },
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: {
              SSID: { _value: 'ZTE-2G' },
              TotalAssociations: { _value: '1' }
            },
            5: {
              SSID: { _value: 'ZTE-5G' },
              TotalAssociations: { _value: '4' }
            },
            7: {
              Enable: { _value: 'false' },
              Status: { _value: 'Disabled' },
              SSID: { _value: 'ZTE-HOTSPOT' },
              TotalAssociations: { _value: '9' }
            }
          }
        }
      }
    }
  }, {
    genieAcs: {
      usernameParameters: 'Invalid.Username',
      rxPowerParameters: 'Invalid.RXPower',
      wifiSsidParameters: 'Invalid.SSID'
    }
  });

  assert.equal(device.username, 'pelanggan-zte@fake.net');
  assert.equal(device.rxPowerText, '-16,33 dBm');
  assert.equal(device.ssid24, 'ZTE-2G');
  assert.equal(device.ssid5, 'ZTE-5G');
  assert.equal(device.wifiClientsTotal, 5);
  assert.equal(device.wifiNetworks.length, 3);
  assert.equal(device.wifiNetworks.find((item) => item.ssid === 'ZTE-HOTSPOT').enabled, false);
});

test('prefers GenieACS virtual RX power over positive XPON raw value', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'dkb-reshna',
    _deviceId: {
      _Manufacturer: 'XPON',
      _ProductClass: 'DKB-180',
      _SerialNumber: 'ELWGC61891E9'
    },
    VirtualParameters: {
      RXPower: { _value: '-22.21' }
    },
    InternetGatewayDevice: {
      WANDevice: {
        1: {
          WANConnectionDevice: {
            1: {
              WANPPPConnection: {
                1: { Username: { _value: 'rt10.reshna@km' } }
              }
            }
          },
          X_CMCC_EponInterfaceConfig: {
            RXPower: { _value: '60' }
          }
        }
      }
    }
  }, {});

  assert.equal(device.username, 'rt10.reshna@km');
  assert.equal(device.rxPower, '-22.21');
  assert.equal(device.rxPowerValue, -22.21);
  assert.equal(device.rxPowerText, '-22,21 dBm');
  assert.equal(device.rxPowerParameter, 'VirtualParameters.RXPower');
});

test('normalizes positive CMCC/CT XPON raw RX power when virtual value is absent', () => {
  const device = genieAcs.normalizeDevice({
    _id: 'dkb-raw',
    _deviceId: {
      _Manufacturer: 'XPON',
      _ProductClass: 'DKB-180',
      _SerialNumber: 'RAW60'
    },
    InternetGatewayDevice: {
      WANDevice: {
        1: {
          X_CMCC_EponInterfaceConfig: {
            RXPower: { _value: '60' }
          }
        }
      }
    }
  }, {});

  assert.equal(device.rxPower, '60');
  assert.equal(device.rxPowerValue, -22.22);
  assert.equal(device.rxPowerText, '-22,22 dBm');
  assert.equal(device.rxPowerParameter, 'InternetGatewayDevice.WANDevice.1.X_CMCC_EponInterfaceConfig.RXPower');
});

test('filters enriched GenieACS devices by NAS id, name, or address', () => {
  const rows = [
    { id: 'device-1', nasId: 'site-fake', nasName: 'FAKE.NET', nasIpAddress: '10.1.13.14' },
    { id: 'device-2', nasId: 'site-kampung', nasName: 'KAMPUNG.NET', nasIpAddress: '10.2.13.14' }
  ];

  assert.deepEqual(genieAcs.filterRowsByNas(rows, 'all'), rows);
  assert.deepEqual(genieAcs.filterRowsByNas(rows, 'SITE-FAKE').map((row) => row.id), ['device-1']);
  assert.deepEqual(genieAcs.filterRowsByNas(rows, 'kampung.net').map((row) => row.id), ['device-2']);
  assert.deepEqual(genieAcs.filterRowsByNas(rows, '10.1.13.14').map((row) => row.id), ['device-1']);
});

function huaweiMultiWanDevice() {
  return {
    _id: 'huawei-multi-wan',
    _deviceId: {
      _Manufacturer: 'Huawei',
      _ProductClass: 'EG8145V5',
      _SerialNumber: 'HW-MULTI-1'
    },
    InternetGatewayDevice: {
      WANDevice: {
        1: {
          WANConnectionDevice: {
            1: {
              WANIPConnection: {
                1: {
                  Enable: { _value: true },
                  Name: { _value: '1_TR069_R_VID_100' },
                  X_HW_VLAN: { _value: 100 },
                  X_HW_SERVICELIST: { _value: 'TR069' },
                  X_HW_LANBIND: { Lan1Enable: { _value: 1 } }
                }
              }
            },
            2: {
              WANPPPConnection: {
                1: {
                  Enable: { _value: true },
                  ConnectionStatus: { _value: 'Connected' },
                  Name: { _value: '2_INTERNET_R_VID_200' },
                  Username: { _value: 'member@test.net' },
                  X_HW_VLAN: { _value: 200 },
                  X_HW_SERVICELIST: { _value: 'INTERNET' },
                  X_HW_LANBIND: { Lan2Enable: { _value: 1 } }
                }
              }
            },
            3: {
              WANIPConnection: {
                1: {
                  Enable: { _value: true },
                  ConnectionType: { _value: 'IP_Bridged' },
                  Name: { _value: '3_OTHER_B_VID_300' },
                  X_HW_VLAN: { _value: 300 },
                  X_HW_SERVICELIST: { _value: 'OTHER' },
                  X_HW_LANBIND: {
                    Lan4Enable: { _value: 1 },
                    SSID2Enable: { _value: 1 }
                  }
                }
              }
            }
          }
        }
      },
      LANDevice: {
        1: {
          LANEthernetInterfaceConfig: {
            1: { Enable: { _value: true } },
            2: { Enable: { _value: true } },
            3: { Enable: { _value: true } },
            4: { Enable: { _value: true } }
          },
          WLANConfiguration: {
            1: { Enable: { _value: true }, SSID: { _value: 'Rumah' } },
            2: { Enable: { _value: true }, SSID: { _value: 'Bridge-TV' } }
          }
        }
      }
    }
  };
}

function fiberhomeLegacyRoutedWanDevice() {
  return {
    _id: 'fiberhome-legacy-routed-wan',
    _deviceId: {
      _Manufacturer: 'FiberHome',
      _ProductClass: 'HG6245N',
      _SerialNumber: 'FH-LEGACY-1'
    },
    InternetGatewayDevice: {
      WANDevice: {
        1: {
          WANConnectionDevice: {
            1: {
              WANIPConnection: {
                1: {
                  Enable: { _value: true },
                  ConnectionType: { _value: 'IP_Routed' },
                  Name: { _value: '1_TR069_R_VID_100' },
                  VLANID: { _value: 100 },
                  X_FH_ServiceList: { _value: 'TR069' }
                }
              }
            },
            2: {
              WANPPPConnection: {
                1: {
                  Enable: { _value: true },
                  ConnectionStatus: { _value: 'Connected' },
                  ConnectionType: { _value: 'IP_Routed' },
                  Name: { _value: '2_INTERNET_R_VID_13' },
                  Username: { _value: 'omidup@fake.net' },
                  VLANID: { _value: 13 },
                  X_FH_ServiceList: { _value: 'INTERNET' }
                }
              }
            },
            3: {
              WANIPConnection: {
                1: {
                  Enable: { _value: true },
                  ConnectionStatus: { _value: 'Connected' },
                  ConnectionType: { _value: 'IP_Routed' },
                  Name: { _value: '3_OTHER_R_VID_131' },
                  NATEnabled: { _value: false },
                  AddressingType: { _value: 'DHCP' },
                  VLANID: { _value: 131 },
                  X_FH_ServiceList: { _value: 'OTHER' },
                  X_FH_LanInterface: {
                    _value: 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2,InternetGatewayDevice.LANDevice.1.WLANConfiguration.6'
                  }
                }
              }
            }
          }
        }
      },
      LANDevice: {
        1: {
          LANEthernetInterfaceConfig: {
            1: { Enable: { _value: true } },
            2: { Enable: { _value: true } }
          },
          WLANConfiguration: {
            1: { Enable: { _value: true }, SSID: { _value: 'Rumah' } },
            2: { Enable: { _value: true }, SSID: { _value: 'Hotspot' } },
            6: { Enable: { _value: true }, SSID: { _value: 'Hotspot 5G' } }
          }
        }
      }
    }
  };
}

function zteCmccWanDevice() {
  return {
    _id: 'zte-cmcc-wan',
    _deviceId: {
      _Manufacturer: 'ZTE',
      _ProductClass: 'F663NV3A',
      _SerialNumber: 'ZTE-CMCC-1'
    },
    InternetGatewayDevice: {
      WANDevice: {
        1: {
          WANConnectionDevice: {
            1: {
              WANIPConnection: {
                1: {
                  Enable: { _value: 'TRUE' },
                  ConnectionType: { _value: 'IP_Routed' },
                  Name: { _value: '1_TR069_R_VID_100' },
                  X_CMCC_ServiceList: { _value: 'TR069' },
                  X_CMCC_VLANIDMark: { _value: 100 }
                }
              },
              WANPPPConnection: {
                1: {
                  Enable: { _value: 'TRUE' },
                  ConnectionStatus: { _value: 'Connected' },
                  ConnectionType: { _value: 'PPPoE_Routed' },
                  Name: { _value: '2_INTERNET_R_VID_111' },
                  Username: { _value: 'member-cmcc' },
                  X_CMCC_ServiceList: { _value: 'INTERNET' },
                  X_CMCC_VLANIDMark: { _value: 111 }
                },
                2: {
                  Enable: { _value: 'TRUE' },
                  ConnectionType: { _value: 'PPPoE_Bridged' },
                  Name: { _value: '3_OTHER_B_VID_110' },
                  X_CMCC_ServiceList: { _value: 'OTHER' },
                  X_CMCC_VLANIDMark: { _value: 110 },
                  X_CMCC_LanInterface: {
                    _value: 'InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.4,InternetGatewayDevice.LANDevice.1.WLANConfiguration.2'
                  }
                }
              }
            }
          }
        }
      },
      LANDevice: {
        1: {
          LANEthernetInterfaceConfig: {
            1: { Enable: { _value: true } },
            2: { Enable: { _value: true } },
            3: { Enable: { _value: true } },
            4: { Enable: { _value: true } }
          },
          WLANConfiguration: {
            1: { Enable: { _value: true }, SSID: { _value: 'Rumah' } },
            2: { Enable: { _value: true }, SSID: { _value: 'Bridge-TV' } }
          }
        }
      }
    }
  };
}

test('summarizes multi-WAN and protects GenieACS management WAN', () => {
  const device = huaweiMultiWanDevice();
  const connections = device.InternetGatewayDevice.WANDevice[1].WANConnectionDevice;
  connections[9] = connections[1];
  delete connections[1];
  const summary = genieAcsWan.summarizeWanConnections(device, 'member@test.net');
  const management = summary.rows.find((row) => row.vlan === 100);
  const bridge = summary.rows.find((row) => row.mode === 'bridge');

  assert.equal(summary.vendor.id, 'huawei');
  assert.equal(summary.primary.username, 'member@test.net');
  assert.equal(summary.management.id, management.id);
  assert.equal(summary.rows[0].id, management.id);
  assert.equal(management.protected, true);
  assert.equal(management.editable, false);
  assert.deepEqual(bridge.bindings.sort(), ['LAN4', 'SSID2']);
});

test('keeps legacy FiberHome IP-routed VLAN visible and limits edits to bindings', () => {
  const device = fiberhomeLegacyRoutedWanDevice();
  const summary = genieAcsWan.summarizeWanConnections(device, 'omidup@fake.net');
  const legacy = summary.rows.find((row) => row.vlan === 131);

  assert.equal(summary.vendor.id, 'fiberhome');
  assert.equal(legacy.mode, 'ip');
  assert.equal(legacy.label, 'WAN IP - VLAN 131');
  assert.equal(legacy.editable, false);
  assert.equal(legacy.bindingEditable, true);
  assert.deepEqual(legacy.bindings.sort(), ['SSID2', 'SSID6']);

  const plan = genieAcsWan.prepareWanBinding(device, {
    targetWan: legacy.id,
    bindings: ['SSID2'],
    moveBindings: true
  });
  assert.equal(plan.mode, 'ip');
  assert.equal(plan.vlan, 131);
  assert.deepEqual(plan.parameterValues, []);
  assert.equal(plan.bindingValues[0][0], `${legacy.basePath}.X_FH_LanInterface`);
  assert.equal(plan.bindingValues[0][1], 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2');
  assert.equal(plan.bindingValues.some(([path]) => /VLAN|ConnectionType/.test(path)), false);
});

test('detects WAN VLAN and bindings from parameter family on a new OEM model', () => {
  const device = {
    _id: 'new-oem-gc',
    _deviceId: {
      _Manufacturer: 'New OEM',
      _ProductClass: 'XPON-NEW',
      _SerialNumber: 'OEM-1'
    },
    InternetGatewayDevice: {
      WANDevice: {
        1: {
          WANConnectionDevice: {
            1: {
              WANIPConnection: {
                1: {
                  Enable: { _value: true },
                  ConnectionType: { _value: 'IP_Routed' },
                  Name: { _value: '1_OTHER_R_VID_131' },
                  X_GC_VLANIDMark: { _value: 'VID_131' },
                  X_GC_ServiceList: { _value: 'OTHER' },
                  X_GC_LanInterface: {
                    _value: 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2'
                  }
                }
              }
            }
          }
        }
      },
      LANDevice: {
        1: {
          WLANConfiguration: {
            2: { Enable: { _value: true }, SSID: { _value: 'OEM Hotspot' } }
          }
        }
      }
    }
  };

  const summary = genieAcsWan.summarizeWanConnections(device);
  const legacy = summary.rows.find((row) => row.vlan === 131);

  assert.equal(summary.vendor.id, 'zte');
  assert.equal(summary.vendor.label, 'XPON compatible');
  assert.equal(legacy.parameterFamily, 'gc');
  assert.equal(legacy.bindingEditable, true);
  assert.deepEqual(legacy.bindings, ['SSID2']);
});

test('reads and writes ZTE CMCC WAN VLAN and binding parameters', () => {
  const device = zteCmccWanDevice();
  const summary = genieAcsWan.summarizeWanConnections(device, 'member-cmcc');
  const management = summary.rows.find((row) => row.mode === 'management');
  const pppoe = summary.rows.find((row) => row.mode === 'pppoe');
  const bridge = summary.rows.find((row) => row.mode === 'bridge');

  assert.equal(summary.vendor.id, 'zte');
  assert.equal(management.vlan, 100);
  assert.equal(management.protected, true);
  assert.equal(pppoe.vlan, 111);
  assert.equal(pppoe.label, 'PPPoE - VLAN 111');
  assert.equal(pppoe.parameterFamily, 'cmcc');
  assert.equal(bridge.vlan, 110);
  assert.deepEqual(bridge.bindings.sort(), ['LAN4', 'SSID2']);

  const plan = genieAcsWan.prepareWanProvision(device, {
    targetWan: pppoe.id,
    mode: 'pppoe',
    vlan: 111,
    username: 'member-cmcc',
    bindings: ['LAN3']
  });
  const parameters = new Map([
    ...plan.parameterValues,
    ...plan.bindingValues
  ].map(([name, value]) => [name, value]));

  assert.equal(parameters.get(`${pppoe.basePath}.X_CMCC_VLANIDMark`), 111);
  assert.equal(parameters.get(`${pppoe.basePath}.X_CMCC_ServiceList`), 'INTERNET');
  assert.equal(parameters.get(`${pppoe.basePath}.X_CMCC_LanInterface`), 'InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.3');
  assert.equal([...parameters.keys()].some((name) => name.includes('X_ZTE-COM_VLANID')), false);
});

test('defaults WAN editing to an existing connection and keeps the earliest bridge first', () => {
  const device = huaweiMultiWanDevice();
  const connections = device.InternetGatewayDevice.WANDevice[1].WANConnectionDevice;
  connections[3].WANIPConnection[1].X_HW_VLAN._value = 131;
  connections[3].WANIPConnection[1].Name._value = '3_OTHER_B_VID_131';
  connections[4] = {
    WANIPConnection: {
      1: {
        Enable: { _value: true },
        ConnectionType: { _value: 'IP_Bridged' },
        Name: { _value: '4_OTHER_B_VID_130' },
        X_HW_VLAN: { _value: 130 },
        X_HW_SERVICELIST: { _value: 'OTHER' },
        X_HW_LANBIND: { Lan3Enable: { _value: 1 } }
      }
    }
  };

  const summary = genieAcsWan.summarizeWanConnections(device, 'member@test.net');
  assert.equal(genieAcsWan.defaultWanTarget(summary).mode, 'pppoe');
  assert.equal(genieAcsWan.defaultWanTarget(summary, 'bridge').vlan, 131);

  delete connections[2];
  const bridgeOnly = genieAcsWan.summarizeWanConnections(device);
  assert.equal(genieAcsWan.defaultWanTarget(bridgeOnly).vlan, 131);
  assert.equal(genieAcsWan.defaultWanTarget(bridgeOnly, 'pppoe'), null);
});

test('detects newly registered ONT only when WAN PPP is missing', () => {
  const noWanDevice = huaweiMultiWanDevice();
  noWanDevice._registered = '2026-08-02T15:39:39.287Z';
  delete noWanDevice.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[2];
  const noWan = genieAcs._internal.recentPendingCandidate(noWanDevice, genieAcs.normalizeSettings({}));

  const waitingDevice = huaweiMultiWanDevice();
  waitingDevice._registered = '2026-08-02T15:40:00.000Z';
  const waiting = genieAcs._internal.recentPendingCandidate(waitingDevice, genieAcs.normalizeSettings({}));

  const readyDevice = huaweiMultiWanDevice();
  readyDevice._registered = '2026-08-02T15:41:00.000Z';
  readyDevice.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[2]
    .WANPPPConnection[1].ExternalIPAddress = { _value: '100.64.1.2' };
  const ready = genieAcs._internal.recentPendingCandidate(readyDevice, genieAcs.normalizeSettings({}));

  const disconnectedDevice = huaweiMultiWanDevice();
  disconnectedDevice._registered = '2026-08-02T15:42:00.000Z';
  const disconnectedPpp = disconnectedDevice.InternetGatewayDevice.WANDevice[1]
    .WANConnectionDevice[2].WANPPPConnection[1];
  disconnectedPpp.ExternalIPAddress = { _value: '100.64.1.3' };
  disconnectedPpp.ConnectionStatus = { _value: 'Disconnected' };
  const disconnected = genieAcs._internal.recentPendingCandidate(disconnectedDevice, genieAcs.normalizeSettings({}));

  assert.equal(noWan.registered, noWanDevice._registered);
  assert.equal(noWan.wanPending.code, 'no_wan_ppp');
  assert.equal(waiting, null);
  assert.equal(disconnected, null);
  assert.equal(ready, null);
});

test('uses a compact registration and PPP projection for recent ONT detection', () => {
  const projection = genieAcs._internal.recentPendingProjection(genieAcs.normalizeSettings({}));

  assert.match(projection, /_registered/);
  assert.match(projection, /WANPPPConnection\.1\.Username/);
  assert.match(projection, /ExternalIPAddress/);
  assert.doesNotMatch(projection, /KeyPassphrase|AssociatedDevice/);
  assert.equal(projection.length < 14000, true);
  assert(genieAcs._internal.projectionChunks(projection).every(chunk => chunk.length <= 3500));
});

test('splits the GenieACS list projection without requesting full device documents', () => {
  const projection = genieAcs._internal.deviceListProjection(genieAcs.normalizeSettings({}));
  const clientProjection = genieAcs._internal.clientCountProjection();
  const chunks = genieAcs._internal.projectionChunks(projection, 3500);

  assert.equal(chunks.length > 1, true);
  assert.equal(chunks.every((chunk) => chunk.startsWith('_id,') && chunk.length <= 3500), true);
  assert.equal(chunks.every((chunk) => !/KeyPassphrase|WPAAuthenticationMode|AssociatedDevice\./.test(chunk)), true);
  assert.match(projection, /VirtualParameters\.RXPower/);
  assert.match(projection, /WANPPPConnection\.1\.Username/);
  assert.match(projection, /WLANConfiguration\.1\.SSID/);
  assert.match(projection, /WLANConfiguration\.5\.SSID/);
  assert.match(clientProjection, /WLANConfiguration\.1\.AssociatedDevice/);
  assert.match(clientProjection, /WLANConfiguration\.8\.AssociatedDevice/);
  assert.match(clientProjection, /LANDevice\.1\.Hosts\.Host/);
});

test('keeps manual GenieACS refresh bounded to safe operational leaves', () => {
  const parameters = genieAcs._internal.safeDeviceRefreshParameterNames();
  const joined = parameters.join('\n');

  assert.equal(parameters.length > 10, true);
  assert.doesNotMatch(joined, /^Device\.\*$/m);
  assert.doesNotMatch(joined, /^InternetGatewayDevice\.\*$/m);
  assert.doesNotMatch(joined, /Hosts\.Host\.\*|AssociatedDevice\.\*/);
  assert.match(joined, /WANPPPConnection\.\*\.Username/);
  assert.match(joined, /WLANConfiguration\.\*\.TotalAssociations/);
  assert.match(joined, /X_ZTE-COM_WANPONInterfaceConfig\.RXPower/);
});

test('searches GenieACS by SN, tag, SSID, and PPPoE while rejecting short scans', () => {
  const shortQuery = genieAcs._internal.searchQuery('ab');
  const query = genieAcs._internal.searchQuery('rumah-01');
  const fields = query.$or.map((entry) => Object.keys(entry)[0]);

  assert.deepEqual(shortQuery, { _id: { $in: [] } });
  assert.equal(fields.includes('_deviceId._SerialNumber'), true);
  assert.equal(fields.includes('_tags'), true);
  assert.equal(fields.includes('InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID._value'), true);
  assert.equal(fields.includes('InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.Username._value'), true);
});

test('recognizes bridge profiles stored below WANPPPConnection', () => {
  const device = huaweiMultiWanDevice();
  device.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[4] = {
    WANPPPConnection: {
      1: {
        Enable: { _value: true },
        ConnectionType: { _value: 'PPPoE_Bridged' },
        Name: { _value: '4_OTHER_B_VID_400' },
        X_HW_VLAN: { _value: 400 },
        X_HW_SERVICELIST: { _value: 'OTHER' },
        X_HW_LANBIND: { Lan3Enable: { _value: 1 } }
      }
    }
  };

  const bridge = genieAcsWan.summarizeWanConnections(device).rows
    .find((row) => row.connectionIndex === 4);
  const plan = genieAcsWan.prepareWanProvision(device, {
    targetWan: bridge.id,
    mode: 'bridge',
    vlan: 400,
    bindings: ['LAN3']
  });
  const parameters = new Map(plan.parameterValues.map(([name, value]) => [name, value]));

  assert.equal(bridge.mode, 'bridge');
  assert.equal(bridge.objectType, 'WANPPPConnection');
  assert.equal(plan.objectType, 'WANPPPConnection');
  assert.equal(parameters.get(`${bridge.basePath}.ConnectionType`), 'PPPoE_Bridged');
});

test('updates WAN bindings without rewriting VLAN or PPPoE credentials', () => {
  const device = huaweiMultiWanDevice();
  const target = genieAcsWan.summarizeWanConnections(device).rows
    .find((row) => row.mode === 'pppoe' && !row.protected);
  const plan = genieAcsWan.prepareWanBinding(device, {
    targetWan: target.id,
    bindings: ['LAN3'],
    moveBindings: true
  });
  const publicPlan = genieAcsWan.publicWanPlan(plan);

  assert.equal(plan.bindingOnly, true);
  assert.deepEqual(plan.parameterValues, []);
  assert.deepEqual(plan.activationValues, []);
  assert.equal(plan.bindingValues.some(([name]) => name.includes('.X_HW_LANBIND.')), true);
  assert.equal(plan.bindingValues.some(([name]) => /Username|Password|VLAN/.test(name)), false);
  assert.equal(publicPlan.bindingOnly, true);
});

test('selects the matching WAN automatically during provisioning', () => {
  const device = huaweiMultiWanDevice();
  const pppoe = genieAcsWan.prepareWanProvision(device, {
    targetWan: 'auto',
    mode: 'pppoe',
    vlan: 200,
    username: 'member@test.net',
    bindings: ['LAN2']
  });
  const bridge = genieAcsWan.prepareWanProvision(device, {
    targetWan: 'auto',
    mode: 'bridge',
    vlan: 300,
    bindings: ['LAN4', 'SSID2']
  });

  assert.equal(pppoe.isNew, false);
  assert.equal(pppoe.existing.username, 'member@test.net');
  assert.equal(bridge.isNew, false);
  assert.equal(bridge.existing.mode, 'bridge');
});

test('requires an explicit new WAN action without mutating existing configuration', () => {
  const device = huaweiMultiWanDevice();
  const before = JSON.stringify(device);
  const payload = { targetWan: 'new', mode: 'pppoe', vlan: 500, username: 'new-user', password: 'private-password', bindings: ['LAN3'] };
  for (const createWan of [undefined, false, 'true']) {
    assert.throws(() => genieAcsWan.prepareWanProvision(device, { ...payload, createWan }), /Tambah WAN baru harus melalui tombol/);
  }
  assert.equal(genieAcsWan.prepareWanProvision(device, { ...payload, createWan: true }).isNew, true);
  assert.equal(JSON.stringify(device), before);
});

test('rebases a new WAN plan to instance numbers returned by the modem', () => {
  const plan = genieAcsWan.prepareWanProvision(huaweiMultiWanDevice(), {
    targetWan: 'new',
    createWan: true,
    mode: 'pppoe',
    vlan: 500,
    username: 'new-user',
    password: 'private-password',
    bindings: ['LAN3']
  });

  genieAcsWan.rebaseNewWanPlan(plan, { connectionIndex: 8, instance: 2 });

  assert.equal(plan.basePath, 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.8.WANPPPConnection.2');
  assert.equal(plan.parameterValues.every(([path]) => path.startsWith(plan.basePath)), true);
  assert.equal(plan.bindingValues.every(([path]) => path.startsWith(plan.basePath)), true);
  assert.deepEqual(plan.activationValues, [[`${plan.basePath}.Enable`, true, 'xsd:boolean']]);
  assert.equal(plan.parameterValues.some(([path]) => path.endsWith('.Enable')), false);
});

test('chooses the bridge container used by supported devices in production', () => {
  const huawei = genieAcsWan.bridgeTarget(huaweiMultiWanDevice());
  const fiberhome = genieAcsWan.bridgeTarget({
    _deviceId: {
      _Manufacturer: 'FiberHome',
      _ProductClass: 'HG6243C'
    }
  });

  assert.deepEqual(huawei, {
    objectType: 'WANIPConnection',
    connectionType: 'IP_Bridged',
    label: 'WAN IP · IP_Bridged'
  });
  assert.deepEqual(fiberhome, {
    objectType: 'WANIPConnection',
    connectionType: 'IP_Bridged',
    label: 'WAN IP · IP_Bridged'
  });
});

test('blocks ZTE F67x Set WAN until its separate PortBinding table is available', () => {
  const device = {
    _deviceId: {
      _Manufacturer: 'ZTE',
      _ProductClass: 'F670L'
    }
  };
  const vendor = genieAcsWan.detectWanVendor(device);

  assert.equal(vendor.wanWriteSupported, false);
  assert.throws(() => genieAcsWan.prepareWanProvision(device, {
    mode: 'pppoe',
    vlan: 200,
    username: 'member@test.net',
    password: 'private-password',
    bindings: ['LAN1']
  }), /PortBinding LANInterface\/WANInterface/);
});

test('keeps LAN and SSID bindings together for bridge WAN', () => {
  const device = huaweiMultiWanDevice();
  const summary = genieAcsWan.summarizeWanConnections(device);
  const bridge = summary.rows.find((row) => row.mode === 'bridge');
  const plan = genieAcsWan.prepareWanProvision(device, {
    targetWan: bridge.id,
    mode: 'bridge',
    vlan: 300,
    bindings: ['SSID2', 'LAN4']
  });
  const parameters = new Map([
    ...plan.parameterValues,
    ...plan.enableBindingValues,
    ...plan.bindingValues
  ].map(([name, value]) => [name, value]));

  assert.equal(parameters.get(`${bridge.basePath}.X_HW_LANBIND.Lan4Enable`), 1);
  assert.equal(parameters.get(`${bridge.basePath}.X_HW_LANBIND.SSID2Enable`), 1);
  assert.equal(parameters.get(`${bridge.basePath}.X_HW_LANBIND.Lan2Enable`), 0);
  assert.equal(parameters.get('InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.4.Enable'), true);
  assert.equal(parameters.get('InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.4.X_HW_L3Enable'), true);
  assert.equal(parameters.get('InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.Enable'), true);
});

test('allows an empty binding selection during WAN provisioning', () => {
  const device = huaweiMultiWanDevice();
  const bridge = genieAcsWan.summarizeWanConnections(device).rows
    .find((row) => row.mode === 'bridge');
  const plan = genieAcsWan.prepareWanProvision(device, {
    targetWan: bridge.id,
    mode: 'bridge',
    vlan: 300,
    bindings: []
  });
  const parameters = new Map(plan.bindingValues.map(([name, value]) => [name, value]));

  assert.deepEqual(plan.bindings, []);
  assert.equal(parameters.get(`${bridge.basePath}.X_HW_LANBIND.Lan4Enable`), 0);
  assert.equal(parameters.get(`${bridge.basePath}.X_HW_LANBIND.SSID2Enable`), 0);
});

test('verifies the complete WAN readback instead of accepting a partial match', () => {
  const device = huaweiMultiWanDevice();
  const bridge = genieAcsWan.summarizeWanConnections(device).rows
    .find((row) => row.mode === 'bridge');
  const plan = genieAcsWan.prepareWanProvision(device, {
    targetWan: bridge.id,
    mode: 'bridge',
    vlan: 301,
    bindings: []
  });
  const stale = genieAcs._internal.wanReadbackVerification(plan, bridge);
  const updated = genieAcs._internal.wanReadbackVerification(plan, {
    ...bridge,
    vlan: 301,
    bindings: []
  });

  assert.equal(stale.verified, false);
  assert.equal(stale.checks.vlan, false);
  assert.equal(stale.checks.bindings, false);
  assert.equal(updated.verified, true);
});
test('WAN notices distinguish a real pending task from an empty queue and an unchanged untagged VLAN',()=>{
 const plan={vlan:101},verification={verified:false,informed:true,checks:{target:true,vlan:false},actualVlan:0},state=genieAcs._internal.wanVerificationState;
 const complete=state(plan,verification,0);assert.equal(complete.state,'unverified');assert.match(complete.message,/0 \(untagged\).*101/);assert.doesNotMatch(complete.message,/belum mengirim inform|tetap berada/);
 const pending=state(plan,verification,2);assert.equal(pending.state,'queued');assert.equal(pending.pendingTaskCount,2);assert.match(pending.message,/2 task/);
 const unknown=state(plan,verification);assert.equal(unknown.state,'unverified');assert.equal(unknown.pendingTaskCount,null);assert.doesNotMatch(unknown.message,/tidak lagi berada|menunggu di/);
 assert.equal(state(plan,{verified:true},0).state,'verified');
});
test('changing an untagged CMCC Internet VLAN preserves its native PPPoE_Routed mode and the separate ACS WAN',()=>{
 const device=zteCmccWanDevice(),before=structuredClone(device),raw=device.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1].WANPPPConnection[1];raw.X_CMCC_VLANIDMark._value=0;
 const summary=genieAcsWan.summarizeWanConnections(device,'member-cmcc'),row=summary.rows.find(row=>row.username==='member-cmcc');
 const plan=genieAcsWan.prepareWanProvision(device,{targetWan:row.id,mode:'pppoe',vlan:101,username:'member-cmcc',bindings:[]}),values=new Map(plan.parameterValues.map(([name,value])=>[name,value]));
 assert.equal(values.get(row.basePath+'.ConnectionType'),'PPPoE_Routed');assert.equal(values.get(row.basePath+'.X_CMCC_VLANIDMark'),101);assert(!plan.parameterValues.some(([name])=>name.includes('WANIPConnection.1.')));assert.deepEqual(device.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1].WANIPConnection,before.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1].WANIPConnection);
});

test('requires confirmation and cleans old WAN when moving a binding', () => {
  const device = huaweiMultiWanDevice();
  assert.throws(() => genieAcsWan.prepareWanProvision(device, {
    targetWan: 'new',
    createWan: true,
    mode: 'bridge',
    vlan: 400,
    bindings: ['LAN2']
  }), /masih terikat ke WAN lain/);

  const plan = genieAcsWan.prepareWanProvision(device, {
    targetWan: 'new',
    createWan: true,
    mode: 'bridge',
    vlan: 400,
    bindings: ['LAN2'],
    moveBindings: true
  });
  assert.equal(plan.cleanupValues.some(([name, value]) => name.endsWith('.X_HW_LANBIND.Lan2Enable') && value === 0), true);
});

test('reported untagged Internet VLAN stays visible without enabling VLAN zero provisioning', () => {
  const leaf = value => ({ _value: value });
  const device = { _deviceId: { _Manufacturer: 'ZTE' }, VirtualParameters: { wanVlan: leaf('101') }, InternetGatewayDevice: { WANDevice: { 1: { WANConnectionDevice: { 1: {
    WANPPPConnection: { 3: { Username: leaf('customer'), Name: leaf('4_INTERNET_R_VID_'), ConnectionType: leaf('PPPoE_Routed'), ConnectionStatus: leaf('Connected'), 'X_CMCC_VLANIDMark': leaf(0), 'X_CMCC_ServiceList': leaf('INTERNET') } },
    WANIPConnection: { 1: { 'X_CMCC_VLANIDMark': leaf(100), 'X_CMCC_ServiceList': leaf('TR069') } }
  } } } } } };
  const summary = genieAcsWan.summarizeWanConnections(device, 'customer');
  assert.equal(summary.primary.vlan, 0);
  assert.equal(summary.primary.label, 'PPPoE - VLAN 0 (untagged)');
  assert.equal(summary.primary.bindingEditable, false);
  assert.equal(summary.management.protected, true);
  assert.throws(() => genieAcsWan.prepareWanProvision(device, { targetWan: summary.primary.id, mode: 'pppoe', vlan: 0, username: 'customer' }), /VLAN wajib angka 1 sampai 4094/);
  delete device.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1].WANPPPConnection[3]['X_CMCC_VLANIDMark'];
  delete device.VirtualParameters.wanVlan;
  assert.equal(genieAcsWan.summarizeWanConnections(device, 'customer').primary.vlan, null);
});

function deletionFixture(id = 'delete-fixture') {
  const leaf = value => ({ _value: value });
  const make = (name, vlan, services, username = '') => ({ _object: true, _writable: true, Name: leaf(name), Username: leaf(username), ConnectionType: leaf('PPPoE_Routed'), ConnectionStatus: leaf('Connected'), X_CMCC_VLANIDMark: leaf(vlan), X_CMCC_ServiceList: leaf(services) });
  return { _id: id, _deviceId: { _Manufacturer: 'ZTE', _ProductClass: 'F663NV3a', _SerialNumber: id }, InternetGatewayDevice: { WANDevice: { 1: { WANConnectionDevice: { 1: {
    WANPPPConnection: { 1: make('Template', 200, 'INTERNET', 'template'), 3: make('Internet', 0, 'INTERNET', 'member') },
    WANIPConnection: { 1: make('TR069', 100, 'TR069') }
  } } } } } };
}
const deletionPath = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.3';
function deletionPayload(raw) {return {targetWan: deletionPath, expectedRevision: genieAcsWan.summarizeWanConnections(raw).rows.find(row => row.id === deletionPath).deleteRevision, confirm: true};}

test('WAN deletion accepts one writable instance and rejects protected, stale, missing and parent targets', () => {
  const raw = deletionFixture(), payload = deletionPayload(raw);
  assert.equal(genieAcsWan.prepareWanDeletion(raw, payload).targetWan, deletionPath);
  for (const targetWan of [deletionPath.replace(/\.3$/, ''), 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1', 'new', deletionPath + '.Password', deletionPath.replace(/\.3$/, '.9')]) assert.throws(() => genieAcsWan.prepareWanDeletion(raw, {...payload, targetWan}));
  assert.throws(() => genieAcsWan.prepareWanDeletion(raw, {...payload, confirm: false}), /Konfirmasi/);
  const target = raw.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1].WANPPPConnection[3];
  for (const writable of [false, undefined]) {target._writable = writable;assert.throws(() => genieAcsWan.prepareWanDeletion(raw, payload), /izin|Izin/);}
  target._writable = true;target.Username._value = 'replaced';
  assert.throws(() => genieAcsWan.prepareWanDeletion(raw, payload), /berubah/);
  target.Username._value = 'member';target.X_CMCC_ServiceList._value = 'INTERNET_TR069';
  assert.equal(genieAcsWan.prepareWanDeletion(raw, deletionPayload(raw)).targetWan, deletionPath);
  target.X_CMCC_VLANIDMark._value = 100;
  assert.throws(() => genieAcsWan.prepareWanDeletion(raw, deletionPayload(raw)), /dilindungi/);
});

function mockWanDelete(t, raw, mode = '') {
  const calls = [], cancelled = []; let lastTask = '';
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const target = new URL(url);
    if (target.pathname === '/devices/') return Response.json([structuredClone(raw)]);
    if (target.pathname === '/tasks/') return Response.json(mode === 'pending' ? [{_id: 'existing', objectName: deletionPath}] : []);
    if (target.pathname.startsWith('/tasks/') && options.method === 'DELETE') {cancelled.push(target.pathname);return Response.json({});}
    if (target.pathname === '/faults/') return Response.json(mode === 'fault' && lastTask === 'deleteObject' ? [{code: 'cwmp.9005', message: 'DeleteObject rejected'}] : []);
    if (target.pathname.endsWith('/tasks') && options.method === 'POST') {
      const body = JSON.parse(options.body);calls.push(body);lastTask = body.name;
      if (body.name === 'getParameterValues' && mode === 'offline') return Response.json({_id:'probe'}, {status:202});
      if (body.name === 'getParameterValues' && mode === 'changed') raw.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1].WANPPPConnection[3].X_CMCC_VLANIDMark._value = 100;
      if (body.name === 'deleteObject' && mode === 'queued') return Response.json({_id:'delete'}, {status:202});
      if (body.name === 'deleteObject' && !['fault','stale-readback'].includes(mode)) delete raw.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1].WANPPPConnection[3];
      return Response.json({_id: body.name === 'deleteObject' ? 'delete' : 'probe'});
    }
    throw Error('Unexpected request: ' + target.pathname);
  });return {calls, cancelled};
}
test('deletion identity does not change with the account-specific VLAN display fallback', () => {
  const raw = deletionFixture('delete-display-fallback'), connection = raw.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1];
  for (const row of Object.values(connection.WANPPPConnection)) {delete row.X_CMCC_VLANIDMark;row.Name._value = 'Internet';}
  raw.VirtualParameters = {wanVlan: {_value:'101'}};
  const selected = genieAcsWan.summarizeWanConnections(raw, 'member').rows.find(row => row.id === deletionPath);
  const unselected = genieAcsWan.summarizeWanConnections(raw, 'template').rows.find(row => row.id === deletionPath);
  assert.equal(selected.vlan, 101);
  assert.equal(unselected.vlan, null);
  assert.equal(selected.deleteRevision, unselected.deleteRevision);
  assert.throws(() => genieAcsWan.prepareWanDeletion(raw, {targetWan:deletionPath, expectedRevision:selected.deleteRevision, confirm:true}), /VLAN native/);
});
test('only native VLAN 100 is protected, regardless of WAN name and combined service labels', () => {
  for (const vlan of [0, 101, 102, 1111, 4094]) {
    const raw = deletionFixture('mixed-' + vlan), target = raw.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1].WANPPPConnection[3];
    target.X_CMCC_VLANIDMark._value = vlan; target.X_CMCC_ServiceList._value = 'INTERNET_VoIP_TR069'; target.Name._value = 'omci_ipv4_pppoe_1';
    const summary = genieAcsWan.summarizeWanConnections(raw), row = summary.rows.find(row => row.id === deletionPath);
    assert.equal(row.protected, false); assert.equal(row.mode, 'pppoe'); assert.equal(row.deletable, true); assert.equal(row.editable, true);
    assert.equal(genieAcsWan.prepareWanDeletion(raw, deletionPayload(raw)).targetWan, deletionPath);
    assert.equal(summary.rows.find(row => row.vlan === 100).protected, true);
  }
});
test('manual WAN deletion stays available while Connecting and connection-status changes do not retarget it', () => {
  const raw = deletionFixture('connecting-manual-delete'), target = raw.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1].WANPPPConnection[3];
  for (const vlan of [0,101,102]) {
    target.X_CMCC_VLANIDMark._value = vlan;
    target.ConnectionStatus = {_value: 'Connecting'};
    const row = genieAcsWan.summarizeWanConnections(raw).rows.find(row => row.id === deletionPath);
    assert.equal(row.deletable, true);
    const payload = {targetWan: deletionPath, expectedRevision: row.deleteRevision, confirm: true};
    assert.equal(genieAcsWan.prepareWanDeletion(raw, payload).targetWan, deletionPath);
    target.ConnectionStatus._value = 'Connected';
    assert.equal(genieAcsWan.prepareWanDeletion(raw, payload).targetWan, deletionPath);
  }
  target.X_CMCC_VLANIDMark._value = 100;
  assert.throws(() => genieAcsWan.prepareWanDeletion(raw, deletionPayload(raw)), /dilindungi/);
});
test('native VLAN 100 cannot be bypassed by a service label, missing VLAN value, or display fallback', () => {
  const raw = deletionFixture('protected-native'), target = raw.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1].WANPPPConnection[3];
  target.X_CMCC_VLANIDMark._value = 100; target.X_CMCC_ServiceList._value = 'INTERNET';
  assert.throws(() => genieAcsWan.prepareWanDeletion(raw, deletionPayload(raw)), /dilindungi/);
  delete target.X_CMCC_VLANIDMark; target.Name._value = 'Internet'; raw.VirtualParameters = { wanVlan: { _value: 101 } };
  assert.throws(() => genieAcsWan.prepareWanDeletion(raw, deletionPayload(raw)), /VLAN native/);
});
test('an address-only IP object cannot inherit a sibling PPP VLAN as sufficient delete authority', () => {
  const raw = deletionFixture('incomplete-ip-host'), parent = raw.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1];
  parent['X_CT-COM_WANGponLinkConfig'] = { VLANIDMark: { _value: 101 } };
  parent.WANIPConnection[2] = { _object: true, _writable: true, ExternalIPAddress: { _value: '192.0.2.18' }, MACAddress: { _value: '001122334455' } };
  const path = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANIPConnection.2', row = genieAcsWan.summarizeWanConnections(raw).rows.find(row => row.id === path);
  assert.equal(row.vlan, 101); assert.equal(row.deletable, false); assert.equal(row.editable,false);assert.equal(row.bindingEditable,false);assert.match(row.deleteReason, /Identitas WAN belum lengkap/);
  assert.throws(() => genieAcsWan.prepareWanDeletion(raw, { targetWan: path, expectedRevision: row.deleteRevision, confirm: true }), /Identitas WAN belum lengkap/);
});
test('deleting an inherited-VLAN WAN rechecks the native parent VLAN instead of trusting its display', () => {
  const raw = deletionFixture('inherited-vlan'), parent = raw.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1];
  const target = parent.WANPPPConnection[3]; delete target.X_CMCC_VLANIDMark; target.X_CT_COM_Unrelated = { _value: 'unchanged' };
  parent['X_CT-COM_WANGponLinkConfig'] = { VLANIDMark: { _value: 101 } };
  const plan = genieAcsWan.prepareWanDeletion(raw, deletionPayload(raw));
  assert(plan.readParameters.includes('InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.X_CT-COM_WANGponLinkConfig.VLANIDMark'));
  parent['X_CT-COM_WANGponLinkConfig'].VLANIDMark._value = 100;
  assert.throws(() => genieAcsWan.prepareWanDeletion(raw, deletionPayload(raw)), /dilindungi/);
});
const deletionSettings = {enabled:true, baseUrl:'http://delete-acs.example.test', connectionRequest:false};
test('ZTE native provisioning never enables tagging before the VLAN ID and uses the modem integer flag', async t => {
  const base = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1';
  const leaf = (value, type = 'xsd:string') => ({_object:false,_value:value,_type:type,_writable:true});
  const raw = {_id:'zte-integer-tagging',_deviceId:{_Manufacturer:'ZTE',_ProductClass:'F609',_SerialNumber:'ZTEG11223344'},InternetGatewayDevice:{WANDevice:{1:{WANConnectionDevice:{1:{
    WANPPPConnection:{1:{_object:true,_writable:true,Name:leaf('Internet'),Username:leaf('member'),ConnectionType:leaf('IP_Routed'),ConnectionStatus:leaf('Connected'),
      'X_ZTE-COM_VLANID':leaf(0,'xsd:unsignedInt'),'X_ZTE-COM_VLANEnable':leaf(0,'xsd:unsignedInt'),'X_ZTE-COM_ServiceList':leaf('INTERNET')}},
    WANIPConnection:{1:{Name:leaf('Management'),'X_ZTE-COM_VLANID':leaf(100,'xsd:unsignedInt'),'X_ZTE-COM_ServiceList':leaf('TR069')}}
  }}}}}};
  const management = structuredClone(raw.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1].WANIPConnection);
  const calls = []; let fault = null;
  t.mock.method(globalThis,'fetch',async(url,options={})=>{
    const target=new URL(url);
    if(target.pathname==='/devices/')return Response.json([structuredClone(raw)]);
    if(target.pathname==='/tasks/')return Response.json([]);
    if(target.pathname==='/faults/')return Response.json(fault?[fault]:[]);
    if(target.pathname.endsWith('/tasks')&&options.method==='POST'){
      const body=JSON.parse(options.body);calls.push(body);
      if(body.name==='setParameterValues'){
        const flag=body.parameterValues.find(([name])=>name===base+'.X_ZTE-COM_VLANEnable');
        const vlan=body.parameterValues.find(([name])=>name===base+'.X_ZTE-COM_VLANID');
        if(flag&&(!vlan||flag[1]!==1||flag[2]!=='xsd:unsignedInt'))fault={code:'cwmp.9003',message:'Invalid arguments'};
        if(!fault)for(const[name,value,type]of body.parameterValues){const parts=name.split('.'),key=parts.pop(),node=parts.reduce((n,p)=>n[p]||=( {}),raw);node[key]=leaf(value,type);}
      }
      return Response.json({_id:String(calls.length).padStart(24,'0')});
    }
    throw Error('Unexpected '+target.pathname);
  });
  const result=await genieAcs.configureWan({enabled:true,baseUrl:'http://zte-types.example.test'},raw._id,{targetWan:base,mode:'pppoe',vlan:101,username:'member',bindings:[]});
  assert.equal(result.verification.verified,true);
  const writes=calls.filter(row=>row.name==='setParameterValues');
  assert(writes[0].parameterValues.every(([name])=>name.endsWith('.ConnectionType')));
  assert(writes.some(row=>row.parameterValues.some(([name,value])=>name===base+'.X_ZTE-COM_VLANID'&&value===101)&&row.parameterValues.some(([name,value,type])=>name===base+'.X_ZTE-COM_VLANEnable'&&value===1&&type==='xsd:unsignedInt')));
  assert.deepEqual(raw.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1].WANIPConnection,management);
});
test('WAN deletion rejects a different ONU serial before any CPE task', async t => {
  const raw = deletionFixture('delete-sn-guard'), mock = mockWanDelete(t, raw);
  await assert.rejects(genieAcs.deleteWan(deletionSettings, raw._id, { ...deletionPayload(raw), expectedSerialNumber: 'HWTC11223344' }), /SN modem berbeda/);
  assert.deepEqual(mock.calls, []);
});
test('delete WAN sends one exact DeleteObject and preserves the shared management WAN and sibling', async t => {
  const raw = deletionFixture('delete-success'), payload = deletionPayload(raw), parent = raw.InternetGatewayDevice.WANDevice[1].WANConnectionDevice[1];
  const before = JSON.stringify({management: parent.WANIPConnection, sibling: parent.WANPPPConnection[1]});
  const mock = mockWanDelete(t, raw), result = await genieAcs.deleteWan(deletionSettings, raw._id, payload);
  assert.equal(result.verification.verified, true);
  assert.equal(result.verification.protectedWansPreserved, true);
  assert.deepEqual(mock.calls.filter(row => row.name === 'deleteObject'), [{name:'deleteObject',objectName:deletionPath,expiry:30}]);
  assert(mock.calls.filter(row => row.name === 'getParameterValues').flatMap(row => row.parameterNames).every(path => path.startsWith(deletionPath + '.') && !/Password$/.test(path)));
  assert.equal(JSON.stringify({management: parent.WANIPConnection, sibling: parent.WANPPPConnection[1]}), before);
  assert(!mock.calls.some(row => ['setParameterValues','reboot','addObject'].includes(row.name)));
});
for (const mode of ['offline','changed','pending']) test('delete WAN refuses ' + mode + ' state before sending DeleteObject', async t => {
  const raw = deletionFixture('delete-' + mode), payload = deletionPayload(raw), mock = mockWanDelete(t, raw, mode);
  await assert.rejects(genieAcs.deleteWan(deletionSettings, raw._id, payload));
  assert(!mock.calls.some(row => row.name === 'deleteObject'));
  if (mode === 'offline') assert.deepEqual(mock.cancelled, ['/tasks/probe']);
});
test('queued deletion is cancelled and is never replayed', async t => {
  const raw = deletionFixture('delete-queued'), mock = mockWanDelete(t, raw, 'queued');
  await assert.rejects(genieAcs.deleteWan(deletionSettings, raw._id, deletionPayload(raw)), /belum terkonfirmasi/);
  assert.equal(mock.calls.filter(row => row.name === 'deleteObject').length, 1);
  assert.deepEqual(mock.cancelled, ['/tasks/delete']);
});
test('CPE deletion rejection surfaces the fault and does not retry', async t => {
  const raw = deletionFixture('delete-fault'), mock = mockWanDelete(t, raw, 'fault');
  await assert.rejects(genieAcs.deleteWan(deletionSettings, raw._id, deletionPayload(raw)), /9005/);
  assert.equal(mock.calls.filter(row => row.name === 'deleteObject').length, 1);
});
test('successful DeleteObject with stale cache is reported as awaiting readback', async t => {
  const raw = deletionFixture('delete-readback'), mock = mockWanDelete(t, raw, 'stale-readback');
  const result = await genieAcs.deleteWan(deletionSettings, raw._id, deletionPayload(raw));
  assert.equal(result.verification.verified, false);
  assert.equal(result.verification.removed, false);
  assert.equal(mock.calls.filter(row => row.name === 'deleteObject').length, 1);
});

test('rejects protected WAN and never exposes PPPoE password in public plan', () => {
  const device = huaweiMultiWanDevice();
  const management = genieAcsWan.summarizeWanConnections(device).rows.find((row) => row.vlan === 100);
  assert.throws(() => genieAcsWan.prepareWanProvision(device, {
    targetWan: management.id,
    mode: 'pppoe',
    vlan: 100,
    username: 'forged',
    password: 'secret',
    bindings: ['LAN3']
  }), /VLAN 100 dilindungi|tidak boleh diubah/);

  const plan = genieAcsWan.prepareWanProvision(device, {
    targetWan: 'new',
    createWan: true,
    mode: 'pppoe',
    vlan: 500,
    username: 'new-user',
    password: 'private-password',
    bindings: ['LAN3']
  });
  const publicPlan = genieAcsWan.publicWanPlan(plan);
  assert.equal(Object.prototype.hasOwnProperty.call(publicPlan, 'password'), false);
  assert.equal(JSON.stringify(publicPlan).includes('private-password'), false);
});

test('uses vendor-specific binding parameters for FiberHome and ZTE', () => {
  const basePath = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.4.WANIPConnection.1';
  const expected = 'InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.4,InternetGatewayDevice.LANDevice.1.WLANConfiguration.2';
  const fiberhome = genieAcsWan._internal.bindingParameterValues(basePath, { id: 'fiberhome' }, ['LAN4', 'SSID2']);
  const zte = genieAcsWan._internal.bindingParameterValues(basePath, { id: 'zte' }, ['LAN4', 'SSID2']);

  assert.deepEqual(fiberhome, [[`${basePath}.X_FH_LanInterface`, expected, 'xsd:string']]);
  assert.deepEqual(zte, [[`${basePath}.X_ZTE-COM_LanInterface`, expected, 'xsd:string']]);
});

test('preserves unknown vendor binding paths while updating LAN and SSID', () => {
  const basePath = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.4.WANIPConnection.1';
  const vendorPath = 'InternetGatewayDevice.LANDevice.1.X_VENDOR-COM_CustomInterface.1';
  const fiberhome = genieAcsWan._internal.bindingParameterValues(
    basePath,
    { id: 'fiberhome' },
    ['LAN4', 'SSID2'],
    [vendorPath]
  );

  assert.equal(fiberhome[0][1].startsWith(`${vendorPath},`), true);
  assert.equal(fiberhome[0][1].includes('LANEthernetInterfaceConfig.4'), true);
  assert.equal(fiberhome[0][1].includes('WLANConfiguration.2'), true);
});

function wifiAddDevice(vendor = 'Huawei') {
  const fiberhome = vendor === 'FiberHome';
  return {
    _id: `${vendor}-wifi-add`,
    _deviceId: {
      _Manufacturer: vendor,
      _ProductClass: fiberhome ? 'HG6145D2' : 'EG8145V5',
      _SerialNumber: `${vendor}-WIFI-1`
    },
    InternetGatewayDevice: {
      DeviceInfo: { Manufacturer: { _value: vendor } },
      LANDevice: {
        1: {
          WLANConfiguration: {
            1: { Enable: { _value: true }, SSID: { _value: 'Main-2G' } },
            ...(fiberhome ? {
              2: {
                Enable: { _value: false },
                RadioEnabled: { _value: false },
                SSID: { _value: 'Slot-Lama' },
                BeaconType: { _value: '11i' },
                BasicAuthenticationMode: { _value: 'None' },
                BasicEncryptionModes: { _value: 'None' },
                WPAAuthenticationMode: { _value: 'PSKAuthentication' },
                WPAEncryptionModes: { _value: 'AESEncryption' },
                IEEE11iAuthenticationMode: { _value: 'PSKAuthentication' },
                IEEE11iEncryptionModes: { _value: 'AESEncryption' },
                KeyPassphrase: { _value: 'passwordlama' },
                PreSharedKey: { 1: { KeyPassphrase: { _value: 'passwordlama' }, PreSharedKey: { _value: 'passwordlama' } } }
              }
            } : {}),
            5: { Enable: { _value: true }, SSID: { _value: 'Main-5G' } }
          }
        }
      }
    }
  };
}

test('selects Huawei SSID slot by 2.4 GHz and 5 GHz band', () => {
  const device = wifiAddDevice('Huawei');
  const options = genieAcsWifi.addSsidOptions(device);

  assert.equal(options.supported, true);
  assert.equal(options.bands.find((item) => item.value === '2.4ghz').nextIndex, 2);
  assert.equal(options.bands.find((item) => item.value === '5ghz').nextIndex, 6);
  assert.equal(genieAcsWifi.prepareAddSsid(device, {
    band: '2.4GHz',
    ssid: 'WiFi Baru',
    security: 'open'
  }).needsObject, true);
});

test('reuses disabled FiberHome SSID as open and enables radio in final batch', () => {
  const device = wifiAddDevice('FiberHome');
  const plan = genieAcsWifi.prepareAddSsid(device, {
    band: '2.4ghz',
    ssid: 'WiFi Tamu',
    security: 'pass',
    password: 'passwordbaru'
  });
  const batches = genieAcsWifi.addSsidBatches(device, plan.index, plan);
  const enable = new Map(batches.find((item) => item.name === 'enable').values.map(([name, value]) => [name, value]));

  assert.equal(plan.index, 2);
  assert.equal(plan.needsObject, false);
  assert.equal(enable.get(`${plan.path}.Enable`), true);
  assert.equal(enable.get(`${plan.path}.RadioEnabled`), true);
  assert.equal(plan.security, 'none');
  assert.equal(plan.password, '');
  assert.equal(batches.some(item => item.name === 'password'), false);
});

test('builds explicit enable and disable values when editing an SSID', () => {
  const device = wifiAddDevice('FiberHome');
  const base = 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2';
  const disabled = genieAcs._internal.wifiCredentialsPlan(device, {
    ssid: 'WiFi Tamu',
    ssidParameter: `${base}.SSID`,
    usePassword: false,
    enabled: false
  });
  const disabledValues = new Map(disabled.values.map(([name, value]) => [name, value]));
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.security, 'none');
  assert.equal(disabled.index, 2);
  assert.equal(disabledValues.has(`${base}.Enable`), false);
  assert.equal(disabledValues.has(`${base}.RadioEnabled`), false);

  const enabled = genieAcs._internal.wifiCredentialsPlan(device, {
    ssid: 'WiFi Tamu',
    ssidParameter: `${base}.SSID`,
    passwordParameter: `${base}.PreSharedKey.1.KeyPassphrase`,
    password: 'passwordbaru',
    usePassword: true,
    enabled: true
  });
  const enabledValues = new Map(enabled.values.map(([name, value]) => [name, value]));
  assert.equal(enabled.security, 'none');
  assert.equal(enabledValues.get(`${base}.Enable`), true);
  assert.equal(enabledValues.get(`${base}.RadioEnabled`), true);
  assert.equal(enabledValues.has(`${base}.PreSharedKey.1.KeyPassphrase`), false);
});

test('builds the SSID task order and verifies readback', () => {
  const device = wifiAddDevice('FiberHome');
  const plan = genieAcsWifi.prepareAddSsid(device, {
    band: '2.4ghz',
    ssid: 'SSID Billing',
    security: 'none'
  });
  const batches = genieAcsWifi.addSsidBatches(device, plan.index, plan);
  assert.deepEqual(batches.map((item) => item.name), ['ssid', 'security', 'enable']);

  device.InternetGatewayDevice.LANDevice[1].WLANConfiguration[2].SSID._value = 'SSID Billing';
  device.InternetGatewayDevice.LANDevice[1].WLANConfiguration[2].Enable._value = true;
  device.InternetGatewayDevice.LANDevice[1].WLANConfiguration[2].RadioEnabled._value = true;
  assert.equal(genieAcsWifi.readbackStatus(device, plan).verified, false);
  device.InternetGatewayDevice.LANDevice[1].WLANConfiguration[2].BeaconType._value = 'Basic';
  device.InternetGatewayDevice.LANDevice[1].WLANConfiguration[2].BasicAuthenticationMode._value = 'None';
  device.InternetGatewayDevice.LANDevice[1].WLANConfiguration[2].BasicEncryptionModes._value = 'None';
  assert.equal(genieAcsWifi.readbackStatus(device, plan).verified, true);
});

test('treats an explicit open beacon as open when an SSID slot retains WPA values', () => {
  const device = wifiAddDevice('FiberHome');
  const base = 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2';
  const config = device.InternetGatewayDevice.LANDevice[1].WLANConfiguration[2];
  config.BeaconType._value = 'Basic';
  config.BasicAuthenticationMode._value = 'OpenSystem';
  config.BasicEncryptionModes._value = 'None';

  assert.equal(genieAcs._internal.wifiSecurityEnabled(device, base, {
    value: 'passwordlama'
  }), false);

  config.BeaconType._value = 'WPAand11i';
  assert.equal(genieAcs._internal.wifiSecurityEnabled(device, base, {
    value: ''
  }), true);
});

test('does not verify secured SSID readback until security and password match', () => {
  const device = wifiAddDevice('FiberHome');
  const plan = { index: 2, ssid: 'SSID Aman', security: 'pass', password: 'passwordbaru' };
  const config = device.InternetGatewayDevice.LANDevice[1].WLANConfiguration[2];
  config.SSID._value = plan.ssid;
  config.Enable._value = true;
  config.RadioEnabled._value = true;

  const stalePassword = genieAcsWifi.readbackStatus(device, plan);
  config.KeyPassphrase._value = plan.password;
  const updated = genieAcsWifi.readbackStatus(device, plan);

  assert.equal(stalePassword.securityVerified, true);
  assert.equal(stalePassword.passwordVerified, false);
  assert.equal(stalePassword.verified, false);
  assert.equal(updated.passwordVerified, true);
  assert.equal(updated.verified, true);
});

test('keeps GenieACS popup feedback mobile-safe without exposing WiFi passwords', () => {
  const appSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const styleSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');
  const wifiKuSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'wifiku.js'), 'utf8');
  const wifiKuStyleSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'wifiku.css'), 'utf8');
  const serverSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  const clientSource = appSource.slice(appSource.indexOf('function openGenieClientsModal'), appSource.indexOf('function genieAcsPaginationControls'));
  const wifiKuClientSource = wifiKuSource.slice(wifiKuSource.indexOf('function openClientDialog'), wifiKuSource.indexOf('function openUsageDialog'));
  const wanSource = appSource.slice(appSource.indexOf('async function openGenieWanModal'), appSource.indexOf('async function openGenieAcsSettingsModal'));
  const targetOptionsSource = wanSource.slice(wanSource.indexOf('<select name="targetWan"'), wanSource.indexOf('</select>'));

  assert.doesNotMatch(appSource, /data-password="/);
  assert.doesNotMatch(appSource, /network\.securityEnabled \|\| network\.password/);
  assert.doesNotMatch(appSource, /firstNetwork\.securityEnabled \|\| firstNetwork\.password/);
  assert.match(appSource, /id="genieWifiSecurity"/);
  assert.match(appSource, /counts\.hasWifi5 \? `<span>5G/);
  assert.match(appSource, /if \(genieHasWifi5\(row\)\) return rows/);
  assert.match(appSource, /submitButton\.textContent = 'Sudah dikirim'/);
  assert.match(appSource, /element\.scrollIntoView/);
  assert.match(appSource, /const layoutClasses = \['field', 'full'\]/);
  assert.match(wanSource, /const sortedWanRows = \[\.\.\.wanRows\]\.sort/);
  assert.match(wanSource, /id="genieWanFormTitle"/);
  assert.match(wanSource, /Edit WAN \$\{selected\.label\}/);
  assert.match(appSource, /<span>Target WAN<\/span>/);
  assert.match(wanSource, /Binding port dan WiFi/);
  assert.match(wanSource, /Pindahkan LAN\/SSID yang masih terikat ke WAN lain/);
  assert.match(wanSource, /<span>VLAN ID<\/span>/);
  assert.match(wanSource, /Kirim Konfigurasi/);
  assert.match(wanSource, /Simpan Binding/);
  assert.match(wanSource, /bindingOnly/);
  assert.equal(wanSource.indexOf('sortedWanRows.map') < wanSource.indexOf('Target WAN'), true);
  assert.match(wanSource, /const initialWan = editableRows\.find/);
  assert.match(wanSource, /defaultTargetIds\[input\.value\]/);
  assert.match(targetOptionsSource, /Edit WAN/);
  assert.doesNotMatch(targetOptionsSource, /<option value="new"/);
  assert.match(wanSource, /id="genieWanCreateNew" type="button">Tambah WAN Baru/);
  assert.match(wanSource, /createWan: createWanRequested/);
  assert.match(appSource, /Antrian Aktivasi ONT/);
  assert.doesNotMatch(appSource, /ONT Baru Perlu Internet/);
  assert.doesNotMatch(appSource, /Deteksi otomatis/);
  assert.doesNotMatch(appSource, /Buka detail/);
  assert.match(appSource, /recent-pending\?hours=24&limit=100/);
  assert.match(appSource, /const pageSize = 6/);
  assert.match(appSource, /data-genie-recent-page/);
  assert.match(appSource, /const pageSize = 10/);
  assert.match(appSource, /data-genie-client-page/);
  assert.doesNotMatch(clientSource, /<span>Total /);
  assert.match(appSource, /minLength: 3/);
  assert.match(appSource, /document\.hidden/);
  assert.match(wifiKuSource, /const pageSize = 10/);
  assert.match(wifiKuSource, /data-client-page/);
  assert.match(wifiKuSource, /\/api\/public\/wifiku\/clients\?refresh=1/);
  assert.doesNotMatch(wifiKuClientSource, /<span>Total /);
  assert.match(wifiKuStyleSource, /\.client-detail-pager/);
  assert.match(serverSource, /\/api\/genieacs\/devices\/recent-pending/);
  assert.match(serverSource, /pathname === '\/api\/public\/wifiku\/clients'/);
  assert.match(serverSource, /genieAcsClientsMatch/);
  assert.match(serverSource, /Konfigurasi WAN GenieACS gagal/);
  assert.match(styleSource, /\.genie-operation-status\[data-state="loading"\]/);
  assert.match(styleSource, /\.genie-wan-form-layout > \.genie-operation-status \{[\s\S]*?grid-column: 1 \/ -1;[\s\S]*?width: 100%;/);
  assert.match(styleSource, /\.genie-wan-row\.is-protected/);
  assert.match(styleSource, /\.genieacs-provision-table/);
  assert.match(styleSource, /\.genieacs-provision-row/);
  assert.match(styleSource, /\.genieacs-provision-action/);
  assert.doesNotMatch(styleSource, /\.genieacs-recent-device-mark/);
  assert.match(styleSource, /\.genieacs-recent-actions/);
  assert.match(styleSource, /\.genie-wan-binding-grid/);
});
