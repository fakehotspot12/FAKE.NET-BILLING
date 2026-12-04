'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

// Keep the converted value on the database collation so username indexes apply.
const HEX_USERNAME = "(SELECT convert_from(decode('%{hex:&SQL-User-Name}', 'hex'), 'UTF8') COLLATE \"default\")";
const QUERY_USERNAME = HEX_USERNAME.replaceAll('"', '\\"');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');

function assignments(text, name) {
  const lines = text.split('\n'), result = [];
  for (let i = 0; i < lines.length; i++) {
    if (!new RegExp('^\\s*' + name + '\\s*=').test(lines[i])) continue;
    const start = i;
    while (/\\\s*$/.test(lines[i]) && i + 1 < lines.length) i++;
    result.push({ start, end: i + 1, text: lines.slice(start, i + 1).join('\n') });
  }
  return result;
}

function patchQueries(text) {
  const groups = assignments(text, 'group_membership_query');
  if (groups.length !== 1) throw Error('Query grup RADIUS tidak tunggal; konfigurasi kustom perlu ditinjau.');
  const original = groups[0].text;
  if (!original.includes(QUERY_USERNAME)) {
    const needle = /((?:\bWHERE|\bAND)\s+(?:(?:\$\{[a-z_]+\}|[a-z_]+)\.)?"?username"?\s*=\s*)(?:public\.billing_radius_unescape\s*\(\s*'%\{SQL-User-Name\}'\s*\)|'%\{SQL-User-Name\}')/ig;
    let count = 0;
    const updated = original.replace(needle, (_, prefix) => { count++; return prefix + QUERY_USERNAME; });
    if (count !== 1) throw Error('Pola query grup RADIUS tidak dikenali; query kustom tidak diubah.');
    const lines = text.split('\n'); lines.splice(groups[0].start, groups[0].end - groups[0].start, updated); text = lines.join('\n');
  }
  const escapes = assignments(text, 'auto_escape');
  if (escapes.length > 1) throw Error('Pengaturan escape SQL ganda; periksa konfigurasi RADIUS.');
  if (escapes.length) {
    const item = escapes[0], lines = text.split('\n'); lines.splice(item.start, item.end - item.start, 'auto_escape = yes'); text = lines.join('\n');
  } else text = 'auto_escape = yes\n' + text;
  return text;
}

function patchModule(text) {
  if (!/^\s*(?:dialect\s*=\s*"?postgresql"?|driver\s*=\s*"?rlm_sql_postgresql"?)\s*(?:#.*)?$/m.test(text)) {
    throw Error('Patch identitas RADIUS hanya mendukung driver PostgreSQL.');
  }
  const lines = text.split('\n');
  for (const row of assignments(text, 'auto_escape').reverse()) lines.splice(row.start, row.end - row.start);
  return lines.join('\n');
}

function command(name, args) {
  return spawnSync(name, args, { encoding: 'utf8', timeout: 30000, maxBuffer: 4000000 });
}

function writeAtomic(file, text, stat) {
  const temporary = file + '.identity-' + process.pid;
  try {
    fs.writeFileSync(temporary, text, { mode: stat.mode & 0o777, flag: 'wx' });
    fs.chownSync(temporary, stat.uid, stat.gid); fs.renameSync(temporary, file);
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}

function restore(stateFile, options = {}) {
  const exec = options.exec || command, state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  if (state.skipped || !state.files?.length || state.restored) return { restored: false };
  for (const row of state.files) {
    const current = digest(fs.readFileSync(row.path));
    if (![row.beforeHash, row.afterHash].includes(current)) throw Error('Rollback RADIUS ditahan: ada perubahan konfigurasi lain.');
  }
  for (const row of state.files) if (digest(fs.readFileSync(row.path)) !== row.beforeHash) writeAtomic(row.path, row.before, row.stat);
  if (state.restartAttempted) {
    const checked = exec('freeradius', ['-XC']);
    if (checked.status !== 0) throw Error('Validasi rollback FreeRADIUS gagal.');
    if (exec('systemctl', ['restart', 'freeradius.service']).status !== 0) throw Error('FreeRADIUS belum pulih setelah rollback.');
  }
  state.restored = true; fs.writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600 });
  return { restored: true };
}

