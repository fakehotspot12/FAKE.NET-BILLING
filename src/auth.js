'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createId } = require('./store');
const secureSecrets = require('./secure-secrets');

const SESSION_COOKIE = 'isp_finance_session';
const SESSION_DEFAULT_HOURS = Math.min(72, Math.max(1, Number(process.env.APP_SESSION_HOURS || 24)));
const SESSION_DEFAULT_AGE_SECONDS = SESSION_DEFAULT_HOURS * 60 * 60;
const SESSION_SAVE_THROTTLE_MS = Math.max(
  5_000,
  Number(process.env.AUTH_SESSION_SAVE_THROTTLE_MS || 30_000) || 30_000
);
const SESSION_CLEANUP_INTERVAL_MS = Math.max(
  60_000,
  Number(process.env.AUTH_SESSION_CLEANUP_INTERVAL_MS || 10 * 60 * 1000) || 10 * 60 * 1000
);
const PASSWORD_MIN_LENGTH = 6;
const PROFILE_PHOTO_URL_MAX_LENGTH = 240;
const SESSION_STORE_PATH = process.env.AUTH_SESSION_STORE_PATH
  || path.join(process.env.APP_ROOT || path.resolve(__dirname, '..'), 'data', 'auth-sessions.json');

const ROLE_DEFINITIONS = {
  admin: {
    label: 'Admin',
    description: 'Akses tertinggi untuk user, pengaturan sistem, billing, dan operasional.',
    permissions: [
      'dashboard:read',
      'activity:read',
      'diagnostics:read',
      'external-incomes:read',
      'external-incomes:write',
      'expenses:read',
      'expenses:write',
      'reports:daily:read',
      'reports:voucher:read',
      'billing-monitor:read',
      'settings:read',
      'settings:write',
      'users:manage',
      'customers:manage',
      'invoices:manage',
      'billing-settings:manage',
      'wa-gateway:manage',
      'wa-gateway:recover',
      'payment-gateway:manage',
      'xendit:read',
      'xendit:balance',
      'xendit:withdraw',
      'inventory:read',
      'inventory:write',
      'network-assets:read',
      'network-assets:write',
      'radius:read',
      'radius:write',
      'genieacs:read',
      'genieacs:write',
      'olt:read',
      'olt:manage',
      'olt:onu:delete',
      'olt:onu:reboot',
      'olt:onu:configure',
      'olt:tickets:write',
      'monitoring:read',
      'monitoring:write',
      'monitoring:check'
    ]
  },
  owner: {
    label: 'Owner',
    description: 'Akses bisnis dan operasional tanpa pengaturan sistem.',
    permissions: [
      'dashboard:read',
      'activity:read',
      'diagnostics:read',
      'external-incomes:read',
      'external-incomes:write',
      'expenses:read',
      'expenses:write',
      'reports:daily:read',
      'reports:voucher:read',
      'billing-monitor:read',
      'customers:manage',
      'invoices:manage',
      'billing-settings:manage',
      'wa-gateway:manage',
      'wa-gateway:recover',
      'payment-gateway:manage',
      'xendit:read',
      'xendit:balance',
      'xendit:withdraw',
      'inventory:read',
      'inventory:write',
      'network-assets:read',
      'network-assets:write',
      'radius:read',
      'radius:write',
      'genieacs:read',
      'genieacs:write',
      'olt:read',
      'olt:manage',
      'olt:onu:delete',
      'olt:onu:reboot',
      'olt:onu:configure',
      'olt:tickets:write',
      'monitoring:read',
      'monitoring:write',
      'monitoring:check'
    ]
  },
  finance: {
    label: 'Finance',
    description: 'Kelola pemasukan, pengeluaran, laporan tagihan, transaksi billing, dan Radius.',
    permissions: [
      'dashboard:read',
      'activity:read',
      'olt:tickets:create',
      'external-incomes:read',
      'external-incomes:write',
      'expenses:read',
      'expenses:write',
      'reports:daily:read',
      'reports:voucher:read',
      'billing-monitor:read',
      'customers:manage',
      'invoices:manage',
      'billing-settings:manage',
      'wa-gateway:manage',
      'wa-gateway:recover',
      'payment-gateway:manage',
      'xendit:read',
      'radius:read',
      'radius:write'
    ]
  },
  secretary: {
    label: 'Sekretaris',
    description: 'Administrator kedua dengan kewenangan setara Admin, termasuk pengguna, pengaturan, billing, dan operasional.',
    permissions: []
  },
  technician: {
    label: 'Teknisi',
    description: 'Akses teknis lapangan tanpa data kas, pemasukan, atau pengeluaran.',
    permissions: [
      'dashboard:read',
      'activity:read',
      'inventory:read',
      'inventory:write',
      'network-assets:read',
      'radius:read',
      'radius:ppp-users:write',
      'radius:hotspot-free:write',
      'members:read',
      'members:contact:write',
      'genieacs:read',
      'genieacs:write',
      'olt:read',
      'olt:onu:delete',
      'olt:onu:reboot',
      'olt:onu:configure',
      'olt:tickets:write',
      'monitoring:read',
      'monitoring:fiber:create',
      'monitoring:check'
    ]
  },
  noc: {
    label: 'NOC',
    description: 'Kelola aset dan monitoring jaringan tanpa akses buku kas.',
    permissions: [
      'dashboard:read',
      'activity:read',
      'inventory:read',
      'network-assets:read',
      'network-assets:write',
      'radius:read',
      'radius:write',
      'genieacs:read',
      'genieacs:write',
      'olt:read',
      'olt:manage',
      'olt:onu:delete',
      'olt:onu:reboot',
      'olt:onu:configure',
      'olt:tickets:write',
      'monitoring:read',
      'monitoring:write',
      'monitoring:check'
    ]
  },
  partner: {
    label: 'Mitra / Reseller',
    description: 'Kelola pelanggan, invoice, pembayaran, dan PPPoE milik mitra sesuai suffix username yang ditentukan.',
    permissions: [
      'billing-monitor:read',
      'customers:manage',
      'invoices:manage',
      'members:read',
      'radius:read',
      'radius:ppp-users:write'
    ]
  },
  reseller_voucher: {
    label: 'Reseller Voucher',
    description: 'Jual dan kelola voucher hotspot, melihat member/tagihan yang terkait, tanpa akses kas pengeluaran.',
    permissions: [
      'dashboard:read',
      'reports:voucher:read',
      'radius:read',
      'radius:write'
    ]
  },
  collector: {
    label: 'Collector',
    description: 'Tukang tagihan pembayaran: melihat tagihan, kirim reminder, dan mencatat pembayaran.',
    permissions: [
      'dashboard:read',
      'reports:daily:read',
      'billing-monitor:read',
      'customers:manage',
      'invoices:manage'
    ]
  },
  viewer: {
    label: 'Viewer',
    description: 'Lihat dashboard, monitoring OLT dan tiket tanpa buku kas, pengaturan, atau aksi teknis.',
    permissions: [
      'dashboard:read'
    ]
  }
};

