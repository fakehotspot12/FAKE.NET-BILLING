'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const KEY_FILE = path.join(__dirname, '../data/private/wifiku-speedtest.key');
const ENABLED_FILE = path.join(__dirname, '../data/private/wifiku-speedtest.enabled');
const COOKIE = 'wifikuSpeedtest';
const TTL_MS = 90000, COOLDOWN_MS = 60000, MAX_BYTES = 128 * 1024 * 1024, MAX_REQUEST = 16 * 1024 * 1024;
let secret, payload, concurrent = 0;
const issued = new Map(), budgets = new Map();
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
function tokenFromRequest(req) {
  const part = String(req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(COOKIE + '='));
  return part ? part.slice(COOKIE.length + 1) : '';
}
function serve(req, res, url, { clientIp = '', signingKey, origin, featureEnabled } = {}) {
  if (!['/speedtest/download', '/speedtest/upload'].includes(url.pathname)) return false;
  const answer = (status, error) => {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Connection': 'close', ...([429, 503].includes(status) ? { 'Retry-After': '5' } : {}) });
    res.end(JSON.stringify({ error }));
  };
  if ((featureEnabled === undefined ? enabled() : featureEnabled) !== true) { answer(403, 'Speedtest belum diaktifkan.'); return true; }
  if (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']) || req.headers.origin && origin && req.headers.origin !== origin) { answer(403, 'Permintaan lintas situs ditolak'); return true; }
  if (url.pathname.endsWith('/download') ? req.method !== 'GET' : req.method !== 'POST') { answer(405, 'Metode tidak didukung'); return true; }
  let ticket;
  try { ticket = verify(tokenFromRequest(req), signingKey || key()); } catch {}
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
module.exports = { issue, cookie, serve, enabled, setEnabled, __test: { sign, verify, TTL_MS, MAX_BYTES, MAX_REQUEST } };
