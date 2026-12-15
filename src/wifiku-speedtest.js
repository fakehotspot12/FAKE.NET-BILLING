'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isIP, BlockList } = require('node:net');
const networkPolicy = require('./wifiku-speedtest-network').createPolicy();
const KEY_FILE = path.join(__dirname, '../data/private/wifiku-speedtest.key');
const ENABLED_FILE = path.join(__dirname, '../data/private/wifiku-speedtest.enabled');
const COOKIE = 'wifikuSpeedtest';
const TTL_MS = 90000, COOLDOWN_MS = 60000, MAX_BYTES = 128 * 1024 * 1024, MAX_REQUEST = 16 * 1024 * 1024;
let secret, payload, concurrent = 0;
const issued = new Map(), budgets = new Map();
const redeemed = new Map();
const LOCAL_COOKIE = 'wifikuLocalSpeedtest', LOCAL_SESSION_MS = 5 * 60000;
const inlineOrigins = new Set(String(globalThis.process?.env?.WIFIKU_SPEEDTEST_INLINE_ORIGINS || '').split(/[\s,]+/).filter(value => { try { const url = new URL(value); return url.protocol === 'https:' && url.origin === value && !url.username && !url.password; } catch { return false; } }).slice(0,4));
function inlineTarget() { if (!inlineOrigins.size || !networkPolicy.restricted || !networkPolicy.localUrl) return ''; try { return new URL(networkPolicy.localUrl).origin; } catch { return ''; } }
const normalizedIp = value => { const ip = typeof value === 'string' ? value.trim().replace(/^::ffff:/i, '') : ''; return isIP(ip) ? ip : ''; };
function createEndpointResolver({ request = globalThis.fetch, now = Date.now } = {}) {
  let cached = '', expiresAt = 0, nextAttempt = 0, pending;
  const privateV4 = new BlockList();
  for (const [ip,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.168.0.0',16],['224.0.0.0',4],['240.0.0.0',4]]) privateV4.addSubnet(ip,bits,'ipv4');
  return async () => {
    if (expiresAt > now()) return cached;
    if (pending) return pending;
    if (nextAttempt > now() || typeof request !== 'function') return '';
    nextAttempt = now() + 60000;
    pending = (async () => {
      for (const url of ['https://api.ipify.org?format=json','https://speed.cloudflare.com/cdn-cgi/trace']) {
        try {
          const response = await request(url, { signal: AbortSignal.timeout(1200), redirect: 'error', cache: 'no-store' });
          if (!response.ok) { await response.body?.cancel(); continue; }
          let text = '', size = 0;
          for await (const chunk of response.body) { size += chunk.length; if (size > 2048) throw Error('IP response too large'); text += Buffer.from(chunk).toString('utf8'); }
          const ip = normalizedIp(url.includes('ipify.org') ? JSON.parse(text).ip : text.match(/^ip=(.+)$/m)?.[1]);
          if (isIP(ip) !== 4 || privateV4.check(ip,'ipv4')) continue;
          cached = ip; expiresAt = now() + 300000; return ip;
        } catch {}
      }
      return '';
    })().finally(() => { pending = null; });
    return pending;
  };
}
const publicAddress = createEndpointResolver();
async function endpointIdentity(clientIp) { return { clientIp: normalizedIp(clientIp), serverIp: await publicAddress() }; }
function access(clientIp = '') {
  const available = enabled() && networkPolicy.allowed(clientIp);
  return { enabled: available, restricted: networkPolicy.restricted, ...(available && networkPolicy.restricted ? { localUrl: networkPolicy.localUrl, ...(inlineTarget() ? { inline: true } : {}) } : {}) };
}
function localRequest(req, clientIp, origin) { return networkPolicy.localRequest(req, clientIp, origin); }
function clientAddress(req) { return networkPolicy.clientAddress(req); }
function signedValue(token, scope, ttl, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 1024) return null;
  const [encoded, signature, extra] = token.split('.'); if (!encoded || !signature || extra) return null;
  const actual = Buffer.from(signature, 'base64url'), expected = crypto.createHmac('sha256', key()).update(encoded).digest();
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try { const value = JSON.parse(Buffer.from(encoded, 'base64url')); return value.scope === scope && /^[a-f0-9]{64}$/.test(value.owner) && /^[a-f0-9]{24}$/.test(value.nonce) && Number.isFinite(value.exp) && value.exp > now && value.exp <= now + ttl ? value : null; } catch { return null; }
}
function launch(customerId, now = Date.now(), clientIp = '', inlineOrigin = '') {
  if (!enabled() || !networkPolicy.localUrl) throw Object.assign(Error('Tes lokal tidak tersedia.'), { status: 403 });
  if (inlineOrigin && (!inlineTarget() || !inlineOrigins.has(inlineOrigin))) throw Object.assign(Error('Domain tes langsung tidak diizinkan.'), { status: 403 });
  const owner = crypto.createHmac('sha256', key(true)).update(String(customerId)).digest('hex');
  prune(issued, now);
  if (issued.has(owner)) throw Object.assign(Error('Tunggu sebentar sebelum mengulang tes.'), { status: 429, retryAfter: Math.ceil((issued.get(owner).exp - now) / 1000) });
  if (issued.size >= 4096) throw Object.assign(Error('Server uji sedang sibuk.'), { status: 503 });
  issued.set(owner, { exp: now + COOLDOWN_MS });
  return sign({ scope: 'speedtest-local-launch', owner, exp: now + 30000, nonce: crypto.randomBytes(12).toString('hex'), ...(normalizedIp(clientIp) ? { clientIp: normalizedIp(clientIp) } : {}), ...(inlineOrigin ? { inlineOrigin } : {}) }, key());
}
function enabled() {
  try { return fs.readFileSync(ENABLED_FILE, 'utf8') === '1'; } catch { return false; }
}
function setEnabled(value) {
  const text = value === true ? '1' : '0';
  try { if (fs.readFileSync(ENABLED_FILE, 'utf8') === text) return; } catch {}
  fs.mkdirSync(path.dirname(ENABLED_FILE), { recursive: true, mode: 0o700 });
  const temp = ENABLED_FILE + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex');
  try { fs.writeFileSync(temp, text, { flag: 'wx', mode: 0o600 }); fs.renameSync(temp, ENABLED_FILE); }
  finally { try { fs.unlinkSync(temp); } catch {} }
}
function key(create = false) {
  if (secret?.length === 32) return secret;
  try { secret = fs.readFileSync(KEY_FILE); }
  catch (error) {
    if (error.code !== 'ENOENT' || !create) throw error;
    fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true, mode: 0o700 });
    try { fs.writeFileSync(KEY_FILE, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 }); }
    catch (writeError) { if (writeError.code !== 'EEXIST') throw writeError; }
    secret = fs.readFileSync(KEY_FILE);
  }
  if (secret.length !== 32) throw new Error('Kunci server uji tidak valid');
  return secret;
}
function sign(data, signingKey) {
  const encoded = Buffer.from(JSON.stringify(data)).toString('base64url');
  return encoded + '.' + crypto.createHmac('sha256', signingKey).update(encoded).digest('base64url');
}
function verify(token, signingKey, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 512) return null;
  const [encoded, signature, extra] = token.split('.');
  if (!encoded || !signature || extra) return null;
  const actual = Buffer.from(signature, 'base64url'), expected = crypto.createHmac('sha256', signingKey).update(encoded).digest();
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const value = JSON.parse(Buffer.from(encoded, 'base64url'));
    return value.scope === 'speedtest' && /^[a-f0-9]{24}$/.test(value.nonce) && Number.isFinite(value.exp) && value.exp > now && value.exp <= now + TTL_MS ? value : null;
  } catch { return null; }
}
function prune(map, now) { for (const [id, value] of map) if (value.exp <= now) map.delete(id); }
function issue(customerId, now = Date.now()) {
  if (!enabled()) throw Object.assign(new Error('Speedtest belum diaktifkan.'), { status: 403, code: 'SPEEDTEST_DISABLED' });
  const signingKey = key(true), owner = crypto.createHmac('sha256', signingKey).update(String(customerId)).digest('hex');
  prune(issued, now);
  if (issued.has(owner)) throw Object.assign(new Error('Tunggu sebentar sebelum mengulang tes.'), { status: 429, retryAfter: Math.ceil((issued.get(owner).exp - now) / 1000) });
  if (issued.size >= 4096) throw Object.assign(new Error('Server uji sedang sibuk. Coba lagi nanti.'), { status: 503 });
  issued.set(owner, { exp: now + COOLDOWN_MS });
  return sign({ scope: 'speedtest', exp: now + TTL_MS, nonce: crypto.randomBytes(12).toString('hex') }, signingKey);
}
function cookie(ticket, secure) { return `${COOKIE}=${ticket}; Path=/speedtest; Max-Age=90; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`; }
function tokenFromRequest(req, name = COOKIE) {
  const part = String(req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(name + '='));
  return part ? part.slice(name.length + 1) : '';
}
function serve(req, res, url, { clientIp = '', signingKey, origin, featureEnabled } = {}) {
  if (!['/speedtest/download', '/speedtest/upload', '/speedtest/access', '/speedtest/session', '/speedtest/inline', '/speedtest/local', '/wifiku-local-speedtest.html'].includes(url.pathname)) return false;
  if (networkPolicy.restricted) clientIp = clientAddress(req);
  const answer = (status, error) => {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Connection': 'close', ...([429, 503].includes(status) ? { 'Retry-After': '5' } : {}) });
    res.end(JSON.stringify({ error }));
  };
  if (url.pathname === '/speedtest/access') {
    if (req.method !== 'GET') { answer(405, 'Metode tidak didukung'); return true; }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    const value = access(clientIp);
    if (!value.enabled) res.end(JSON.stringify(value));
    else void endpointIdentity(clientIp).then(endpoints => { if (!res.destroyed && !res.writableEnded) { const current = access(clientIp); res.end(JSON.stringify(current.enabled ? { ...current, endpoints } : current)); } }).catch(() => { if (!res.destroyed && !res.writableEnded) res.end(JSON.stringify(access(clientIp))); });
    return true;
  }
  if ((featureEnabled === undefined ? enabled() : featureEnabled) !== true) { answer(403, 'Speedtest belum diaktifkan.'); return true; }
  if (networkPolicy.restricted && !localRequest(req, clientIp, origin)) { answer(403, 'Tes hanya tersedia melalui jaringan lokal.'); return true; }
  const callerOrigin = String(req.headers.origin || ''), crossOrigin = Boolean(callerOrigin && callerOrigin !== origin);
  const inline = crossOrigin && Boolean(inlineTarget()) && inlineOrigins.has(callerOrigin);
  if (crossOrigin && !inline || url.pathname === '/speedtest/inline' && !inline) { answer(403, 'Domain tes lokal tidak diizinkan.'); return true; }
  if (inline) {
    if (!['/speedtest/inline','/speedtest/download','/speedtest/upload'].includes(url.pathname)) { answer(403, 'Jalur tes langsung tidak diizinkan.'); return true; }
    res.setHeader('Access-Control-Allow-Origin', callerOrigin); res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Expose-Headers', 'X-Speedtest-Client-IP, Retry-After'); res.setHeader('Timing-Allow-Origin', callerOrigin);
    if (req.method === 'OPTIONS') {
      const method = String(req.headers['access-control-request-method'] || ''), headers = String(req.headers['access-control-request-headers'] || '').toLowerCase().split(',').map(value=>value.trim()).filter(Boolean);
      if (!(url.pathname === '/speedtest/inline' ? ['GET','POST'] : url.pathname.endsWith('/download') ? ['GET'] : ['POST']).includes(method) || headers.some(value=>!['authorization','content-type','cache-control','pragma'].includes(value))) { answer(403, 'Permintaan awal tes tidak diizinkan.'); return true; }
      res.writeHead(204, {'Access-Control-Allow-Methods': url.pathname.endsWith('/download') ? 'GET' : url.pathname.endsWith('/upload') ? 'POST' : 'GET, POST', 'Access-Control-Allow-Headers':'Authorization, Content-Type, Cache-Control, Pragma', 'Access-Control-Max-Age':'120', 'Cache-Control':'no-store'}); res.end(); return true;
    }
    if (url.pathname === '/speedtest/inline') {
      if (req.method === 'GET') { res.writeHead(204, {'Cache-Control':'no-store'}); res.end(); return true; }
      if (req.method !== 'POST') { answer(405, 'Metode tidak didukung'); return true; }
      if (Number(req.headers['content-length'] || 0) > 2048) { answer(413, 'Permintaan terlalu besar'); return true; }
      let body='',size=0; const timer=setTimeout(()=>{answer(408,'Permintaan melewati batas waktu');req.destroy();},5000);timer.unref?.();
      req.once('close',()=>clearTimeout(timer));req.on('error',()=>clearTimeout(timer));
      req.on('data',chunk=>{size+=chunk.length;if(size>2048){answer(413,'Permintaan terlalu besar');req.destroy();return;}body+=chunk;});
      req.on('end',()=>{
        clearTimeout(timer);if(size>2048||res.writableEnded||res.destroyed)return;
        try{
          const value=signedValue(JSON.parse(body).ticket,'speedtest-local-launch',30000),now=Date.now();
          if(!value||value.inlineOrigin!==callerOrigin){answer(401,'Izin tes tidak valid. Mulai tes kembali.');return;}
          prune(redeemed,now);if(redeemed.has(value.nonce)){answer(401,'Izin tes sudah digunakan.');return;}if(redeemed.size>=2048){answer(503,'Server uji sedang sibuk.');return;}
          redeemed.set(value.nonce,{exp:value.exp});
          const permit=sign({scope:'speedtest-inline',owner:value.owner,nonce:crypto.randomBytes(12).toString('hex'),exp:now+TTL_MS,origin:callerOrigin,clientIp:normalizedIp(clientIp)},key());
          res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'private, no-store'});res.end(JSON.stringify({ok:true,permit,expiresAt:now+TTL_MS}));
        }catch{answer(401,'Izin tes tidak valid. Mulai tes kembali.');}
      });return true;
    }
  }
  if (['/speedtest/local', '/wifiku-local-speedtest.html'].includes(url.pathname)) {
    if (!networkPolicy.restricted || req.method !== 'GET') { answer(405, 'Metode tidak didukung'); return true; }
    fs.promises.readFile(path.join(__dirname, '../public/wifiku-local-speedtest.html')).then(body => {
      if (res.destroyed) return;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' }); res.end(body);
    }).catch(() => answer(503, 'Halaman tes belum tersedia.'));
    return true;
  }
  if (!inline && (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']) || req.headers.origin && origin && req.headers.origin !== origin)) { answer(403, 'Permintaan lintas situs ditolak'); return true; }
  if (url.pathname === '/speedtest/session') {
    if (!networkPolicy.restricted || !['GET', 'POST'].includes(req.method)) { answer(405, 'Metode tidak didukung'); return true; }
    const respond = async (value, sourceIp) => { const endpoints = await endpointIdentity(sourceIp || clientIp); if (!res.destroyed && !res.writableEnded) { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }); res.end(JSON.stringify({ ...value, endpoints })); } };
    if (req.method === 'GET') {
      let session; try { session = signedValue(tokenFromRequest(req, LOCAL_COOKIE), 'speedtest-local-session', LOCAL_SESSION_MS); } catch {}
      if (!session) { answer(401, 'Buka kembali tes dari WifiKu.'); return true; }
      try { res.setHeader('Set-Cookie', cookie(issue(session.owner), origin?.startsWith('https:'))); void respond({ ok: true, owner: session.owner, expiresAt: Date.now() + TTL_MS }, normalizedIp(session.clientIp)); }
      catch (error) { answer(error.status || 503, error.status ? error.message : 'Server uji belum tersedia.'); }
      return true;
    }
    if (Number(req.headers['content-length'] || 0) > 2048) { answer(413, 'Permintaan terlalu besar'); return true; }
    let body = '', size = 0;
    const timer = setTimeout(() => { answer(408, 'Permintaan melewati batas waktu'); req.destroy(); }, 5000); timer.unref?.();
    req.once('close', () => clearTimeout(timer)); req.on('error', () => clearTimeout(timer));
    req.on('data', chunk => { size += chunk.length; if (size > 2048) { answer(413, 'Permintaan terlalu besar'); req.destroy(); return; } body += chunk; });
    req.on('end', () => {
      clearTimeout(timer); if (size > 2048 || res.writableEnded || res.destroyed) return;
      try {
        const ticket = JSON.parse(body).ticket, value = signedValue(ticket, 'speedtest-local-launch', 30000);
        if (!value) { answer(401, 'Izin tes berakhir. Buka kembali dari WifiKu.'); return; }
        const now = Date.now(); prune(redeemed, now);
        if (redeemed.has(value.nonce)) { answer(401, 'Izin tes sudah digunakan.'); return; }
        if (redeemed.size >= 2048) { answer(503, 'Server uji sedang sibuk.'); return; }
        redeemed.set(value.nonce, { exp: value.exp });
        const session = sign({ scope: 'speedtest-local-session', owner: value.owner, nonce: crypto.randomBytes(12).toString('hex'), exp: now + LOCAL_SESSION_MS, ...(normalizedIp(value.clientIp) ? { clientIp: normalizedIp(value.clientIp) } : {}) }, key());
        res.setHeader('Set-Cookie', `${LOCAL_COOKIE}=${session}; Path=/speedtest; Max-Age=300; HttpOnly; SameSite=Strict${origin?.startsWith('https:') ? '; Secure' : ''}`);
        void respond({ ok: true, owner: value.owner }, normalizedIp(value.clientIp));
      } catch { answer(401, 'Izin tes tidak valid. Buka kembali dari WifiKu.'); }
    });
    return true;
  }
  if (url.pathname.endsWith('/download') ? req.method !== 'GET' : req.method !== 'POST') { answer(405, 'Metode tidak didukung'); return true; }
  let ticket;
  try {
    if (inline) { const raw=String(req.headers.authorization||'').match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/)?.[1];ticket=signedValue(raw,'speedtest-inline',TTL_MS);if(ticket&&(ticket.origin!==callerOrigin||ticket.clientIp!==normalizedIp(clientIp)))ticket=null; }
    else ticket = verify(tokenFromRequest(req), signingKey || key());
  } catch {}
  if (!ticket) { answer(401, 'Izin tes berakhir. Mulai tes kembali.'); return true; }
  const download = url.pathname.endsWith('/download'), text = url.searchParams.get('bytes') || '0', requested = Number(text);
  if (download && (!/^\d{1,8}$/.test(text) || requested > MAX_REQUEST)) { answer(400, 'Ukuran pengujian tidak valid'); return true; }
  const declared = req.headers['content-length'];
  if (!download && declared !== undefined && (!/^\d{1,8}$/.test(String(declared)) || Number(declared) > MAX_REQUEST)) { answer(413, 'Ukuran pengujian terlalu besar'); return true; }
  const now = Date.now(); prune(budgets, now);
  let budget = budgets.get(ticket.nonce);
  if (!budget) {
    if (budgets.size >= 2048) { answer(503, 'Server uji sedang sibuk'); return true; }
    budget = { exp: ticket.exp, bytes: 0, requests: 0, active: 0 }; budgets.set(ticket.nonce, budget);
  }
  if (concurrent >= 2 || budget.active >= 1) { answer(429, 'Server uji sedang digunakan. Coba lagi nanti.'); return true; }
  if (budget.requests >= 64 || budget.bytes + (download ? requested : Number(declared || 0)) > MAX_BYTES) { answer(429, 'Batas pengujian tercapai'); return true; }
  concurrent++; budget.active++; budget.requests++;
  let released = false;
  const release = () => { if (released) return; released = true; concurrent--; budget.active--; clearTimeout(timer); };
  const timer = setTimeout(() => { req.destroy(); res.destroy(); }, 15000); timer.unref?.();
  res.once('finish', release); res.once('close', release); req.once('aborted', release); req.on('error', () => res.destroy());
  res.setHeader('Cache-Control', 'no-store, no-transform');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Speedtest-Client-IP', String(clientIp).replace(/[\r\n]/g, '').slice(0, 64));
  if (download) {
    budget.bytes += requested;
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': requested });
    if (!requested) { res.end(); return true; }
    payload ||= crypto.randomBytes(65536);
    let left = requested;
    const pump = () => {
      while (left > 0 && !res.destroyed) {
        const size = Math.min(left, payload.length); left -= size;
        if (!res.write(payload.subarray(0, size))) { res.once('drain', pump); return; }
      }
      if (!res.destroyed) res.end();
    };
    pump();
  } else {
    let received = 0, exceeded = false;
    req.on('data', chunk => {
      if (exceeded) return;
      received += chunk.length; budget.bytes += chunk.length;
      if (received > MAX_REQUEST || budget.bytes > MAX_BYTES) { exceeded = true; answer(413, 'Batas pengujian tercapai'); req.destroy(); }
    });
    req.on('end', () => { if (!res.writableEnded && !res.destroyed) { res.writeHead(200, { 'Content-Length': 0 }); res.end(); } });
  }
  return true;
}
module.exports = { issue, cookie, serve, enabled, setEnabled, access, clientAddress, localRequest, launch, inlineTarget, __test: { sign, verify, TTL_MS, MAX_BYTES, MAX_REQUEST, createEndpointResolver } };
