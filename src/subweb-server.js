'use strict';
const wifiKuSpeedtest = require('./wifiku-speedtest');

const fs = require('fs/promises');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const net = require('net');
const { URL } = require('url');
const packageInfo = require('../package.json');
const portalPolicy = require('./public-portal-policy');

const SUBWEB_KIND = String(process.env.SUBWEB_KIND || 'all').trim().toLowerCase();
const HOST = process.env.SUBWEB_HOST || process.env.HOST || '0.0.0.0';
const BILLING_BASE_URL = process.env.BILLING_BASE_URL || `http://127.0.0.1:${Number(process.env.PORT || 8891)}`;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SUBWEB_PORTS = {
  isolir: Number(process.env.ISOLIR_PORT || 8892),
  voucher: Number(process.env.VOUCHER_PORT || 8893),
  wifiku: Number(process.env.WIFIKU_PORT || 8894)
};
const PORT = Number(
  process.env[`SUBWEB_${SUBWEB_KIND.toUpperCase()}_PORT`]
  || process.env[`${SUBWEB_KIND.toUpperCase()}_PORT`]
  || (SUBWEB_KIND === 'all' ? process.env.SUBWEB_PORT : '')
  || SUBWEB_PORTS[SUBWEB_KIND]
  || 8893
);
const PUBLIC_URLS = {
  isolir: process.env.ISOLIR_PUBLIC_URL || process.env.PUBLIC_ISOLIR_URL || '',
  voucher: process.env.VOUCHER_PUBLIC_URL || process.env.PUBLIC_VOUCHER_URL || '',
  wifiku: process.env.WIFIKU_PUBLIC_URL || process.env.PUBLIC_WIFIKU_URL || '',
  payment: process.env.PAYMENT_PUBLIC_URL || process.env.PUBLIC_PAYMENT_URL || ''
};
const FETCH_BILLING_JSON_MAX_BYTES = Math.max(
  64 * 1024,
  Number(process.env.SUBWEB_FETCH_BILLING_JSON_MAX_BYTES || 512 * 1024) || 512 * 1024
);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon'
};

const APP_VERSION = String(packageInfo.version || '0.0.0');

const COMMON_FILES = new Set([
  '/fakenet-logo.png',
  '/favicon.ico'
]);

const PAYMENT_FILES = new Set([
  '/payment-invoice.html',
  '/payment-invoice.css',
  '/payment-invoice.js'
]);

const SUBWEB_CONFIG = {
  isolir: {
    root: '/isolir.html',
    paths: new Map([
      ['/', '/isolir.html'],
      ['/isolir', '/isolir.html'],
      ['/isolir/', '/isolir.html'],
      ['/payment', '/payment-invoice.html'],
      ['/payment/', '/payment-invoice.html']
    ]),
    files: new Set([
      '/isolir.html',
      '/isolir.css',
      '/isolir.js',
      ...PAYMENT_FILES,
      ...COMMON_FILES
    ])
  },
  voucher: {
    root: '/order-voucher.html',
    paths: new Map([
      ['/', '/order-voucher.html'],
      ['/voucher', '/order-voucher.html'],
      ['/voucher/', '/order-voucher.html']
    ]),
    files: new Set([
      '/order-voucher.html',
      '/buy.html',
      '/status-order.html',
      '/hotspot-voucher.html',
      '/hotspot-voucher.css',
      '/hotspot-voucher.js',
      '/scan-voucher.html',
      '/scan-voucher.css',
      '/scan-voucher.js',
      '/jsQR.js',
      ...COMMON_FILES
    ])
  },
  wifiku: {
    root: '/wifiku.html',
    paths: new Map([
      ['/', '/wifiku.html'],
      ['/wifiku', '/wifiku.html'],
      ['/wifiku/', '/wifiku.html'],
      ['/payment', '/payment-invoice.html'],
      ['/payment/', '/payment-invoice.html']
    ]),
    files: new Set([
      '/wifiku.html',
      '/wifiku.css',
      '/wifiku.js',
      '/wifiku-theme.js',
      '/wifiku-speedtest.js',
      '/wifiku-local-speedtest.js',
      '/vendor/cloudflare-speedtest-1.17.0.js',
      '/support-chat.svg',
      ...PAYMENT_FILES,
      ...COMMON_FILES
    ])
  }
};

