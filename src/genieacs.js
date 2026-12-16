'use strict';

const genieAcsWan = require('./genieacs-wan');
const genieAcsWifi = require('./genieacs-wifi');
const networkIdentity = require('./network-identity');
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const requestAuthorization = new AsyncLocalStorage();
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

const DEFAULT_BASE_URL = 'http://127.0.0.1:7557';
const HTTP_TIMEOUT_MS = Math.max(3000, Number(process.env.GENIEACS_HTTP_TIMEOUT_MS || 10000) || 10000);
const HIGH_REDAMAN_THRESHOLD_DBM = -26.5;
const DEVICE_LIST_CACHE_TTL_MS = Math.max(10000, Number(process.env.GENIEACS_DEVICE_CACHE_MS || 60000) || 60000);
const DEVICE_LIST_CACHE_STALE_MS = Math.max(
  DEVICE_LIST_CACHE_TTL_MS,
  Number(process.env.GENIEACS_DEVICE_STALE_MS || 300000) || 300000
);
const DEVICE_PROJECTION_MAX_CHARS = Math.max(1200, Number(process.env.GENIEACS_PROJECTION_MAX_CHARS || 3500) || 3500);
const DEVICE_LIST_CACHE_MAX = 12;
const BEST_DEVICE_CACHE_TTL_MS = Math.max(5000, Number(process.env.GENIEACS_BEST_DEVICE_CACHE_MS || 30000) || 30000);
const BEST_DEVICE_CACHE_MAX = 200;
const CLIENT_DETAIL_REFRESH_TTL_MS = Math.max(5000, Number(process.env.GENIEACS_CLIENT_REFRESH_MS || 15000) || 15000);
const CLIENT_COUNT_CACHE_TTL_MS = Math.max(5000, Number(process.env.GENIEACS_CLIENT_COUNT_CACHE_MS || 15000) || 15000);
const CLIENT_COUNT_CACHE_MAX = 500;
const CLIENT_SNAPSHOT_MAX_AGE_MS = 15 * 60 * 1000;
const clientRefreshQueue = [];
let clientRefreshRunning = 0;
const deviceListCache = new Map();
const deviceListInflight = new Map();
const deviceMutationLocks = new Map();
const bestDeviceCache = new Map();
const bestDeviceInflight = new Map();
const clientDetailRefreshes = new Map();
const clientCountCache = new Map();
const virtualParameterRefreshCooldown = new Map();
let deviceListCacheGeneration = 0;

const VIRTUAL_PARAMETER_AUTO_REFRESH_LIMIT = Math.max(1, Number(process.env.GENIEACS_AUTO_REFRESH_LIMIT || 8) || 8);
const VIRTUAL_PARAMETER_AUTO_REFRESH_COOLDOWN_MS = Math.max(
  60000,
  Number(process.env.GENIEACS_AUTO_REFRESH_COOLDOWN_MS || 1800000) || 1800000
);
const VIRTUAL_PARAMETER_AUTO_REFRESH_RECENT_MS = Math.max(
  300000,
  Number(process.env.GENIEACS_AUTO_REFRESH_RECENT_MS || 21600000) || 21600000
);

const DEFAULT_USERNAME_PARAMETERS = [...new Set([
  'VirtualParameters.pppoeUsername',
  'VirtualParameters.pppoe',
  'VirtualParameters.pppoeUsername2',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.Username',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.Username',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.2.Username',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.3.WANPPPConnection.1.Username',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.4.WANPPPConnection.1.Username',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.3.Username',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.2.Username',
  ...[1, 2, 3, 4].flatMap(connection => [1, 2, 3, 4].map(ppp => `InternetGatewayDevice.WANDevice.1.WANConnectionDevice.${connection}.WANPPPConnection.${ppp}.Username`)),
  'Device.PPP.Interface.1.Username'
])];

const DEFAULT_PPP_PASSWORD_PARAMETERS = [
  'VirtualParameters.pppoePassword',
  ...DEFAULT_USERNAME_PARAMETERS.filter(path => /\.Username$/.test(path))
    .map(path => path.replace(/\.Username$/, '.Password'))
];

const DEFAULT_RX_POWER_PARAMETERS = [
  'VirtualParameters.RXPower',
  'InternetGatewayDevice.DeviceInfo.XponInterface.RXPower',
  'InternetGatewayDevice.DeviceInfo.XponInterface.RxPower',
  'InternetGatewayDevice.DeviceInfo.XponInterface.OpticalTransceiver.RXPower',
  'InternetGatewayDevice.DeviceInfo.XponInterface.OpticalTransceiver.RxPower',
  'InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.1.X_GC_GponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.1.X_GC_EponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.1.X_GC_WANPONInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.1.X_FH_GponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.1.X_FH_EponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.2.X_ZTE-COM_WANPONInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.1.X_CT-COM_EponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.1.X_CT-COM_GponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.1.X_CMCC_EponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.1.X_CMCC_GponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.1.X_HW_EponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.1.X_HW_GponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.1.WANEthernetInterfaceConfig.X_ZTE-COM_RxPower',
  'InternetGatewayDevice.X_HW_RMS.PonStatus.RXPower',
  'Device.Optical.Interface.1.RXPower'
];

const DEFAULT_TEMPERATURE_PARAMETERS = [
  'VirtualParameters.gettemp',
  'InternetGatewayDevice.DeviceInfo.XponInterface.Temperature',
  'InternetGatewayDevice.DeviceInfo.XponInterface.TransceiverTemperature',
  'InternetGatewayDevice.DeviceInfo.XponInterface.OpticalTransceiver.Temperature',
  'InternetGatewayDevice.WANDevice.1.X_CU_WANEPONInterfaceConfig.OpticalTransceiver.Temperature',
  'InternetGatewayDevice.WANDevice.1.X_CU_WANGPONInterfaceConfig.OpticalTransceiver.Temperature',
  'InternetGatewayDevice.WANDevice.1.X_ZTE-COM_WANPONInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.2.X_ZTE-COM_WANPONInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.1.X_GC_GponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.1.X_GC_EponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.1.X_GC_WANPONInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.1.X_CMCC_EponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.1.X_CMCC_GponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.1.X_CT-COM_EponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.1.X_CT-COM_GponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.1.X_FH_GponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.1.X_FH_EponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.1.X_GponInterafceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.1.X_HW_EponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.1.X_HW_GponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.X_HW_RMS.PonStatus.TransceiverTemperature',
  'InternetGatewayDevice.X_HW_RMS.PonStatus.Temperature',
  'Device.Optical.Interface.1.Temperature',
  'Device.Optical.Interface.1.TransceiverTemperature',
  'InternetGatewayDevice.DeviceInfo.TemperatureStatus.TemperatureSensor.1.Value',
  'Device.DeviceInfo.TemperatureStatus.TemperatureSensor.1.Value'
];

const DEFAULT_WIFI_PASSWORD_PARAMETERS = [
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.KeyPassphrase',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.PreSharedKey',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.KeyPassphrase',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.X_HW_PreSharedKey',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.PreSharedKey.1.KeyPassphrase',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.PreSharedKey.1.PreSharedKey',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.KeyPassphrase',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.X_HW_PreSharedKey',
  'Device.WiFi.AccessPoint.1.Security.KeyPassphrase'
];

const DEFAULT_WIFI_SSID_PARAMETERS = [
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.SSID',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.3.SSID',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.4.SSID',
  'VirtualParameters.wifiSsid24',
  'Device.WiFi.SSID.1.SSID'
];

const DEFAULT_WIFI_5G_SSID_PARAMETERS = [
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.SSID',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.6.SSID',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.7.SSID',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.8.SSID',
  'VirtualParameters.wifiSsid5',
  'Device.WiFi.SSID.5.SSID',
  'Device.WiFi.SSID.2.SSID'
];

const DEFAULT_WIFI_CLIENT_COUNT_PARAMETERS = [
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.TotalAssociations',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.AssociatedDeviceNumberOfEntries',
  'Device.WiFi.AccessPoint.1.AssociatedDeviceNumberOfEntries'
];

const DEFAULT_WIFI_5G_CLIENT_COUNT_PARAMETERS = [
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.TotalAssociations',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.6.TotalAssociations',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.7.TotalAssociations',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.8.TotalAssociations',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.AssociatedDeviceNumberOfEntries',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.6.AssociatedDeviceNumberOfEntries',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.7.AssociatedDeviceNumberOfEntries',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.8.AssociatedDeviceNumberOfEntries',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.WLAN_AssociatedDeviceNumberOfEntries',
  'InternetGatewayDevice.LANDevice.1.WLANConfiguration.6.WLAN_AssociatedDeviceNumberOfEntries',
  'Device.WiFi.AccessPoint.5.AssociatedDeviceNumberOfEntries',
  'Device.WiFi.AccessPoint.2.AssociatedDeviceNumberOfEntries'
];

const DEFAULT_LAN_CLIENT_COUNT_PARAMETERS = [
  'VirtualParameters.LANActiveClients',
  'VirtualParameters.LANClients',
  'InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.1.AssociatedDeviceNumberOfEntries',
  'InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.2.AssociatedDeviceNumberOfEntries',
  'InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.3.AssociatedDeviceNumberOfEntries',
  'InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.4.AssociatedDeviceNumberOfEntries',
  'Device.Ethernet.Interface.1.AssociatedDeviceNumberOfEntries',
  'Device.Ethernet.Interface.2.AssociatedDeviceNumberOfEntries',
  'Device.Ethernet.Interface.3.AssociatedDeviceNumberOfEntries',
  'Device.Ethernet.Interface.4.AssociatedDeviceNumberOfEntries'
];

const DEFAULT_ACTIVE_DEVICE_COUNT_PARAMETERS = [
  'VirtualParameters.activedevices'
];

const SAFE_DEVICE_REFRESH_PARAMETER_NAMES = Object.freeze([
  'InternetGatewayDevice.DeviceInfo.*',
  'InternetGatewayDevice.ManagementServer.ConnectionRequestURL',
  'InternetGatewayDevice.ManagementServer.PeriodicInformEnable',
  'InternetGatewayDevice.ManagementServer.PeriodicInformInterval',
  'InternetGatewayDevice.LANDevice.*.LANHostConfigManagement.IPRouters',
  'InternetGatewayDevice.LANDevice.*.LANHostConfigManagement.MinAddress',
  'InternetGatewayDevice.LANDevice.*.LANHostConfigManagement.MaxAddress',
  'InternetGatewayDevice.LANDevice.*.LANHostConfigManagement.DHCPServerEnable',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.SSID',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.Enable',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.BeaconType',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.Standard',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.X_ZTE-COM_OperatingFrequencyBand',
  'InternetGatewayDevice.X_ZTE-COM_PortBinding.*.LANInterface',
  'InternetGatewayDevice.X_ZTE-COM_PortBinding.*.WANInterface',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.BasicAuthenticationMode',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.BasicEncryptionModes',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.WPAAuthenticationMode',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.WPAEncryptionModes',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.IEEE11iAuthenticationMode',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.IEEE11iEncryptionModes',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.PreSharedKey.*',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.KeyPassphrase',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.X_HW_PreSharedKey',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.TotalAssociations',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.AssociatedDeviceNumberOfEntries',
  'InternetGatewayDevice.LANDevice.*.WLANConfiguration.*.WLAN_AssociatedDeviceNumberOfEntries',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.Name',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.Enable',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.ConnectionType',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.ConnectionStatus',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.Username',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.ExternalIPAddress',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.MACAddress',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.Uptime',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_HW_VLAN',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.VLANID',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_FH_VLANID',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_ZTE-COM_VLANID',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_CT-COM_VLANID',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_CT-COM_VLANIDMark',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_CMCC_VLANID',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_CMCC_VLANIDMark',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_GC_VLANID',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_GC_VLANIDMark',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.ServiceList',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_HW_ServiceList',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_FH_ServiceList',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_ZTE-COM_ServiceList',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_CT-COM_ServiceList',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_CMCC_ServiceList',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.X_GC_ServiceList',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.Name',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.Enable',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.ConnectionType',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.ConnectionStatus',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.ExternalIPAddress',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.AddressingType',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.X_ZTE-COM_VLANID',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.X_CT-COM_VLANID',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.X_CMCC_VLANID',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.X_GC_VLANID',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.X_CT-COM_WANEponLinkConfig.VLANIDMark',
  'InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.X_CT-COM_WANGponLinkConfig.VLANIDMark',
  'InternetGatewayDevice.DeviceInfo.XponInterface.RXPower',
  'InternetGatewayDevice.DeviceInfo.XponInterface.RxPower',
  'InternetGatewayDevice.DeviceInfo.XponInterface.Temperature',
  'InternetGatewayDevice.DeviceInfo.XponInterface.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.*.X_ZTE-COM_WANPONInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.*.X_ZTE-COM_WANPONInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.*.X_FH_GponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.*.X_FH_GponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.*.X_FH_EponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.*.X_FH_EponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.*.X_GponInterafceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.*.X_GponInterafceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.*.X_GC_GponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.*.X_GC_GponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.*.X_GC_EponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.*.X_GC_EponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.*.X_GC_WANPONInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.*.X_GC_WANPONInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.*.X_CT-COM_GponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.*.X_CT-COM_GponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.*.X_CT-COM_EponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.*.X_CT-COM_EponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.*.X_CMCC_GponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.*.X_CMCC_GponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.*.X_CMCC_EponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.*.X_CMCC_EponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.*.X_HW_GponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.*.X_HW_GponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.WANDevice.*.X_HW_EponInterfaceConfig.RXPower',
  'InternetGatewayDevice.WANDevice.*.X_HW_EponInterfaceConfig.TransceiverTemperature',
  'InternetGatewayDevice.X_HW_RMS.PonStatus.RXPower',
  'InternetGatewayDevice.X_HW_RMS.PonStatus.TransceiverTemperature',
  'InternetGatewayDevice.X_HW_RMS.PonStatus.Temperature',
  'Device.DeviceInfo.*',
  'Device.PPP.Interface.*.Username',
  'Device.PPP.Interface.*.ConnectionStatus',
  'Device.PPP.Interface.*.Uptime',
  'Device.PPP.Interface.*.IPCP.LocalIPAddress',
  'Device.WiFi.SSID.*.SSID',
  'Device.WiFi.SSID.*.Enable',
  'Device.WiFi.AccessPoint.*.Security.*',
  'Device.WiFi.AccessPoint.*.AssociatedDeviceNumberOfEntries',
  'Device.Optical.Interface.*.RXPower',
  'Device.Optical.Interface.*.Temperature',
  'Device.Optical.Interface.*.TransceiverTemperature'
]);

const DEFAULT_WAN_VLAN_PARAMETERS = [
  'VirtualParameters.wanVlan',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.X_HW_VLAN',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.X_HW_VLAN',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.X_ZTE-COM_VLANID',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.X_ZTE-COM_VLANID',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.X_GC_VLANIDMark',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.X_GC_VLANIDMark',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.X_GC_VLANID',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.X_GC_VLANID',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.X_CT-COM_WANEponLinkConfig.VLANIDMark',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.X_CT-COM_WANEponLinkConfig.VLANIDMark',
  'Device.Ethernet.VLANTermination.1.VLANID',
  'Device.Ethernet.VLANTermination.2.VLANID'
];

const WIFI_CONFIGURATION_INDEXES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const WIFI_5G_CONFIGURATION_INDEXES = new Set([5, 6, 7, 8, 10]);

function cleanText(value = '') {
  return String(value || '').trim();
}

function parameterText(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}

function normalizeUsernameSuffixes(value = []) {
  const rows = Array.isArray(value)
    ? value
    : String(value || '').split(/[\n,]/);
  return rows
    .map((item) => cleanText(item).toLowerCase())
    .filter(Boolean)
    .slice(0, 20);
}

function rowExcludedByUsernameSuffix(row = {}, suffixes = []) {
  const username = cleanText(row.username).toLowerCase();
  if (!username) return false;
  return suffixes.some((suffix) => suffix && username.endsWith(suffix));
}

function validIpv4(value = '') {
  const parts = cleanText(value).split('.');
  return parts.length === 4 && parts.every((part) => {
    if (!/^\d+$/.test(part)) return false;
    const number = Number(part);
    return number >= 0 && number <= 255;
  });
}

function normalizeSettings(settings = {}) {
  const raw = settings.genieAcs && typeof settings.genieAcs === 'object' ? settings.genieAcs : settings;
  const baseUrl = cleanText(process.env.GENIEACS_BASE_URL || raw.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  return {
    enabled: raw.enabled === true || ['1', 'true', 'yes', 'on'].includes(String(process.env.GENIEACS_ENABLED || raw.enabled || '').toLowerCase()),
    baseUrl,
    token: cleanText(process.env.GENIEACS_TOKEN || raw.token || ''),
    connectionRequest: raw.connectionRequest !== false,
    usernameParameters: DEFAULT_USERNAME_PARAMETERS.slice(),
    pppPasswordParameters: DEFAULT_PPP_PASSWORD_PARAMETERS.slice(),
    rxPowerParameters: DEFAULT_RX_POWER_PARAMETERS.slice(),
    temperatureParameters: DEFAULT_TEMPERATURE_PARAMETERS.slice(),
    wifiPasswordParameters: DEFAULT_WIFI_PASSWORD_PARAMETERS.slice(),
    wifiSsidParameters: DEFAULT_WIFI_SSID_PARAMETERS.slice(),
    wifi5gSsidParameters: DEFAULT_WIFI_5G_SSID_PARAMETERS.slice(),
    wifiClientCountParameters: DEFAULT_WIFI_CLIENT_COUNT_PARAMETERS.slice(),
    wifi5gClientCountParameters: DEFAULT_WIFI_5G_CLIENT_COUNT_PARAMETERS.slice(),
    lanClientCountParameters: DEFAULT_LAN_CLIENT_COUNT_PARAMETERS.slice(),
    activeDeviceCountParameters: DEFAULT_ACTIVE_DEVICE_COUNT_PARAMETERS.slice(),
    wanVlanParameters: DEFAULT_WAN_VLAN_PARAMETERS.slice(),
    excludeUsernameSuffixes: normalizeUsernameSuffixes(process.env.GENIEACS_EXCLUDE_USERNAME_SUFFIXES || raw.excludeUsernameSuffixes || [])
  };
}

function configured(settings = {}) {
  const cfg = normalizeSettings(settings);
  return Boolean(cfg.enabled && cfg.baseUrl);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function pruneDeviceListCache() {
  while (deviceListCache.size > DEVICE_LIST_CACHE_MAX) {
    deviceListCache.delete(deviceListCache.keys().next().value);
  }
}

function clearDeviceListCache() {
  deviceListCacheGeneration += 1;
  deviceListCache.clear();
  deviceListInflight.clear();
  bestDeviceCache.clear();
  radioCapabilityLookups.clear();
  onuModelLookups.clear();
}

function deviceCacheScope(cfg = {}) {
  return [cfg.baseUrl, 'token:' + crypto.createHash('sha256').update(String(cfg.token || '')).digest('hex')].join('|') + '|';
}
function deviceListCacheKey(cfg = {}, query = {}, projection = '', requestQuery = {}) {
  return deviceCacheScope(cfg) + [JSON.stringify(query), projection, JSON.stringify(requestQuery)].join('|');
}

const radioCapabilityLookups = new Map();
const onuModelLookups = new Map();
function cachedOnuModels(settings = {}, serials = []) {
  const cfg = normalizeSettings(settings), wanted = new Set(serials.filter(value => typeof value === 'string').slice(0, 128));
  const prefix = deviceCacheScope(cfg), key = prefix + [...wanted].sort().join(','), now = Date.now(), old = onuModelLookups.get(key);
  if (!configured(cfg) || !wanted.size) return new Map();
  if (old?.expiresAt > now) return structuredClone(old.rows);
  const rows = new Map(), identities = new Map(), ambiguous = new Set(); let budget = 30000;
  for (const [scope, entry] of deviceListCache) {
    if (!scope.startsWith(prefix) || entry.staleUntil <= now) continue;
    for (const raw of entry.rows || []) {
      if (--budget < 0) return new Map();
      const sn = normalizeSerialNumber(cleanText(raw._deviceId?._SerialNumber) || getPathValue(raw, 'InternetGatewayDevice.DeviceInfo.SerialNumber') || getPathValue(raw, 'Device.DeviceInfo.SerialNumber'));
      if (!wanted.has(sn) || !raw._id) continue;
      if (identities.has(sn) && identities.get(sn) !== raw._id) ambiguous.add(sn);
      identities.set(sn, raw._id);
      const normal = require('./onu-model').normalize, model = normal(getPathValue(raw, 'InternetGatewayDevice.DeviceInfo.ModelName')) || normal(getPathValue(raw, 'Device.DeviceInfo.ModelName')) || normal(cleanText(raw._deviceId?._ProductClass));
      if (!model) continue;
      if (rows.has(sn) && rows.get(sn).model !== model) ambiguous.add(sn);
      rows.set(sn, { model, source: 'acs-device-info', checkedAt: raw._lastInform || '' });
    }
  }
  for (const sn of ambiguous) rows.delete(sn);
  onuModelLookups.set(key, { rows, expiresAt: now + 5000 });
  while (onuModelLookups.size > 16) onuModelLookups.delete(onuModelLookups.keys().next().value);
  return structuredClone(rows);
}
function cachedRadioCapabilities(settings = {}, serials = []) {
  const cfg = normalizeSettings(settings), wanted = new Set(serials.filter(value => typeof value === 'string').slice(0, 128));
  const prefix = deviceCacheScope(cfg), lookupKey = prefix + [...wanted].sort().join(','), previous = radioCapabilityLookups.get(lookupKey);
  const matches = new Map(), identities = new Map(), ambiguous = new Set(), now = Date.now();
  let budget = 30000;
  if (!configured(cfg) || !wanted.size) return matches;
  if (previous?.expiresAt > now) return structuredClone(previous.rows);
  for (const [key, entry] of deviceListCache) {
    if (!key.startsWith(prefix) || entry.staleUntil <= now) continue;
    for (const raw of entry.rows || []) {
      if (--budget < 0) return new Map();
      const sn = normalizeSerialNumber(cleanText(raw._deviceId?._SerialNumber) || getPathValue(raw, 'InternetGatewayDevice.DeviceInfo.SerialNumber') || getPathValue(raw, 'Device.DeviceInfo.SerialNumber'));
      if (!wanted.has(sn) || !raw._id) continue;
      const informed = Date.parse(raw._lastInform || '');
      if (!Number.isFinite(informed) || now - informed > 900000 || informed > now + 30000) continue;
      if (identities.has(sn) && identities.get(sn) !== raw._id) ambiguous.add(sn);
      identities.set(sn, raw._id);
      const evidence = require('./ont-radio-capability').radioEvidence(raw, { now, requireFresh: true });
      if (!evidence.bands.length) continue;
      const old = matches.get(sn);
      const checkedAt = old ? new Date(Math.min(Date.parse(old.checkedAt), Date.parse(evidence.measuredAt))).toISOString() : evidence.measuredAt;
      matches.set(sn, { ...evidence, bands: [...new Set([...(old?.bands || []), ...evidence.bands])].sort(), checkedAt });
    }
  }
  for (const sn of ambiguous) matches.delete(sn);
  const rows = matches, expiresAt = Math.min(now + 5000, ...[...rows.values()].map(row => Date.parse(row.checkedAt) + 900000));
  radioCapabilityLookups.set(lookupKey, { rows, expiresAt });
  while (radioCapabilityLookups.size > 16) radioCapabilityLookups.delete(radioCapabilityLookups.keys().next().value);
  return structuredClone(rows);
}

function projectionChunks(projection = '', maxChars = DEVICE_PROJECTION_MAX_CHARS) {
  const fields = [...new Set(String(projection || '').split(',').map(cleanText).filter(Boolean))];
  if (!fields.length) return [];
  const chunks = [];
  let current = ['_id'];
  let currentLength = 3;
  for (const field of fields) {
    if (field === '_id') continue;
    const nextLength = currentLength + field.length + 1;
    if (current.length > 1 && nextLength > maxChars) {
      chunks.push(current.join(','));
      current = ['_id'];
      currentLength = 3;
    }
    current.push(field);
    currentLength += field.length + 1;
  }
  if (current.length) chunks.push(current.join(','));
  return chunks;
}

function mergeProjectedValue(target, source, depth = 0) {
  if (depth > 64) throw new Error('Struktur respons GenieACS terlalu dalam');
  if (!source || typeof source !== 'object' || Array.isArray(source)) return cloneJson(source);
  const next = target && typeof target === 'object' && !Array.isArray(target) ? target : {};
  for (const [key, value] of Object.entries(source)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) continue;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      next[key] = mergeProjectedValue(Object.hasOwn(next, key) ? next[key] : undefined, value, depth + 1);
    } else {
      next[key] = cloneJson(value);
    }
  }
  return next;
}

