'use strict';

const crypto = require('node:crypto');
const LOCAL_GATEWAY_UNIT = 'fakenet-billing-waha.service';

function createGatewaySetupAccess({ now = Date.now, ttlMs = 10 * 60000 } = {}) {
  const grants = new Map();
  const signature = settings => crypto.createHash('sha256').update(JSON.stringify([
    settings.baseUrl, settings.sender, settings.token, settings.enabledSince
  ])).digest('hex');
  return {
    issue(owner, settings) {
      for (const [key, row] of grants) if (row.expiresAt <= now()) grants.delete(key);
      if (!owner || grants.size >= 200 && !grants.has(owner)) throw new Error('Penautan sedang penuh. Coba lagi nanti.');
      const row = { token: crypto.randomBytes(32).toString('base64url'), expiresAt: now() + ttlMs, signature: signature(settings) };
      grants.set(owner, row);
      return row.token;
    },
    allows(owner, token, settings) {
      const row = grants.get(owner);
      return Boolean(row && row.expiresAt > now() && row.signature === signature(settings)
        && typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token) && token.length === row.token.length
        && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(row.token)));
    },
    revoke(owner) { grants.delete(owner); }
  };
}

function isLocalGatewayUrl(baseUrl) {
  try {
    const url = new URL(baseUrl);
    return ['http:', 'https:'].includes(url.protocol)
      && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      && !url.username && !url.password;
  } catch {
    return false;
  }
}

async function restartLocalGateway(baseUrl, execute) {
  if (!isLocalGatewayUrl(baseUrl)) {
    throw new Error('Pemulihan layanan hanya tersedia untuk gateway lokal.');
  }
  // No shell or user-supplied service names are accepted here.
  await execute('/usr/bin/systemctl', ['restart', '--no-block', LOCAL_GATEWAY_UNIT], {
    timeout: 10000, maxBuffer: 16384
  });
}

