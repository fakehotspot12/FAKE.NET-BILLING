'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const patch = require('./login-qr-patch.json');
const clientPath = '/app/node_modules/whatsapp-web.js/src/Client.js';
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function patchClient(source) {
  if (source.includes('WAWebBackendEventBus') && source.includes('triggerRefreshQR') &&
      source.includes('set_socket_state') && source.includes('open_socket_stream')) return { source, changed: false };
  if (hash(source) !== patch.sha256) throw Error('Versi engine WhatsApp belum terverifikasi; image dan sesi lama tidak diubah.');
  let result = source;
  for (const { before, after } of patch.hunks) {
    if (!before || result.split(before).length !== 2) throw Error('Patch engine WhatsApp tidak cocok; image lama dipertahankan.');
    result = result.replace(before, after);
  }
  new (require('node:vm').Script)(result);
  return { source: result, changed: true };
}

function run(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 180000, maxBuffer: 2000000 });
  if (result.status !== 0) throw Error('Persiapan image WhatsApp gagal (' + args[0] + '). Image dan sesi lama dipertahankan.');
  return result.stdout.trim();
}
function envImage(text) {
  const value = text.match(/^WAHA_IMAGE=(.*)$/m)?.[1]?.trim().replace(/^(["'])(.*)\1$/, '$2') || 'devlikeapro/waha';
  if (!/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,250}$/.test(value)) throw Error('Nama image WhatsApp tidak valid.');
  return value;
}
function prepare(envFile, { docker = run, restart = false } = {}) {
  const stat = fs.lstatSync(envFile);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Konfigurasi gateway harus berupa file biasa.');
  const original = fs.readFileSync(envFile, 'utf8'), image = envImage(original);
  let imageId;
  try { imageId = docker(['image', 'inspect', '--format', '{{.Id}}', image]); }
  catch { docker(['pull', image]); imageId = docker(['image', 'inspect', '--format', '{{.Id}}', image]); }
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) throw Error('Identitas image gateway tidak valid.');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'billing-wa-compat-'));
  fs.chmodSync(tmp, 0o700);
  let container, selectedImage = image, changed = false;
  try {
    container = docker(['create', '--network', 'none', imageId]);
    if (!/^[a-f0-9]{12,64}$/.test(container)) throw Error('Identitas container sementara tidak valid.');
    docker(['cp', container + ':' + clientPath, tmp + '/Client.js']);
    const patched = patchClient(fs.readFileSync(tmp + '/Client.js', 'utf8'));
    if (patched.changed) {
      fs.writeFileSync(tmp + '/Client.js', patched.source);
      fs.writeFileSync(tmp + '/Dockerfile', 'FROM ' + imageId + '\nCOPY Client.js ' + clientPath + '\n');
      selectedImage = 'fakenet-waha:login-compat-' + hash(patched.source).slice(0, 16);
      docker(['build', '--network', 'none', '--pull=false', '-t', selectedImage, tmp]);
      docker(['run', '--rm', '--network', 'none', '--entrypoint', 'node', selectedImage, '--check', clientPath]);
      const updated = /^WAHA_IMAGE=/m.test(original) ? original.replace(/^WAHA_IMAGE=.*$/m, 'WAHA_IMAGE=' + selectedImage) : original.replace(/\s*$/, '\n') + 'WAHA_IMAGE=' + selectedImage + '\n';
      if (fs.readFileSync(envFile, 'utf8') !== original) throw Error('Konfigurasi gateway berubah selama persiapan. Coba ulang.');
      const backup = envFile + '.compat-' + Date.now() + '-' + process.pid + '.bak';
      fs.writeFileSync(backup, original, { flag: 'wx', mode: 0o600 });
      const target = envFile + '.compat-' + process.pid;
      try {
        fs.writeFileSync(target, updated, { flag: 'wx', mode: 0o600 });
        fs.chownSync(target, stat.uid, stat.gid);
        fs.renameSync(target, envFile);
      } finally { fs.rmSync(target, { force: true }); }
      changed = true;
    }
    if (restart) {
      const state = spawnSync('systemctl', ['is-active', '--quiet', 'fakenet-billing-waha.service']);
      if (state.status === 0) {
        const current = docker(['inspect', '--format', '{{.Image}}', 'fakenet-billing-waha']);
        const next = docker(['image', 'inspect', '--format', '{{.Id}}', selectedImage]);
        if (current !== next) {
          const result = spawnSync('systemctl', ['restart', 'fakenet-billing-waha.service'], { timeout: 90000 });
          if (result.status !== 0) throw Error('Image siap, tetapi restart gateway gagal. Sesi tetap disimpan.');
        }
      }
    }
    return { compatible: true, changed };
  } finally {
    if (container) try { docker(['rm', '-f', container]); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
if (require.main === module) {
  try { console.log(JSON.stringify(prepare(process.argv[2] || '/etc/fakenet-billing-waha.env', { restart: process.argv.includes('--restart') }))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { patchClient, prepare, envImage };