function apply(stateFile, options = {}) {
  const exec = options.exec || command;
  if (fs.existsSync(stateFile)) throw Error('Berkas status patch RADIUS sudah ada.');
  fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
  const save = state => fs.writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600, flag: fs.existsSync(stateFile) ? 'w' : 'wx' });
  if (exec('systemctl', ['is-active', '--quiet', 'freeradius.service']).status !== 0) {
    save({ skipped: true, reason: 'inactive' }); return { changed: false, skipped: 'inactive' };
  }
  const base = options.configRoot || '/etc/freeradius/3.0';
  const moduleFile = fs.realpathSync(path.join(base, 'mods-enabled/sql'));
  if (!moduleFile.startsWith(fs.realpathSync(base) + path.sep)) throw Error('Konfigurasi SQL berada di luar direktori FreeRADIUS.');
  const queryFile = fs.realpathSync(path.join(base, 'mods-config/sql/main/postgresql/queries.conf'));
  if (!queryFile.startsWith(fs.realpathSync(base) + path.sep)) throw Error('Query SQL berada di luar direktori FreeRADIUS.');
  const version = exec('freeradius', ['-v']);
  if (version.status !== 0 || !/FreeRADIUS Version 3\./i.test(version.stdout + version.stderr)) throw Error('Versi FreeRADIUS belum didukung patch identitas.');
  const records = [[moduleFile, patchModule], [queryFile, patchQueries]].map(([file, patch]) => {
    const before = fs.readFileSync(file, 'utf8'), stat = fs.statSync(file), after = patch(before);
    return { path: file, before, after, beforeHash: digest(before), afterHash: digest(after), stat: { mode: stat.mode, uid: stat.uid, gid: stat.gid } };
  }).filter(row => row.beforeHash !== row.afterHash);
  const state = { files: records, restartAttempted: false }; save(state);
  if (!records.length) return { changed: false, alreadyConfigured: true };
  try {
    for (const row of records) writeAtomic(row.path, row.after, row.stat);
    const checked = exec('freeradius', ['-XC']);
    if (checked.status !== 0) {
      fs.writeFileSync(stateFile + '.validation.log', (checked.stdout || '') + (checked.stderr || ''), { mode: 0o600 });
      throw Error('Konfigurasi identitas RADIUS gagal divalidasi; lihat log privat patch.');
    }
    state.restartAttempted = true; save(state);
    if (exec('systemctl', ['restart', 'freeradius.service']).status !== 0 || exec('systemctl', ['is-active', '--quiet', 'freeradius.service']).status !== 0) throw Error('FreeRADIUS belum aktif setelah patch identitas.');
    state.applied = true; save(state); return { changed: true, configurationValidated: true, restarted: true };
  } catch (error) { restore(stateFile, options); throw error; }
}

if (require.main === module) {
  try {
    const [mode, file] = process.argv.slice(2);
    if (!file) throw Error('Berkas konfigurasi/status RADIUS wajib diisi.');
    if (mode === 'queries') {
      const target = fs.realpathSync(file), before = fs.readFileSync(target, 'utf8'), after = patchQueries(before);
      if (after !== before) writeAtomic(target, after, fs.statSync(target));
      console.log(JSON.stringify({ changed: before !== after }));
    } else if (mode === 'apply') console.log(JSON.stringify(apply(file)));
    else if (mode === 'rollback') console.log(JSON.stringify(restore(file)));
    else throw Error('Perintah patch identitas RADIUS tidak dikenal.');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { HEX_USERNAME, assignments, patchQueries, patchModule, apply, restore };