function createGatewayRecovery({ keyFor, getStatus, connectSession, restartService, isConnected, needsQr,
  qrReady = async () => true, authorize = async () => true,
  onFinished = async () => {}, now = Date.now, wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
  cooldownMs = 300000, sessionWaitMs = 45000, serviceWaitMs = 120000, pollMs = 3000,
  healthCheckMs = 60000, startingGraceMs = 120000 }) {
  const jobs = new Map();
  const observations = new Map();
  const allowed = async (settings, actor) => {
    if (!await authorize(settings, actor)) throw new Error('Pemulihan dibatalkan. Akses atau pengaturan gateway berubah.');
  };
  const ready = async (settings, status) => {
    if (status && isConnected(status)) return true;
    if (!status || !needsQr(status)) return false;
    try { return await qrReady(settings); }
    catch (error) {
      if ([401, 403].includes(Number(error.status))) {
        throw Object.assign(new Error('Akses gateway ditolak. Periksa konfigurasi gateway.'), { status: Number(error.status) });
      }
      return false;
    }
  };
  const snapshot = job => job ? {
    running: job.running, phase: job.phase, startedAt: job.startedAt, finishedAt: job.finishedAt,
    status: job.status, error: job.error, serviceRestarted: job.serviceRestarted,
    retryAfterSeconds: Math.max(0, Math.ceil((job.retryAt - now()) / 1000))
  } : { running: false, phase: 'idle', retryAfterSeconds: 0 };
  const check = async (settings, job) => {
    try {
      job.status = await getStatus(settings);
      return job.status;
    } catch (error) {
      if ([401, 403].includes(Number(error.status))) {
        throw new Error('Akses gateway ditolak. Periksa konfigurasi gateway.');
      }
      job.status = null;
      return null;
    }
  };
  const waitReady = async (settings, job, duration, actor) => {
    const deadline = now() + duration;
    do {
      await allowed(settings, actor);
      if (await ready(settings, await check(settings, job))) return true;
      const remaining = deadline - now();
      if (remaining <= 0) break;
      await wait(Math.min(pollMs, remaining));
    } while (now() <= deadline);
    return false;
  };
  const run = async (settings, job, actor) => {
    try {
      await allowed(settings, actor);
      if (!await ready(settings, await check(settings, job))) {
        job.phase = 'session';
        await allowed(settings, actor);
        try {
          await connectSession(settings);
        } catch (error) {
          if ([401, 403].includes(Number(error.status))) throw new Error('Akses gateway ditolak. Periksa konfigurasi gateway.');
        }
        if (!await waitReady(settings, job, sessionWaitMs, actor)) {
          job.phase = 'service';
          await allowed(settings, actor);
          await restartService(settings);
          job.serviceRestarted = true;
          job.phase = 'waiting';
          if (!await waitReady(settings, job, serviceWaitMs, actor)) {
            throw new Error('Gateway belum tersambung. Periksa koneksi internet lalu coba lagi setelah jeda pemulihan.');
          }
        }
      } else job.retryAt = 0;
      job.phase = isConnected(job.status) ? 'connected' : 'qr';
      if (job.phase === 'qr' && !job.serviceRestarted) job.retryAt = 0;
    } catch (error) {
      job.phase = 'failed';
      job.error = /gateway lokal|Akses gateway ditolak|Gateway belum tersambung|Pemulihan dibatalkan/.test(error.message)
        ? error.message : 'Gateway belum bisa dipulihkan. Silakan hubungi admin server.';
    } finally {
      job.running = false;
      job.finishedAt = new Date(now()).toISOString();
      await onFinished(snapshot(job), actor).catch(error => console.error(`Audit pemulihan WA gagal: ${error.message}`));
    }
  };
  const recovery = {
    status: settings => snapshot(jobs.get(keyFor(settings))),
    start(settings, actor = {}) {
      const key = keyFor(settings);
      const current = jobs.get(key);
      if (current?.running) return { accepted: false, ...snapshot(current) };
      if (current?.retryAt > now()) return { accepted: false, ...snapshot(current), phase: 'cooldown', status: null };
      const job = { running: true, phase: 'checking', startedAt: new Date(now()).toISOString(),
        finishedAt: null, status: null, error: '', serviceRestarted: false, retryAt: now() + cooldownMs };
      jobs.set(key, job);
      job.promise = Promise.resolve().then(() => run(settings, job, actor));
      return { accepted: true, ...snapshot(job) };
    },
    waitForIdle: settings => jobs.get(keyFor(settings))?.promise,
    async observe(settings, actor = { id: 'system', name: 'Sistem', username: 'wa-auto-recovery' }) {
      if (settings.enabled !== true || !isLocalGatewayUrl(settings.baseUrl)) return { skipped: true };
      const key = keyFor(settings);
      const observation = observations.get(key) || { nextAt: 0, failures: 0, failedSince: null, checking: false };
      if (observation.checking || now() < observation.nextAt || jobs.get(key)?.running) return { skipped: true };
      observation.checking = true;
      observation.nextAt = now() + healthCheckMs;
      observations.set(key, observation);
      try {
        let status = null;
        try {
          status = await getStatus(settings);
          if (await ready(settings, status)) {
            observation.failures = 0;
            observation.failedSince = null;
            return { ready: true };
          }
        } catch (error) {
          if ([401, 403].includes(Number(error.status))) {
            observation.failures = 0;
            observation.failedSince = null;
            return { skipped: true, reason: 'authentication' };
          }
        }
        observation.failedSince ??= now();
        observation.failures += 1;
        const starting = String(status?.status || status?.state || '').toUpperCase() === 'STARTING';
        if (observation.failures < 2 || (starting && now() - observation.failedSince < startingGraceMs)) {
          return { observing: true };
        }
        return recovery.start(settings, actor);
      } finally {
        observation.checking = false;
      }
    }
  };
  return recovery;
}

module.exports = { createGatewayRecovery, restartLocalGateway, createGatewaySetupAccess };