function mergeProjectedRows(groups = []) {
  const rows = new Map();
  const order = [];
  for (const group of groups) {
    for (const row of Array.isArray(group) ? group : []) {
      const id = cleanText(row?._id);
      if (!id) continue;
      if (!rows.has(id)) order.push(id);
      rows.set(id, mergeProjectedValue(rows.get(id), row));
    }
  }
  return order.map((id) => rows.get(id));
}

async function requestProjectedRows(cfg = {}, query = {}, projection = '', requestQuery = {}) {
  if (!projection) {
    return requestJson(cfg, '/devices/', {
      query: { query: JSON.stringify(query), ...requestQuery }
    });
  }
  const requestChunk = async (chunk = '') => {
    try {
      return await requestJson(cfg, '/devices/', {
        query: {
          query: JSON.stringify(query),
          projection: chunk,
          ...requestQuery
        }
      });
    } catch (error) {
      const fields = chunk.split(',').filter(Boolean);
      const projectionTooLarge = [414, 431].includes(Number(error.status || 0))
        || /HTTP (414|431)/.test(error.message || '');
      if (!projectionTooLarge || fields.length <= 2) throw error;
      const midpoint = Math.ceil((fields.length - 1) / 2);
      const left = ['_id', ...fields.slice(1, midpoint + 1)].join(',');
      const right = ['_id', ...fields.slice(midpoint + 1)].join(',');
      const groups = [await requestChunk(left)];
      if (right !== '_id') groups.push(await requestChunk(right));
      return mergeProjectedRows(groups);
    }
  };
  const groups = await Promise.all(projectionChunks(projection).map((chunk) => requestChunk(chunk)));
  return mergeProjectedRows(groups);
}

async function cachedDeviceRows(cfg = {}, query = {}, projection = '', refresh = false, requestQuery = {}) {
  const cacheKey = deviceListCacheKey(cfg, query, projection, requestQuery);
  const now = Date.now();
  const cached = deviceListCache.get(cacheKey);
  if (!refresh && cached?.expiresAt > now) return cloneJson(cached.rows);
  const inflightKey = `${cacheKey}|${refresh ? 'refresh' : 'normal'}`;
  if (!refresh && cached?.staleUntil > now) {
    if (!deviceListInflight.has(inflightKey)) {
      const generation = deviceListCacheGeneration;
      let background;
      background = requestProjectedRows(cfg, query, projection, requestQuery)
        .then((rows) => {
          if (Array.isArray(rows) && generation === deviceListCacheGeneration) {
            deviceListCache.set(cacheKey, {
              expiresAt: Date.now() + DEVICE_LIST_CACHE_TTL_MS,
              staleUntil: Date.now() + DEVICE_LIST_CACHE_STALE_MS,
              rows: cloneJson(rows)
            });
            pruneDeviceListCache();
          }
          return rows;
        })
        .catch(() => {
          cached.expiresAt = Date.now() + Math.min(15000, DEVICE_LIST_CACHE_TTL_MS);
          return cached.rows;
        })
        .finally(() => {
          if (deviceListInflight.get(inflightKey) === background) deviceListInflight.delete(inflightKey);
        });
      deviceListInflight.set(inflightKey, background);
    }
    return cloneJson(cached.rows);
  }
  if (deviceListInflight.has(inflightKey)) return cloneJson(await deviceListInflight.get(inflightKey));
  const generation = deviceListCacheGeneration;
  const operation = (async () => {
    try {
      const rows = await requestProjectedRows(cfg, query, projection, requestQuery);
      if (Array.isArray(rows) && generation === deviceListCacheGeneration) {
        deviceListCache.set(cacheKey, {
          expiresAt: Date.now() + DEVICE_LIST_CACHE_TTL_MS,
          staleUntil: Date.now() + DEVICE_LIST_CACHE_STALE_MS,
          rows: cloneJson(rows)
        });
        pruneDeviceListCache();
      }
      return rows;
    } catch (error) {
      if (!refresh && cached?.staleUntil > Date.now()) {
        cached.expiresAt = Date.now() + Math.min(15000, DEVICE_LIST_CACHE_TTL_MS);
        return cloneJson(cached.rows);
      }
      throw error;
    }
  })();
  deviceListInflight.set(inflightKey, operation);
  try {
    return cloneJson(await operation);
  } finally {
    if (deviceListInflight.get(inflightKey) === operation) deviceListInflight.delete(inflightKey);
  }
}

