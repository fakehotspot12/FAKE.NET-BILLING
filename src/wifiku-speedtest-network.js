'use strict';
const { BlockList, isIP } = require('node:net');
const normalize = value => String(value || '').trim().replace(/^::ffff:/i, '');
function networks(value) {
  const block = new BlockList(); let count = 0;
  for (const item of String(value || '').split(/[\s,]+/).filter(Boolean).slice(0, 64)) {
    const [address, mask, extra] = item.split('/'), family = isIP(address), bits = mask === undefined ? (family === 4 ? 32 : 128) : Number(mask);
    if (extra !== undefined || !family || !Number.isInteger(bits) || bits < 8 || bits > (family === 4 ? 32 : 128)) continue;
    try { block.addSubnet(address, bits, family === 4 ? 'ipv4' : 'ipv6'); count++; } catch {}
  }
  return { has: ip => { const address = normalize(ip), family = isIP(address); return Boolean(family && block.check(address, family === 4 ? 'ipv4' : 'ipv6')); }, count };
}
function createPolicy(env = process.env, { resolve = require('node:dns').promises.resolve4, now = Date.now } = {}) {
  const restricted = ['WIFIKU_SPEEDTEST_LOCAL_URL', 'WIFIKU_SPEEDTEST_LOCAL_CIDRS', 'WIFIKU_SPEEDTEST_PUBLIC_CIDRS', 'WIFIKU_SPEEDTEST_PUBLIC_HOSTS'].some(key => Boolean(env[key]));
  const local = networks(env.WIFIKU_SPEEDTEST_LOCAL_CIDRS), external = networks(env.WIFIKU_SPEEDTEST_PUBLIC_CIDRS);
  const hosts = [...new Set(String(env.WIFIKU_SPEEDTEST_PUBLIC_HOSTS || '').split(/[\s,]+/).filter(value => /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/i.test(value)))].slice(0, 4);
  let dynamic = networks(''), dynamicUntil = 0, nextLookup = 0, lookup;
  const denied = new Set(String(env.WIFIKU_SPEEDTEST_DENIED_IPS || '').split(/[\s,]+/).map(normalize).filter(Boolean));
  const proxies = new Set(String(env.WIFIKU_SPEEDTEST_TRUSTED_PROXY_IPS || env.SUBWEB_TRUSTED_PROXY_IPS || '').split(/[\s,]+/).map(normalize).filter(Boolean));
  let localUrl = '', localOrigin = '', localAddress = '', localPort = 0;
  try {
    const url = new URL(env.WIFIKU_SPEEDTEST_LOCAL_URL);
    const privateIPs = networks('10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,127.0.0.1/32');
    if (['http:', 'https:'].includes(url.protocol) && privateIPs.has(url.hostname) && url.pathname === '/speedtest/local' && !url.username && !url.password && !url.search && !url.hash && local.count) { localUrl = url.href; localOrigin = url.origin; localAddress = normalize(url.hostname); localPort = Number(url.port || (url.protocol === 'https:' ? 443 : 80)); }
  } catch {}
  function refresh() {
    if (lookup || !restricted || !localUrl || !hosts.length || now() < nextLookup) return lookup;
    nextLookup = now() + 300000;
    lookup = (async () => {
      const addresses = []; let successful = false;
      for (const host of hosts) {
        try { const records = await resolve(host); successful = true; addresses.push(...records.filter(ip => isIP(ip) === 4).slice(0, 16)); } catch {}
      }
      if (successful) { dynamic = networks(addresses.join(',')); dynamicUntil = now() + 600000; }
    })().finally(() => { lookup = null; });
    return lookup;
  }
  function allowed(clientIp) { void refresh(); const ip = normalize(clientIp); return !restricted || Boolean(localUrl && !denied.has(ip) && (local.has(ip) || external.has(ip) || (now() < dynamicUntil && dynamic.has(ip)))); }
  function localRequest(req, clientIp, origin) {
    if (!restricted || !localUrl) return false;
    const peer = normalize(req.socket?.remoteAddress), client = normalize(clientIp);
    return peer === client && !denied.has(peer) && local.has(peer) && origin === localOrigin && normalize(req.socket?.localAddress) === localAddress && req.socket?.localPort === localPort && !req.headers?.['cf-ray'] && !req.headers?.['x-forwarded-by'];
  }
  function clientAddress(req) {
    const peer = normalize(req.socket?.remoteAddress), headers = req.headers || {};
    if (proxies.has(peer) && headers['cf-ray']) { const forwarded = normalize(headers['cf-connecting-ip']); return isIP(forwarded) ? forwarded : peer; }
    if (['127.0.0.1', '::1'].includes(peer) && /^fakenet-billing-/.test(String(headers['x-forwarded-by'] || ''))) { const forwarded = normalize(headers['x-forwarded-for']); return isIP(forwarded) ? forwarded : peer; }
    return peer;
  }
  void refresh();
  return { restricted, localUrl, allowed, localRequest, clientAddress, refresh };
}
module.exports = { createPolicy };