const ALL_PUBLIC_PATHS = new Map([
  ['/', '/isolir.html'],
  ['/isolir', '/isolir.html'],
  ['/isolir/', '/isolir.html'],
  ['/voucher', '/order-voucher.html'],
  ['/voucher/', '/order-voucher.html'],
  ['/wifiku', '/wifiku.html'],
  ['/wifiku/', '/wifiku.html'],
  ['/payment', '/payment-invoice.html'],
  ['/payment/', '/payment-invoice.html']
]);

const ALL_PUBLIC_FILES = new Set([
  '/isolir.html',
  '/isolir.css',
  '/isolir.js',
  '/order-voucher.html',
  '/buy.html',
  '/status-order.html',
  '/hotspot-voucher.html',
  '/hotspot-voucher.css',
  '/hotspot-voucher.js',
  '/scan-voucher.html',
  '/scan-voucher.css',
  '/scan-voucher.js',
  '/jsQR.js',
  '/wifiku.html',
  '/wifiku.css',
  '/wifiku.js',
  '/wifiku-theme.js',
  '/wifiku-speedtest.js',
  '/wifiku-local-speedtest.js',
  '/vendor/cloudflare-speedtest-1.17.0.js',
  '/support-chat.svg',
  '/payment-invoice.html',
  '/payment-invoice.css',
  '/payment-invoice.js',
  ...COMMON_FILES
]);

function activeConfig() {
  if (SUBWEB_KIND === 'all') {
    return {
      root: '/isolir.html',
      paths: ALL_PUBLIC_PATHS,
      files: ALL_PUBLIC_FILES
    };
  }
  return SUBWEB_CONFIG[SUBWEB_KIND] || SUBWEB_CONFIG.isolir;
}