// Menu visibility does not grant ONU writes or ticket handling to read-only roles.
for (const [role, definition] of Object.entries(ROLE_DEFINITIONS)) {
  const reseller = ['partner', 'reseller_voucher'].includes(role);
  if (!reseller && role !== 'finance' && !definition.permissions.includes('olt:read')) definition.permissions.push('olt:read');
  if (!reseller && role !== 'collector' && !definition.permissions.includes('olt:tickets:read')) definition.permissions.push('olt:tickets:read');
}
// Keep the role/audit identity distinct while inheriting every administrator permission.
ROLE_DEFINITIONS.secretary.permissions = [...ROLE_DEFINITIONS.admin.permissions];

const sessions = new Map();
let sessionsLoaded = false;
let sessionCleanupTimer = null;

function pruneExpiredSessions(now = Date.now()) {
  let changed = false;
  for (const [id, session] of sessions.entries()) {
    if (!session || Number(session.expiresAt || 0) <= now) {
      sessions.delete(id);
      changed = true;
    }
  }
  return changed;
}

function startSessionCleanupTimer() {
  if (sessionCleanupTimer) return;
  sessionCleanupTimer = setInterval(() => {
    if (!sessionsLoaded) return;
    if (pruneExpiredSessions()) saveSessions();
  }, SESSION_CLEANUP_INTERVAL_MS);
  sessionCleanupTimer.unref?.();
}