function urlFor(cfg, pathname, params = {}) {
  const url = new URL(`${cfg.baseUrl}${pathname}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, value);
    }
  }
  return url;
}

async function requestJson(settings = {}, pathname, options = {}) {
  const cfg = normalizeSettings(settings);
  if (!configured(cfg)) {
    throw new Error('GenieACS belum aktif atau base URL belum diisi');
  }
  if (!['GET', 'HEAD'].includes(String(options.method || 'GET').toUpperCase())) {
    await requestAuthorization.getStore()?.(cfg, pathname);
  }
  const maxResponseBytes = Number.isFinite(options.maxResponseBytes) && options.maxResponseBytes > 0
    ? Math.min(MAX_RESPONSE_BYTES, options.maxResponseBytes) : MAX_RESPONSE_BYTES;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, Math.min(HTTP_TIMEOUT_MS, Number(options.timeoutMs)||HTTP_TIMEOUT_MS)));
  try {
    const url = urlFor(cfg, pathname, options.query || {});
    const response = await fetch(url, {
      method: options.method || 'GET',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}),
        ...(options.headers || {})
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body)
    });
    let text;
    if (options.onResponseStatus) options.onResponseStatus(response.status);
    if(response.body?.getReader){
      if(Number(response.headers?.get?.('content-length'))>maxResponseBytes){controller.abort();throw new Error('Respons GenieACS melebihi batas aman');}
      const reader=response.body.getReader(),chunks=[];let bytes=0;
      try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>maxResponseBytes){await reader.cancel();throw new Error('Respons GenieACS melebihi batas aman');}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
      text=Buffer.concat(chunks,bytes).toString('utf8');
    }else{text=await response.text();if(Buffer.byteLength(text)>maxResponseBytes)throw new Error('Respons GenieACS melebihi batas aman');}
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { message: text };
      }
    }
    if (!response.ok) {
      const error = new Error(`GenieACS HTTP ${response.status}${payload?.message ? `: ${payload.message}` : ''}`);
      error.status = response.status;
      throw error;
    }
    return payload;
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error('GenieACS timeout');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function getPathValue(source = {}, path = '') {
  if (!path) return '';
  const direct = Object.hasOwn(source, path) ? source[path] : undefined;
  if (direct && typeof direct === 'object' && Object.prototype.hasOwnProperty.call(direct, '_value')) {
    return parameterText(direct._value);
  }
  if (direct !== undefined && direct !== null && typeof direct !== 'object') {
    return parameterText(direct);
  }
  const value = path.split('.').reduce((node, part) => {
    if (!node || typeof node !== 'object') return undefined;
    return Object.hasOwn(node, part) ? node[part] : undefined;
  }, source);
  if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, '_value')) {
    return parameterText(value._value);
  }
  if (value === undefined || value === null || typeof value === 'object') return '';
  return parameterText(value);
}

function getPathState(source = {}, path = '') {
  if (!path) return { exists: false, path: '', value: '', writable: false };
  const value = path.split('.').reduce((node, part) => {
    if (!node || typeof node !== 'object') return undefined;
    return Object.hasOwn(node, part) ? node[part] : undefined;
  }, source);
  if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, '_value')) {
    return {
      exists: true,
      path,
      value: parameterText(value._value),
      writable: value._writable === true
    };
  }
  if (value !== undefined && value !== null && typeof value !== 'object') {
    return {
      exists: true,
      path,
      value: parameterText(value),
      writable: false
    };
  }
  return { exists: false, path, value: '', writable: false };
}

function firstParameter(device = {}, paths = []) {
  for (const path of paths) {
    const value = getPathValue(device, path);
    if (value) return { path, value };
  }
  return { path: '', value: '' };
}

function isVirtualParameterPath(path = '') {
  return cleanText(path).startsWith('VirtualParameters.');
}

function resolveUsernameParameter(device = {}, paths = []) {
  const nativePaths = new Set(paths.filter(path => /\.Username$/.test(path) && !isVirtualParameterPath(path)));
  const instances = node => Object.keys(node || {}).filter(key => /^\d+$/.test(key)).slice(0, 128);
  for (const wan of instances(device.InternetGatewayDevice?.WANDevice)) {
    const connections = device.InternetGatewayDevice.WANDevice[wan]?.WANConnectionDevice;
    for (const connection of instances(connections)) {
      for (const ppp of instances(connections[connection]?.WANPPPConnection)) {
        nativePaths.add(`InternetGatewayDevice.WANDevice.${wan}.WANConnectionDevice.${connection}.WANPPPConnection.${ppp}.Username`);
        if (nativePaths.size > 128) return { path: '', value: '', ambiguous: true };
      }
    }
  }
  for (const index of instances(device.Device?.PPP?.Interface)) nativePaths.add(`Device.PPP.Interface.${index}.Username`);
  if (nativePaths.size > 128) return { path: '', value: '', ambiguous: true };
  let nativeKnown = false;
  const candidates = [];
  for (const path of nativePaths) {
    const state = getPathState(Object.hasOwn(device, path) ? { value: device[path] } : device, Object.hasOwn(device, path) ? 'value' : path);
    if (!state.exists) continue;
    nativeKnown = true;
    const value = cleanText(state.value), base = path.replace(/\.Username$/, '');
    if (!value || /bridg/i.test(getPathValue(device, base + '.ConnectionType'))) continue;
    const enabled = !/^(?:false|0|disabled)$/i.test(getPathValue(device, base + '.Enable'));
    const connected = enabled && /^(?:connected|up)$/i.test(getPathValue(device, base + '.ConnectionStatus') || getPathValue(device, base + '.Status'));
    candidates.push({ path, value, enabled, connected });
  }
  // Native WAN identity outranks derived values, which may describe an old account.
  const connected = candidates.filter(row => row.connected), enabled = candidates.filter(row => row.enabled);
  const selected = connected.length ? connected : enabled.length ? enabled : candidates;
  if (selected.length) {
    const names = new Set(selected.map(row => row.value));
    return names.size === 1 ? { path: selected[0].path, value: selected[0].value } : { path: '', value: '', ambiguous: true };
  }
  return nativeKnown ? { path: '', value: '' } : firstParameter(device, paths.filter(isVirtualParameterPath));
}

function usernameIdentityProjection(cfg = normalizeSettings({})) {
  return [...new Set(cfg.usernameParameters.flatMap(path => /\.Username$/.test(path)
    ? [path, ...[/^Device\./.test(path) ? 'Status' : 'ConnectionStatus', 'Enable', 'ConnectionType'].map(field => path.replace(/\.Username$/, '.' + field))]
    : [path]))];
}

function firstValidRxPowerParameter(device = {}, paths = [], accept = () => true) {
  const rawZtePaths = paths.filter(path => /(?:X_ZTE-COM_WANPONInterfaceConfig\.RXPower|WANEthernetInterfaceConfig\.X_ZTE-COM_RxPower)$/i.test(path));
  const candidates = [];
  for (const path of [...rawZtePaths, ...paths.filter(path => !rawZtePaths.includes(path))]) {
    const value = getPathValue(device, path);
    if (!value || rxPowerNumber(value, path) === null || !accept(value, path)) continue;
    candidates.push({ path, value, at: Date.parse(rxPowerTimestamp(device, path)) || 0 });
  }
  // Preserve configured preference on ties, but never let an old VP mask a
  // newer optical measurement reported by the modem.
  candidates.sort((a, b) => b.at - a.at);
  return candidates.length ? { path: candidates[0].path, value: candidates[0].value } : { path: '', value: '' };
}

function pppPasswordParameterCandidates(usernameParameter = '', fallbackParameters = DEFAULT_PPP_PASSWORD_PARAMETERS) {
  const candidates = [];
  const parameter = cleanText(usernameParameter);
  if (parameter.endsWith('.Username')) {
    candidates.push(parameter.replace(/\.Username$/, '.Password'));
  }
  for (const path of fallbackParameters || []) {
    const cleanPath = cleanText(path);
    if (cleanPath) candidates.push(cleanPath);
  }
  return [...new Set(candidates)];
}

function firstIpParameter(device = {}, paths = []) {
  let fallback = { path: '', value: '' };
  for (const path of paths) {
    const value = getPathValue(device, path);
    if (!value) continue;
    if (!fallback.value) fallback = { path, value };
    if (validIpv4(value)) return { path, value };
  }
  return fallback;
}

function pppIpParameterCandidates(usernameParameter = '', options = {}) {
  const parameter = cleanText(usernameParameter);
  const candidates = [];
  if (parameter.endsWith('.Username')) {
    const base = parameter.replace(/\.Username$/, '');
    candidates.push(
      `${base}.ExternalIPAddress`,
      `${base}.X_HW_ExternalIPAddress`,
      `${base}.X_ZTE-COM_ExternalIPAddress`,
      `${base}.X_FH_ExternalIPAddress`,
      `${base}.IPAddress`,
      `${base}.IPCP.LocalIPAddress`
    );
    const connectionBase = base.replace(/\.WANPPPConnection\.\d+$/, '');
    if (connectionBase !== base) {
      candidates.push(
        `${connectionBase}.WANIPConnection.1.ExternalIPAddress`,
        `${connectionBase}.WANIPConnection.1.X_HW_ExternalIPAddress`,
        `${connectionBase}.WANIPConnection.1.X_ZTE-COM_ExternalIPAddress`,
        `${connectionBase}.WANIPConnection.1.IPAddress`
      );
    }
  }
  if (options.includeFallback === false) return [...new Set(candidates)];
  candidates.push(
    'VirtualParameters.pppoeIP',
    'VirtualParameters.ip',
    'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.ExternalIPAddress',
    'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.2.ExternalIPAddress',
    'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.ExternalIPAddress',
    'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.3.WANPPPConnection.1.ExternalIPAddress',
    'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.4.WANPPPConnection.1.ExternalIPAddress',
    'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANIPConnection.1.ExternalIPAddress',
    'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANIPConnection.1.ExternalIPAddress',
    'Device.PPP.Interface.1.IPCP.LocalIPAddress',
    'Device.IP.Interface.1.IPv4Address.1.IPAddress',
    'Device.IP.Interface.2.IPv4Address.1.IPAddress'
  );
  return [...new Set(candidates)];
}

function normalizeRxPower(value = '', parameter = '') {
  const text = cleanText(value);
  if (!text) return '';
  const number = Number(text);
  if (Number.isFinite(number)) {
    const normalized = rxPowerNumber(text, parameter);
    if (normalized === null) return '';
    return `${normalized.toLocaleString('id-ID', { maximumFractionDigits: 2 })} dBm`;
  }
  return text;
}

function rxPowerNumber(value = '', parameter = '') {
  const text = cleanText(value);
  if (!text) return null;
  let number = Number(text.replace(',', '.').replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(number)) return null;
  if ([0, -255, 65535, 32767].includes(number)) return null;
  if (number > 0 && /^VirtualParameters\.RXPower(?:\.|$)/i.test(cleanText(parameter))) return null;
  if (/dBm/i.test(text)) { /* Already expressed in engineering units. */ }
  else if (number > 0 && isRawPositiveRxParameter(parameter)) number = 10 * Math.log10(number / 10000);
  else if (number < -100) number /= 100;
  else if (number > 0) return null;
  return Number.isFinite(number) && number >= -60 && number <= 10 ? Math.round(number * 100) / 100 : null;
}

function isRawPositiveRxParameter(parameter = '') {
  return /(CMCC|CT-COM|CU|FH|GPON|EPON|WANPON|Optical|ZTE).*RXPower|RXPower.*(CMCC|CT-COM|CU|FH|GPON|EPON|WANPON|Optical|ZTE)/i.test(parameter);
}

function rxPowerSummaryText(value) {
  if (value === null || value === undefined || value === '') return '-';
  const number = Number(value);
  if (!Number.isFinite(number)) return '-';
  return `${number.toLocaleString('id-ID', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 2
  })} dBm`;
}

function normalizeTemperature(value = '') {
  const number = temperatureNumber(value);
  if (number === null) return '';
  return `${number.toLocaleString('id-ID', { maximumFractionDigits: 0 })} C`;
}

function temperatureNumber(value = '') {
  const text = cleanText(value);
  if (!text || text.toUpperCase() === 'N/A') return null;
  const number = Number(text.replace(',', '.').replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(number)) return null;
  if ([0, -255, 255, 65535, 32767].includes(number)) return null;
  if (number > 1000 && number < 20000) return Math.round(convertTr069Temperature(number));
  if (number > 150 && number <= 1000) return Math.round(number / 10);
  if (number < 5 || number > 120) return null;
  return Math.round(number);
}

function convertTr069Temperature(rawValue) {
  const samples = [[11509, 45], [11876, 46], [10866, 42], [10592, 41], [11142, 43], [11968, 46]];
  const sumX = samples.reduce((sum, [x]) => sum + x, 0);
  const sumY = samples.reduce((sum, [, y]) => sum + y, 0);
  const sumXY = samples.reduce((sum, [x, y]) => sum + x * y, 0);
  const sumX2 = samples.reduce((sum, [x]) => sum + x * x, 0);
  const n = samples.length;
  const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
  const intercept = (sumY - slope * sumX) / n;
  return slope * rawValue + intercept;
}

function redamanQuality(value) {
  if (value === null || value === undefined || value === '') return '';
  const number = Number(value);
  if (!Number.isFinite(number)) return '';
  if (number <= HIGH_REDAMAN_THRESHOLD_DBM) return 'high';
  if (number <= -18) return 'normal';
  return 'good';
}

function highRedamanCount(values = []) {
  return values.filter((value) => Number.isFinite(Number(value)) && Number(value) <= HIGH_REDAMAN_THRESHOLD_DBM).length;
}

function normalizeCount(value = '') {
  const number = Number(cleanText(value));
  return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : 0;
}

function truthyWifiValue(value = '') {
  return ['1', 'true', 'yes', 'on', 'up', 'enabled'].includes(cleanText(value).toLowerCase());
}

function wifiConfigBase(index) {
  return `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${index}`;
}

function wifiPasswordParameterCandidates(index) {
  const base = wifiConfigBase(index);
  return [
    `${base}.PreSharedKey.1.KeyPassphrase`,
    `${base}.PreSharedKey.1.PreSharedKey`,
    `${base}.KeyPassphrase`,
    `${base}.X_HW_PreSharedKey`
  ];
}


function existingWifiDetailParameterNames(device = {}) {
  const names = [];
  const appendLeaves = (value, prefix) => {
    if (!value || typeof value !== 'object') return;
    if (Object.prototype.hasOwnProperty.call(value, '_value') || value._object === false) {
      names.push(prefix);
      return;
    }
    for (const [key, child] of Object.entries(value)) if (!key.startsWith('_')) appendLeaves(child, `${prefix}.${key}`);
  };
  const root = device.InternetGatewayDevice?.LANDevice?.['1']?.WLANConfiguration || {};
  for (const [index, config] of Object.entries(root)) {
    if (!/^\d+$/.test(index) || (!genieAcsWifi._internal.populatedWlan(config) && !genieAcsWifi._internal.readableSlot(config))) continue;
    if (genieAcsWifi.internalWlan(device, index)) continue;
    for (const key of ['SSID', 'Enable', 'Status', 'Name', 'Standard', 'Channel', 'X_HW_RFBand', 'BeaconType', 'BasicAuthenticationMode', 'BasicEncryptionModes',
      'WPAAuthenticationMode', 'WPAEncryptionModes', 'IEEE11iAuthenticationMode', 'IEEE11iEncryptionModes',
      'KeyPassphrase', 'X_HW_PreSharedKey', 'PreSharedKey']) {
      appendLeaves(config[key], `${wifiConfigBase(index)}.${key}`);
    }
  }
  for (const [index, config] of Object.entries(device.Device?.WiFi?.SSID || {})) {
    if (!/^\d+$/.test(index)) continue;
    for (const key of ['SSID', 'Enable']) appendLeaves(config[key], `Device.WiFi.SSID.${index}.${key}`);
  }
  for (const [index, config] of Object.entries(device.Device?.WiFi?.AccessPoint || {})) {
    if (/^\d+$/.test(index)) appendLeaves(config.Security, `Device.WiFi.AccessPoint.${index}.Security`);
  }
  return [...new Set(names)];
}

async function refreshWifiDetails(settings = {}, deviceId = '', device = null) {
  const raw = device || await getRawDevice(settings, deviceId, { refresh: true });
  const parameterNames = existingWifiDetailParameterNames(raw || {});
  if (!parameterNames.length) return { pending: true };
  return task(settings, deviceId, {
    name: 'getParameterValues',
    parameterNames
  });
}

async function confirmedWifiState(settings = {}, deviceId = '', raw = {}, base = '') {
  const names = existingWifiDetailParameterNames(raw).filter(name => !base || name.startsWith(`${base}.`));
  if (!names.length) throw new Error('Parameter WiFi belum terbaca. Tunggu inform modem sebelum menyimpan.');
  const required = names.filter(name => /\.(SSID|Enable|BeaconType)$/.test(name));
  const started = Date.now();
  const result = await task(settings, deviceId, { name: 'getParameterValues', parameterNames: names });
  // An acknowledged queued read must finish before cached security is used for a write.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const fresh = await getRawDevice(settings, deviceId, { refresh: true });
    if (fresh && (!result?._id || (result._httpStatus === 200 && required.length && required.every(name => Object.hasOwn(pathNode(fresh, name) || {}, '_value')))
      || (required.length && required.every(name => {
      const node = pathNode(fresh, name);
      return Object.hasOwn(node || {}, '_value') && Date.parse(node._timestamp) >= started;
    })))) return fresh;
    if (attempt < 5) await delay(400);
  }
  throw new Error('Data WiFi terbaru belum terkonfirmasi dari modem. Tunggu inform lalu buka ulang pengaturan WiFi.');
}

function readableWifiPasswordState(device = {}, index = 0) {
  let firstExisting = null;
  for (const path of wifiPasswordParameterCandidates(index)) {
    const state = getPathState(device, path);
    if (!state.exists) continue;
    if (!firstExisting) firstExisting = state;
    const value = cleanText(state.value);
    if (value && !/^[*xX\u2022\u25cf]+$/.test(value) && !/^[A-Fa-f0-9]{64}$/.test(value)) return state;
  }
  return firstExisting
    ? { ...firstExisting, value: '' }
    : { exists: false, path: '', value: '', writable: false };
}

function wifiClientCountCandidates(index) {
  const base = wifiConfigBase(index);
  return [
    `${base}.TotalAssociations`,
    `${base}.AssociatedDeviceNumberOfEntries`,
    `${base}.WLAN_AssociatedDeviceNumberOfEntries`
  ];
}

function deviceListProjection(cfg = normalizeSettings({})) {
  const paths = new Set([
    '_id',
    '_tags',
    '_registered',
    '_lastInform',
    '_deviceId',
    'InternetGatewayDevice.DeviceInfo.SerialNumber',
    'InternetGatewayDevice.DeviceInfo.X_HW_SerialNumber',
    'InternetGatewayDevice.DeviceInfo.ProductClass',
    'InternetGatewayDevice.DeviceInfo.Manufacturer',
    'Device.DeviceInfo.SerialNumber',
    'Device.DeviceInfo.ProductClass',
    'Device.DeviceInfo.Manufacturer'
  ]);
  [
    usernameIdentityProjection(cfg),
    cfg.rxPowerParameters,
    cfg.temperatureParameters,
    cfg.wifiSsidParameters,
    cfg.wifi5gSsidParameters,
    cfg.wifiClientCountParameters,
    cfg.wifi5gClientCountParameters,
    cfg.lanClientCountParameters,
    cfg.activeDeviceCountParameters,
    cfg.wanVlanParameters
  ].forEach((list) => (list || []).forEach((path) => cleanText(path) && paths.add(cleanText(path))));
  (cfg.usernameParameters || []).forEach((path) => {
    pppIpParameterCandidates(path).forEach((candidate) => paths.add(candidate));
  });
  return [...paths].join(',');
}

function clientCountProjection() {
  const fields = [
    '_id',
    '_deviceId',
    '_lastInform',
    'InternetGatewayDevice.DeviceInfo.ProductClass',
    'InternetGatewayDevice.DeviceInfo.ModelName',
    'InternetGatewayDevice.LANDevice.1.Hosts.Host',
    'Device.DeviceInfo.ProductClass',
    'Device.DeviceInfo.ModelName',
    'Device.Hosts.Host'
  ];
  for (let index = 1; index <= 16; index += 1) {
    fields.push(
      `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${index}.SSID`,
      `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${index}.Enable`,
      `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${index}.Status`,
      `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${index}.Name`,
      `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${index}.Standard`,
      `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${index}.Channel`,
      `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${index}.X_HW_RFBand`,
      `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${index}.TotalAssociations`,
      `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${index}.AssociatedDeviceNumberOfEntries`,
      `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${index}.WLAN_AssociatedDeviceNumberOfEntries`,
      `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${index}.AssociatedDevice`,
      `Device.WiFi.SSID.${index}.SSID`,
      `Device.WiFi.AccessPoint.${index}.Enable`,
      `Device.WiFi.AccessPoint.${index}.Status`,
      `Device.WiFi.AccessPoint.${index}.AssociatedDeviceNumberOfEntries`,
      `Device.WiFi.AccessPoint.${index}.AssociatedDevice`
    );
  }
  for (let index = 1; index <= 8; index += 1) fields.push(`InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.${index}.AssociatedDeviceNumberOfEntries`);
  return [...new Set(fields.map(cleanText).filter(Boolean))].join(',');
}

function deviceSummaryProjection(cfg = normalizeSettings({})) {
  const paths = new Set(['_id', '_lastInform']);
  usernameIdentityProjection(cfg).forEach(path => paths.add(path));
  (cfg.rxPowerParameters || []).forEach((path) => cleanText(path) && paths.add(cleanText(path)));
  (cfg.wanVlanParameters || []).forEach((path) => cleanText(path) && paths.add(cleanText(path)));
  return [...paths].join(',');
}

function rxPowerTimestamp(device, parameter) {
  const node=device[parameter]??parameter.split('.').reduce((value,key)=>value&&typeof value==='object'?value[key]:undefined,device);
  const at=Date.parse(node?._timestamp||'');
  return Number.isFinite(at)&&at<=Date.now()+30000?new Date(at).toISOString():'';
}

async function identityDevices(settings = {}, options = {}) {
  const cfg=normalizeSettings(settings);
  if(!configured(cfg))return [];
  const interfaceMacPaths=['InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.1.MACAddress','Device.Ethernet.Interface.1.MACAddress'];
  const opticalPaths=options.optical===true?cfg.rxPowerParameters.filter(path=>!/Password|Passphrase|PreSharedKey|Secret|Token|WLAN|WiFi|Hosts/i.test(path)).slice(0,32):[];
  const projection=['_id','_deviceId','_lastInform','_registered','_tags',
    'InternetGatewayDevice.DeviceInfo.SerialNumber','InternetGatewayDevice.DeviceInfo.X_HW_SerialNumber','Device.DeviceInfo.SerialNumber','InternetGatewayDevice.DeviceInfo.ModelName','Device.DeviceInfo.ModelName',...interfaceMacPaths,...usernameIdentityProjection(cfg),...opticalPaths].join(',');
  // Background-only read: no CWMP refresh, WiFi/host scan or credentials projection.
  const raw=await requestJson(cfg,'/devices/',{timeoutMs:4000,maxResponseBytes:8*1024*1024,query:{query:JSON.stringify(usernameSuffixExclusionQuery(cfg)),projection,limit:'10001'}});
  if(!Array.isArray(raw)||raw.length>10000)throw new Error('Daftar identitas ACS melebihi batas aman');
  return raw.map(device=>{const optical=opticalPaths.length?firstValidRxPowerParameter(device,opticalPaths,(value,path)=>rxPowerNumber(value,path)<0&&Boolean(rxPowerTimestamp(device,path))):null;return({id:cleanText(device._id),serialNumber:normalizeSerialNumber(cleanText(device._deviceId?._SerialNumber)||getPathValue(device,'InternetGatewayDevice.DeviceInfo.SerialNumber')||getPathValue(device,'Device.DeviceInfo.SerialNumber')||getPathValue(device,'InternetGatewayDevice.DeviceInfo.X_HW_SerialNumber')),
    username:resolveUsernameParameter(device,cfg.usernameParameters).value,interfaceMacs:[...new Set(interfaceMacPaths.map(path=>cleanText(getPathValue(device,path)).toUpperCase().replace(/[:-]/g,'')).filter(mac=>/^[0-9A-F]{12}$/.test(mac)&&!/^0{12}$|^F{12}$/.test(mac)&&(parseInt(mac.slice(0,2),16)&1)===0))],modelName:cleanText(getPathValue(device,'InternetGatewayDevice.DeviceInfo.ModelName')||getPathValue(device,'Device.DeviceInfo.ModelName')).slice(0,80),productClass:cleanText(device._deviceId?._ProductClass),lastInform:cleanText(device._lastInform),registered:cleanText(device._registered),tags:safeTags(device._tags),...(opticalPaths.length?{rxPowerValue:optical?.path?rxPowerNumber(optical.value,optical.path):null,rxPowerAt:optical?.path?rxPowerTimestamp(device,optical.path):''}:{})});})
    .filter(row=>row.id&&row.serialNumber&&row.username&&!rowExcludedByUsernameSuffix(row,cfg.excludeUsernameSuffixes));
}

async function removalDevicesBySerial(settings={},serialNumber=''){
  const cfg=normalizeSettings(settings),sn=normalizeSerialNumber(serialNumber);
  if(!configured(cfg))throw new Error('Koneksi ACS belum aktif');
  if(!/^[A-Z0-9]{12}$/.test(sn))throw new Error('Serial modem tidak valid');
  const values=[sn];if(/^[A-Z]{4}[A-F0-9]{8}$/.test(sn))values.push(Buffer.from(sn.slice(0,4),'ascii').toString('hex').toUpperCase()+sn.slice(4));
  const paths=['_deviceId._SerialNumber','InternetGatewayDevice.DeviceInfo.SerialNumber._value','InternetGatewayDevice.DeviceInfo.X_HW_SerialNumber._value','Device.DeviceInfo.SerialNumber._value','VirtualParameters.getSerialNumber._value'];
  const projection=['_id','_deviceId','_lastInform','_registered','_tags',...paths.filter(path=>path!=='_deviceId._SerialNumber').map(path=>path.replace(/\._value$/,'')),...usernameIdentityProjection(cfg)].join(',');
  const expression='^(?:'+values.join('|')+')$',query={$or:[...paths.map(path=>({[path]:{$regex:expression,$options:'i'}})),{_id:{$regex:'-(?:'+values.join('|')+')$',$options:'i'}}]},raw=await requestJson(cfg,'/devices/',{timeoutMs:4000,maxResponseBytes:256*1024,query:{query:JSON.stringify(query),projection,limit:'6'}});
  if(!Array.isArray(raw)||raw.length>5)throw new Error('Identitas ACS ambigu');
  const rows=raw.map(device=>({id:cleanText(device._id),serialNumber:normalizeSerialNumber(cleanText(device._deviceId?._SerialNumber)||getPathValue(device,'InternetGatewayDevice.DeviceInfo.SerialNumber')||getPathValue(device,'Device.DeviceInfo.SerialNumber')||getPathValue(device,'InternetGatewayDevice.DeviceInfo.X_HW_SerialNumber')||getPathValue(device,'VirtualParameters.getSerialNumber')||cleanText(device._id).split('-').at(-1)),
    username:resolveUsernameParameter(device,cfg.usernameParameters).value,lastInform:cleanText(device._lastInform),registered:cleanText(device._registered),tags:safeTags(device._tags)}));
  if(rows.some(row=>row.serialNumber!==sn||!row.id))throw new Error('Identitas ACS tidak cocok');
  return rows.map(row=>({...row,excluded:rowExcludedByUsernameSuffix(row,cfg.excludeUsernameSuffixes)}));
}

async function removalDevicesByMac(settings={},macAddress=''){
  const cfg=normalizeSettings(settings),mac=cleanText(macAddress).toUpperCase();
  if(!configured(cfg))throw new Error('Koneksi ACS belum aktif');
  if(!/^[A-F0-9]{12}$/.test(mac)||/^0{12}$|^F{12}$/.test(mac)||(parseInt(mac.slice(0,2),16)&1)!==0)throw new Error('MAC ONU tidak valid');
  const paths=['InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.1.MACAddress','Device.Ethernet.Interface.1.MACAddress'];
  const values=[mac,mac.match(/../g).join(':'),mac.match(/../g).join('-')],expression='^(?:'+values.join('|')+')$';
  const projection=['_id','_deviceId','_lastInform','_registered','_tags',...paths,...usernameIdentityProjection(cfg)].join(',');
  const raw=await requestJson(cfg,'/devices/',{timeoutMs:4000,maxResponseBytes:256*1024,query:{query:JSON.stringify({$or:paths.map(path=>({[path+'._value']:{$regex:expression,$options:'i'}}))}),projection,limit:'6'}});
  if(!Array.isArray(raw)||raw.length>5)throw new Error('Identitas MAC ACS ambigu');
  const rows=raw.map(device=>({id:cleanText(device._id),serialNumber:normalizeSerialNumber(cleanText(device._deviceId?._SerialNumber)),username:resolveUsernameParameter(device,cfg.usernameParameters).value,lastInform:cleanText(device._lastInform),registered:cleanText(device._registered),tags:safeTags(device._tags),interfaceMacs:paths.map(path=>cleanText(getPathValue(device,path)).toUpperCase().replace(/[:-]/g,''))}));
  if(rows.some(row=>!row.id||!row.interfaceMacs.includes(mac)||!/^[A-Z0-9]{6,32}$/.test(row.serialNumber)))throw new Error('Identitas MAC ACS tidak cocok');
  return rows.map(row=>({...row,excluded:rowExcludedByUsernameSuffix(row,cfg.excludeUsernameSuffixes)}));
}
async function removalDevicesForAccount(settings={},username=''){
  const cfg=normalizeSettings(settings),name=cleanText(username);if(!configured(cfg))throw new Error('Koneksi ACS belum aktif');
  if(!name||name.length>128)throw new Error('Akun ACS tidak valid');
  const paths=['InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.1.MACAddress','Device.Ethernet.Interface.1.MACAddress'];
  const projection=['_id','_deviceId','_lastInform','_registered','_tags',...paths,...usernameIdentityProjection(cfg)].join(',');
  if(cfg.usernameParameters.some(path=>path.includes('*')))throw new Error('Path akun ACS harus spesifik sebelum penghapusan');
  const expression='^'+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$';
  const raw=await requestJson(cfg,'/devices/',{timeoutMs:4000,maxResponseBytes:256*1024,query:{query:JSON.stringify({$or:cfg.usernameParameters.map(path=>({[path+'._value']:{$regex:expression,$options:'i'}}))}),projection,limit:'6'}});
  if(!Array.isArray(raw)||raw.length>5)throw new Error('Akun ACS memiliki terlalu banyak identitas');
  const rows=raw.map(device=>({id:cleanText(device._id),serialNumber:normalizeSerialNumber(cleanText(device._deviceId?._SerialNumber)),username:resolveUsernameParameter(device,cfg.usernameParameters).value,lastInform:cleanText(device._lastInform),registered:cleanText(device._registered),tags:safeTags(device._tags),interfaceMacs:paths.map(path=>cleanText(getPathValue(device,path)).toUpperCase().replace(/[:-]/g,'')).filter(mac=>/^[A-F0-9]{12}$/.test(mac))}));
  if(rows.some(row=>!row.id||row.username.toLowerCase()!==name.toLowerCase()||!/^[A-Z0-9]{6,32}$/.test(row.serialNumber)))throw new Error('Akun ACS belum dapat dicocokkan secara tepat');
  return rows.map(row=>({...row,excluded:rowExcludedByUsernameSuffix(row,cfg.excludeUsernameSuffixes)}));
}

function recentPendingProjection(cfg = normalizeSettings({})) {
  const paths = new Set([
    '_id',
    '_tags',
    '_registered',
    '_lastInform',
    '_deviceId',
    'InternetGatewayDevice.DeviceInfo.SerialNumber',
    'InternetGatewayDevice.DeviceInfo.X_HW_SerialNumber',
    'InternetGatewayDevice.DeviceInfo.ProductClass',
    'InternetGatewayDevice.DeviceInfo.Manufacturer',
    'Device.DeviceInfo.SerialNumber',
    'Device.DeviceInfo.ProductClass',
    'Device.DeviceInfo.Manufacturer'
  ]);
  usernameIdentityProjection(cfg).forEach(path => paths.add(path));
  (cfg.usernameParameters || []).forEach((path) => {
    const usernamePath = cleanText(path);
    if (!usernamePath) return;
    paths.add(usernamePath);
    const base = usernamePath.replace(/\.Username$/, '');
    if (base === usernamePath) return;
    if (/^Device\.PPP\.Interface\./.test(base)) {
      paths.add(`${base}.IPCP.LocalIPAddress`);
      paths.add(`${base}.Status`);
      return;
    }
    [
      `${base}.ExternalIPAddress`,
      `${base}.X_HW_ExternalIPAddress`,
      `${base}.X_ZTE-COM_ExternalIPAddress`,
      `${base}.X_FH_ExternalIPAddress`,
      `${base}.ConnectionStatus`
    ].forEach((candidate) => paths.add(candidate));
  });
  (cfg.wanVlanParameters || []).forEach((path) => cleanText(path) && paths.add(cleanText(path)));
  return [...paths].join(',');
}

function isSingleBandWifiDevice(device = {}) {
  const text = [
    cleanText(device._deviceId?._ProductClass),
    cleanText(device._deviceId?._Manufacturer),
    getPathValue(device, 'InternetGatewayDevice.DeviceInfo.ProductClass'),
    getPathValue(device, 'Device.DeviceInfo.ProductClass'),
    getPathValue(device, 'InternetGatewayDevice.DeviceInfo.ModelName'),
    getPathValue(device, 'Device.DeviceInfo.ModelName')
  ].join(' ').toLowerCase();
  if (!text) return false;
  if (/5g|5ghz|5 ghz|dual|ac\d|ax\d|wifi6|wi-?fi 6/.test(text)) return false;
  return /xpon\+1ge\+1fe\+wifi|1ge\+1fe\+wifi|\bf609\b|\bzxhn\s*f609\b|\bf660\b/.test(text);
}

function wifiBandForIndex(index, ssid = '', device = {}) {
  if (isSingleBandWifiDevice(device)) return '2.4G';
  const detectedBand = genieAcsWifi.wlanBand(device, index);
  if (detectedBand) return detectedBand === genieAcsWifi.BAND_5 ? '5G' : '2.4G';
  if (WIFI_5G_CONFIGURATION_INDEXES.has(Number(index)) || /(^|[^0-9])5g([^0-9]|$)|5 ghz/i.test(ssid)) {
    return '5G';
  }
  return '2.4G';
}

function firstExistingParameter(device = {}, paths = []) {
  for (const path of paths) {
    const state = getPathState(device, path);
    if (state.exists) return state;
  }
  return { exists: false, path: '', value: '', writable: false };
}

function wifiSecurityEnabled(device = {}, base = '', password = {}) {
  const beacon = cleanText(getPathState(device, `${base}.BeaconType`).value).toLowerCase();
  const basicAuthentication = cleanText(getPathState(device, `${base}.BasicAuthenticationMode`).value).toLowerCase();
  const basicEncryption = cleanText(getPathState(device, `${base}.BasicEncryptionModes`).value).toLowerCase();
  const advancedSecurity = [
    getPathState(device, `${base}.WPAAuthenticationMode`).value,
    getPathState(device, `${base}.WPAEncryptionModes`).value,
    getPathState(device, `${base}.IEEE11iAuthenticationMode`).value,
    getPathState(device, `${base}.IEEE11iEncryptionModes`).value
  ].filter(Boolean).join(' ').toLowerCase();

  // Reused SSID slots often retain old WPA values. BeaconType is the effective
  // mode used by the CPE, so an explicit Basic/Open mode must win over stale keys.
  if (/wpa|11i/.test(beacon)) return true;
  if (/basic|none|open/.test(beacon)) return false;
  if (/open|none/.test(basicAuthentication) && (!basicEncryption || /none/.test(basicEncryption))) return false;
  if (/aes|tkip|wep/.test(basicEncryption) || /psk|wpa|11i|aes|tkip/.test(advancedSecurity)) return true;
  return Boolean(password.value);
}

function fallbackWifiNetworkFromVirtual(device = {}, band = '2.4G', ssidPath = '', indexes = []) {
  const virtualSsid = firstExistingParameter(device, [ssidPath]);
  if (!virtualSsid.value) return null;
  const candidates = indexes.map((index) => {
    if (genieAcsWifi.internalWlan(device, index)) return null;
    const base = wifiConfigBase(index);
    const enable = getPathState(device, `${base}.Enable`);
    const status = getPathState(device, `${base}.Status`);
    const clients = firstParameter(device, wifiClientCountCandidates(index));
    const hasConfig = getPathState(device, base).exists
      || enable.exists
      || status.exists
      || clients.path;
    if (!hasConfig) return null;
    const enabled = enable.exists
      ? truthyWifiValue(enable.value)
      : (status.exists ? truthyWifiValue(status.value) : true);
    return {
      index,
      base,
      enable,
      status,
      clients,
      enabled,
      score: (normalizeCount(clients.value) > 0 ? 20 : 0) + (enabled ? 10 : 0) + (enable.exists || status.exists ? 1 : 0)
    };
  }).filter(Boolean).sort((left, right) => right.score - left.score || left.index - right.index);
  const selected = candidates[0];
  if (!selected) return null;
  const password = readableWifiPasswordState(device, selected.index);
  let passwordParameter='',passwordWritable=false;
  try{passwordParameter=genieAcsWifi._internal.passwordParameter(selected.base,genieAcsWifi.wlanConfiguration(device,selected.index)||{},password.path);passwordWritable=true;}catch{}
  const securityValues = [
    getPathState(device, `${selected.base}.BeaconType`).value,
    getPathState(device, `${selected.base}.BasicAuthenticationMode`).value,
    getPathState(device, `${selected.base}.WPAAuthenticationMode`).value,
    getPathState(device, `${selected.base}.WPAEncryptionModes`).value,
    getPathState(device, `${selected.base}.IEEE11iAuthenticationMode`).value,
    getPathState(device, `${selected.base}.IEEE11iEncryptionModes`).value
  ].filter(Boolean);
  return {
    index: selected.index,
    band,
    label: `${band} - ${virtualSsid.value}`,
    ssid: virtualSsid.value,
    ssidParameter: `${selected.base}.SSID`,
    enableParameter: selected.enable.path || `${selected.base}.Enable`,
    password: password.value,
    passwordParameter,
    passwordWritable,
    securityText: securityValues.join(' / '),
    securityEnabled: wifiSecurityEnabled(device, selected.base, password),
    clients: normalizeCount(selected.clients.value),
    clientsParameter: selected.clients.path,
    status: selected.status.value || (selected.enabled ? 'Up' : 'Disabled'),
    enabled: selected.enabled,
    source: 'virtual'
  };
}

function normalizeWifiNetworks(device = {}) {
  const actualIndexes = Object.keys(device.InternetGatewayDevice?.LANDevice?.['1']?.WLANConfiguration || {}).filter(key => /^\d+$/.test(key)).map(Number);
  const rows = [...new Set([...WIFI_CONFIGURATION_INDEXES, ...actualIndexes])].sort((a, b) => a - b).map((index) => {
    if (genieAcsWifi.internalWlan(device, index)) return null;
    const base = wifiConfigBase(index);
    const ssid = getPathState(device, `${base}.SSID`);
    if (!ssid.value) return null;
    const enable = getPathState(device, `${base}.Enable`);
    const status = getPathState(device, `${base}.Status`);
    const enabled = enable.exists
      ? truthyWifiValue(enable.value)
      : (status.exists ? truthyWifiValue(status.value) : true);
    const password = readableWifiPasswordState(device, index);
    let passwordParameter='',passwordWritable=false;
    try{passwordParameter=genieAcsWifi._internal.passwordParameter(base,genieAcsWifi.wlanConfiguration(device,index)||{},password.path);passwordWritable=true;}catch{}
    const securityValues = [
      getPathState(device, `${base}.BeaconType`).value,
      getPathState(device, `${base}.BasicAuthenticationMode`).value,
      getPathState(device, `${base}.WPAAuthenticationMode`).value,
      getPathState(device, `${base}.WPAEncryptionModes`).value,
      getPathState(device, `${base}.IEEE11iAuthenticationMode`).value,
      getPathState(device, `${base}.IEEE11iEncryptionModes`).value
    ].filter(Boolean);
    const securityText = securityValues.join(' / ');
    const securityEnabled = wifiSecurityEnabled(device, base, password);
    const clients = firstParameter(device, wifiClientCountCandidates(index));
    const band = wifiBandForIndex(index, ssid.value, device);
    return {
      index,
      band,
      label: `${band} - ${ssid.value}`,
      ssid: ssid.value,
      ssidParameter: ssid.path,
      enableParameter: enable.path,
      password: securityEnabled ? password.value : '',
      passwordParameter,
      passwordWritable,
      securityText,
      securityEnabled,
      clients: normalizeCount(clients.value),
      clientsParameter: clients.path,
      status: status.value || (enabled ? 'Up' : 'Disabled'),
      enabled
    };
  }).filter(Boolean);
  const has24 = rows.some((row) => row.band === '2.4G');
  const has5 = rows.some((row) => row.band === '5G');
  const singleBand = isSingleBandWifiDevice(device);
  const fallbackRows = [
    has24 ? null : fallbackWifiNetworkFromVirtual(device, '2.4G', 'VirtualParameters.wifiSsid24', [1, 2, 3, 4]),
    (has5 || singleBand) ? null : fallbackWifiNetworkFromVirtual(device, '5G', 'VirtualParameters.wifiSsid5', [5, 6, 7, 8])
  ].filter(Boolean);
  return [...rows, ...fallbackRows].sort((left, right) => left.index - right.index);
}

function pathNode(source = {}, path = '') {
  if (!path) return null;
  return path.split('.').reduce((node, part) => {
    if (!node || typeof node !== 'object') return null;
    return node[part] || null;
  }, source);
}

function hostPrefixes(device = {}, basePath = '') {
  const prefixes = new Set();
  const node = pathNode(device, basePath);
  if (node && typeof node === 'object') {
    for (const key of Object.keys(node)) {
      if (/^\d+$/.test(String(key))) prefixes.add(`${basePath}.${key}`);
    }
  }
  const prefix = `${basePath}.`;
  for (const key of Object.keys(device || {})) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    const index = rest.split('.')[0];
    if (/^\d+$/.test(index)) prefixes.add(`${basePath}.${index}`);
  }
  return [...prefixes];
}

function parameterValue(device = {}, prefix = '', suffixes = []) {
  for (const suffix of suffixes) {
    const value = getPathValue(device, `${prefix}.${suffix}`);
    if (value) return value;
  }
  return '';
}

function falseyClientValue(value = '') {
  return ['0', 'false', 'no', 'off', 'down', 'inactive', 'disabled', 'offline'].includes(cleanText(value).toLowerCase());
}

function trueyClientValue(value = '') {
  return ['1', 'true', 'yes', 'on', 'up', 'active', 'enabled', 'online', 'authenticated'].includes(cleanText(value).toLowerCase());
}

function clientLooksActive(device = {}, prefix = '', defaultActive = true) {
  const value = [
    parameterValue(device, prefix, ['Active']),
    parameterValue(device, prefix, ['Enable']),
    parameterValue(device, prefix, ['Status']),
    parameterValue(device, prefix, ['AssociatedDeviceAuthenticationState'])
  ].find((item) => item !== '');
  if (!value) return defaultActive;
  if (falseyClientValue(value)) return false;
  if (trueyClientValue(value)) return true;
  return defaultActive;
}

function hostActiveValue(device = {}, prefix = '') {
  return [
    getPathValue(device, `${prefix}.Active`),
    getPathValue(device, `${prefix}.Enable`),
    getPathValue(device, `${prefix}.Status`)
  ].find((value) => value !== '' && value !== null && value !== undefined && typeof value !== 'object') || '';
}

function hostLooksActive(device = {}, prefix = '') {
  const value = hostActiveValue(device, prefix);
  if (value) {
    const normalized = cleanText(value).toLowerCase();
    return ['1', 'true', 'yes', 'on', 'up', 'active', 'enabled', 'online'].includes(normalized);
  }
  return Boolean(getPathValue(device, `${prefix}.IPAddress`) || getPathValue(device, `${prefix}.MACAddress`));
}

function hostInterfaceText(device = {}, prefix = '') {
  return [
    getPathValue(device, `${prefix}.Layer1Interface`),
    getPathValue(device, `${prefix}.Layer2Interface`),
    getPathValue(device, `${prefix}.InterfaceType`),
    getPathValue(device, `${prefix}.PhysAddress`),
    getPathValue(device, `${prefix}.ConnectionType`)
  ].filter(Boolean).join(' ').toLowerCase();
}

function hostLooksLan(device = {}, prefix = '') {
  const text = hostInterfaceText(device, prefix);
  if (/wifi|wi-fi|wlan|ssid|radio|wireless|802\.11/i.test(text)) return false;
  return /ethernet|lanethernet|eth|lan/i.test(text);
}

function hostLooksWifi(device = {}, prefix = '') {
  return /wifi|wi-fi|wlan|ssid|radio|wireless|802\.11/i.test(hostInterfaceText(device, prefix));
}

function lanHostSummary(device = {}) {
  const prefixes = [
    ...hostPrefixes(device, 'InternetGatewayDevice.LANDevice.1.Hosts.Host'),
    ...hostPrefixes(device, 'Device.Hosts.Host')
  ];
  const activePrefixes = prefixes.filter((prefix) => hostLooksActive(device, prefix));
  const lanPrefixes = activePrefixes.filter((prefix) => hostLooksLan(device, prefix));
  const wifiPrefixes = activePrefixes.filter((prefix) => hostLooksWifi(device, prefix));
  return {
    activeTotal: activePrefixes.length,
    lanTotal: lanPrefixes.length,
    classifiedTotal: lanPrefixes.length + wifiPrefixes.length
  };
}

function normalizeClientField(value = '') {
  const text = cleanText(value);
  return text && text !== '-' ? text : '';
}

function normalizeClientName(value = '') {
  const text = normalizeClientField(value);
  if (!text || /^(unknown|n\/?a|null|undefined|none|unnamed)$/i.test(text)) return '';
  return text;
}

function clientNameValue(device = {}, prefix = '', primarySuffixes = [], fallbackSuffixes = []) {
  const primary = normalizeClientName(parameterValue(device, prefix, primarySuffixes));
  if (primary) return primary;
  return normalizeClientName(parameterValue(device, prefix, fallbackSuffixes));
}

function normalizeClientMac(value = '') {
  const text = normalizeClientField(value);
  if (!text) return '';
  const normalized = text.toUpperCase().replace(/-/g, ':');
  return /[A-F0-9]{2}/i.test(normalized) ? normalized : '';
}

function connectedClientKey(row = {}) {
  const mac = normalizeClientMac(row.macAddress);
  if (mac) return `mac:${mac}`;
  const ip = cleanText(row.ipAddress);
  if (ip) return `ip:${ip}`;
  return `name:${cleanText(row.name)}:${cleanText(row.type)}`;
}

function wifiAssociatedPrefixes(device = {}, index = 1) {
  const prefixes = [
    ...hostPrefixes(device, `${wifiConfigBase(index)}.AssociatedDevice`),
    ...hostPrefixes(device, `Device.WiFi.AccessPoint.${index}.AssociatedDevice`)
  ];
  return [...new Set(prefixes)];
}

function wifiClientRows(device = {}, network = {}) {
  const band = network.band || wifiBandForIndex(network.index, network.ssid, device);
  return wifiAssociatedPrefixes(device, network.index)
    .map((prefix) => {
      const macAddress = parameterValue(device, prefix, [
        'AssociatedDeviceMACAddress',
        'MACAddress',
        'PhysAddress'
      ]);
      const ipAddress = parameterValue(device, prefix, [
        'AssociatedDeviceIPAddress',
        'IPAddress',
        'IPv4Address'
      ]);
      const name = clientNameValue(device, prefix, [
        'HostName',
        'Name',
        'AssociatedDeviceHostName',
        'AssociatedDeviceName',
        'ClientHostName',
        'DeviceName',
        'X_HW_HostName',
        'X_ZTE-COM_HostName'
      ], [
        'VendorClassID',
        'ClientID',
        'UserFriendlyName'
      ]);
      if (!macAddress && !ipAddress && !name) return null;
      if (!clientLooksActive(device, prefix, true)) return null;
      return {
        type: band,
        name: name || '-',
        ipAddress: ipAddress || '-',
        macAddress: macAddress || '-',
        source: 'wifi'
      };
    })
    .filter(Boolean);
}

function hostClientRows(device = {}) {
  const prefixes = [
    ...hostPrefixes(device, 'InternetGatewayDevice.LANDevice.1.Hosts.Host'),
    ...hostPrefixes(device, 'Device.Hosts.Host')
  ];
  return [...new Set(prefixes)]
    .map((prefix) => {
      if (!hostLooksActive(device, prefix)) return null;
      const macAddress = parameterValue(device, prefix, ['MACAddress', 'PhysAddress', 'Layer2Address']);
      const ipAddress = parameterValue(device, prefix, ['IPAddress', 'IPv4Address']);
      const name = clientNameValue(device, prefix, [
        'HostName',
        'Name',
        'Alias',
        'DeviceName',
        'ClientHostName',
        'X_HW_HostName',
        'X_ZTE-COM_HostName'
      ], [
        'VendorClassID',
        'ClientID',
        'UserFriendlyName'
      ]);
      if (!macAddress && !ipAddress && !name) return null;
      return {
        type: hostLooksLan(device, prefix) ? 'LAN' : 'HOST',
        name: name || '-',
        ipAddress: ipAddress || '-',
        macAddress: macAddress || '-',
        interfaceText: hostInterfaceText(device, prefix),
        source: 'host'
      };
    })
    .filter(Boolean);
}

function mergeClientRowFromHosts(row = {}, hostRows = []) {
  const rowMac = normalizeClientMac(row.macAddress);
  const rowIp = normalizeClientField(row.ipAddress);
  const host = hostRows.find((item) => rowMac && normalizeClientMac(item.macAddress) === rowMac)
    || hostRows.find((item) => rowIp && normalizeClientField(item.ipAddress) === rowIp);
  if (!host) return row;
  return {
    ...row,
    name: normalizeClientName(row.name) || normalizeClientName(host.name) || '-',
    ipAddress: normalizeClientField(row.ipAddress) || normalizeClientField(host.ipAddress) || '-',
    macAddress: normalizeClientField(row.macAddress) || normalizeClientField(host.macAddress) || '-'
  };
}

function hostWifiBand(row = {}, device = {}) {
  const text = cleanText(row.interfaceText).toLowerCase();
  if (/(^|[^0-9])5\s*g(?:hz)?([^0-9]|$)|5\s*ghz/.test(text)) return '5G';
  if (/2[.,]4\s*g(?:hz)?|2[.,]4\s*ghz/.test(text)) return '2.4G';
  const indexMatch = text.match(/(?:wlanconfiguration|accesspoint|ssid)[.\s/_-]*(\d+)/i);
  return wifiBandForIndex(indexMatch ? Number(indexMatch[1]) : 1, '', device);
}

function wifiIndexFromInterfaceText(value = '') {
  const match = cleanText(value).match(/(?:WLANConfiguration|AccessPoint|SSID)[.\s/_-]*(\d+)/i);
  return match ? Number(match[1]) : 0;
}

function hotspotWifiNetwork(network = {}) {
  return /(?:^|[\s._-])(hotspot|wifi\s*murah|wifimurah|voucher|free\s*wifi|wifi\s*gratis|public\s*wifi)(?:$|[\s._-])/i
    .test(cleanText(network.ssid));
}

function hostWifiClientRows(device = {}, hostRows = [], excludedIndexes = new Set()) {
  return hostRows
    .filter((row) => /wifi|wi-fi|wlan|ssid|radio|wireless|802\.11/i.test(row.interfaceText || ''))
    .filter((row) => !excludedIndexes.has(wifiIndexFromInterfaceText(row.interfaceText)))
    .map((row) => ({
      type: hostWifiBand(row, device),
      name: normalizeClientName(row.name) || '-',
      ipAddress: normalizeClientField(row.ipAddress) || '-',
      macAddress: normalizeClientField(row.macAddress) || '-',
      source: 'host-wifi'
    }));
}

function lanClientRows(device = {}, wifiRows = [], hostRows = hostClientRows(device)) {
  const wifiMacs = new Set(wifiRows.map((row) => normalizeClientMac(row.macAddress)).filter(Boolean));
  return hostRows
    .filter((row) => {
      const normalizedMac = normalizeClientMac(row.macAddress);
      if (normalizedMac && wifiMacs.has(normalizedMac)) return false;
      if (/wifi|wi-fi|wlan|ssid|radio|wireless|802\.11/i.test(row.interfaceText || '')) return false;
      // ZTE commonly omits Layer2Interface until Hosts.Host is refreshed.
      // An unclassified host must not be presented as wired LAN merely because
      // it has an IP or MAC address.
      return row.type === 'LAN';
    })
    .map((row) => ({
      type: 'LAN',
      name: row.name || '-',
      ipAddress: row.ipAddress || '-',
      macAddress: row.macAddress || '-',
      source: 'lan'
    }));
}

function uniqueClientRows(rows = []) {
  const seen = new Set();
  return rows.filter((row) => {
    const key = connectedClientKey(row);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function clientMatchesHost(row = {}, hostRows = []) {
  const mac = normalizeClientMac(row.macAddress);
  const ip = normalizeClientField(row.ipAddress);
  return hostRows.some((host) => (
    (mac && normalizeClientMac(host.macAddress) === mac)
    || (ip && normalizeClientField(host.ipAddress) === ip)
  ));
}

function limitedWifiRows(rows = [], expected = 0, hostRows = []) {
  const uniqueRows = uniqueClientRows(rows);
  const limit = Math.max(0, Number(expected || 0) || 0);
  if (!limit || uniqueRows.length <= limit) return uniqueRows;
  return uniqueRows
    .map((row, index) => ({ row, index, hostMatch: clientMatchesHost(row, hostRows) }))
    .sort((left, right) => Number(right.hostMatch) - Number(left.hostMatch) || left.index - right.index)
    .slice(0, limit)
    .map((item) => item.row);
}

function connectedClientSummary(device = {}, wifiNetworks = [], counts = {}) {
  const hasWifi5 = counts.hasWifi5 !== false;
  const hotspotIndexes = new Set(wifiNetworks.filter(hotspotWifiNetwork).map((network) => Number(network.index || 0)));
  const activeNetworks = wifiNetworks.filter((network) => (
    network.enabled !== false && !hotspotWifiNetwork(network) && (hasWifi5 || network.band !== '5G')
  ));
  const hostRows = hostClientRows(device);
  const associatedWifiRows = uniqueClientRows(activeNetworks.flatMap((network) => (
    limitedWifiRows(
      wifiClientRows(device, network).map((row) => mergeClientRowFromHosts(row, hostRows)),
      network.clients,
      hostRows
    )
  )));
  const hostWifiRows = hostWifiClientRows(device, hostRows, hotspotIndexes)
    .filter((row) => hasWifi5 || row.type !== '5G');
  const combinedWifiRows = uniqueClientRows([...associatedWifiRows, ...hostWifiRows]);
  const expected24 = Number(counts.wifi24 || 0);
  const expected5 = Number(counts.wifi5 || 0);
  const wifiRows = [
    ...limitedWifiRows(combinedWifiRows.filter((row) => row.type === '2.4G'), expected24, hostRows),
    ...limitedWifiRows(combinedWifiRows.filter((row) => row.type === '5G'), expected5, hostRows)
  ];
  const lanRows = uniqueClientRows(lanClientRows(device, wifiRows, hostRows));
  const rows24 = wifiRows.filter((row) => row.type === '2.4G');
  const rows5 = wifiRows.filter((row) => row.type === '5G');
  const expectedLan = Number(counts.lan || 0);
  const connectedClients = uniqueClientRows([...rows24, ...rows5, ...lanRows]);
  return {
    connectedClients,
    wifi24: Math.max(expected24, rows24.length),
    wifi5: Math.max(expected5, rows5.length),
    lan: Math.max(expectedLan, lanRows.length),
    total: Math.max(connectedClients.length, expected24 + expected5 + expectedLan)
  };
}

function safeTags(value = []) {
  if (!Array.isArray(value)) return [];
  return value.map(cleanText).filter(Boolean).slice(0, 8);
}

function normalizeSerialNumber(value) {
  const serial = cleanText(value);
  if (!/^[0-9a-f]{16}$/i.test(serial)) return serial;
  const vendor = Buffer.from(serial.slice(0, 8), 'hex').toString('latin1');
  return /^[A-Z]{4}$/.test(vendor) ? vendor + serial.slice(8).toUpperCase() : serial;
}

function normalizeDevice(device = {}, settings = {}) {
  const cfg = normalizeSettings(settings);
  const username = resolveUsernameParameter(device, cfg.usernameParameters);
  const pppIpAddress = firstIpParameter(device, pppIpParameterCandidates(username.path, {
    includeFallback: !username.path || isVirtualParameterPath(username.path)
  }));
  const rxPower = firstValidRxPowerParameter(device, cfg.rxPowerParameters);
  const temperature = firstParameter(device, cfg.temperatureParameters);
  const wanVlan = firstParameter(device, cfg.wanVlanParameters);
  const ssid24 = firstParameter(device, cfg.wifiSsidParameters);
  const ssid5 = firstParameter(device, cfg.wifi5gSsidParameters);
  const clients24 = firstParameter(device, cfg.wifiClientCountParameters);
  const clients5 = firstParameter(device, cfg.wifi5gClientCountParameters);
  const lanClientsParameter = firstParameter(device, cfg.lanClientCountParameters);
  const activeDevicesParameter = firstParameter(device, cfg.activeDeviceCountParameters);
  const lanHosts = lanHostSummary(device);
  const singleBandWifi = isSingleBandWifiDevice(device);
  const wifiNetworks = normalizeWifiNetworks(device);
  const activeWifiNetworks = wifiNetworks.filter((item) => item.enabled);
  const wifi24 = activeWifiNetworks.find((item) => item.band === '2.4G') || wifiNetworks.find((item) => item.band === '2.4G');
  const wifi5 = activeWifiNetworks.find((item) => item.band === '5G') || wifiNetworks.find((item) => item.band === '5G');
  const hasWifi24 = Boolean(wifi24?.ssid || ssid24.value);
  const hasWifi5 = !singleBandWifi && Boolean(wifi5?.ssid || ssid5.value);
  const wifiClients24 = wifiNetworks.length
    ? activeWifiNetworks.filter((item) => item.band === '2.4G').reduce((sum, item) => sum + item.clients, 0)
    : normalizeCount(clients24.value);
  const wifiClients5 = !hasWifi5
    ? 0
    : wifiNetworks.length
    ? activeWifiNetworks.filter((item) => item.band === '5G').reduce((sum, item) => sum + item.clients, 0)
    : normalizeCount(clients5.value);
  const explicitLanClients = normalizeCount(lanClientsParameter.value);
  const activeWifiClients = normalizeCount(activeDevicesParameter.value);
  const virtualLanCounter = cleanText(lanClientsParameter.path).startsWith('VirtualParameters.');
  const trustedExplicitLanClients = virtualLanCounter ? lanHosts.lanTotal : explicitLanClients;
  const lanClients = Math.max(trustedExplicitLanClients, lanHosts.lanTotal);
  const clientSummary = connectedClientSummary(device, wifiNetworks, {
    wifi24: wifiClients24,
    wifi5: wifiClients5,
    lan: lanClients,
    hasWifi5
  });
  const clientsTotal = Math.max(
    clientSummary.total,
    wifiClients24 + wifiClients5 + lanClients,
    activeWifiClients + lanClients
  );
  const rawSerial = cleanText(device._deviceId?._SerialNumber)
    || getPathValue(device, 'InternetGatewayDevice.DeviceInfo.SerialNumber')
    || getPathValue(device, 'Device.DeviceInfo.SerialNumber')
    || getPathValue(device, 'InternetGatewayDevice.DeviceInfo.X_HW_SerialNumber');
  const serial = normalizeSerialNumber(rawSerial);
  const productClass = cleanText(device._deviceId?._ProductClass)
    || getPathValue(device, 'InternetGatewayDevice.DeviceInfo.ProductClass')
    || getPathValue(device, 'Device.DeviceInfo.ProductClass');
  const manufacturer = getPathValue(device, 'InternetGatewayDevice.DeviceInfo.Manufacturer')
    || getPathValue(device, 'Device.DeviceInfo.Manufacturer')
    || cleanText(device._deviceId?._Manufacturer);
  const lastInform = cleanText(device._lastInform);
  const registered = cleanText(device._registered);
  const lastInformTime = Date.parse(lastInform);
  const now = Date.now();
  const online = Number.isFinite(lastInformTime) && lastInformTime <= now + 30000 && now - lastInformTime <= 15 * 60 * 1000;
  const clientUpdatedAt = clientSnapshotTimestamp(device);
  const tags = safeTags(device._tags);
  return {
    id: cleanText(device._id),
    tags,
    oui: cleanText(device._deviceId?._OUI),
    serialNumber: serial,
    rawSerialNumber: rawSerial,
    productClass,
    manufacturer,
    username: username.value,
    usernameParameter: username.path,
    usernameAmbiguous: username.ambiguous === true,
    ipAddress: pppIpAddress.value,
    ipAddressParameter: pppIpAddress.path,
    rxPower: rxPower.value,
    rxPowerValue: rxPowerNumber(rxPower.value, rxPower.path),
    rxPowerAt: rxPower.path ? rxPowerTimestamp(device, rxPower.path) : '',
    rxPowerText: normalizeRxPower(rxPower.value, rxPower.path),
    rxPowerParameter: rxPower.path,
    temperature: temperature.value,
    temperatureValue: temperatureNumber(temperature.value),
    temperatureText: normalizeTemperature(temperature.value) || '-',
    temperatureParameter: temperature.path,
    wanVlan: wanVlan.value,
    wanVlanParameter: wanVlan.path,
    ssid24: wifi24?.ssid || ssid24.value,
    ssid24Parameter: wifi24?.ssidParameter || ssid24.path,
    ssid5: singleBandWifi ? '' : (wifi5?.ssid || ssid5.value),
    ssid5Parameter: singleBandWifi ? '' : (wifi5?.ssidParameter || ssid5.path),
    hasWifi24,
    hasWifi5,
    wifiClients24,
    wifiClients24Parameter: wifi24?.clientsParameter || clients24.path,
    wifiClients5,
    wifiClients5Parameter: singleBandWifi ? '' : (wifi5?.clientsParameter || clients5.path),
    lanClients,
    lanClientsParameter: lanClientsParameter.path,
    activeWifiClients,
    activeWifiClientsParameter: activeDevicesParameter.path,
    hostClientsTotal: lanHosts.activeTotal,
    clientsTotal,
    wifiClientsTotal: clientsTotal,
    connectedClients: clientSummary.connectedClients,
    clientMeasuredCounts: liveClientCounters(device, wifiNetworks),
    clientDataUpdatedAt: clientUpdatedAt ? new Date(clientUpdatedAt).toISOString() : '',
    clientDataStale: !clientUpdatedAt || Date.now() - clientUpdatedAt > CLIENT_SNAPSHOT_MAX_AGE_MS,
    wifiNetworks,
    registered,
    lastInform,
    online,
    status: online ? 'online' : 'offline'
  };
}

function accurateClientDevice(device = null) {
  if (!device || typeof device !== 'object') return device;
  const rows = Array.isArray(device.connectedClients) ? device.connectedClients : [];
  const measured = device.clientMeasuredCounts || {};
  const wifiClients24 = Math.max(Number(measured.wifi24 || 0), rows.filter((row) => row.type === '2.4G').length);
  const wifiClients5 = device.hasWifi5 === false ? 0 : Math.max(Number(measured.wifi5 || 0), rows.filter((row) => row.type === '5G').length);
  const lanClients = Math.max(Number(measured.lan || 0), rows.filter((row) => row.type === 'LAN').length);
  const total = Math.max(rows.length, wifiClients24 + wifiClients5 + lanClients);
  return {
    ...device,
    wifiClients24,
    wifiClients5,
    lanClients,
    clientsTotal: total,
    wifiClientsTotal: total,
    clientDetailsIncomplete: total > rows.length,
    clientCountAccurate: true
  };
}

function recentPppState(device = {}, row = {}) {
  const usernamePath = cleanText(row.usernameParameter);
  if (!usernamePath || !usernamePath.endsWith('.Username')) {
    const username = cleanText(row.username);
    if (!username) return null;
    return {
      username,
      status: row.online ? 'Connected' : '',
      ip: row.ipAddress,
      vlan: null,
      source: usernamePath || 'normalized'
    };
  }
  const base = usernamePath.replace(/\.Username$/, '');
  const status = firstExistingParameter(device, [
    `${base}.ConnectionStatus`,
    `${base}.Status`
  ]).value;
  const vlanValue = firstExistingParameter(device, [
    'VirtualParameters.wanVlan',
    `${base}.X_HW_VLAN`,
    `${base}.X_ZTE-COM_VLANID`,
    `${base}.X_FH_VLANID`,
    `${base}.X_GC_VLANIDMark`,
    `${base}.X_GC_VLANID`,
    `${base}.X_CMCC_VLANIDMark`,
    `${base}.X_CMCC_VLANID`,
    `${base}.X_CT-COM_VLANID`,
    `${base}.X_CT-COM_VLANIDMark`,
    `${base}.VLANID`,
    `${base}.VLANIDMark`
  ]).value;
  const vlan = Number(vlanValue);
  return {
    username: row.username,
    status,
    ip: row.ipAddress,
    vlan: Number.isInteger(vlan) && vlan >= 1 && vlan <= 4094 ? vlan : null
  };
}

function recentPendingCandidate(device = {}, cfg = normalizeSettings({})) {
  const row = normalizeDevice(device, cfg);
  if (!row.registered) return null;
  const vendor = genieAcsWan.detectWanVendor(device);
  const pppoe = recentPppState(device, row);
  let wanPending = null;
  if (!pppoe || !cleanText(pppoe.username)) {
    wanPending = {
      code: 'no_wan_ppp',
      label: 'WAN PPP belum ada',
      pppoe: null
    };
  }
  if (!wanPending) return null;
  return {
    id: row.id,
    serialNumber: row.serialNumber,
    productClass: row.productClass,
    model: row.productClass,
    manufacturer: row.manufacturer,
    detectedVendor: vendor.label,
    tags: row.tags,
    registered: row.registered,
    lastInform: row.lastInform,
    wanPending,
    wanSummary: { pppoe }
  };
}

async function recentPendingDevices(settings = {}, options = {}) {
  const cfg = normalizeSettings(settings);
  const hours = Math.max(1, Math.min(720, Number(options.hours || 24) || 24));
  const limit = Math.max(1, Math.min(100, Number(options.limit || 100) || 100));
  const scanLimit = Math.max(limit, Math.min(300, limit * 3));
  const checkedAt = new Date().toISOString();
  const minimumRegisteredAt = Date.now() - (hours * 60 * 60 * 1000);
  const rawRows = await cachedDeviceRows(
    cfg,
    {},
    recentPendingProjection(cfg),
    options.refresh === true,
    {
      sort: JSON.stringify({ _registered: -1 }),
      limit: String(scanLimit)
    }
  );
  const devices = (Array.isArray(rawRows) ? rawRows : [])
    .map((device) => recentPendingCandidate(device, cfg))
    .filter((device) => device && Date.parse(device.registered) >= minimumRegisteredAt)
    .slice(0, limit);
  return {
    ok: true,
    devices,
    summary: {
      total: devices.length,
      hours,
      scanned: Array.isArray(rawRows) ? rawRows.length : 0
    },
    checkedAt
  };
}

function searchQuery(search = '') {
  const text = cleanText(search);
  if (!text) return {};
  if (text.length < 3) return { _id: { $in: [] } };
  const matcher = { $regex: text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  return {
    $or: [
      { _id: matcher },
      { _tags: matcher },
      { '_deviceId._SerialNumber': matcher },
      { '_deviceId._ProductClass': matcher },
      { 'InternetGatewayDevice.DeviceInfo.SerialNumber._value': matcher },
      { 'InternetGatewayDevice.DeviceInfo.X_HW_SerialNumber._value': matcher },
      { 'VirtualParameters.getSerialNumber._value': matcher },
      { 'Device.DeviceInfo.SerialNumber._value': matcher },
      { 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID._value': matcher },
      { 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.2.SSID._value': matcher },
      { 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.3.SSID._value': matcher },
      { 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.4.SSID._value': matcher },
      { 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.SSID._value': matcher },
      { 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.6.SSID._value': matcher },
      { 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.7.SSID._value': matcher },
      { 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.8.SSID._value': matcher },
      { 'Device.WiFi.SSID.1.SSID._value': matcher },
      { 'Device.WiFi.SSID.2.SSID._value': matcher },
      { 'Device.WiFi.SSID.5.SSID._value': matcher },
      { 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.Username._value': matcher },
      { 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.Username._value': matcher },
      { 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.2.Username._value': matcher },
      { 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.3.WANPPPConnection.1.Username._value': matcher },
      { 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.4.WANPPPConnection.1.Username._value': matcher },
      { 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.ExternalIPAddress._value': matcher },
      { 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.2.ExternalIPAddress._value': matcher },
      { 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.ExternalIPAddress._value': matcher },
      { 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.3.WANPPPConnection.1.ExternalIPAddress._value': matcher },
      { 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.4.WANPPPConnection.1.ExternalIPAddress._value': matcher },
      { 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANIPConnection.1.ExternalIPAddress._value': matcher },
      { 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANIPConnection.1.ExternalIPAddress._value': matcher },
      { 'Device.PPP.Interface.1.IPCP.LocalIPAddress._value': matcher },
      { 'Device.IP.Interface.1.IPv4Address.1.IPAddress._value': matcher },
      { 'Device.IP.Interface.2.IPv4Address.1.IPAddress._value': matcher },
      ...DEFAULT_USERNAME_PARAMETERS.map(path => ({ [path + '._value']: matcher }))
    ]
  };
}

function usernameSuffixExclusionQuery(cfg = normalizeSettings({})) {
  const suffixes = Array.isArray(cfg.excludeUsernameSuffixes) ? cfg.excludeUsernameSuffixes.map(cleanText).filter(Boolean) : [];
  const paths = (Array.isArray(cfg.usernameParameters) ? cfg.usernameParameters.map(cleanText).filter(Boolean) : [])
    .sort((left, right) => {
      const leftVirtual = left.startsWith('VirtualParameters.');
      const rightVirtual = right.startsWith('VirtualParameters.');
      if (leftVirtual === rightVirtual) return 0;
      return leftVirtual ? 1 : -1;
    });
  if (!suffixes.length || !paths.length) return {};
  const escapedSuffixes = suffixes.map((suffix) => suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return {
    $nor: paths.flatMap((path) => escapedSuffixes.map((suffix) => ({
      [`${path}._value`]: { $regex: `${suffix}$`, $options: 'i' }
    })))
  };
}

function filterRowsByNas(rows = [], selectedNas = 'all') {
  const selected = cleanText(selectedNas).toLowerCase();
  if (!selected || selected === 'all') return rows;
  return rows.filter((row) => [row.nasId, row.nasName, row.nasIpAddress]
    .some((value) => cleanText(value).toLowerCase() === selected));
}

function recentlyInformed(row = {}, now = Date.now()) {
  const lastInformTime = Date.parse(row.lastInform || '');
  return Number.isFinite(lastInformTime) && now - lastInformTime <= VIRTUAL_PARAMETER_AUTO_REFRESH_RECENT_MS;
}

function needsVirtualParameterRefresh(row = {}) {
  if (!cleanText(row.id)) return false;
  const missingTemperature = row.temperatureValue === null
    || row.temperatureValue === undefined
    || row.temperatureValue === ''
    || !Number.isFinite(Number(row.temperatureValue));
  const rxPowerValue = Number(row.rxPowerValue);
  const missingRxPower = row.rxPowerValue === null
    || row.rxPowerValue === undefined
    || row.rxPowerValue === ''
    || !Number.isFinite(rxPowerValue)
    || rxPowerValue >= 0
    || rxPowerValue < -60;
  return missingTemperature || missingRxPower;
}

function pruneVirtualParameterRefreshCooldown(now = Date.now()) {
  for (const [deviceId, expiresAt] of virtualParameterRefreshCooldown.entries()) {
    if (!Number.isFinite(Number(expiresAt)) || Number(expiresAt) <= now) {
      virtualParameterRefreshCooldown.delete(deviceId);
    }
  }
}

function queueVirtualParameterAutoRefresh(settings = {}, rows = [], options = {}) {
  if (options.refresh !== true || options.identityRead===true) return { queued: 0, eligible: 0 };
  const now = Date.now();
  pruneVirtualParameterRefreshCooldown(now);
  const candidates = (Array.isArray(rows) ? rows : [])
    .filter((row) => needsVirtualParameterRefresh(row) && recentlyInformed(row, now))
    .filter((row) => !virtualParameterRefreshCooldown.has(row.id));
  const selected = candidates.slice(0, VIRTUAL_PARAMETER_AUTO_REFRESH_LIMIT);
  for (const row of selected) {
    virtualParameterRefreshCooldown.set(row.id, now + VIRTUAL_PARAMETER_AUTO_REFRESH_COOLDOWN_MS);
  }
  if (selected.length) {
    Promise.allSettled(selected.map((row) => refreshDevice(settings, row.id)))
      .finally(() => clearDeviceListCache());
  }
  return {
    queued: selected.length,
    eligible: candidates.length
  };
}

async function listDevices(settings = {}, options = {}) {
  const cfg = normalizeSettings(settings);
  const search = cleanText(options.search || '');
  const query = searchQuery(search);
  const status = cleanText(options.status || 'all').toLowerCase();
  const redaman = cleanText(options.redaman || 'all').toLowerCase();
  const page = Math.max(1, Number(options.page || 1) || 1);
  const requestedLimit = cleanText(options.limit).toLowerCase() === 'all'
    ? Number.MAX_SAFE_INTEGER
    : Number(options.limit || 10) || 10;
  const limit = requestedLimit >= 1000000
    ? Number.MAX_SAFE_INTEGER
    : Math.max(1, Math.min(100, requestedLimit));
  const sourcePagination = options.sourcePagination === true
    && !search
    && status === 'all'
    && redaman === 'all'
    && limit !== Number.MAX_SAFE_INTEGER;
  if (sourcePagination) {
    try {
      const sourceQuery = usernameSuffixExclusionQuery(cfg);
      const summaryRawRows = await cachedDeviceRows(
        cfg,
        sourceQuery,
        deviceSummaryProjection(cfg),
        options.refresh === true,
        { sort: JSON.stringify({ _registered: -1 }) }
      );
      const summaryRows = (Array.isArray(summaryRawRows) ? summaryRawRows : [])
        .map((device) => normalizeDevice(device, cfg))
        .filter((row) => !rowExcludedByUsernameSuffix(row, cfg.excludeUsernameSuffixes));
      const total = summaryRows.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const currentPage = Math.min(page, totalPages);
      const rawRows = await cachedDeviceRows(
        cfg,
        sourceQuery,
        deviceListProjection(cfg),
        options.refresh === true,
        {
          sort: JSON.stringify({ _registered: -1 }),
          skip: String((currentPage - 1) * limit),
          limit: String(limit)
        }
      );
      const rows = (Array.isArray(rawRows) ? rawRows : [])
        .map((device) => normalizeDevice(device, cfg))
        .filter((row) => !rowExcludedByUsernameSuffix(row, cfg.excludeUsernameSuffixes));
      const autoRefresh = queueVirtualParameterAutoRefresh(settings, rows, options);
      const rxValues = summaryRows
        .map((row) => row.rxPowerValue)
        .filter((value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)));
      const rxAverage = rxValues.length
        ? rxValues.reduce((sum, value) => sum + Number(value), 0) / rxValues.length
        : null;
      return {
        ok: true,
        enabled: cfg.enabled,
        configured: configured(cfg),
        baseUrl: cfg.baseUrl,
        rows,
        summary: {
          total,
          online: summaryRows.filter((row) => row.online).length,
          offline: summaryRows.filter((row) => !row.online).length,
          filtered: total,
          redamanCount: rxValues.length,
          redamanHighCount: highRedamanCount(rxValues),
          redamanGoodCount: rxValues.filter((value) => redamanQuality(value) === 'good').length,
          redamanNormalCount: rxValues.filter((value) => redamanQuality(value) === 'normal').length,
          redamanHighThreshold: HIGH_REDAMAN_THRESHOLD_DBM,
          redamanHighThresholdText: rxPowerSummaryText(HIGH_REDAMAN_THRESHOLD_DBM),
          redamanAverage: rxAverage,
          redamanAverageText: rxPowerSummaryText(rxAverage)
        },
        autoRefresh,
        pagination: {
          page: currentPage,
          limit,
          total,
          totalPages,
          hasPrev: currentPage > 1,
          hasNext: currentPage < totalPages
        }
      };
    } catch {
      clearDeviceListCache();
    }
  }
  const rawRows = await cachedDeviceRows(
    cfg,
    query,
    deviceListProjection(cfg),
    options.refresh === true,
    search.length >= 3 ? {
      sort: JSON.stringify({ _registered: -1 }),
      limit: '20'
    } : {}
  );
  const rows = (Array.isArray(rawRows) ? rawRows.map((device) => normalizeDevice(device, cfg)) : [])
    .filter((row) => !rowExcludedByUsernameSuffix(row, cfg.excludeUsernameSuffixes));
  const filteredRows = rows.filter((row) => {
    const statusMatch = ['online', 'offline'].includes(status) ? row.status === status : true;
    const redamanMatch = ['good', 'normal', 'high'].includes(redaman)
      ? redamanQuality(row.rxPowerValue) === redaman
      : true;
    return statusMatch && redamanMatch;
  });
  const rxValues = rows
    .map((row) => row.rxPowerValue)
    .filter((value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)));
  const rxAverage = rxValues.length
    ? rxValues.reduce((sum, value) => sum + Number(value), 0) / rxValues.length
    : null;
  const redamanHighCount = highRedamanCount(rxValues);
  const total = filteredRows.length;
  const totalPages = limit === Number.MAX_SAFE_INTEGER ? 1 : Math.max(1, Math.ceil(total / limit));
  const currentPage = Math.min(page, totalPages);
  const offset = limit === Number.MAX_SAFE_INTEGER ? 0 : (currentPage - 1) * limit;
  const responseRows = limit === Number.MAX_SAFE_INTEGER ? filteredRows : filteredRows.slice(offset, offset + limit);
  const autoRefresh = queueVirtualParameterAutoRefresh(settings, responseRows, options);
  return {
    ok: true,
    enabled: cfg.enabled,
    configured: configured(cfg),
    baseUrl: cfg.baseUrl,
    rows: responseRows,
    summary: {
      total: rows.length,
      online: rows.filter((row) => row.online).length,
      offline: rows.filter((row) => !row.online).length,
      filtered: filteredRows.length,
      redamanCount: rxValues.length,
      redamanHighCount,
      redamanGoodCount: rxValues.filter((value) => redamanQuality(value) === 'good').length,
      redamanNormalCount: rxValues.filter((value) => redamanQuality(value) === 'normal').length,
      redamanHighThreshold: HIGH_REDAMAN_THRESHOLD_DBM,
      redamanHighThresholdText: rxPowerSummaryText(HIGH_REDAMAN_THRESHOLD_DBM),
      redamanAverage: rxAverage,
      redamanAverageText: rxPowerSummaryText(rxAverage)
    },
    autoRefresh,
    pagination: {
      page: currentPage,
      limit,
      total,
      totalPages,
      hasPrev: currentPage > 1,
      hasNext: currentPage < totalPages
    }
  };
}

async function getDevice(settings = {}, deviceId = '', options = {}) {
  const cfg = normalizeSettings(settings);
  const rows = await cachedDeviceRows(cfg, { _id: cleanText(deviceId) }, '', options.refresh === true);
  const device = Array.isArray(rows) ? rows[0] : null;
  return device ? normalizeDevice(device, cfg) : null;
}

function clientSnapshotTimestamp(raw = {}) {
  let latest = 0;
  const visit = (node, path = '') => {
    if (!node || typeof node !== 'object') return;
    const evidence = /\.Hosts\.Host\.\d+\.(Active|Enable|Status)$/.test(path)
      || /\.(TotalAssociations|AssociatedDeviceNumberOfEntries|WLAN_AssociatedDeviceNumberOfEntries)$/.test(path)
      || /\.AssociatedDevice(?:\.\d+)?(?:\.(?:Active|AssociatedDeviceAuthenticationState|MACAddress|AssociatedDeviceMACAddress))?$/.test(path);
    if (evidence && (Object.hasOwn(node, '_value') || node._object === true)) latest = Math.max(latest, Date.parse(node._timestamp) || 0);
    for (const [key, value] of Object.entries(node)) if (!key.startsWith('_')) visit(value, path ? `${path}.${key}` : key);
  };
  visit(raw.InternetGatewayDevice?.LANDevice?.['1'], 'InternetGatewayDevice.LANDevice.1');
  visit(raw.Device?.WiFi, 'Device.WiFi');
  visit(raw.Device?.Hosts, 'Device.Hosts');
  return latest;
}

function liveClientCounters(raw = {}, networks = []) {
  const counts = { wifi24: 0, wifi5: 0, lan: 0 };
  const recentCount = path => {
    const node = pathNode(raw, path);
    if (!node || !Object.hasOwn(node, '_value') || Date.now() - (Date.parse(node._timestamp) || 0) > CLIENT_SNAPSHOT_MAX_AGE_MS) return null;
    return normalizeCount(node._value);
  };
  for (const network of networks) {
    if (network.enabled === false || hotspotWifiNetwork(network)) continue;
    const count = recentCount(network.clientsParameter);
    if (count !== null) counts[network.band === '5G' ? 'wifi5' : 'wifi24'] += count;
  }
  for (const index of Object.keys(raw.InternetGatewayDevice?.LANDevice?.['1']?.LANEthernetInterfaceConfig || {})) {
    if (/^\d+$/.test(index)) counts.lan += recentCount(`InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.${index}.AssociatedDeviceNumberOfEntries`) || 0;
  }
  return counts;
}

function clientRefreshParameterNames(raw = {}) {
  const names = new Set();
  const model = cleanText(raw._deviceId?._ProductClass);
  const add = path => { if (pathNode(raw, path)) names.add(path); };
  if (!/FL327D/i.test(model)) add('InternetGatewayDevice.LANDevice.1.Hosts.Host');
  add('Device.Hosts.Host');
  for (const index of Object.keys(raw.InternetGatewayDevice?.LANDevice?.['1']?.LANEthernetInterfaceConfig || {})) {
    if (/^\d+$/.test(index)) add(`InternetGatewayDevice.LANDevice.1.LANEthernetInterfaceConfig.${index}.AssociatedDeviceNumberOfEntries`);
  }
  for (const index of Object.keys(raw.InternetGatewayDevice?.LANDevice?.['1']?.WLANConfiguration || {})) {
    if (!/^\d+$/.test(index) || genieAcsWifi.internalWlan(raw, index)) continue;
    const base = wifiConfigBase(index);
    for (const key of ['SSID', 'Enable', 'Status', 'Name', 'Standard', 'X_HW_RFBand', 'Channel', 'TotalAssociations', 'AssociatedDeviceNumberOfEntries', 'WLAN_AssociatedDeviceNumberOfEntries', 'AssociatedDevice']) add(`${base}.${key}`);
  }
  for (const index of Object.keys(raw.Device?.WiFi?.AccessPoint || {})) {
    if (!/^\d+$/.test(index)) continue;
    for (const key of ['Enable', 'Status', 'AssociatedDeviceNumberOfEntries', 'AssociatedDevice']) add(`Device.WiFi.AccessPoint.${index}.${key}`);
  }
  return [...names];
}

function queueClientRefresh(settings = {}, deviceId = '', raw = {}) {
  const cfg = normalizeSettings(settings);
  const key = `${deviceCacheScope(cfg)}${deviceId}`;
  const previous = clientDetailRefreshes.get(key);
  if (previous?.operation || previous?.expiresAt > Date.now()) return previous || null;
  const lastInform = Date.parse(raw._lastInform || '');
  if (!Number.isFinite(lastInform) || Date.now() - lastInform > CLIENT_SNAPSHOT_MAX_AGE_MS || clientRefreshQueue.length >= 24) return null;
  const parameterNames = clientRefreshParameterNames(raw);
  if (!parameterNames.length) return null;
  for (const [id, entry] of clientDetailRefreshes) if (!entry.operation && entry.expiresAt <= Date.now()) clientDetailRefreshes.delete(id);
  if (clientDetailRefreshes.size >= CLIENT_COUNT_CACHE_MAX) return null;
  let finish;
  const entry = { expiresAt: Date.now() + Math.max(120000, CLIENT_DETAIL_REFRESH_TTL_MS), verified: false, operation: new Promise(resolve => { finish = resolve; }) };
  clientDetailRefreshes.set(key, entry);
  clientRefreshQueue.push(async () => {
    const started = Date.now();
    try {
      await task(cfg, deviceId, { name: 'getParameterValues', parameterNames, expiry: 120 });
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const fresh = await getRawDevice(cfg, deviceId, { refresh: true });
        if (clientSnapshotTimestamp(fresh || {}) >= started - 1000) { entry.verified = true; break; }
        await delay(400);
      }
    } catch {
      entry.expiresAt = Date.now() + 300000;
    } finally {
      clientCountCache.delete(key);
      entry.operation = null;
      finish();
    }
  });
  const pump = () => {
    while (clientRefreshRunning < 2 && clientRefreshQueue.length) {
      const run = clientRefreshQueue.shift();
      clientRefreshRunning += 1;
      void run().finally(() => { clientRefreshRunning -= 1; pump(); });
    }
  };
  pump();
  return entry;
}

async function getClientDevice(settings = {}, deviceId = '', options = {}) {
  // Client details open from the last Inform snapshot immediately; bounded reads refresh stale measurements separately.
  const cfg = normalizeSettings(settings), cleanId = cleanText(deviceId);
  if (!cleanId) throw new Error('ID perangkat GenieACS tidak tersedia');
  const raw = await getRawDevice(cfg, cleanId, { refresh: false });
  if (!raw) return null;
  const device = accurateClientDevice(normalizeDevice(raw, cfg));
  const refresh = options.refresh === true ? queueClientRefresh(cfg, cleanId, raw) : clientDetailRefreshes.get(`${deviceCacheScope(cfg)}${cleanId}`);
  return { ...device, clientRefreshPending: Boolean(refresh?.operation) };
}

function pruneClientCountCache(now = Date.now()) {
  for (const [key, entry] of clientCountCache.entries()) {
    if (Number(entry?.expiresAt || 0) <= now) clientCountCache.delete(key);
  }
  while (clientCountCache.size > CLIENT_COUNT_CACHE_MAX) {
    clientCountCache.delete(clientCountCache.keys().next().value);
  }
}

function clientCountPayload(device = {}) {
  const accurate = accurateClientDevice(device) || {};
  return {
    id: cleanText(accurate.id),
    total: Number(accurate.clientsTotal || 0),
    wifi24: Number(accurate.wifiClients24 || 0),
    wifi5: Number(accurate.wifiClients5 || 0),
    lan: Number(accurate.lanClients || 0),
    hasWifi5: accurate.hasWifi5 === true
  };
}

async function getClientCounts(settings = {}, deviceIds = [], options = {}) {
  const cfg = normalizeSettings(settings);
  const ids = [...new Set((Array.isArray(deviceIds) ? deviceIds : [])
    .map(cleanText)
    .filter(Boolean))].slice(0, 100);
  if (!ids.length) return [];
  const now = Date.now();
  pruneClientCountCache(now);
  const results = new Map();
  const denied = new Set();
  const missing = [];
  for (const id of ids) {
    const key = `${deviceCacheScope(cfg)}${id}`;
    const cached = options.refresh === true ? null : clientCountCache.get(key);
    if (cached?.expiresAt > now) {
      if (!options.authorizeDevice || await options.authorizeDevice(cached.identity || { id })) results.set(id, cached.value);
    }
    else missing.push(id);
  }
  if (missing.length) {
    const rawRows = await requestProjectedRows(
      cfg,
      { _id: { $in: missing } },
      clientCountProjection()
    );
    for (const raw of Array.isArray(rawRows) ? rawRows : []) {
      const device = normalizeDevice(raw, cfg);
      if (options.authorizeDevice && !await options.authorizeDevice(device)) { denied.add(device.id); continue; }
      const refresh = device.clientDataStale ? queueClientRefresh(cfg, device.id, raw) : null;
      const value = { ...clientCountPayload(device), known: !device.clientDataStale && device.online,
        pending: Boolean(refresh?.operation), updatedAt: device.clientDataUpdatedAt, online: device.online };
      if (!value.known) value.total = null;
      if (!value.id) continue;
      results.set(value.id, value);
      clientCountCache.set(`${deviceCacheScope(cfg)}${value.id}`, {
        expiresAt: Date.now() + CLIENT_COUNT_CACHE_TTL_MS,
        identity: { id: device.id, username: device.username, serialNumber: device.serialNumber, tags: device.tags, nasId: device.nasId, nasName: device.nasName, nasIpAddress: device.nasIpAddress },
        value
      });
    }
    for (const id of missing) {
      if (results.has(id) || denied.has(id)) continue;
      const value = { id, total: null, wifi24: 0, wifi5: 0, lan: 0, hasWifi5: false, known: false, pending: false };
      results.set(id, value);
      clientCountCache.set(`${deviceCacheScope(cfg)}${id}`, {
        expiresAt: Date.now() + Math.min(5000, CLIENT_COUNT_CACHE_TTL_MS),
        value
      });
    }
    pruneClientCountCache();
  }
  return ids.map((id) => results.get(id)).filter(Boolean);
}

async function getRawDevice(settings = {}, deviceId = '', options = {}) {
  const cfg = normalizeSettings(settings);
  const cleanId = cleanText(deviceId);
  if (!cleanId) throw new Error('ID perangkat GenieACS tidak tersedia');
  const rows = await cachedDeviceRows(cfg, { _id: cleanId }, '', options.refresh === true);
  const device = Array.isArray(rows) ? rows[0] : null;
  return device ? cloneJson(device) : null;
}

async function onuWanAddresses(settings = {}, serialNumber = '') {
  const cfg=normalizeSettings(settings),sn=normalizeSerialNumber(serialNumber);
  if(!configured(cfg)||!/^[A-Z0-9]{12}$/.test(sn))return[];
  const values=[sn];if(/^[A-Z]{4}[A-F0-9]{8}$/.test(sn))values.push(Buffer.from(sn.slice(0,4),'ascii').toString('hex').toUpperCase()+sn.slice(4));
  const expression='^(?:'+values.join('|')+')$',query={$or:['_deviceId._SerialNumber','InternetGatewayDevice.DeviceInfo.SerialNumber._value','Device.DeviceInfo.SerialNumber._value'].map(path=>({[path]:{$regex:expression,$options:'i'}}))};
  const raw=await requestJson(cfg,'/devices/',{timeoutMs:2500,maxResponseBytes:512*1024,query:{query:JSON.stringify(query),projection:'_id,_deviceId,_lastInform,InternetGatewayDevice.DeviceInfo.SerialNumber,Device.DeviceInfo.SerialNumber,InternetGatewayDevice.WANDevice',limit:'3'}});
  if(!Array.isArray(raw)||raw.length!==1)return[];
  const device=raw[0],actual=normalizeSerialNumber(device._deviceId?._SerialNumber||getPathValue(device,'InternetGatewayDevice.DeviceInfo.SerialNumber')||getPathValue(device,'Device.DeviceInfo.SerialNumber'));
  if(actual!==sn)return[];
  const now=Date.now(),inform=Date.parse(device._lastInform||'');
  return genieAcsWan.summarizeWanConnections(device).rows.map(row=>{
    const path=row.basePath+'.ExternalIPAddress',node=path.split('.').reduce((value,key)=>value?.[key],device),ip=cleanText(getPathValue(device,path)),at=Date.parse(node?._timestamp||'');
    return{deviceId:device._id,serialNumber:actual,targetWan:row.basePath,deleteRevision:row.deleteRevision,deletable:row.deletable,editable:row.editable||row.bindingEditable,deleteReason:row.deleteReason,protected:row.protected,label:row.label,vlan:row.vlan,mode:row.objectType==='WANPPPConnection'?'pppoe':row.addressingType?.toLowerCase()==='static'?'static':'dhcp',ip:require('node:net').isIP(ip)===4&&ip!=='0.0.0.0'?ip:'',status:row.status,service:row.serviceList,checkedAt:node?._timestamp||'',fresh:/^(?:connected|up)$/i.test(String(row.status).trim())&&Number.isFinite(inform)&&Number.isFinite(at)&&inform<=now+30000&&at<=now+30000&&now-inform<300000&&now-at<300000};
  });
}

async function getWanConfiguration(settings = {}, deviceId = '', options = {}) {
  const raw = await getRawDevice(settings, deviceId, { refresh: options.refresh === true });
  if (!raw) throw new Error('Perangkat GenieACS tidak ditemukan');
  const summary = genieAcsWan.summarizeWanConnections(raw, options.preferredUsername || '');
  return {
    ok: true,
    deviceId: cleanText(deviceId),
    vendor: summary.vendor,
    bridgeTarget: genieAcsWan.bridgeTarget(raw, summary.vendor),
    rows: summary.rows,
    primary: summary.primary,
    management: summary.management,
    defaultTargetId: genieAcsWan.defaultWanTarget(summary)?.id || 'new',
    defaultTargetIds: {
      pppoe: genieAcsWan.defaultWanTarget(summary, 'pppoe')?.id || 'new',
      bridge: genieAcsWan.defaultWanTarget(summary, 'bridge')?.id || 'new',
      ip: summary.rows.find((row) => row.mode === 'ip' && row.bindingEditable)?.id || 'new'
    },
    bindings: genieAcsWan.availableWanBindings(raw)
  };
}

async function getWifiConfiguration(settings = {}, deviceId = '', options = {}) {
  let raw = await getRawDevice(settings, deviceId, { refresh: options.refresh === true });
  if (!raw) throw new Error('Perangkat GenieACS tidak ditemukan');
  if (options.refresh === true) {
    raw = await confirmedWifiState(settings, deviceId, raw);
  }
  const normalized = normalizeDevice(raw, normalizeSettings(settings));
  const wanSummary = genieAcsWan.summarizeWanConnections(raw, options.preferredUsername || normalized.username || '');
  return {
    ok: true,
    deviceId: cleanText(deviceId),
    vendor: wanSummary.vendor,
    networks: normalized.wifiNetworks || [],
    addSsid: genieAcsWifi.addSsidOptions(raw),
    wanOptions: wanSummary.rows.filter((row) => row.editable || row.bindingEditable).map((row) => ({
      id: row.id,
      label: row.label,
      mode: row.mode,
      vlan: row.vlan,
      username: row.username,
      bindings: row.bindings,
      primary: row.primary === true,
      bindingOnly: row.editable !== true && row.bindingEditable === true
    }))
  };
}

function cleanComparable(value = '') {
  return cleanText(value).toLowerCase();
}

function activeIpScore(value = '') {
  const ip = cleanText(value);
  if (!ip || ip === '0.0.0.0' || ip === '::') return 0;
  return validIpv4(ip) ? 90 : 35;
}

function timeScore(value = '', maxScore = 140) {
  const timestamp = Date.parse(cleanText(value));
  if (!Number.isFinite(timestamp)) return 0;
  const ageMinutes = Math.max(0, (Date.now() - timestamp) / 60000);
  if (ageMinutes <= 15) return maxScore;
  if (ageMinutes <= 60) return Math.round(maxScore * 0.78);
  if (ageMinutes <= 360) return Math.round(maxScore * 0.55);
  if (ageMinutes <= 1440) return Math.round(maxScore * 0.35);
  if (ageMinutes <= 10080) return Math.round(maxScore * 0.12);
  return 1;
}

function rowNasMatches(row = {}, aliases = []) {
  const values = [
    row.nasId,
    row.nasName,
    row.nasIpAddress,
    ...(Array.isArray(row.tags) ? row.tags : [])
  ].map(cleanComparable).filter(Boolean);
  if (!values.length || !aliases.length) return false;
  return aliases.some((alias) => values.includes(cleanComparable(alias)));
}

function deviceCandidateScore(row = {}, options = {}) {
  const username = cleanComparable(options.username);
  const boundIds = (Array.isArray(options.boundDeviceIds) ? options.boundDeviceIds : [])
    .map(cleanComparable)
    .filter(Boolean);
  const boundSerials = (Array.isArray(options.boundSerialNumbers) ? options.boundSerialNumbers : [])
    .map(value => cleanComparable(normalizeSerialNumber(value)))
    .filter(Boolean);
  const nasAliases = Array.isArray(options.nasAliases) ? options.nasAliases : [];
  const rowId = cleanComparable(row.id);
  const rowSerial = cleanComparable(normalizeSerialNumber(row.serialNumber));
  const rowUsername = cleanComparable(row.username);

  let score = 0;
  const reasons = [];
  if (username && rowUsername === username) {
    score += 520;
    reasons.push('username-exact');
  } else if (username && rowUsername && rowUsername.includes(username)) {
    score += 130;
    reasons.push('username-partial');
  }
  if (row.online) {
    score += 260;
    reasons.push('online');
  }
  const lastInformScore = timeScore(row.lastInform, 150);
  if (lastInformScore) {
    score += lastInformScore;
    reasons.push('last-inform');
  }
  const ipScore = activeIpScore(row.ipAddress || row.pppoeIpAddress || row.framedIpAddress);
  if (ipScore) {
    score += ipScore;
    reasons.push('pppoe-ip');
  }
  if (rowNasMatches(row, nasAliases)) {
    score += 90;
    reasons.push('nas-match');
  }
  if (boundIds.includes(rowId)) {
    score += row.online ? 180 : 30;
    reasons.push('bound-device');
  }
  if (boundSerials.includes(rowSerial)) {
    score += row.online ? 160 : 25;
    reasons.push('bound-serial');
  }
  score += timeScore(row.registered, 40);
  return { score, reasons };
}

function sortDeviceCandidates(left = {}, right = {}) {
  if (right._matchScore !== left._matchScore) return right._matchScore - left._matchScore;
  if (Boolean(right.online) !== Boolean(left.online)) return right.online ? 1 : -1;
  const rightInform = Date.parse(cleanText(right.lastInform)) || 0;
  const leftInform = Date.parse(cleanText(left.lastInform)) || 0;
  if (rightInform !== leftInform) return rightInform - leftInform;
  const rightRegistered = Date.parse(cleanText(right.registered)) || 0;
  const leftRegistered = Date.parse(cleanText(left.registered)) || 0;
  return rightRegistered - leftRegistered;
}

function pruneBestDeviceCache(now = Date.now()) {
  for (const [key, entry] of bestDeviceCache.entries()) {
    if (!entry || Number(entry.expiresAt || 0) <= now) {
      bestDeviceCache.delete(key);
    }
  }
  while (bestDeviceCache.size > BEST_DEVICE_CACHE_MAX) {
    bestDeviceCache.delete(bestDeviceCache.keys().next().value);
  }
}

function bestDeviceCacheKey(cfg = {}, searchTerms = [], options = {}) {
  return [
    cfg.baseUrl,
    cfg.token ? `token:${cfg.token.length}:${cfg.token.slice(-6)}` : 'token:',
    deviceListCacheGeneration,
    cleanComparable(options.username),
    (Array.isArray(options.boundDeviceIds) ? options.boundDeviceIds : []).map(cleanComparable).sort().join(','),
    (Array.isArray(options.boundSerialNumbers) ? options.boundSerialNumbers : []).map(cleanComparable).sort().join(','),
    (Array.isArray(options.nasAliases) ? options.nasAliases : []).map(cleanComparable).sort().join(','),
    searchTerms.map(cleanComparable).sort().join(','),
    options.compact === true ? 'compact' : 'full',
    options.strictIdentity === true ? 'strict' : 'legacy',
    (options.knownNasAliases||[]).map(cleanComparable).sort().join(',')
  ].join('|');
}

function orderedDeviceSearchTerms(searches = [], options = {}) {
  const preferred = [
    options.username,
    ...(Array.isArray(searches) ? searches : [searches])
  ].map(cleanText).filter(Boolean);
  const seen = new Set();
  const rows = [];
  for (const item of preferred) {
    const key = cleanComparable(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    rows.push(item);
  }
  return rows;
}

function rankedDeviceCandidates(rows = [], options = {}) {
  const rowsById = new Map();
  for (const row of rows) {
    const id = cleanText(row.id);
    if (!id || rowsById.has(id)) continue;
    const match = deviceCandidateScore(row, options);
    rowsById.set(id, {
      ...row,
      _matchScore: match.score,
      _matchReasons: match.reasons
    });
  }
  return [...rowsById.values()].sort(sortDeviceCandidates);
}

function confidentDeviceCandidate(row = null) {
  if (!row) return false;
  const reasons = Array.isArray(row._matchReasons) ? row._matchReasons : [];
  return row.online === true
    && reasons.includes('username-exact')
    && reasons.includes('last-inform')
    && Number(row._matchScore || 0) >= 900;
}

async function findBestDevice(settings = {}, searches = [], options = {}) {
  const cfg=normalizeSettings(settings),key=bestDeviceCacheKey(cfg,orderedDeviceSearchTerms(searches,options),options)+(options.refresh===true?'|refresh':'|cached');
  if(bestDeviceInflight.has(key))return cloneJson(await bestDeviceInflight.get(key));
  if(bestDeviceInflight.size>=BEST_DEVICE_CACHE_MAX)throw new Error('Pembacaan modem sedang penuh. Coba kembali.');
  const promise=resolveBestDevice(settings,searches,options);bestDeviceInflight.set(key,promise);
  try{return cloneJson(await promise);}finally{if(bestDeviceInflight.get(key)===promise)bestDeviceInflight.delete(key);}
}
async function resolveBestDevice(settings = {}, searches = [], options = {}) {
  const cfg = normalizeSettings(settings);
  const searchRows = [];
  const searchTerms = orderedDeviceSearchTerms(searches, options);
  if (!searchTerms.length) return null;
  const cacheKey = bestDeviceCacheKey(cfg, searchTerms, options);
  if (options.refresh !== true) {
    pruneBestDeviceCache();
    const cached = bestDeviceCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cloneJson(cached.result);
    }
  }
  for (const search of searchTerms) {
    const result = await listDevices(settings, {
      search,
      page: 1,
      limit: 20,
      identityRead:true,
      refresh: options.refresh === true
    });
    searchRows.push(...(result.rows || []));
    const rankedAfterSearch = rankedDeviceCandidates(searchRows, options);
    if (options.strictIdentity!==true && confidentDeviceCandidate(rankedAfterSearch[0])) {
      break;
    }
  }
  const rankedRows = rankedDeviceCandidates(searchRows, options);
  const best = options.strictIdentity===true ? networkIdentity.strictDeviceCandidate(rankedRows,options) : rankedRows[0] || null;
  if (!best || options.compact === true) {
    if (options.refresh !== true) {
      bestDeviceCache.set(cacheKey, { expiresAt: Date.now() + BEST_DEVICE_CACHE_TTL_MS, result: best });
      pruneBestDeviceCache();
    }
    return best;
  }
  try {
    const full = await getDevice(settings, best.id, { refresh: options.refresh === true });
    if(options.strictIdentity===true&&full&&!networkIdentity.strictDeviceCandidate([full],options))return null;
    const payload = full ? {
      ...full,
      matchScore: best._matchScore,
      matchReasons: best._matchReasons,
      candidateCount: rankedRows.length
    } : best;
    if (options.refresh !== true) {
      bestDeviceCache.set(cacheKey, { expiresAt: Date.now() + BEST_DEVICE_CACHE_TTL_MS, result: payload });
      pruneBestDeviceCache();
    }
    return payload;
  } catch {
    if (options.refresh !== true) {
      bestDeviceCache.set(cacheKey, { expiresAt: Date.now() + BEST_DEVICE_CACHE_TTL_MS, result: best });
      pruneBestDeviceCache();
    }
    return best;
  }
}

async function findDevice(settings = {}, search = '', options = {}) {
  return findBestDevice(settings, [search], options);
}

async function task(settings = {}, deviceId = '', body = {}) {
  const cfg = normalizeSettings(settings);
  const query = cfg.connectionRequest ? { connection_request: 'true' } : {};
  let status = 0;
  const result = await requestJson(cfg, `/devices/${encodeURIComponent(cleanText(deviceId))}/tasks`, {
    method: 'POST',
    query,
    body,
    onResponseStatus: value => { status = value; }
  });
  if (result && typeof result === 'object') Object.defineProperty(result, '_httpStatus', { value: status });
  return result;
}

async function addObject(settings = {}, deviceId = '', objectName = '') {
  const cleanObjectName = cleanText(objectName);
  if (!cleanObjectName) throw new Error('Object WAN GenieACS tidak tersedia');
  return task(settings, deviceId, { name: 'addObject', objectName: cleanObjectName });
}

async function setParameterValues(settings = {}, deviceId = '', parameterValues = []) {
  if (!Array.isArray(parameterValues) || !parameterValues.length) {
    throw new Error('Parameter WAN GenieACS tidak tersedia');
  }
  return task(settings, deviceId, { name: 'setParameterValues', parameterValues });
}

function delay(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms || 0))));
}

async function getTaskFault(settings = {}, deviceId = '', taskResult = {}) {
  const taskId = cleanText(taskResult?._id);
  if (!taskId) return null;
  const cfg = normalizeSettings(settings);
  const faults = await requestJson(cfg, '/faults/', {
    query: {
      query: JSON.stringify({ _id: `${cleanText(deviceId)}:task_${taskId}` }),
      limit: 1
    }
  });
  return Array.isArray(faults) ? faults[0] || null : null;
}

async function assertNoTaskFault(settings = {}, deviceId = '', taskResult = {}, label = 'Task GenieACS') {
  if (!taskResult?._id) return;
  await delay(1600);
  const fault = await getTaskFault(settings, deviceId, taskResult);
  if (!fault) return;
  const error = new Error(`${label} ditolak modem: ${fault.code || 'fault'} ${fault.message || ''}`.trim());
  error.taskId = cleanText(taskResult._id);
  error.fault = {
    code: cleanText(fault.code || 'fault'),
    message: cleanText(fault.message || ''),
    timestamp: cleanText(fault.timestamp || fault._timestamp || '')
  };
  throw error;
}

async function withDeviceMutationLock(deviceId = '', label = 'Konfigurasi', callback) {
  const cleanId = cleanText(deviceId);
  if (!cleanId) throw new Error('ID perangkat GenieACS tidak tersedia');
  if (deviceMutationLocks.has(cleanId)) throw new Error(`${label} perangkat ini sedang diproses`);
  const operation = Promise.resolve().then(callback);
  deviceMutationLocks.set(cleanId, operation);
  try {
    return await operation;
  } finally {
    if (deviceMutationLocks.get(cleanId) === operation) deviceMutationLocks.delete(cleanId);
  }
}

function sameStringSet(left = [], right = []) {
  const normalize = (items) => [...new Set((Array.isArray(items) ? items : [])
    .map((item) => cleanText(item).toUpperCase())
    .filter(Boolean))].sort();
  const expected = normalize(left);
  const actual = normalize(right);
  return expected.length === actual.length && expected.every((item, index) => item === actual[index]);
}

function wanReadbackVerification(plan = {}, updated = null) {
  const targetVerified = Boolean(updated);
  const modeVerified = targetVerified && updated.mode === plan.mode;
  const vlanVerified = targetVerified && Number(updated.vlan) === Number(plan.vlan);
  const usernameVerified = plan.mode !== 'pppoe'
    || (targetVerified && cleanText(updated.username) === cleanText(plan.username));
  const bindingsVerified = targetVerified && sameStringSet(updated.bindings, plan.bindings);
  return {
    verified: targetVerified && modeVerified && vlanVerified && usernameVerified && bindingsVerified,
    informed: targetVerified,
    checks: {
      target: targetVerified,
      mode: modeVerified,
      vlan: vlanVerified,
      username: usernameVerified,
      bindings: bindingsVerified
    },
    status: updated?.status || '',
    connected: updated?.connected === true,
    actualVlan: updated?.vlan ?? null,
    actualBindings: Array.isArray(updated?.bindings) ? updated.bindings : []
  };
}

function wanVerificationState(plan = {}, verification = {}, pendingTaskCount = null) {
  if (verification.verified) return { state: 'verified', pendingTaskCount: 0, message: 'Pengaturan WAN sudah terbaca sesuai dari modem.' };
  const mismatch = verification.checks?.target && verification.checks?.vlan === false
    ? `VLAN yang terbaca masih ${verification.actualVlan === 0 ? '0 (untagged)' : verification.actualVlan ?? 'belum diketahui'}; diminta ${plan.vlan}. ` : '';
  if (Number.isSafeInteger(pendingTaskCount) && pendingTaskCount > 0) return { state: 'queued', pendingTaskCount, message: `${mismatch}Masih ada ${pendingTaskCount} task konfigurasi menunggu di GenieACS. Jangan kirim ulang.` };
  return { state: 'unverified', pendingTaskCount, message: `${mismatch}${pendingTaskCount === 0 ? 'Task konfigurasi ini tidak lagi berada di antrean. ' : ''}Hasil belum sesuai atau belum dapat diverifikasi. Periksa ulang WAN sebelum mengirim perubahan lagi.` };
}

async function configureWan(settings = {}, deviceId = '', payload = {}) {
  const cleanId = cleanText(deviceId);
  return withDeviceMutationLock(cleanId, 'Konfigurasi', async () => {
    let raw = await getRawDevice(settings, cleanId, { refresh: true });
    if (!raw) throw new Error('Perangkat GenieACS tidak ditemukan');
    const prepare = device => payload.bindingOnly === true
      ? genieAcsWan.prepareWanBinding(device, payload)
      : genieAcsWan.prepareWanProvision(device, payload);
    let plan;
    const tasks = [];
    try {
      try { plan = prepare(raw); }
      catch (error) {
        if (error.requiresPortBindingAllocation !== true) throw error;
        const table = 'InternetGatewayDevice.X_ZTE-COM_PortBinding';
        const before = new Set(Object.keys(raw.InternetGatewayDevice?.['X_ZTE-COM_PortBinding'] || {}).filter(key => /^\d+$/.test(key)));
        const allocated = await addObject(settings, cleanId, table);
        tasks.push(allocated);
        await assertNoTaskFault(settings, cleanId, allocated, 'Tambah baris PortBinding');
        let confirmed = false;
        const requestedRows = new Set();
        for (let attempt = 0; attempt < 6; attempt += 1) {
          raw = await getRawDevice(settings, cleanId, { refresh: true });
          const rows = genieAcsWan.detectWanVendor(raw).portBindingRows || [];
          const added = rows.filter(row => !before.has(row.path.split('.').at(-1)) && !row.wan && !row.lan);
          if (added.length === 1) { confirmed = true; break; }
          const discovered = Object.keys(raw.InternetGatewayDevice?.['X_ZTE-COM_PortBinding'] || {})
            .filter(key => /^\d+$/.test(key) && !before.has(key));
          if (discovered.length === 1 && !requestedRows.has(discovered[0])) {
            requestedRows.add(discovered[0]);
            const read = await task(settings, cleanId, { name: 'getParameterValues',
              parameterNames: [`${table}.${discovered[0]}.LANInterface`, `${table}.${discovered[0]}.WANInterface`], expiry: 120 });
            tasks.push(read);
          }
          if (attempt < 5) await delay(400);
        }
        if (!confirmed) throw new Error('Baris PortBinding baru belum terkonfirmasi dari modem. Tunggu inform lalu buka ulang WAN; WAN existing tidak diubah.');
        plan = prepare(raw);
      }
      if (plan.isNew) {
        if (plan.createConnectionDevice !== false) {
          const connectionTask = await addObject(settings, cleanId, plan.connectionRootPath);
          tasks.push(connectionTask);
          await assertNoTaskFault(settings, cleanId, connectionTask, 'Tambah WANConnectionDevice');
          genieAcsWan.rebaseNewWanPlan(plan, {
            connectionIndex: Number(connectionTask?.instanceNumber || plan.connectionIndex)
          });
        }
        const wanObjectTask = await addObject(settings, cleanId, plan.objectRootPath);
        tasks.push(wanObjectTask);
        await assertNoTaskFault(settings, cleanId, wanObjectTask, `Tambah ${plan.objectType}`);
        genieAcsWan.rebaseNewWanPlan(plan, {
          connectionIndex: plan.connectionIndex,
          instance: Number(wanObjectTask?.instanceNumber || plan.instance)
        });
      }
      const initializationValues = plan.vendor.id === 'zte'
        // Tagging is applied atomically with VLANID below, never while a new
        // connection still has VLAN 0 (rejected by native ZTE firmware).
        ? plan.parameterValues.filter(([name]) => /\.ConnectionType$/.test(name)) : [];
      if (initializationValues.length) {
        const initializationTask = await setParameterValues(settings, cleanId, initializationValues);
        tasks.push(initializationTask);
        await assertNoTaskFault(settings, cleanId, initializationTask, 'Mode WAN ZTE');
      }
      const parameterValues = initializationValues.length
        ? plan.parameterValues.filter(([name]) => !initializationValues.some(([initialized]) => initialized === name)) : plan.parameterValues;
      if (parameterValues.length) {
        const parametersTask = await setParameterValues(settings, cleanId, parameterValues);
        tasks.push(parametersTask);
        await assertNoTaskFault(settings, cleanId, parametersTask, 'Parameter WAN');
      }
      if (plan.enableBindingValues.length) {
        tasks.push(await setParameterValues(settings, cleanId, plan.enableBindingValues));
        await delay(1400);
      }
      if (plan.bindingValues.length) {
        const bindingTask = await setParameterValues(settings, cleanId, plan.bindingValues);
        tasks.push(bindingTask);
        await assertNoTaskFault(settings, cleanId, bindingTask, 'Binding WAN');
      }
      if (plan.cleanupValues.length) {
        const cleanupTask = await setParameterValues(settings, cleanId, plan.cleanupValues);
        tasks.push(cleanupTask);
        await assertNoTaskFault(settings, cleanId, cleanupTask, 'Pembersihan binding WAN lama');
      }
      if (plan.activationValues.length) {
        const activationTask = await setParameterValues(settings, cleanId, plan.activationValues);
        tasks.push(activationTask);
        await assertNoTaskFault(settings, cleanId, activationTask, 'Aktifkan WAN');
      }
      clearDeviceListCache();
      try {
        await refreshDevice(settings, cleanId);
      } catch {
        // Provisioning sudah masuk antrean; refresh berikutnya dapat dilakukan manual.
      }
      let verification = { verified: false, informed: false };
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        await delay(attempt === 1 ? 1200 : 1000);
        try {
          const updatedRaw = await getRawDevice(settings, cleanId, { refresh: true });
          const rows = genieAcsWan.summarizeWanConnections(updatedRaw, plan.username || '').rows;
          const updated = rows.find((row) => (
            (!plan.isNew && row.id === plan.existing?.id)
            || (plan.isNew
              && row.mode === plan.mode
              && Number(row.vlan) === Number(plan.vlan)
              && (plan.mode !== 'pppoe' || row.username === plan.username))
          ));
          verification = { ...wanReadbackVerification(plan, updated), attempt };
          if (verification.verified) break;
        } catch {
          verification.attempt = attempt;
        }
      }
      let pendingTaskCount = null;
      if (!verification.verified) {
        try {
          const ids = new Set(tasks.map(row => cleanText(row?._id)).filter(Boolean));
          const pending = await requestJson(normalizeSettings(settings), '/tasks/', { query: { query: JSON.stringify({ device: cleanId }), projection: '_id,device', limit: '64' } });
          if (Array.isArray(pending) && pending.length < 64 && ids.size) pendingTaskCount = pending.filter(row => ids.has(cleanText(row._id))).length;
        } catch {}
      }
      verification = { ...verification, ...wanVerificationState(plan, verification, pendingTaskCount) };
      return {
        ok: true,
        plan: genieAcsWan.publicWanPlan(plan),
        taskCount: tasks.length,
        taskIds: tasks.map((taskResult) => cleanText(taskResult?._id)).filter(Boolean),
        verification
      };
    } catch (error) {
      error.taskIds = tasks.map((taskResult) => cleanText(taskResult?._id)).filter(Boolean);
      error.plan = genieAcsWan.publicWanPlan(plan);
      throw error;
    }
  });
}

async function deleteWan(settings = {}, deviceId = '', payload = {}) {
  const cleanId = cleanText(deviceId), cfg = { ...normalizeSettings(settings), connectionRequest: true };
  return withDeviceMutationLock(cleanId, 'Konfigurasi WiFi/WAN', async () => {
    const taskIds = [];
    try {
      let raw = await getRawDevice(cfg, cleanId, { refresh: true });
      if (!raw || raw._id !== cleanId) throw new Error('Perangkat GenieACS tidak ditemukan');
      const expectedSerial = cleanText(payload.expectedSerialNumber);
      const serialMatches = value => !expectedSerial || normalizeSerialNumber(value?._deviceId?._SerialNumber || getPathValue(value, 'InternetGatewayDevice.DeviceInfo.SerialNumber') || getPathValue(value, 'Device.DeviceInfo.SerialNumber')) === normalizeSerialNumber(expectedSerial);
      if (!serialMatches(raw)) throw new Error('SN modem berbeda dari ONU yang dipilih; periksa ulang sebelum menghapus WAN');
      let plan = genieAcsWan.prepareWanDeletion(raw, payload);
      const pending = await requestJson(cfg, '/tasks/', { query: { query: JSON.stringify({ device: cleanId, name: 'deleteObject', objectName: plan.targetWan }), limit: '2' } });
      if (!Array.isArray(pending) || pending.length) throw new Error('Penghapusan WAN ini masih diproses; periksa ulang nanti');
      const probe = await task(cfg, cleanId, { name: 'getParameterValues', parameterNames: plan.readParameters, expiry: 30 });
      if (probe?._httpStatus !== 200) {
        if (probe?._id) await requestJson(cfg, '/tasks/' + encodeURIComponent(probe._id), { method: 'DELETE' });
        throw new Error('Modem belum merespons pembacaan WAN; tunggu online lalu coba lagi');
      }
      await assertNoTaskFault(cfg, cleanId, probe, 'Pembacaan WAN sebelum hapus');
      raw = await getRawDevice(cfg, cleanId, { refresh: true });
      if (!raw || raw._id !== cleanId) throw new Error('Identitas modem belum terverifikasi');
      if (!serialMatches(raw)) throw new Error('SN modem berubah saat diperiksa; penghapusan WAN dibatalkan');
      plan = genieAcsWan.prepareWanDeletion(raw, payload);
      const result = await task(cfg, cleanId, { name: 'deleteObject', objectName: plan.targetWan, expiry: 30 });
      if (result?._id) taskIds.push(cleanText(result._id));
      if (result?._httpStatus !== 200) {
        if (result?._id) await requestJson(cfg, '/tasks/' + encodeURIComponent(result._id), { method: 'DELETE' });
        throw new Error('Penghapusan belum terkonfirmasi. Periksa ulang WAN sebelum mencoba lagi');
      }
      await assertNoTaskFault(cfg, cleanId, result, 'Hapus WAN');
      clearDeviceListCache();
      let verification = { verified: false, removed: false, protectedWansPreserved: false };
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await delay(400);
        const updated = await getRawDevice(cfg, cleanId, { refresh: true });
        if (!updated || updated._id !== cleanId) continue;
        const rows = genieAcsWan.summarizeWanConnections(updated).rows;
        const removed = !rows.some(row => row.id === plan.targetWan);
        const protectedWansPreserved = plan.protectedWans.every(id => rows.some(row => row.id === id && row.protected));
        verification = { verified: removed && protectedWansPreserved, removed, protectedWansPreserved };
        if (verification.verified) break;
      }
      return { ok: true, targetWan: plan.targetWan, label: plan.target.label, vlan: plan.target.vlan, taskIds, verification };
    } catch (error) {error.taskIds = taskIds; throw error;}
  });
}

async function addWifiSsid(settings = {}, deviceId = '', payload = {}) {
  const cleanId = cleanText(deviceId);
  return withDeviceMutationLock(cleanId, 'Konfigurasi WiFi/WAN', async () => {
    let raw = await getRawDevice(settings, cleanId, { refresh: true });
    if (!raw) throw new Error('Perangkat GenieACS tidak ditemukan');
    raw = await confirmedWifiState(settings, cleanId, raw);
    let plan = genieAcsWifi.prepareAddSsid(raw, payload);
    const tasks = [];
    if (plan.needsObject && plan.vendor.id === 'huawei') {
      // Huawei may omit dormant fixed slots from GPN while accepting their
      // exact leaves. Confirm that slot before allocating another instance.
      const primary = genieAcsWifi.wlanConfiguration(raw, plan.band === genieAcsWifi.BAND_5 ? 5 : 1) || {};
      const keys = ['SSID', 'Enable', 'BeaconType', 'Name', 'Standard', 'Channel', 'X_HW_RFBand']
        .filter(key => Object.hasOwn(primary[key] || {}, '_value'));
      const started = Date.now();
      const probe = await task(settings, cleanId, { name: 'getParameterValues', parameterNames: keys.map(key => `${plan.path}.${key}`), expiry: 120 });
      let probeConfirmed = false;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        raw = await getRawDevice(settings, cleanId, { refresh: true });
        const config = genieAcsWifi.wlanConfiguration(raw, plan.index);
        if (genieAcsWifi._internal.readableSlot(config) && (!probe?._id || ['SSID', 'Enable', 'BeaconType'].every(key => Date.parse(config[key]?._timestamp) >= started))) {
          probeConfirmed = true;
          break;
        }
        if (attempt < 5) await delay(400);
      }
      if (probeConfirmed) {
        plan = genieAcsWifi.prepareAddSsid(raw, payload);
      } else if (probe?._id && !await getTaskFault(settings, cleanId, probe)) {
        throw new Error('Pembacaan slot SSID belum selesai. Tunggu inform modem lalu buka ulang WiFi; tidak ada konfigurasi yang ditimpa.');
      }
    }
    if (plan.needsObject) {
      const primaryIndex = Object.entries(raw.InternetGatewayDevice?.LANDevice?.['1']?.WLANConfiguration || {})
        .filter(([index, config]) => /^\d+$/.test(index) && !genieAcsWifi.internalWlan(raw, index)
          && genieAcsWifi._internal.populatedWlan(config) && genieAcsWifi.wlanBand(raw, index) === plan.band)
        .map(([index]) => Number(index)).sort((a, b) => a - b)[0];
      const radioPath = `${wifiConfigBase(primaryIndex)}.X_HW_RFBand`;
      const radioNode = pathNode(raw, radioPath);
      let radioConfirmed = false;
      if (radioNode?._object === false && radioNode._writable !== false) {
        const started = Date.now();
        const radioRead = await task(settings, cleanId, { name: 'getParameterValues', parameterNames: [radioPath], expiry: 120 });
        for (let attempt = 0; attempt < 6; attempt += 1) {
          raw = await getRawDevice(settings, cleanId, { refresh: true });
          const node = pathNode(raw, radioPath);
          if (Object.hasOwn(node || {}, '_value') && (!radioRead?._id || Date.parse(node._timestamp) >= started)) { radioConfirmed = true; break; }
          if (attempt < 5) await delay(400);
        }
      }
      const objectParameters = radioConfirmed ? genieAcsWifi.addSsidObjectParameters(raw, plan.band) : [];
      if (plan.band === genieAcsWifi.BAND_5 && !objectParameters.length) {
        throw new Error('Radio 5 GHz untuk SSID baru belum terkonfirmasi. Tidak ada SSID yang diubah; tunggu inform lalu buka ulang WiFi.');
      }
      const beforeAdd = raw;
      const addTask = await task(settings, cleanId, { name: 'addObject', objectName: 'InternetGatewayDevice.LANDevice.1.WLANConfiguration', parameterValues: objectParameters, expiry: 120 });
      tasks.push({ step: 'add-object', task: addTask });
      await assertNoTaskFault(settings, cleanId, addTask, 'Tambah object SSID');
      let resolved = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await delay(1800);
        raw = await getRawDevice(settings, cleanId, { refresh: true });
        resolved = genieAcsWifi.resolveCreatedSsid(beforeAdd, raw, plan, addTask?.instanceNumber);
        if (resolved) break;
      }
      if (!resolved) throw new Error('Slot SSID baru belum terkonfirmasi pada band yang dipilih. Tidak ada konfigurasi WiFi yang ditimpa; cek inform modem sebelum mencoba lagi.');
      plan = resolved;
    }
    if (!genieAcsWifi.wlanConfiguration(raw, plan.index)) {
      throw new Error(`WLANConfiguration.${plan.index} belum tersedia setelah addObject`);
    }
    const currentOptions = genieAcsWifi.addSsidOptions(raw);
    const currentBand = currentOptions.bands.find((item) => item.value === plan.band);
    if (genieAcsWifi._internal.activeWlan(genieAcsWifi.wlanConfiguration(raw, plan.index))
      || (!plan.needsObject && Number(currentBand?.nextIndex || 0) !== Number(plan.index) && !tasks.length)) {
      throw new Error(`SSID${plan.index} sudah dipakai sebelum konfigurasi selesai`);
    }

    const batches = genieAcsWifi.addSsidBatches(raw, plan.index, plan);
    for (const batch of batches) {
      if (batch.name === 'enable') await assertWifiOpenBeforeEnable(settings, cleanId, plan.path, plan.band);
      const taskResult = await setParameterValues(settings, cleanId, batch.values);
      tasks.push({ step: batch.name, task: taskResult });
      await assertNoTaskFault(settings, cleanId, taskResult, `Tambah SSID tahap ${batch.name}`);
    }
    clearDeviceListCache();

    try {
      await refreshWifiDetails(settings, cleanId, raw);
      await delay(1200);
    } catch {
      // Inform task berikutnya tetap dapat memperbarui hasil provisioning.
    }

    let readback = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      if (attempt > 1) await delay(1200);
      raw = await getRawDevice(settings, cleanId, { refresh: true });
      readback = { ...genieAcsWifi.readbackStatus(raw, plan), attempt };
      if (readback.verified) break;
    }

    let binding = null;
    const targetWan = cleanText(payload.targetWan);
    if (payload.bindToWan === true && targetWan) {
      if (!readback?.verified) {
        binding = {
          targetWan,
          pending: true,
          verified: false,
          message: `SSID${plan.index} belum terverifikasi sehingga binding WAN belum diterapkan`
        };
      } else {
        const summary = genieAcsWan.summarizeWanConnections(raw, payload.preferredUsername || '');
        const target = summary.rows.find((row) => row.id === targetWan);
        if (!target || !target.bindingEditable || target.protected) throw new Error('Target WAN binding tidak tersedia atau dilindungi');
        const bindings = [...new Set([...(target.bindings || []), `SSID${plan.index}`])];
        const bindingPlan = genieAcsWan.prepareWanBinding(raw, {
          targetWan,
          bindings,
          moveBindings: payload.moveBindings === true,
          preferredUsername: payload.preferredUsername || ''
        });
        if (bindingPlan.enableBindingValues.length) {
          const enableTask = await setParameterValues(settings, cleanId, bindingPlan.enableBindingValues);
          tasks.push({ step: 'binding-enable', task: enableTask });
          await assertNoTaskFault(settings, cleanId, enableTask, 'Aktifkan SSID sebelum binding');
          await delay(1400);
        }
        const bindingTask = await setParameterValues(settings, cleanId, bindingPlan.bindingValues);
        tasks.push({ step: 'binding', task: bindingTask });
        await assertNoTaskFault(settings, cleanId, bindingTask, 'Binding SSID ke WAN');
        if (bindingPlan.cleanupValues.length) {
          const cleanupTask = await setParameterValues(settings, cleanId, bindingPlan.cleanupValues);
          tasks.push({ step: 'binding-cleanup', task: cleanupTask });
          await assertNoTaskFault(settings, cleanId, cleanupTask, 'Bersihkan binding WAN lama');
        }
        binding = {
          targetWan,
          targetLabel: target.label,
          bindings,
          verified: false
        };
        clearDeviceListCache();
        try {
          await task(settings, cleanId, { name: 'getParameterValues', parameterNames: bindingPlan.bindingValues.map(([name]) => name) });
          await delay(1200);
        } catch {
          // Readback akan memakai inform modem terakhir yang tersedia.
        }
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          if (attempt > 1) await delay(1200);
          const bindingRaw = await getRawDevice(settings, cleanId, { refresh: true });
          const updated = genieAcsWan.summarizeWanConnections(bindingRaw, payload.preferredUsername || '').rows
            .find((row) => row.id === targetWan);
          const bindingReadback = wanReadbackVerification(bindingPlan, updated);
          binding.verified = bindingReadback.verified;
          binding.checks = bindingReadback.checks;
          binding.attempt = attempt;
          if (binding.verified) break;
        }
      }
    }

    clearDeviceListCache();
    try {
      await refreshWifiDetails(settings, cleanId, raw);
    } catch {
      // Task utama sudah diterima; refresh berikutnya dapat dilakukan manual.
    }
    return {
      ok: true,
      ssid: {
        index: plan.index,
        name: plan.ssid,
        band: plan.bandLabel,
        security: plan.security,
        verified: readback?.verified === true
      },
      binding,
      taskCount: tasks.length,
      taskIds: tasks.map((item) => cleanText(item?.task?._id || item?._id)).filter(Boolean)
    };
  });
}

async function refreshDevice(settings = {}, deviceId = '') {
  // Refreshing the root object can temporarily purge complete WAN branches on
  // some ONTs. Request only operational leaves so readback remains available
  // while GenieACS updates its parameter values.
  return task(settings, deviceId, {
    name: 'getParameterValues',
    parameterNames: SAFE_DEVICE_REFRESH_PARAMETER_NAMES.slice()
  });
}

async function reboot(settings = {}, deviceId = '') {
  return task(settings, deviceId, { name: 'reboot' });
}

async function deleteDevice(settings = {}, deviceId = '') {
  const cfg = normalizeSettings(settings);
  const cleanId = cleanText(deviceId);
  if (!cleanId) throw new Error('ID perangkat GenieACS tidak tersedia');
  const result = await requestJson(cfg, `/devices/${encodeURIComponent(cleanId)}`, {
    method: 'DELETE'
  });
  clearDeviceListCache();
  return result;
}

async function setWifiPassword(settings = {}, deviceId = '', password = '', parameter = '') {
  const cfg = normalizeSettings(settings);
  const cleanPassword = cleanText(password);
  if (cleanPassword.length < 8 || cleanPassword.length > 63 || /[\x00-\x1f\x7f]/.test(cleanPassword)) {
    throw new Error('Password WiFi wajib 8-63 karakter tanpa karakter kontrol');
  }
  const param = cleanText(parameter) || cfg.wifiPasswordParameters[0];
  if (!param) {
    throw new Error('Parameter password WiFi GenieACS belum diatur');
  }
  const base=wifiBaseFromPasswordParameter(param),index=Number(base.split('.').at(-1));
  return withDeviceMutationLock(deviceId,'Konfigurasi WiFi',async()=>{
    const raw=await getRawDevice(settings,deviceId,{refresh:true});if(!raw)throw new Error('Perangkat GenieACS tidak ditemukan');
    genieAcsWifi.assertCustomerWlan(raw,index);const config=genieAcsWifi.wlanConfiguration(raw,index)||{};
    if(!genieAcsWifi._internal.populatedWlan(config))throw new Error('Slot SSID belum terbaca dari modem. Tunggu inform modem sebelum mengubah WiFi.');
    const values=genieAcsWifi._internal.passwordValues(base,config,cleanPassword,param);
    const result=await task(cfg,deviceId,{name:'setParameterValues',parameterValues:values});
    clearDeviceListCache();await assertNoTaskFault(cfg,deviceId,result,'Password WiFi');return result;
  });
}

async function setWifiSsid(settings = {}, deviceId = '', ssid = '', band = '2.4g', parameter = '') {
  const cfg = normalizeSettings(settings);
  const cleanSsid = cleanText(ssid);
  if (cleanSsid.length < 1 || cleanSsid.length > 32) {
    throw new Error('Nama WiFi/SSID wajib 1-32 karakter');
  }
  const selectedBand = cleanText(band).toLowerCase();
  const candidates = selectedBand === '5g' ? cfg.wifi5gSsidParameters : cfg.wifiSsidParameters;
  const param = cleanText(parameter) || candidates[0];
  if (!param) {
    throw new Error('Parameter SSID GenieACS belum diatur');
  }
  const index = param.match(/^InternetGatewayDevice\.LANDevice\.1\.WLANConfiguration\.(\d+)\./)?.[1];
  if (index) genieAcsWifi.assertCustomerWlan(await getRawDevice(settings, deviceId, { refresh: true }) || {}, Number(index));
  const result = await task(cfg, deviceId, {
    name: 'setParameterValues',
    parameterValues: [[param, cleanSsid, 'xsd:string']]
  });
  clearDeviceListCache();
  return result;
}

function assertWifiParameter(path = '', suffixes = []) {
  const cleanPath = cleanText(path);
  const ok = /^InternetGatewayDevice\.LANDevice\.1\.WLANConfiguration\.\d+\./.test(cleanPath)
    && suffixes.some((suffix) => cleanPath.endsWith(suffix));
  if (!ok) {
    throw new Error('Parameter WiFi tidak valid');
  }
  return cleanPath;
}

function wifiBaseFromSsidParameter(path = '') {
  return assertWifiParameter(path, ['.SSID']).replace(/\.SSID$/, '');
}

function wifiBaseFromPasswordParameter(path = '') {
  return assertWifiParameter(path, [
    '.PreSharedKey.1.KeyPassphrase',
    '.PreSharedKey.1.PreSharedKey',
    '.KeyPassphrase',
    '.X_HW_PreSharedKey'
  ]).replace(/(\.PreSharedKey\.1\.(?:KeyPassphrase|PreSharedKey)|\.KeyPassphrase|\.X_HW_PreSharedKey)$/, '');
}

function wifiCredentialsPlan(device = {}, payload = {}) {
  const cleanSsid = genieAcsWifi._internal.validateSsid(payload.ssid);
  const ssidParameter = assertWifiParameter(payload.ssidParameter || payload.parameter, ['.SSID']);
  const base = wifiBaseFromSsidParameter(ssidParameter);
  const index = Number(base.match(/\.WLANConfiguration\.(\d+)$/)?.[1] || 0);
  const enabled = payload.enabled !== false;
  const config = genieAcsWifi.wlanConfiguration(device, index) || {};
  genieAcsWifi.assertCustomerWlan(device, index);
  genieAcsWifi._internal.assertUniqueSsid(device, index, cleanSsid);
  if (!genieAcsWifi._internal.populatedWlan(config)) throw new Error('Slot SSID belum terbaca dari modem. Tunggu inform modem sebelum mengubah WiFi.');
  if (payload.expectedSsid !== undefined && cleanText(payload.expectedSsid) !== cleanText(getPathState(device, ssidParameter).value)) {
    throw new Error('SSID pada modem sudah berubah. Buka ulang pengaturan WiFi sebelum menyimpan.');
  }
  const newlyEnabled = enabled && config.Enable && Object.hasOwn(config.Enable, '_value') && !truthyWifiValue(config.Enable._value);
  const currentSecurityEnabled = wifiSecurityEnabled(device, base, readableWifiPasswordState(device, index));
  const security = newlyEnabled || payload.usePassword === false ? 'none'
    : (payload.usePassword === true || currentSecurityEnabled ? 'pass' : 'none');
  const passwordParameterPattern = /\.(KeyPassphrase|PreSharedKey|X_HW_PreSharedKey)(\.|$)/;
  const values = [
    [`${base}.Enable`, enabled, 'xsd:boolean'],
    [ssidParameter, cleanSsid, 'xsd:string']
  ];
  if (enabled && cleanText(getPathState(device, `${base}.RadioEnabled`).value) && config.RadioEnabled?._writable !== false) {
    values.push([`${base}.RadioEnabled`, true, 'xsd:boolean']);
  }
  const cleanPassword = cleanText(payload.password);
  if (security === 'pass' && cleanPassword) {
    if (cleanPassword.length < 8 || cleanPassword.length > 63) {
      throw new Error('Password WPA/WPA2 wajib 8-63 karakter');
    }
    const passwordParameter = assertWifiParameter(payload.passwordParameter, [
      '.PreSharedKey.1.KeyPassphrase',
      '.PreSharedKey.1.PreSharedKey',
      '.KeyPassphrase',
      '.X_HW_PreSharedKey'
    ]);
    if (wifiBaseFromPasswordParameter(passwordParameter) !== base) {
      throw new Error('Parameter password WiFi tidak sesuai dengan SSID yang dipilih');
    }
    const securityValues = genieAcsWifi._internal.securityValues(device, base, config, security, cleanPassword)
      .filter(([name]) => !passwordParameterPattern.test(name) && currentSecurityEnabled !== true);
    values.push(...securityValues, ...genieAcsWifi._internal.passwordValues(base, config, cleanPassword, passwordParameter));
  } else if (security === 'none') {
    values.push(...genieAcsWifi._internal.securityValues(device, base, config, security, ''));
  } else if (payload.usePassword === true && currentSecurityEnabled !== true) {
    throw new Error('Isi password WiFi 8-63 karakter untuk mengubah SSID open menjadi terlindungi');
  }
  const writableValues = values.filter(([name, value]) => {
    const current = getPathState(device, name);
    const sameValue = /\.(Enable|RadioEnabled)$/.test(name)
      ? cleanText(current.value) !== '' && truthyWifiValue(current.value) === value
      : String(current.value) === String(value);
    const metadata = name.split('.').reduce((node, key) => node?.[key], device);
    if (metadata?._writable === false) {
      if (!sameValue) throw new Error(`Parameter WiFi tidak dapat ditulis: ${name}`);
      return false;
    }
    return !sameValue;
  });
  const batches = [
    { name: 'ssid', values: writableValues.filter(([name]) => name === ssidParameter) },
    { name: 'security', values: writableValues.filter(([name]) => !passwordParameterPattern.test(name) && name !== ssidParameter && !/\.(Enable|RadioEnabled)$/.test(name)) },
    { name: 'password', values: writableValues.filter(([name]) => passwordParameterPattern.test(name)) },
    { name: 'enable', values: writableValues.filter(([name]) => /\.(Enable|RadioEnabled)$/.test(name)) }
  ].filter(batch => batch.values.length);
  return {
    base,
    cleanSsid,
    enabled,
    index,
    security,
    password: security === 'pass' ? cleanPassword : '',
    newlyEnabled: Boolean(newlyEnabled),
    ssidParameter,
    values: writableValues,
    batches
  };
}

async function setWifiCredentials(settings = {}, deviceId = '', payload = {}) {
  const cleanId = cleanText(deviceId);
  return withDeviceMutationLock(cleanId, 'Konfigurasi WiFi', async () => {
    let raw = await getRawDevice(settings, cleanId, { refresh: true });
    if (!raw) throw new Error('Perangkat GenieACS tidak ditemukan');
    const base = wifiBaseFromSsidParameter(payload.ssidParameter || payload.parameter);
    const index = Number(base.split('.').at(-1));
    genieAcsWifi.assertCustomerWlan(raw, index);
    raw = await confirmedWifiState(settings, cleanId, raw, base);
    const plan = wifiCredentialsPlan(raw, payload);
    const tasks = [];
    for (const batch of plan.batches) {
      if (batch.name === 'enable' && plan.newlyEnabled) await assertWifiOpenBeforeEnable(settings, cleanId, plan.base);
      const result = await setParameterValues(settings, cleanId, batch.values);
      tasks.push(result);
      await assertNoTaskFault(settings, cleanId, result, `Konfigurasi WiFi tahap ${batch.name}`);
    }
    clearDeviceListCache();
    try {
      await task(settings, cleanId, { name: 'getParameterValues', parameterNames: [
        plan.ssidParameter, `${plan.base}.Enable`,
        ...['Status', 'RadioEnabled'].map(key => `${plan.base}.${key}`).filter(name => getPathState(raw, name).exists),
        ...plan.values.map(([name]) => name)
      ].filter((name, index, names) => names.indexOf(name) === index) });
    } catch {
      // Task utama tetap berada di antrean GenieACS.
    }
    let verification = {
      verified: false,
      informed: false
    };
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await delay(attempt === 1 ? 1200 : 1000);
      try {
        raw = await getRawDevice(settings, cleanId, { refresh: true });
        const actualSsid = cleanText(getPathState(raw, plan.ssidParameter).value);
        const enableState = getPathState(raw, `${plan.base}.Enable`);
        const actualEnabled = enableState.exists ? truthyWifiValue(enableState.value) : null;
        const config = genieAcsWifi.wlanConfiguration(raw, plan.index);
        const security = genieAcsWifi._internal.readbackSecurity(config || {}, plan);
        verification = {
          verified: actualSsid === plan.cleanSsid
            && actualEnabled === plan.enabled
            && (!plan.enabled || genieAcsWifi._internal.activeWlan(config || {}))
            && security.securityVerified
            && security.passwordVerified,
          informed: Boolean(actualSsid || enableState.exists),
          attempt,
          actualSsid,
          actualEnabled,
          ...security
        };
        if (verification.verified) break;
      } catch {
        verification.attempt = attempt;
      }
    }
    return {
      ok: true,
      ssid: plan.cleanSsid,
      enabled: plan.enabled,
      security: plan.security,
      verification,
      taskId: cleanText(tasks.at(-1)?._id),
      taskIds: tasks.map(result => cleanText(result?._id)).filter(Boolean)
    };
  });
}

async function assertWifiOpenBeforeEnable(settings = {}, deviceId = '', base = '', expectedBand = '') {
  let latest = null;
  if (expectedBand) {
    const raw = await getRawDevice(settings, deviceId, { refresh: true });
    latest = await confirmedWifiState(settings, deviceId, raw, base);
  } else {
    await task(settings, deviceId, { name: 'getParameterValues', parameterNames: [`${base}.BeaconType`] });
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (!latest) await delay(1000);
    const raw = latest || await getRawDevice(settings, deviceId, { refresh: true });
    latest = null;
    const index = Number(base.split('.').at(-1));
    genieAcsWifi.assertCustomerWlan(raw || {}, index);
    if (expectedBand && genieAcsWifi.wlanBand(raw || {}, index) !== expectedBand) {
      throw new Error('Band SSID tidak sesuai pilihan. SSID tidak diaktifkan; buka ulang pengaturan WiFi.');
    }
    const config = genieAcsWifi.wlanConfiguration(raw, index);
    if (genieAcsWifi._internal.readbackSecurity(config || {}, { security: 'none' }).securityVerified) return;
  }
  throw new Error('Mode open belum terkonfirmasi. SSID belum diaktifkan; tunggu inform modem lalu cek ulang.');
}

async function setWifiSsidAndOptionalPassword(settings = {}, deviceId = '', payload = {}) {
  const cleanSsid = genieAcsWifi._internal.validateSsid(payload.ssid);
  return withDeviceMutationLock(deviceId,'Konfigurasi WiFi',async()=>{
  const raw = await getRawDevice(settings, deviceId, { refresh: true });
  if(!raw)throw new Error('Perangkat GenieACS tidak ditemukan');
  const ssidParameter = assertWifiParameter(payload.ssidParameter || payload.parameter, ['.SSID']);
  const base = wifiBaseFromSsidParameter(ssidParameter);
  const index = Number(base.match(/\.WLANConfiguration\.(\d+)$/)?.[1] || 0);
  const config = genieAcsWifi.wlanConfiguration(raw || {}, index) || {};
  genieAcsWifi.assertCustomerWlan(raw || {}, index);
  if(!genieAcsWifi._internal.populatedWlan(config))throw new Error('Slot SSID belum terbaca dari modem. Tunggu inform modem sebelum mengubah WiFi.');
  genieAcsWifi._internal.assertUniqueSsid(raw,index,cleanSsid);
  const currentSecurityEnabled = wifiSecurityEnabled(raw || {}, base, readableWifiPasswordState(raw || {}, index));
  const passwordParameterPattern = /\.(KeyPassphrase|PreSharedKey|X_HW_PreSharedKey)(\.|$)/;
  const values = [
    [`${base}.Enable`, true, 'xsd:boolean'],
    [ssidParameter, cleanSsid, 'xsd:string']
  ];
  if (cleanText(getPathState(raw || {}, `${base}.RadioEnabled`).value) && config.RadioEnabled?._writable !== false) {
    values.push([`${base}.RadioEnabled`, true, 'xsd:boolean']);
  }
  const cleanPassword = cleanText(payload.password);
  if (cleanPassword) {
    if (cleanPassword.length < 8 || cleanPassword.length > 63 || /[\x00-\x1f\x7f]/.test(cleanPassword)) {
      throw new Error('Password WPA/WPA2 wajib 8-63 karakter');
    }
    const passwordParameter = assertWifiParameter(payload.passwordParameter, [
      '.PreSharedKey.1.KeyPassphrase',
      '.PreSharedKey.1.PreSharedKey',
      '.KeyPassphrase',
      '.X_HW_PreSharedKey'
    ]);
    if (wifiBaseFromPasswordParameter(passwordParameter) !== base) {
      throw new Error('Parameter password WiFi tidak sesuai dengan SSID yang dipilih');
    }
    const securityValues = genieAcsWifi._internal.securityValues(raw || {}, base, config, 'pass', cleanPassword)
      .filter(([name]) => !passwordParameterPattern.test(name) && currentSecurityEnabled !== true);
    values.push(...securityValues, ...genieAcsWifi._internal.passwordValues(base, config, cleanPassword, passwordParameter));
  }
  const writableValues=values.filter(([name,value])=>{
    const current=getPathState(raw,name),meta=pathNode(raw,name),same=/\.(Enable|RadioEnabled)$/.test(name)?cleanText(current.value)!==''&&truthyWifiValue(current.value)===value:String(current.value)===String(value);
    if(!current.exists||meta?._writable===false){if(!same)throw new Error('Parameter WiFi tidak dapat ditulis: '+name);return false;}
    return !same;
  });
  if(!writableValues.length)return{ok:true,alreadyConfigured:true};
  const result = await task(settings, deviceId, {
    name: 'setParameterValues',
    parameterValues: writableValues
  });
  clearDeviceListCache();
  await assertNoTaskFault(settings,deviceId,result,'Konfigurasi WiFi');
  return result;
  });
}

function assertPppUsernameParameter(path = '') {
  const cleanPath = cleanText(path);
  const ok = /^InternetGatewayDevice\.WANDevice\.\d+\.WANConnectionDevice\.\d+\.WANPPPConnection\.\d+\.Username$/.test(cleanPath)
    || /^Device\.PPP\.Interface\.\d+\.Username$/.test(cleanPath);
  if (!ok) {
    throw new Error('Parameter username PPPoE GenieACS tidak valid');
  }
  return cleanPath;
}

function assertPppPasswordParameter(path = '') {
  const cleanPath = cleanText(path);
  const ok = /^InternetGatewayDevice\.WANDevice\.\d+\.WANConnectionDevice\.\d+\.WANPPPConnection\.\d+\.Password$/.test(cleanPath)
    || /^Device\.PPP\.Interface\.\d+\.Password$/.test(cleanPath);
  if (!ok) {
    throw new Error('Parameter password PPPoE GenieACS tidak valid');
  }
  return cleanPath;
}

async function setPppCredentials(settings = {}, deviceId = '', payload = {}) {
  const cfg = normalizeSettings(settings);
  const username = cleanText(payload.username);
  if (!username) {
    throw new Error('Username PPPoE wajib diisi');
  }
  const usernameParameter = assertPppUsernameParameter(payload.usernameParameter || cfg.usernameParameters[0]);
  const values = [[usernameParameter, username, 'xsd:string']];
  const password = cleanText(payload.password);
  if (password) {
    const passwordParameter = assertPppPasswordParameter(
      payload.passwordParameter
      || pppPasswordParameterCandidates(usernameParameter, cfg.pppPasswordParameters)[0]
    );
    values.push([passwordParameter, password, 'xsd:string']);
  }
  const result = await task(cfg, deviceId, {
    name: 'setParameterValues',
    parameterValues: values
  });
  clearDeviceListCache();
  return result;
}

module.exports = {
  withRequestAuthorization: (authorize, run) => requestAuthorization.run(authorize, run),
  DEFAULT_BASE_URL,
  DEFAULT_PPP_PASSWORD_PARAMETERS,
  DEFAULT_RX_POWER_PARAMETERS,
  DEFAULT_TEMPERATURE_PARAMETERS,
  DEFAULT_USERNAME_PARAMETERS,
  DEFAULT_WAN_VLAN_PARAMETERS,
  DEFAULT_WIFI_5G_CLIENT_COUNT_PARAMETERS,
  DEFAULT_WIFI_5G_SSID_PARAMETERS,
  DEFAULT_WIFI_CLIENT_COUNT_PARAMETERS,
  DEFAULT_WIFI_PASSWORD_PARAMETERS,
  DEFAULT_WIFI_SSID_PARAMETERS,
  configured,
  cachedRadioCapabilities,
  cachedOnuModels,
  configureWan,
  addWifiSsid,
  deleteDevice,
  deleteWan,
  findBestDevice,
  findDevice,
  filterRowsByNas,
  getDevice,
  getClientDevice,
  getClientCounts,
  getRawDevice,
  getWanConfiguration,
  onuWanAddresses,
  getWifiConfiguration,
  listDevices,
  identityDevices,
  removalDevicesBySerial,
  removalDevicesByMac,
  removalDevicesForAccount,
  normalizeDevice,
  normalizeSettings,
  recentPendingDevices,
  reboot,
  refreshDevice,
  setPppCredentials,
  setWifiCredentials,
  setWifiSsidAndOptionalPassword,
  setWifiPassword,
  setWifiSsid,
  _internal: {
    requestJson,
    queueVirtualParameterAutoRefresh,
    clientCountPayload,
    clientCountProjection,
    clientSnapshotTimestamp,
    clientRefreshParameterNames,
    liveClientCounters,
    queueClientRefresh,
    clearDeviceListCache,
    deviceListProjection,
    deviceCandidateScore,
    deviceSummaryProjection,
    mergeProjectedRows,
    projectionChunks,
    recentPendingCandidate,
    recentPendingProjection,
    recentPppState,
    searchQuery,
    sameStringSet,
    safeDeviceRefreshParameterNames: () => SAFE_DEVICE_REFRESH_PARAMETER_NAMES.slice(),
    needsVirtualParameterRefresh,
    recentlyInformed,
    usernameSuffixExclusionQuery,
    wanReadbackVerification,
    wanVerificationState,
    wifiCredentialsPlan,
    existingWifiDetailParameterNames,
    wifiSecurityEnabled
  }
};
