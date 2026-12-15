'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { patchClient, prepare, envImage } = require('../deploy/whatsapp/prepare');
const patch = require('../deploy/whatsapp/login-qr-patch.json');
test('compatibility patch is scoped to the verified engine and keeps existing supported engines', () => {
  const supported = 'WAWebBackendEventBus triggerRefreshQR set_socket_state open_socket_stream';
  assert.deepEqual(patchClient(supported), { source: supported, changed: false });
  assert.throws(() => patchClient('unknown engine'), /belum terverifikasi/);
  assert.equal(patch.hunks.length, 5);
  assert.match(patch.sha256, /^[a-f0-9]{64}$/);
  assert.equal(envImage('WAHA_IMAGE="fakenet-waha:custom"\n'), 'fakenet-waha:custom');
  assert.throws(() => envImage('WAHA_IMAGE=$(touch /tmp/no)\n'), /tidak valid/);
});
test('unsupported engine leaves private settings unchanged and removes only its temporary container', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'billing-wa-fixture-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const file = path.join(tmp, 'private.env'), original = 'WAHA_IMAGE=custom:kept\nWAHA_API_KEY=fixture-private\n';
  fs.writeFileSync(file, original, { mode: 0o600 });
  const calls = [], id = 'a'.repeat(64);
  const docker = args => {
    calls.push(args);
    if (args[0] === 'image') return 'sha256:' + id;
    if (args[0] === 'create') return id;
    if (args[0] === 'cp') fs.writeFileSync(args[2], 'unknown engine');
    return '';
  };
  assert.throws(() => prepare(file, { docker }), /belum terverifikasi/);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert(calls.some(args => args[0] === 'rm' && args[2] === id));
  assert(!calls.some(args => ['build','run','pull'].includes(args[0])));
});
test('installer and updater prepare compatibility without resetting gateway sessions', () => {
  const root = path.join(__dirname, '..');
  assert.match(fs.readFileSync(path.join(root, 'install.sh'), 'utf8'), /node "\$APP_DIR\/deploy\/whatsapp\/prepare.js"/);
  assert.match(fs.readFileSync(path.join(root, 'deploy/bin/fakenet-billing-update'), 'utf8'), /node "\$APP_DIR\/deploy\/whatsapp\/prepare.js" "\$WAHA_ENV_FILE" --restart/);
  assert(!fs.readFileSync(path.join(root, 'deploy/whatsapp/prepare.js'), 'utf8').includes('/opt/fakenet-billing-waha/sessions'));
});