function loadSessions() {
  if (sessionsLoaded) return;
  sessionsLoaded = true;
  try {
    const stored = JSON.parse(fs.readFileSync(SESSION_STORE_PATH, 'utf8'));
    for (const item of Array.isArray(stored) ? stored : []) {
      if (item?.id && item.userId && Number(item.expiresAt) > Date.now()) {
        sessions.set(String(item.id), {
          userId: String(item.userId),
          maxAgeSeconds: Number(item.maxAgeSeconds) || SESSION_DEFAULT_AGE_SECONDS,
          expiresAt: Number(item.expiresAt),
          csrfToken: typeof item.csrfToken === 'string' ? item.csrfToken : ''
        });
      }
    }
  } catch {
    // Sesi lama yang hilang atau file belum ada tidak boleh menghalangi login.
  }
  startSessionCleanupTimer();
}

function saveSessions() {
  try {
    pruneExpiredSessions();
    fs.mkdirSync(path.dirname(SESSION_STORE_PATH), { recursive: true });
    const rows = [...sessions.entries()]
      .filter(([, session]) => Number(session.expiresAt) > Date.now())
      .map(([id, session]) => ({ id, ...session }));
    const temporaryPath = `${SESSION_STORE_PATH}.tmp`;
    fs.writeFileSync(temporaryPath, `${JSON.stringify(rows)}\n`, { mode: 0o600 });
    fs.renameSync(temporaryPath, SESSION_STORE_PATH);
  } catch {
    // Login tetap berjalan apabila storage sesi sementara tidak dapat ditulis.
  }
}

let sessionSaveTimer = null;

function scheduleSessionSave() {
  if (sessionSaveTimer) return;
  sessionSaveTimer = setTimeout(() => {
    sessionSaveTimer = null;
    saveSessions();
  }, SESSION_SAVE_THROTTLE_MS);
  sessionSaveTimer.unref?.();
}

function normalizeRole(role) {
  return ROLE_DEFINITIONS[role] ? role : 'viewer';
}

function roleUnitLabel(role) {
  return ROLE_DEFINITIONS[normalizeRole(role)].label;
}

function roleSupportsNasLock(role) {
  return ['partner', 'reseller_voucher', 'collector', 'technician'].includes(normalizeRole(role));
}

function permissionsForRole(role) {
  return ROLE_DEFINITIONS[normalizeRole(role)].permissions;
}

