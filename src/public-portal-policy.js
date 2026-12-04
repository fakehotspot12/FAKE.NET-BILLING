'use strict';

const PAYMENT_CALLBACKS = new Set([
  '/tripay/webhook', '/tripay/callback', '/payment-gateway/webhook', '/payment-gateway/callback',
  '/api/public/payment-gateway/qris/callback', '/api/public/payment-gateway/tripay/webhook', '/api/public/payment-gateway/tripay/callback'
]);
function proxyAllowed(kind, method, pathname) {
  const verb = String(method || 'GET').toUpperCase();
  const read = verb === 'GET' || verb === 'HEAD';
  const kinds = kind === 'all' ? ['wifiku', 'isolir', 'voucher'] : [kind];
  if (read && ['/api/branding', '/branding-logo', '/branding-preview.png', '/manifest.webmanifest', '/api/public/wa-admin-contact'].includes(pathname)) return true;
  if (read && pathname.startsWith('/uploads/')) return true;
  if (verb === 'POST' && PAYMENT_CALLBACKS.has(pathname.replace(/\/+$/, ''))) return true;
  if (pathname === '/api/public/wifiku/speedtest') return kinds.includes('wifiku') && read;
  if (kinds.includes('wifiku') && /^\/api\/public\/wifiku\/(?:settings|request-otp|login|logout|me|clients|profile|reboot|wifi-options|wifi|wifi-password|wifi-ssid|house-photo|tickets(?:\/[a-f0-9-]{36}(?:\/(?:messages|read|photos)(?:\/[a-f0-9-]{36})?)?)?)$/i.test(pathname)) return ['GET', 'HEAD', 'POST', 'PATCH'].includes(verb);
  if (kinds.includes('voucher') && pathname === '/api/public/hotspot-voucher-online') return read;
  if (kinds.includes('voucher') && /^\/api\/public\/hotspot-voucher-orders(?:\/[^/]+(?:\/checkout)?)?$/.test(pathname)) return read || verb === 'POST';
  if (kinds.some(value => value === 'isolir' || value === 'wifiku')) {
    if (pathname === '/api/public/isolir/current-invoice' || pathname === '/api/public/payment-gateway/channels') return read;
    if (/^\/api\/public\/payment-gateway\/invoices\/[^/]+(?:\/checkout)?$/.test(pathname)) return read || verb === 'POST';
  }
  return false;
}
function publicLogoUpload(settings = {}, pathname = '') {
  const logo = String(settings.logoUrl || '').split('?')[0];
  return /^\/uploads\/profile\/[^/]+\.(png|jpe?g|webp)$/i.test(pathname) && logo === pathname;
}
function privateUploadAuthorized(data, user, pathname, auth, visible = () => true) {
  if (!user) return false;
  if (pathname.startsWith('/uploads/profile/')) return true;
  if (!pathname.startsWith('/uploads/member-house/')) return false;
  if (!['customers:manage', 'invoices:manage', 'billing-monitor:read', 'members:read', 'monitoring:read'].some(permission => auth.hasPermission(user, permission))) return false;
  const customer = (data.customers || []).find(row => [row.housePhotoUrl, row.memberHousePhotoUrl, row.photoUrl].includes(pathname));
  return Boolean(customer && visible(customer));
}
function sessionValid(session, customer, settings, phone, now = Date.now()) {
  return Boolean(session && customer && session.customerId === customer.id && session.expiresAt > now
    && session.phone === phone && (!settings.requireOtp || session.otpVerified === true));
}
function sameOriginWrite(req, origin) {
  if (String(req.headers?.['sec-fetch-site'] || '').toLowerCase() === 'cross-site') return false;
  const value = req.headers?.origin || req.headers?.referer;
  if (!value) return true;
  try { return new URL(value).origin === new URL(origin).origin; } catch { return false; }
}
module.exports = { proxyAllowed, publicLogoUpload, privateUploadAuthorized, sessionValid, sameOriginWrite };