function cacheControl(ext = '') {
  if (['.html', '.js', '.css'].includes(ext)) return 'no-store';
  return 'public, max-age=86400';
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function requestIsHttps(req = {}) {
  const forwardedProto = trustedProxyPeer(req)
    ? String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() : '';
  return forwardedProto === 'https' || req.socket?.encrypted === true;
}

function normalizedIp(value = '') {
  const text = String(value || '').split(',')[0].trim().replace(/^::ffff:/, '');
  return net.isIP(text) ? text : '';
}

function trustedProxyPeer(req = {}) {
  const peer = normalizedIp(req.socket?.remoteAddress);
  if (peer === '127.0.0.1' || peer === '::1') return true;
  return String(process.env.SUBWEB_TRUSTED_PROXY_IPS || '').split(/[\s,]+/)
    .map(normalizedIp).filter(Boolean).includes(peer);
}

function clientAddress(req = {}) {
  const peer = normalizedIp(req.socket?.remoteAddress);
  if (trustedProxyPeer(req)) {
    const cloudflare = normalizedIp(req.headers?.['cf-connecting-ip']);
    if (req.headers?.['cf-ray'] && cloudflare) return cloudflare;
    return normalizedIp(req.headers?.['x-forwarded-for']) || peer;
  }
  return peer;
}

function applySecurityHeaders(req = {}, res = {}) {
  if (!res || typeof res.setHeader !== 'function') return;
  const speedtestTarget = ['wifiku', 'all'].includes(SUBWEB_KIND) ? ' https://speed.cloudflare.com' + (wifiKuSpeedtest.inlineTarget() ? ' ' + wifiKuSpeedtest.inlineTarget() : '') : '';
  const headers = {
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:; connect-src 'self'${speedtestTarget}; frame-src https://www.google.com https://maps.google.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self' http: https:`,
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(self)'
  };
  if (requestIsHttps(req)) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  for (const [name, value] of Object.entries(headers)) {
    if (!res.hasHeader?.(name)) res.setHeader(name, value);
  }
}

function notFound(res) {
  sendJson(res, 404, { ok: false, error: 'Halaman subweb tidak tersedia' });
}

function escapeHtmlAttribute(value = '') {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function mappedStaticPath(pathname = '') {
  const config = activeConfig();
  const direct = config.paths.get(pathname);
  if (direct) return direct;
  if (config.files.has(pathname)) return pathname;
  if (pathname.startsWith('/voucher/')) {
    const nested = `/${pathname.slice('/voucher/'.length)}`;
    if (config.files.has(nested)) return nested;
  }
  if (pathname.startsWith('/wifiku/')) {
    const nested = `/${pathname.slice('/wifiku/'.length)}`;
    if (config.files.has(nested)) return nested;
  }
  if (pathname.startsWith('/isolir/')) {
    const nested = `/${pathname.slice('/isolir/'.length)}`;
    if (config.files.has(nested)) return nested;
  }
  return '';
}

function requestOrigin(req) {
  const proto = requestIsHttps(req) ? 'https' : 'http';
  const host = String((trustedProxyPeer(req) ? req.headers['x-forwarded-host'] : '')
    || req.headers.host || '127.0.0.1:' + PORT).split(',')[0].trim();
  return `${proto}://${host}`;
}

function absoluteSubwebUrl(req, value = '/') {
  try {
    return new URL(value || '/', requestOrigin(req)).toString();
  } catch {
    return value || '/';
  }
}

function fetchBillingJson(pathname = '/', req = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(pathname, BILLING_BASE_URL);
    const request = http.request(target, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-forwarded-host': req.headers?.host || '',
        'x-forwarded-proto': String(req.headers?.['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http',
        'x-forwarded-by': `fakenet-billing-${SUBWEB_KIND}`
      },
      timeout: 2500
    }, (response) => {
      const chunks = [];
      let totalBytes = 0;
      response.on('data', (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes > FETCH_BILLING_JSON_MAX_BYTES) {
          request.destroy(new Error('Response branding billing terlalu besar'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on('timeout', () => {
      request.destroy(new Error('Timeout membaca branding billing'));
    });
    request.on('error', reject);
    request.end();
  });
}

async function subwebBrandingMeta(req = {}) {
  try {
    const payload = await fetchBillingJson('/api/branding', req);
    const branding = payload?.branding || {};
    const title = String(branding.businessName || 'ISP Billing').trim() || 'ISP Billing';
    const description = String(branding.appSubtitle || 'Billing ISP dan RT/RW Net').trim() || 'Billing ISP dan RT/RW Net';
    const icon = String(branding.logoUrl || '/fakenet-logo.png').trim() || '/fakenet-logo.png';
    const logoVersion = crypto.createHash('sha1').update(icon).digest('hex').slice(0, 16);
    const image = `/branding-preview.png?v=${logoVersion}`;
    return {
      title: escapeHtmlAttribute(title),
      description: escapeHtmlAttribute(description),
      icon: escapeHtmlAttribute(icon),
      image: escapeHtmlAttribute(absoluteSubwebUrl(req, image)),
      url: escapeHtmlAttribute(absoluteSubwebUrl(req, req.url || '/'))
    };
  } catch {
    return {
      title: 'ISP Billing',
      description: 'Billing ISP dan RT/RW Net',
      icon: '/fakenet-logo.png',
      image: escapeHtmlAttribute(absoluteSubwebUrl(req, '/fakenet-logo.png')),
      url: escapeHtmlAttribute(absoluteSubwebUrl(req, req.url || '/'))
    };
  }
}

async function subwebMetaTags(req = {}, brandingMeta) {
  const meta = brandingMeta || await subwebBrandingMeta(req);
  return [
    `<meta name="description" content="${meta.description}">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:title" content="${meta.title}">`,
    `<meta property="og:description" content="${meta.description}">`,
    `<meta property="og:image" content="${meta.image}">`,
    `<meta property="og:url" content="${meta.url}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${meta.title}">`,
    `<meta name="twitter:description" content="${meta.description}">`,
    `<meta name="twitter:image" content="${meta.image}">`
  ].join('\n    ');
}

async function subwebRuntimeBody(ext = '', body = Buffer.alloc(0), req = {}) {
  if (!['.html', '.js', '.css', '.webmanifest'].includes(ext)) return body;
  const original = body.toString('utf8');
  let next = original
    .replace(/__FAKENET_APP_VERSION__/g, APP_VERSION)
    .replace(/__FAKENET_BUILD_VERSION__/g, `v${APP_VERSION}`)
    .replace(/__FAKENET_RELEASE_DATE__/g, new Date().toISOString().slice(0, 10));
  if (next.includes('__FAKENET_META_')) {
    const meta = await subwebBrandingMeta(req);
    next = next
      .replace(/__FAKENET_META_TAGS__/g, await subwebMetaTags(req, meta))
      .replace(/__FAKENET_META_TITLE__/g, meta.title)
      .replace(/__FAKENET_META_DESCRIPTION__/g, meta.description)
      .replace(/__FAKENET_META_ICON__/g, meta.icon)
      .replace(/__FAKENET_META_IMAGE__/g, meta.image)
      .replace(/__FAKENET_META_URL__/g, meta.url);
  }
  return Buffer.from(next, 'utf8');
}

function urlWithPort(req, port, pathname = '/') {
  const url = new URL(requestOrigin(req));
  const local = net.isIP(url.hostname.replace(/^\[|\]$/g, '')) || url.hostname === 'localhost';
  if (local || url.port || Number(port) !== PORT) url.port = String(port);
  url.pathname = pathname;
  url.search = '';
  return url.toString();
}

function normalizePublicUrl(value = '', fallbackPath = '/') {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    const url = new URL(text);
    if (url.pathname === '/' && fallbackPath !== '/') {
      url.pathname = fallbackPath;
    }
    return url.toString();
  } catch {
    return '';
  }
}

function subwebUrls(req) {
  const host = new URL(requestOrigin(req)).hostname.replace(/^\[|\]$/g, '');
  const configured = net.isIP(host) || host === 'localhost' ? {} : PUBLIC_URLS;
  const isolir = normalizePublicUrl(configured.isolir, '/isolir') || urlWithPort(req, SUBWEB_PORTS.isolir, '/isolir');
  return {
    isolir,
    voucher: normalizePublicUrl(configured.voucher, '/voucher') || urlWithPort(req, SUBWEB_PORTS.voucher, '/voucher'),
    wifiku: normalizePublicUrl(configured.wifiku, '/wifiku') || urlWithPort(req, SUBWEB_PORTS.wifiku, '/wifiku'),
    payment: normalizePublicUrl(configured.payment, '/payment-invoice.html') || new URL('/payment-invoice.html', isolir).toString()
  };
}

function redirectKnownSubweb(req, res, pathname = '') {
  const urls = subwebUrls(req);
  const redirects = [
    { kind: 'isolir', match: pathname === '/isolir' || pathname.startsWith('/isolir/') },
    { kind: 'voucher', match: pathname === '/voucher' || pathname.startsWith('/voucher/') },
    { kind: 'wifiku', match: pathname === '/wifiku' || pathname.startsWith('/wifiku/') }
  ];
  const target = redirects.find((item) => item.match && SUBWEB_KIND !== 'all' && SUBWEB_KIND !== item.kind);
  if (!target) return false;
  res.writeHead(302, {
    Location: urls[target.kind],
    'Cache-Control': 'no-store'
  });
  res.end();
  return true;
}

async function serveStatic(req, res, pathname = '') {
  if (pathname.startsWith('/uploads/')) {
    proxyToBilling(req, res);
    return;
  }
  const publicPath = mappedStaticPath(pathname);
  if (!publicPath) {
    notFound(res);
    return;
  }
  const filePath = path.normalize(path.join(PUBLIC_DIR, publicPath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    notFound(res);
    return;
  }
  try {
    const ext = path.extname(filePath);
    const body = await subwebRuntimeBody(ext, await fs.readFile(filePath), req);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': cacheControl(ext)
    });
    res.end(body);
  } catch (error) {
    if (error.code === 'ENOENT') {
      notFound(res);
      return;
    }
    console.error(`Subweb static error: ${error.message || error}`);
    sendJson(res, 500, { ok: false, error: 'Subweb gagal membaca file' });
  }
}

function proxyTargetUrl(reqUrl = '/') {
  const base = new URL(BILLING_BASE_URL);
  const target = new URL(reqUrl, base);
  target.protocol = base.protocol;
  target.host = base.host;
  return target;
}

function proxyToBilling(req, res) {
  const target = proxyTargetUrl(req.url || '/');
  const remoteIp = clientAddress(req);
  const headers = {
    ...req.headers,
    host: target.host,
    'x-forwarded-for': remoteIp,
    'x-forwarded-host': req.headers.host || '',
    'x-forwarded-proto': requestIsHttps(req) ? 'https' : 'http',
    'x-forwarded-by': `fakenet-billing-${SUBWEB_KIND}`
  };
  delete headers['x-real-ip'];
  delete headers.forwarded;
  if (!trustedProxyPeer(req)) {
    delete headers['cf-ray'];
    delete headers['cf-connecting-ip'];
  }
  const proxyReq = http.request(target, {
    method: req.method,
    headers,
    timeout: 65000
  }, (proxyRes) => {
    const responseHeaders = { ...proxyRes.headers };
    delete responseHeaders['transfer-encoding'];
    res.writeHead(proxyRes.statusCode || 502, responseHeaders);
    proxyRes.pipe(res);
    res.on('close', () => proxyRes.destroy());
  });
  proxyReq.on('timeout', () => proxyReq.destroy(new Error('Upstream timeout')));
  req.on('aborted', () => proxyReq.destroy());
  proxyReq.on('error', (error) => {
    console.error(`Subweb proxy error: ${error.message || error}`);
    if (res.headersSent || res.destroyed) { res.destroy(); return; }
    sendJson(res, 502, {
      ok: false,
      error: 'Billing utama tidak bisa dihubungi'
    });
  });
  req.pipe(proxyReq);
}

function shouldProxy(pathname = '', method = 'GET') {
  return portalPolicy.proxyAllowed(SUBWEB_KIND, method, pathname);
}

const server = http.createServer(async (req, res) => {
  try {
    applySecurityHeaders(req, res);
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (['wifiku', 'all'].includes(SUBWEB_KIND) && wifiKuSpeedtest.serve(req, res, url, { clientIp: clientAddress(req), origin: requestOrigin(req) })) return;
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); }
    catch { sendJson(res, 400, { ok: false, error: 'Alamat halaman tidak valid' }); return; }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    if (url.pathname === '/api/public/subweb-config') {
      sendJson(res, 200, {
        ok: true,
        kind: SUBWEB_KIND,
        ports: SUBWEB_PORTS,
        urls: subwebUrls(req)
      });
      return;
    }
    if (shouldProxy(url.pathname, req.method)) {
      proxyToBilling(req, res);
      return;
    }
    if (!['GET', 'HEAD'].includes(req.method || 'GET')) {
      sendJson(res, 405, { ok: false, error: 'Method tidak didukung di subweb' });
      return;
    }
    if (redirectKnownSubweb(req, res, pathname)) {
      return;
    }
    await serveStatic(req, res, pathname);
  } catch (error) {
    console.error(`Subweb request error: ${error.message || error}`);
    sendJson(res, 500, { ok: false, error: 'Subweb error' });
  }
});

server.headersTimeout = 15000;
server.requestTimeout = 30000;
if (require.main === module) server.listen(PORT, HOST, () => {
  console.log(`FAKE.NET Billing subweb ${SUBWEB_KIND} berjalan di http://${HOST}:${PORT}`);
  console.log(`Proxy API subweb menuju ${BILLING_BASE_URL}`);
});

module.exports = { __test: { server, clientAddress, requestOrigin, subwebUrls } };