function publicRoles() {
  return Object.entries(ROLE_DEFINITIONS).map(([value, role]) => ({
    value,
    label: role.label,
    description: role.description,
    permissions: role.permissions
  }));
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const normalized = String(password || '');
  const hash = crypto.scryptSync(normalized, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, encoded) {
  const [scheme, salt, hash] = String(encoded || '').split('$');
  if (scheme !== 'scrypt' || !salt || !hash) {
    return false;
  }

  const expected = hashPassword(password, salt).split('$')[2];
  const actualBuffer = Buffer.from(hash, 'hex');
  const expectedBuffer = Buffer.from(expected, 'hex');
  if (actualBuffer.length !== expectedBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuffer, expectedBuffer);
}

function publicUser(user) {
  if (!user) {
    return null;
  }

  const role = normalizeRole(user.role);
  const permissions = [...permissionsForRole(role)];
  const headTechnician=['technician','noc'].includes(role)&&/^Kepala Teknisi(?: dan Perlengkapan)?$/i.test(String(user.position||user.jobTitle||'').trim().replace(/\s+/g,' '));
  if(['admin','owner','secretary'].includes(role)||headTechnician)permissions.push('olt:reboot');
  if(['admin','secretary'].includes(role)||headTechnician)permissions.push('olt:pon:manage','olt:pnp:manage');
  const technicalTickets = permissions.includes('olt:tickets:write');
  const ticketCreationAllowed = technicalTickets || (typeof user.ticketCreationAllowed === 'boolean'
    ? user.ticketCreationAllowed : permissions.includes('olt:tickets:create'));
  const ticketCreationLimited = ticketCreationAllowed && !permissions.includes('olt:tickets:read');
  if (!ticketCreationAllowed) {
    for (const permission of ['olt:tickets:create', 'olt:tickets:read']) {
      const index = permissions.indexOf(permission);
      if (index >= 0) permissions.splice(index, 1);
    }
  } else if (!technicalTickets) {
    for (const permission of ['olt:tickets:create', 'olt:tickets:read']) {
      if (!permissions.includes(permission)) permissions.push(permission);
    }
  }
  const lockedNasIds = normalizeLockedNasIds(user);
  const lockedNasId = lockedNasIds[0] || String(user.lockedNasId || user.resellerNasId || user.voucherNasId || '').trim();
  const employeeId = user.employeeId || user.nik || user.nip || '';
  const photoUrl = user.photoUrl || user.avatarUrl || '';
  return {
    id: user.id,
    username: user.username,
    name: user.name || user.username,
    employeeId,
    nik: employeeId,
    position: user.position || user.jobTitle || '',
    unit: roleUnitLabel(role),
    department: roleUnitLabel(role),
    email: user.email || '',
    phone: user.phone || user.whatsapp || user.mobile || '',
    address: user.address || '',
    photoUrl,
    avatarUrl: photoUrl,
    role,
    roleLabel: ROLE_DEFINITIONS[role].label,
    active: user.active !== false,
    lastLoginAt: user.lastLoginAt || '',
    createdAt: user.createdAt || '',
    updatedAt: user.updatedAt || '',
    radbooxUsername: user.radbooxUsername || '',
    hasRadbooxPassword: Boolean(user.radbooxPasswordEnc || user.radbooxPassword),
    lockedNasId,
    lockedNasIds,
    lockedNasName: user.lockedNasName || '',
    lockedNasNames: user.lockedNasNames || user.lockedNasName || '',
    resellerNasId: lockedNasId,
    partnerId: user.partnerId || '',
    partnerCode: user.partnerCode || '',
    partnerName: user.partnerName || '',
    partnerDomain: user.partnerDomain || '',
    partnerUsernameSuffix: user.partnerUsernameSuffix || user.usernameSuffix || '',
    partnerUsernameSuffixes: normalizePartnerUsernameSuffixes(user),
    partnerIspSharePercent: Number(user.partnerIspSharePercent ?? user.ispSharePercent ?? 40) || 40,
    partnerSharePercent: Number(user.partnerSharePercent ?? user.resellerSharePercent ?? 60) || 60,
    ticketCreationAllowed,
    ticketCreationLimited,
    permissions
  };
}

function normalizePartnerUsernameSuffix(value = '') {
  let text = String(value || '').trim().toLowerCase();
  if (!text) return '';
  text = text.replace(/^\*+/, '').replace(/^@?/, '@');
  return /^@[a-z0-9.-]+\.[a-z]{2,}$/i.test(text) ? text : '';
}

function normalizePartnerUsernameSuffixes(payload = {}) {
  const values = [];
  const append = (value) => {
    if (Array.isArray(value)) {
      value.forEach(append);
      return;
    }
    String(value || '')
      .split(',')
      .map((item) => normalizePartnerUsernameSuffix(item))
      .filter(Boolean)
      .forEach((item) => values.push(item));
  };
  append(payload.partnerUsernameSuffixes);
  append(payload.partnerUsernameSuffix);
  append(payload.usernameSuffixes);
  append(payload.usernameSuffix);
  append(payload.partnerDomain);
  const unique = [];
  for (const value of values) {
    if (!unique.includes(value)) unique.push(value);
  }
  return unique;
}

function normalizeLockedNasIds(payload = {}) {
  const values = [];
  const append = (value) => {
    if (Array.isArray(value)) {
      value.forEach(append);
      return;
    }
    String(value || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
      .forEach((item) => values.push(item));
  };
  append(payload.lockedNasIds);
  append(payload.lockedNasId || payload.resellerNasId || payload.voucherNasId);
  const unique = [];
  for (const value of values) {
    if (value.toLowerCase() === 'all') {
      return ['all'];
    }
    if (!unique.some((item) => item === value)) unique.push(value);
  }
  return unique;
}

function ensureDefaultUsers(data) {
  if (!Array.isArray(data.users)) {
    data.users = [];
  }
  if (data.users.length) {
    return false;
  }

  const now = new Date().toISOString();
  data.users.push({
    id: createId('usr'),
    username: process.env.APP_ADMIN_USERNAME || process.env.APP_OWNER_USERNAME || 'admin',
    name: process.env.APP_ADMIN_NAME || process.env.APP_OWNER_NAME || 'Admin Billing',
    role: 'admin',
    active: true,
    passwordHash: hashPassword(process.env.APP_ADMIN_PASSWORD || process.env.APP_OWNER_PASSWORD || 'billing123'),
    createdAt: now,
    updatedAt: now,
    lastLoginAt: ''
  });
  return true;
}

function findUserByUsername(data, username) {
  const normalized = String(username || '').trim().toLowerCase();
  return (data.users || []).find((user) => String(user.username || '').toLowerCase() === normalized) || null;
}

function activeAdminCount(data) {
  return (data.users || []).filter((user) => user.active !== false && normalizeRole(user.role) === 'admin').length;
}

function userWithSession(user) {
  const safeUser = publicUser(user);
  return {
    ...safeUser,
    permissions: safeUser ? safeUser.permissions : []
  };
}

function parseCookies(header = '') {
  return String(header || '')
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean)
    .reduce((cookies, item) => {
      const index = item.indexOf('=');
      if (index === -1) {
        return cookies;
      }
      const key = decodeURIComponent(item.slice(0, index).trim());
      const value = decodeURIComponent(item.slice(index + 1).trim());
      cookies[key] = value;
      return cookies;
    }, {});
}

function getSessionId(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  return cookies[SESSION_COOKIE] || '';
}

function sessionMaxAgeSeconds() {
  return SESSION_DEFAULT_AGE_SECONDS;
}

function createSession(user) {
  loadSessions();
  const sessionId = crypto.randomBytes(32).toString('hex');
  const maxAgeSeconds = sessionMaxAgeSeconds();
  sessions.set(sessionId, {
    userId: user.id,
    maxAgeSeconds,
    expiresAt: Date.now() + maxAgeSeconds * 1000,
    csrfToken: crypto.randomBytes(32).toString('base64url')
  });
  saveSessions();
  return sessionId;
}

function destroySession(sessionId) {
  loadSessions();
  if (sessionId) {
    sessions.delete(sessionId);
    saveSessions();
  }
}

function sessionCookie(sessionId, options = {}) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(sessionId)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${sessionMaxAgeSeconds()}`
  ];
  if (options.secure === true) parts.push('Secure');
  return parts.join('; ');
}

function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function timingSafeStringEqual(left = '', right = '') {
  const leftBuffer = Buffer.from(String(left || ''));
  const rightBuffer = Buffer.from(String(right || ''));
  if (!leftBuffer.length || leftBuffer.length !== rightBuffer.length) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function ensureCsrfToken(req) {
  loadSessions();
  const sessionId = getSessionId(req);
  const session = sessions.get(sessionId);
  if (!session || Number(session.expiresAt || 0) <= Date.now()) return '';
  if (!session.csrfToken) {
    session.csrfToken = crypto.randomBytes(32).toString('base64url');
    scheduleSessionSave();
  }
  return session.csrfToken;
}

function csrfTokenForSessionId(sessionId = '') {
  loadSessions();
  const session = sessions.get(String(sessionId || ''));
  if (!session || Number(session.expiresAt || 0) <= Date.now()) return '';
  if (!session.csrfToken) {
    session.csrfToken = crypto.randomBytes(32).toString('base64url');
    scheduleSessionSave();
  }
  return session.csrfToken;
}

function validateCsrfToken(req, token = '') {
  loadSessions();
  const sessionId = getSessionId(req);
  const session = sessions.get(sessionId);
  if (!session || Number(session.expiresAt || 0) <= Date.now()) return false;
  return timingSafeStringEqual(session.csrfToken || '', token);
}

function sessionFingerprint(sessionId = '') {
  return sessionId ? crypto.createHash('sha256').update(String(sessionId)).digest('hex') : '';
}

function activeSessionBindings(now = Date.now()) {
  loadSessions();
  const bindings = new Map();
  for (const [id, session] of sessions) {
    if (Number(session.expiresAt || 0) > now) bindings.set(sessionFingerprint(id), String(session.userId || ''));
  }
  return bindings;
}

function sessionBindingActive(binding = '', userId = '') {
  return Boolean(binding && userId && activeSessionBindings().get(String(binding)) === String(userId));
}

function requestUser(req, data, options = {}) {
  loadSessions();
  const sessionId = getSessionId(req);
  const session = sessions.get(sessionId);
  if (!session) {
    return null;
  }

  if (session.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    saveSessions();
    return null;
  }

  const user = (data.users || []).find((item) => item.id === session.userId && item.active !== false);
  if (!user) {
    sessions.delete(sessionId);
    saveSessions();
    return null;
  }

  if (options.refresh !== false) {
    session.expiresAt = Date.now() + Number(session.maxAgeSeconds || SESSION_DEFAULT_AGE_SECONDS) * 1000;
    scheduleSessionSave();
  }
  return userWithSession(user);
}

function hasPermission(user, permission) {
  if (!permission) {
    return true;
  }
  return Boolean(user && Array.isArray(user.permissions) && user.permissions.includes(permission));
}

function validateUsername(username) {
  const normalized = String(username || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(normalized)) {
    throw new Error('Username 3-40 karakter, gunakan huruf kecil, angka, titik, underscore, atau minus');
  }
  return normalized;
}

function validatePassword(password, required = true) {
  const normalized = String(password || '');
  if (!normalized && !required) {
    return '';
  }
  if (normalized.length < PASSWORD_MIN_LENGTH) {
    throw new Error(`Password minimal ${PASSWORD_MIN_LENGTH} karakter`);
  }
  return normalized;
}

function cleanText(value, maxLength = 120) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function cleanMultilineText(value, maxLength = 320) {
  return String(value || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxLength);
}

function validateEmail(value) {
  const email = cleanText(value, 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Format email tidak valid');
  }
  return email;
}

function sanitizeProfilePhotoUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.length > PROFILE_PHOTO_URL_MAX_LENGTH) {
    throw new Error('URL foto profil terlalu panjang');
  }
  if (raw.startsWith('/uploads/profile/') && !raw.includes('..')) {
    return raw;
  }
  throw new Error('Foto profil harus diupload dari aplikasi');
}

function updateOwnProfile(data, userId, payload = {}) {
  const user = (data.users || []).find((item) => item.id === userId);
  if (!user) {
    return null;
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'position')
    && cleanText(payload.position, 80) !== cleanText(user.position || user.jobTitle, 80)
    && !hasPermission(publicUser(user), 'users:manage')) {
    throw new Error('Jabatan hanya dapat diubah melalui pengelolaan user');
  }

  if (typeof payload.name === 'string') {
    user.name = cleanText(payload.name, 80) || user.username;
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'employeeId') || Object.prototype.hasOwnProperty.call(payload, 'nik')) {
    user.employeeId = cleanText(payload.employeeId ?? payload.nik, 60);
    user.nik = user.employeeId;
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'position')) {
    user.position = cleanText(payload.position, 80);
  }
  user.unit = roleUnitLabel(user.role);
  user.department = user.unit;
  if (Object.prototype.hasOwnProperty.call(payload, 'email')) {
    user.email = validateEmail(payload.email);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'phone')) {
    user.phone = cleanText(payload.phone, 40);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'address')) {
    user.address = cleanMultilineText(payload.address, 320);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'photoUrl')) {
    user.photoUrl = sanitizeProfilePhotoUrl(payload.photoUrl);
    delete user.avatarUrl;
  }

  const nextPassword = validatePassword(payload.newPassword, false);
  if (nextPassword) {
    if (!verifyPassword(payload.currentPassword, user.passwordHash)) {
      throw new Error('Password lama tidak sesuai');
    }
    user.passwordHash = hashPassword(nextPassword);
  }

  user.updatedAt = new Date().toISOString();
  return publicUser(user);
}

function createUser(data, payload = {}) {
  if (Object.hasOwn(payload, 'ticketCreationAllowed') && typeof payload.ticketCreationAllowed !== 'boolean') {
    throw new Error('Izin membuat tiket harus aktif atau nonaktif');
  }
  const username = validateUsername(payload.username);
  if (findUserByUsername(data, username)) {
    throw new Error('Username sudah digunakan');
  }

  const now = new Date().toISOString();
  const role = normalizeRole(payload.role || 'viewer');
  const lockedNasIds = normalizeLockedNasIds(payload);
  const lockedNasId = lockedNasIds[0] || '';
  const employeeId = cleanText(payload.employeeId ?? payload.nik, 60);
  const user = {
    id: createId('usr'),
    username,
    name: String(payload.name || username).trim(),
    employeeId,
    nik: employeeId,
    position: cleanText(payload.position, 80),
    role,
    unit: roleUnitLabel(role),
    department: roleUnitLabel(role),
    email: validateEmail(payload.email),
    phone: cleanText(payload.phone, 40),
    address: cleanMultilineText(payload.address, 320),
    photoUrl: payload.photoUrl ? sanitizeProfilePhotoUrl(payload.photoUrl) : '',
    active: payload.active !== false && payload.active !== 'false',
    ...(typeof payload.ticketCreationAllowed === 'boolean' ? { ticketCreationAllowed: payload.ticketCreationAllowed } : {}),
    passwordHash: hashPassword(validatePassword(payload.password)),
    radbooxUsername: String(payload.radbooxUsername || '').trim(),
    radbooxPasswordEnc: secureSecrets.encryptSecret(data, payload.radbooxPassword || ''),
    partnerId: cleanText(payload.partnerId, 80),
    partnerCode: cleanText(payload.partnerCode, 80),
    partnerName: cleanText(payload.partnerName, 120),
    partnerDomain: cleanText(payload.partnerDomain, 120),
    partnerUsernameSuffix: normalizePartnerUsernameSuffix(payload.partnerUsernameSuffix || payload.usernameSuffix || payload.partnerDomain || ''),
    partnerUsernameSuffixes: normalizePartnerUsernameSuffixes(payload),
    partnerIspSharePercent: Number(payload.partnerIspSharePercent ?? payload.ispSharePercent ?? 40) || 40,
    partnerSharePercent: Number(payload.partnerSharePercent ?? payload.resellerSharePercent ?? 60) || 60,
    lockedNasId: roleSupportsNasLock(role) ? lockedNasId : '',
    lockedNasIds: roleSupportsNasLock(role) ? lockedNasIds : [],
    lockedNasName: roleSupportsNasLock(role) ? String(payload.lockedNasName || '').trim() : '',
    lockedNasNames: roleSupportsNasLock(role) ? String(payload.lockedNasNames || payload.lockedNasName || '').trim() : '',
    createdAt: now,
    updatedAt: now,
    lastLoginAt: ''
  };
  data.users.push(user);
  return publicUser(user);
}

function updateUser(data, userId, payload = {}) {
  if (Object.hasOwn(payload, 'ticketCreationAllowed') && typeof payload.ticketCreationAllowed !== 'boolean') {
    throw new Error('Izin membuat tiket harus aktif atau nonaktif');
  }
  const user = (data.users || []).find((item) => item.id === userId);
  if (!user) {
    return null;
  }

  const before = { ...user };
  if (typeof payload.ticketCreationAllowed === 'boolean') user.ticketCreationAllowed = payload.ticketCreationAllowed;

  if (payload.username) {
    const username = validateUsername(payload.username);
    const duplicate = findUserByUsername(data, username);
    if (duplicate && duplicate.id !== user.id) {
      throw new Error('Username sudah digunakan');
    }
    user.username = username;
  }

  if (typeof payload.name === 'string') {
    user.name = payload.name.trim() || user.username;
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'employeeId') || Object.prototype.hasOwnProperty.call(payload, 'nik')) {
    user.employeeId = cleanText(payload.employeeId ?? payload.nik, 60);
    user.nik = user.employeeId;
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'position')) {
    user.position = cleanText(payload.position, 80);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'email')) {
    user.email = validateEmail(payload.email);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'phone')) {
    user.phone = cleanText(payload.phone, 40);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'address')) {
    user.address = cleanMultilineText(payload.address, 320);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'photoUrl')) {
    user.photoUrl = sanitizeProfilePhotoUrl(payload.photoUrl);
    delete user.avatarUrl;
  }
  if (typeof payload.role === 'string') {
    user.role = normalizeRole(payload.role);
  }
  user.unit = roleUnitLabel(user.role);
  user.department = user.unit;
  if (roleSupportsNasLock(user.role)) {
    const hasLockedNasIds = Object.prototype.hasOwnProperty.call(payload, 'lockedNasIds');
    const hasLegacyNas = ['lockedNasId', 'resellerNasId', 'voucherNasId']
      .some((key) => Object.prototype.hasOwnProperty.call(payload, key));
    const lockedNasIds = normalizeLockedNasIds(hasLockedNasIds
      ? { lockedNasIds: payload.lockedNasIds }
      : hasLegacyNas
        ? {
            lockedNasId: payload.lockedNasId,
            resellerNasId: payload.resellerNasId,
            voucherNasId: payload.voucherNasId
          }
        : {
            lockedNasIds: user.lockedNasIds,
            lockedNasId: user.lockedNasId || user.resellerNasId || user.voucherNasId || ''
          });
    user.lockedNasIds = lockedNasIds;
    user.lockedNasId = lockedNasIds[0] || '';
    if (Object.prototype.hasOwnProperty.call(payload, 'lockedNasName')) {
      user.lockedNasName = String(payload.lockedNasName || '').trim();
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'lockedNasNames')) {
      user.lockedNasNames = String(payload.lockedNasNames || '').trim();
    } else if (Object.prototype.hasOwnProperty.call(payload, 'lockedNasName')) {
      user.lockedNasNames = user.lockedNasName;
    }
  } else {
    user.lockedNasId = '';
    user.lockedNasIds = [];
    user.lockedNasName = '';
    user.lockedNasNames = '';
  }
  if (payload.active !== undefined) {
    user.active = payload.active !== false && payload.active !== 'false';
  }
  if (payload.password) {
    user.passwordHash = hashPassword(validatePassword(payload.password));
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'partnerId')) {
    user.partnerId = cleanText(payload.partnerId, 80);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'partnerCode')) {
    user.partnerCode = cleanText(payload.partnerCode, 80);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'partnerName')) {
    user.partnerName = cleanText(payload.partnerName, 120);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'partnerDomain')) {
    user.partnerDomain = cleanText(payload.partnerDomain, 120);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'partnerUsernameSuffix')
    || Object.prototype.hasOwnProperty.call(payload, 'usernameSuffix')
    || Object.prototype.hasOwnProperty.call(payload, 'partnerDomain')) {
    user.partnerUsernameSuffix = normalizePartnerUsernameSuffix(payload.partnerUsernameSuffix || payload.usernameSuffix || payload.partnerDomain || '');
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'partnerUsernameSuffixes')
    || Object.prototype.hasOwnProperty.call(payload, 'usernameSuffixes')) {
    user.partnerUsernameSuffixes = normalizePartnerUsernameSuffixes(payload);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'partnerIspSharePercent')
    || Object.prototype.hasOwnProperty.call(payload, 'ispSharePercent')) {
    user.partnerIspSharePercent = Number(payload.partnerIspSharePercent ?? payload.ispSharePercent ?? 40) || 40;
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'partnerSharePercent')
    || Object.prototype.hasOwnProperty.call(payload, 'resellerSharePercent')) {
    user.partnerSharePercent = Number(payload.partnerSharePercent ?? payload.resellerSharePercent ?? 60) || 60;
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'radbooxUsername')) {
    user.radbooxUsername = String(payload.radbooxUsername || '').trim();
  }
  if (payload.radbooxPassword) {
    user.radbooxPasswordEnc = secureSecrets.encryptSecret(data, payload.radbooxPassword);
  }
  if (activeAdminCount(data) < 1) {
    Object.assign(user, before);
    throw new Error('Minimal harus ada satu admin aktif');
  }
  user.updatedAt = new Date().toISOString();
  return publicUser(user);
}

function deleteUser(data, userId, currentUserId) {
  if (userId === currentUserId) {
    throw new Error('User yang sedang login tidak bisa dihapus');
  }

  const index = (data.users || []).findIndex((item) => item.id === userId);
  if (index === -1) {
    return null;
  }

  const user = data.users[index];
  if (user.active !== false && normalizeRole(user.role) === 'admin' && activeAdminCount(data) <= 1) {
    throw new Error('Minimal harus ada satu admin aktif');
  }

  const [deleted] = data.users.splice(index, 1);
  return publicUser(deleted);
}

function radbooxCredentialsForUser(data = {}, user = {}) {
  const settings = data.settings?.radboox || {};
  const username = String(user.radbooxUsername || settings.actionUsername || settings.username || user.username || '').trim();
  const password = secureSecrets.decryptSecret(data, user.radbooxPasswordEnc)
    || secureSecrets.decryptSecret(data, settings.actionPasswordEnc)
    || settings.actionPassword
    || settings.password
    || '';
  if (!username || !password) {
    throw new Error('Kredensial Radboox user tidak tersedia');
  }
  return { username, password };
}

module.exports = {
  SESSION_COOKIE,
  activeSessionBindings,
  clearSessionCookie,
  createSession,
  csrfTokenForSessionId,
  createUser,
  deleteUser,
  destroySession,
  ensureDefaultUsers,
  ensureCsrfToken,
  findUserByUsername,
  getSessionId,
  hashPassword,
  hasPermission,
  publicRoles,
  publicUser,
  radbooxCredentialsForUser,
  requestUser,
  sessionMaxAgeSeconds,
  sessionFingerprint,
  sessionBindingActive,
  sessionCookie,
  updateOwnProfile,
  updateUser,
  validateCsrfToken,
  verifyPassword
};
