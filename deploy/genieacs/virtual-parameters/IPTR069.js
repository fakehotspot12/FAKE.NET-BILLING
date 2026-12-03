function validIp(value) {
  const text = String(value || "").trim();
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(text)) {
    const parts = text.split(".").map(Number);
    return parts.every(part => part <= 255) && parts[0] > 0 && parts[0] !== 127 && parts[0] < 224 ? text : "";
  }
  if (!/^[0-9a-f:]+$/i.test(text) || !text.includes(":")) return "";
  const halves = text.split("::"), parts = text.split(":").filter(Boolean);
  if (halves.length > 2 || parts.some(part => part.length > 4)) return "";
  if (halves.length === 1 ? parts.length !== 8 : parts.length >= 8) return "";
  return /^(?:0*:)*0*$/i.test(text) || /^(?:0*:)*0*1$/i.test(text) ? "" : text;
}

function hostFromUrl(value) {
  const match = String(value || "").trim().match(/^https?:\/\/(?:\[([^\]]+)\]|([^/:]+))/i);
  return match ? validIp(match[1] || match[2]) : "";
}

const connectionPaths = [
  "InternetGatewayDevice.ManagementServer.ConnectionRequestURL",
  "Device.ManagementServer.ConnectionRequestURL"
];
const addressPaths = [
  "InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANIPConnection.*.ExternalIPAddress",
  "InternetGatewayDevice.WANDevice.*.WANConnectionDevice.*.WANPPPConnection.*.ExternalIPAddress",
  "Device.IP.Interface.*.IPv4Address.*.IPAddress"
];
const knownPaths = connectionPaths.map(path => declare(path, { path: 1 }));
commit();
const connectionNames = knownPaths.map(rows => Array.from(rows, item => item.path));
const connectionValues = connectionNames.map(names => names.map(path => declare(path, { value: 1 })));
commit();

const requestHosts = [];
for (const rows of connectionValues) {
  for (const row of rows) {
    const host = hostFromUrl(row.value && row.value[0]);
    if (host && !requestHosts.includes(host)) requestHosts.push(host);
  }
}

const knownAddresses = addressPaths.map(path => declare(path, { path: 1 }));
commit();
const addressNames = knownAddresses.map(rows => Array.from(rows, item => item.path));
const addresses = addressNames.map(names => names.map(path => ({
  path,
  address: declare(path, { value: 1 }),
  metadataPaths: declare(path.replace(/\.(?:ExternalIPAddress|IPv4Address\.\d+\.IPAddress)$/, ".*"), { path: 1 })
})));
commit();
const metadataNames = ["Name", "Alias", "ConnectionType", "ConnectionStatus", "Status", "Enable", "X_HW_SERVICELIST", "X_HW_ExServiceList", "X_FH_ServiceList", "X_CT-COM_ServiceList", "X_CMCC_ServiceList", "X_ZTE-COM_ServiceList", "X_GC_ServiceList"];
const metadataPaths = addresses.map(rows => rows.map(row => Array.from(row.metadataPaths, item => item.path).filter(path => metadataNames.includes(path.split(".").pop()))));
const cachedValues = addresses.map((rows, i) => rows.map((row, j) => ({
  path: row.path,
  address: row.address,
  metadata: metadataPaths[i][j].map(path => declare(path, { value: 1 }))
})));
commit();

const candidates = [];
for (const rows of cachedValues) {
  for (const row of rows) {
    const ip = validIp(row.address.value && row.address.value[0]);
    if (!ip) continue;
    const metadata = new Map(row.metadata.map(item => [item.path.split(".").pop(), item.value && item.value[0]]));
    const enabled = metadata.get("Enable");
    const status = String(metadata.get("ConnectionStatus") || metadata.get("Status") || "").trim();
    if (enabled === false || /^(?:0|false|no|disabled)$/i.test(String(enabled))) continue;
    if (status && !/^(?:connected|up|online|active|enabled)$/i.test(status)) continue;
    const labels = [metadata.get("Name"), metadata.get("Alias")].filter(Boolean).join(" ");
    if (/bridge/i.test(String(metadata.get("ConnectionType") || "") + " " + labels)) continue;
    const services = [...metadata].filter(([key]) => /servicelist/i.test(key)).map(([, value]) => String(value || "")).filter(Boolean).join(" ");
    // Service flags outrank legacy WAN names; prefer a separate routed management WAN.
    const purpose = services || labels;
    if (!/TR[-_ ]?069|CWMP/i.test(purpose)) continue;
    const rank = (/internet/i.test(purpose) ? 0 : 4) + (/WANPPPConnection/.test(row.path) ? 0 : 2);
    candidates.push({ ip, rank });
  }
}

let result = "";
if (candidates.length) {
  const rank = Math.max(...candidates.map(row => row.rank));
  const best = [...new Set(candidates.filter(row => row.rank === rank).map(row => row.ip))];
  result = rank === 0 && requestHosts.length ? requestHosts[0]
    : best.length === 1 ? best[0] : requestHosts.find(ip => best.includes(ip)) || "";
} else {
  result = requestHosts[0] || "";
}
return { writable: false, value: [result, "xsd:string"] };
