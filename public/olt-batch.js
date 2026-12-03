/* Batch actions reuse the individually authorized ONU endpoints, one at a time. */
(() => {
  'use strict';
  const MAX = 32;
  const key = row => JSON.stringify([row.oltId, String(row.id), row.serialNumber]);
  function supported(row, device, can, action) {
    if (!row || !device || device.id !== row.oltId || device.enabled === false || device.simulated || row.identityAmbiguous || !/^[A-Z0-9]{12}$/.test(row.serialNumber || '')) return false;
    return action === 'delete' ? can('olt:onu:delete') && device.onuDeleteAvailable === true && row.status === 'offline'
      : action === 'reboot' ? can('olt:onu:reboot') && device.onuRebootAvailable === true && row.status === 'online' : false;
  }
  class Selection {
    constructor() { this.rows = new Map(); this.userId = ''; }
    user(id) { if (this.userId !== id) { this.rows.clear(); this.userId = id; } }
    clear() { this.rows.clear(); }
    get size() { return this.rows.size; }
    has(row) { return this.rows.has(key(row)); }
    set(row, selected, device, can) {
      const id = key(row);
      if (!selected) return this.rows.delete(id);
      if (!supported(row, device, can, 'delete') && !supported(row, device, can, 'reboot')) return false;
      if (!this.rows.has(id) && this.rows.size >= MAX) throw Error('Maksimal ' + MAX + ' ONU dalam satu batch.');
      this.rows.set(id, { id: String(row.id), oltId: row.oltId, serialNumber: row.serialNumber, name: row.name || row.customerName || '', oltName: row.oltName || device.name || '', status: row.status, identityAmbiguous: row.identityAmbiguous === true });
      return true;
    }
    values() { return [...this.rows.values()].map(row => ({ ...row })); }
    remove(row) { this.rows.delete(key(row)); }
  }
  async function execute(rows, action, options) {
    if (!['delete', 'reboot'].includes(action) || !rows.length || rows.length > MAX || new Set(rows.map(key)).size !== rows.length) throw Error('Pilihan batch tidak valid.');
    const results = [];
    for (const row of rows) {
      if (options.stopped?.() || !options.active()) break;
      const progress = value => options.progress?.(row, value);
      if (!supported(row, options.device(row.oltId), options.can, action)) { const value = { state: 'skipped', message: 'Aksi tidak tersedia untuk ONU atau akses ini.' }; progress(value); results.push({ row, ...value }); continue; }
      const endpoint = '/api/monitoring/olt/' + encodeURIComponent(row.oltId) + '/onus/' + encodeURIComponent(row.serialNumber);
      try {
        progress({ state: 'running', message: 'Memeriksa perangkat...' });
        let reply;
        if (action === 'delete') {
          const preview = await options.api(endpoint + '/deletion?' + new URLSearchParams({ onuIndex: row.id }), { timeoutMs: 60000 });
          if (!options.active() || options.stopped?.()) break;
          if (preview.simulated || !preview.canSubmit || !preview.token) { const value = { state: 'skipped', message: preview.olt?.reason || preview.acs?.reason || 'Penghapusan tidak diizinkan.' }; progress(value); results.push({ row, ...value }); continue; }
          progress({ state: 'running', message: preview.cascade ? 'Menghapus OLT → ACS...' : 'Menghapus ONU dari OLT...' });
          reply = await options.api(endpoint, { method: 'DELETE', timeoutMs: 90000, body: JSON.stringify({ serialNumber: row.serialNumber, onuIndex: row.id, confirmDelete: true, token: preview.token }) });
          if (reply.complete !== true || reply.canRetry === true) { const value = { state: 'uncertain', message: reply.message || 'Belum selesai. Periksa hasil sebelum mengulang.' }; progress(value); results.push({ row, ...value }); break; }
        } else {
          reply = await options.api(endpoint + '/reboot', { method: 'POST', timeoutMs: 60000, body: JSON.stringify({ serialNumber: row.serialNumber, onuIndex: row.id, confirmReboot: true }) });
        }
        const value = { state: 'done', message: reply.message || (action === 'delete' ? 'Penghapusan selesai.' : 'Perintah reboot diterima.') };
        progress(value); results.push({ row, ...value });
      } catch (error) {
        // An interrupted request may already have reached hardware. Never replay it.
        const value = { state: 'failed', message: error.message || 'Permintaan gagal. Periksa kondisi perangkat.' };
        progress(value); results.push({ row, ...value }); break;
      }
    }
    return results;
  }
  function open(ctx, selection, action) {
    const rows = selection.values().filter(row => supported(row, ctx.device(row.oltId), ctx.can, action));
    if (!rows.length) throw Error(action === 'delete' ? 'Pilih ONU offline yang mendukung hapus.' : 'Pilih ONU online yang mendukung reboot.');
    const label = action === 'delete' ? 'Hapus' : 'Reboot', confirmation = label.toUpperCase() + ' ' + rows.length;
    let running = false, finished = false, stopped = false;
    ctx.openForm(label + ' ONU Terpilih', `<div class="full olt-batch-summary"><strong>${rows.length} ONU</strong><span>${ctx.esc(action === 'delete' ? 'Penghapusan mengikuti aturan integrasi setiap OLT. Member dan riwayat transaksi tetap tersimpan.' : 'Koneksi ONU terpilih akan terputus sementara. Konfigurasi perangkat tidak dihapus.')}</span></div><div class="full olt-batch-results">${rows.map((row, i) => `<div class="olt-batch-row" data-batch-row="${i}"><div><strong>${ctx.esc(row.name || row.serialNumber)}</strong><small>${ctx.esc(row.oltName)} · ${ctx.esc(row.id)}</small><code>${ctx.esc(row.serialNumber)}</code></div><span data-batch-result role="status">Belum diproses</span></div>`).join('')}</div><label class="full">Ketik ${ctx.esc(confirmation)}<input name="batchConfirm" required autocomplete="off"></label><label class="full olt-check"><input name="batchImpact" type="checkbox" required>Konfirmasi tindakan pada ONU yang tercantum.</label><p class="full olt-modal-error" id="oltModalError" role="alert"></p><footer class="full modal-actions"><button type="button" class="ghost-button" data-close-modal>Tutup</button><button type="button" class="ghost-button" id="oltBatchStop" hidden>Hentikan Setelah Ini</button><button type="submit" class="button ${action === 'delete' ? 'danger' : ''}" id="oltBatchApply">${label} ${rows.length} ONU</button></footer>`, async (values, form) => {
      if (running || finished) return false;
      if (values.batchConfirm !== confirmation || !form.elements.batchImpact.checked) throw Error('Konfirmasi batch belum sesuai.');
      running = true;
      const root = form.querySelector('.olt-batch-results'), dialog = form.closest('dialog'), apply = form.querySelector('#oltBatchApply'), stop = form.querySelector('#oltBatchStop');
      apply.disabled = true; stop.hidden = false; stop.disabled = false;
      for (const control of dialog.querySelectorAll('input,[data-close-modal]')) control.disabled = true;
      stop.onclick = () => { stopped = true; stop.disabled = true; stop.textContent = 'Menunggu tindakan berjalan selesai...'; };
      const prevent = event => { if (running) event.preventDefault(); }; dialog.addEventListener('cancel', prevent);
      try {
        const results = await execute(rows, action, { ...ctx, stopped: () => stopped, active: () => root.isConnected && dialog.open && ctx.active(), progress: (row, result) => {
          const index = rows.findIndex(item => key(item) === key(row)), target = root.querySelector('[data-batch-row="' + index + '"] [data-batch-result]');
          if (target) { target.textContent = result.message; target.dataset.state = result.state; }
        } });
        for (const result of results) if (result.state === 'done') selection.remove(result.row);
        finished = true; await ctx.reload();
      } finally {
        running = false; dialog.removeEventListener('cancel', prevent); stop.hidden = true; apply.hidden = true;
        for (const control of dialog.querySelectorAll('[data-close-modal]')) control.disabled = false;
      }
      return false;
    });
  }
  const api = { MAX, key, supported, Selection, execute, open };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.FakenetOltBatch = api;
})();
