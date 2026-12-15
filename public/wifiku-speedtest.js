/* Measurements use the pinned engine; only one successful result is retained locally. */
(() => {
  'use strict';
  const COOLDOWN_MS = 60000, MAX_DURATION_MS = 45000;
  const config = (server = 'billing', origin = typeof location === 'object' ? location.origin : 'https://billing.invalid') => ({
    autoStart: false, measurementTargets: [server === 'cloudflare' ? 'https://speed.cloudflare.com' : origin],
    measurementDownloadPath: server === 'cloudflare' ? '/__down' : '/speedtest/download',
    measurementUploadPath: server === 'cloudflare' ? '/__up' : '/speedtest/upload',
    measureDownloadLoadedLatency: false, measureUploadLoadedLatency: false,
    includeCredentials: false, authorizationEnabled: false, authorizationToken: null,
    logAimApiUrl: null, logMeasurementApiUrl: null,
    abortRequestDuration: 12000, abortTestDuration: MAX_DURATION_MS,
    bandwidthFinishRequestDuration: 1500,
    measurements: [
      { type: 'latency', numPackets: 8 },
      ...['download', 'upload'].flatMap(type => [100000, 1000000, 5000000, 15000000].map(bytes => ({ type, bytes, count: 2 })))
    ]
  });
  const positive = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const formatter = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });
  const format = value => positive(value) ? formatter.format(value) : '—';
  function cooldownRemaining(start, now = Date.now()) {
    return Number.isFinite(start) && start > 0 && start <= now + 1000 ? Math.min(COOLDOWN_MS, Math.max(0, start + COOLDOWN_MS - now)) : 0;
  }
  function abortable(promise, signal) {
    return new Promise((resolve, reject) => {
      const pending = Promise.resolve(promise);
      const abort = () => reject(new DOMException('Tes dibatalkan', 'AbortError'));
      if (signal.aborted) { pending.catch(() => {}); abort(); return; }
      signal.addEventListener('abort', abort, { once: true });
      pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  }
  function gaugeValue(from, to, progress) {
    const start = positive(from) ? from : 0, end = positive(to) ? to : 0;
    const ratio = Math.max(0, Math.min(1, Number(progress) || 0));
    return start + (end - start) * (1 - Math.pow(1 - ratio, 3));
  }
  function resultRecord(raw, customerId) {
    if (!customerId || typeof raw !== 'string' || raw.length > 2048) return null;
    try {
      const data = JSON.parse(raw);
      if (!data || data.customerId !== customerId || !Number.isFinite(Date.parse(data.testedAt)) || Date.parse(data.testedAt) > Date.now() + 300000) return null;
      if (!positive(data.download) || !data.download || !positive(data.upload) || !data.upload || !positive(data.latency)) return null;
      return { customerId, testedAt: data.testedAt, download: data.download, upload: data.upload, latency: data.latency, server: data.server === 'cloudflare' ? 'cloudflare' : 'billing', ip: typeof data.ip === 'string' && /^[a-f0-9:.]{3,45}$/i.test(data.ip) ? data.ip : '' };
    } catch { return null; }
  }
  function mount({ root, authorize, active, identity, business, endpoints = () => ({}), localUrl = () => '', inlineEnabled = () => false, engineLoader = () => import('/vendor/cloudflare-speedtest-1.17.0.js') }) {
    const get = id => root.querySelector('#' + id), button = get('wifiSpeedStart');
    let engine, running = false, pending = false, revision = 0, lastStart = 0, timer, cooldownTimer, frame;
    let values = { download: null, upload: null, latency: null }, phase = 'ready', current = null;
    let gaugeFrom = 0, gaugeTarget = 0, gaugeShown = 0, gaugeSince = 0, lastPaint = 0, gaugeLimit = 100;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const storageKey = 'wifikuSpeedtestLastStart';
    const resultKey = 'wifikuSpeedtestLastResult';
    let cacheOwner = '';
    let selectedServer = 'billing', publicIp = '', preparation, launchWindow;
    const serverDialog = document.getElementById('wifiSpeedServerDialog');
    function serverLabel() { return selectedServer === 'cloudflare' ? 'Cloudflare Edge' : business() || 'Internet'; }
    function setResultTime(value) {
      const stamp = new Date(value), target = get('wifiSpeedFinishedAt');
      target.dateTime = stamp.toISOString(); target.textContent = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' }).format(stamp);
    }
    function restoreResult() {
      const owner = String(identity() || '');
      if (cacheOwner === owner) return;
      stop();
      cacheOwner = owner; values = { download: null, upload: null, latency: null }; current = null; phase = 'ready';
      selectedServer = 'billing'; publicIp = ''; get('wifiSpeedFinishedAt').textContent = ''; status('Siap diuji.');
      try {
        const saved = localUrl() ? null : resultRecord(localStorage.getItem(resultKey), owner);
        if (saved) {
          values = { download: saved.download, upload: saved.upload, latency: saved.latency }; phase = 'finished';
          selectedServer = saved.server; publicIp = saved.ip;
          setResultTime(saved.testedAt); status('Hasil tes terakhir.');
        }
      } catch {}
    }
    const remaining = () => {
      const now = Date.now();
      if (!cooldownRemaining(lastStart, now)) lastStart = 0;
      try { const stored = Number(localStorage.getItem(storageKey)); if (cooldownRemaining(stored, now)) lastStart = Math.max(lastStart, stored); } catch {}
      return cooldownRemaining(lastStart, now);
    };
    function updateButton() {
      clearTimeout(cooldownTimer);
      const left = remaining(); button.disabled = !active() || pending || (!running && left > 0);
      const ready = phase === 'ready' && !pending && !running;
      const target = get(ready ? 'wifiSpeedGoSlot' : 'wifiSpeedControls');
      if (button.parentElement !== target) target.append(button);
      button.textContent = pending ? 'Menyiapkan...' : running ? 'Hentikan' : left > 0 ? `${Math.ceil(left / 1000)} dtk` : ready ? 'GO' : 'Uji Ulang';
      button.setAttribute('aria-label', running ? 'Hentikan tes kecepatan' : ready ? 'Mulai tes kecepatan' : 'Ulangi tes kecepatan');
      button.classList.toggle('is-running', running);
      get('wifiSpeedServerButton').disabled = pending || running || Boolean(localUrl());
      if (!running && left > 0 && active()) cooldownTimer = setTimeout(updateButton, 1000);
    }
    const status = text => { get('wifiSpeedStatus').textContent = text; };
    function paint() {
      if (frame) return;
      frame = requestAnimationFrame(tick);
    }
    function tick(now) {
      frame = null;
      const progress = reducedMotion?.matches || !running ? 1 : (now - gaugeSince) / 500;
      if (now - lastPaint >= 32 || progress >= 1) {
        gaugeShown = gaugeValue(gaugeFrom, gaugeTarget, progress); lastPaint = now; drawGauge();
      }
      if (running && active() && progress < 1) frame = requestAnimationFrame(tick);
    }
    function setGaugeTarget(value) {
      const target = positive(value) ? value : 0;
      if (target === gaugeTarget) return;
      gaugeFrom = gaugeShown; gaugeTarget = target; gaugeSince = performance.now();
      while (gaugeLimit < target * 1.2) gaugeLimit *= 2;
    }
    function cancelAnimation() {
      if (frame) cancelAnimationFrame(frame); frame = null;
    }
    function canvasContext(canvas) {
      const width = canvas.clientWidth, height = canvas.clientHeight;
      if (!width || !height) return null;
      const scale = Math.min(2, window.devicePixelRatio || 1);
      const pixelWidth = Math.round(width * scale), pixelHeight = Math.round(height * scale);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) { canvas.width = pixelWidth; canvas.height = pixelHeight; }
      const context = canvas.getContext('2d'); context.setTransform(scale, 0, 0, scale, 0, 0); context.clearRect(0, 0, width, height);
      return { context, width, height, style: getComputedStyle(root) };
    }
    function drawGauge() {
      const drawing = canvasContext(get('wifiSpeedGauge')); if (!drawing) return;
      const { context: c, width: w, height: h, style } = drawing, x = w / 2, y = h * .54, radius = Math.min(w * .42, h * .49);
      const start = Math.PI * .78, length = Math.PI * 1.44, top = gaugeLimit;
      c.lineWidth = 8; c.lineCap = 'round'; c.strokeStyle = style.getPropertyValue('--line');
      c.beginPath(); c.arc(x, y, radius, start, start + length); c.stroke();
      c.strokeStyle = style.getPropertyValue(phase === 'upload' ? '--speed-up' : '--speed-down');
      const angle = start + length * Math.min(1, gaugeShown / top);
      c.beginPath(); c.arc(x, y, radius, start, angle); c.stroke();
      if (running && phase !== 'latency') {
        c.lineWidth = 2; c.beginPath(); c.moveTo(x, y);
        c.lineTo(x + Math.cos(angle) * (radius - 9), y + Math.sin(angle) * (radius - 9)); c.stroke();
        c.fillStyle = c.strokeStyle; c.beginPath(); c.arc(x, y, 5, 0, Math.PI * 2); c.fill();
      }
      c.font = '11px system-ui'; c.fillStyle = style.getPropertyValue('--muted'); c.textAlign = 'center';
      for (const [fraction, label] of [[0, '0'], [.25, format(top * .25)], [.5, format(top * .5)], [.75, format(top * .75)], [1, format(top)]]) {
        const angle = start + fraction * length;
        c.fillText(label, x + Math.cos(angle) * (radius - 20), y + Math.sin(angle) * (radius - 20) + 4);
      }
    }
    function render() {
      for (const [name, id] of [['download', 'wifiSpeedDownload'], ['upload', 'wifiSpeedUpload'], ['latency', 'wifiSpeedLatency']]) get(id).textContent = format(values[name]);
      root.dataset.testState = pending ? 'preparing' : running ? 'running' : phase === 'finished' ? 'finished' : phase === 'ready' ? 'ready' : 'stopped';
      get('wifiSpeedServerName').textContent = serverLabel();
      get('wifiSpeedServerHint').textContent = localUrl() ? 'Utama' : selectedServer === 'cloudflare' ? 'Luar · Ubah server' : 'Ubah server';
      const routeLabel = document.getElementById('wifiSpeedBillingRoute');
      if (routeLabel) routeLabel.textContent = 'Utama';
      const addresses = endpoints() || {}, validIp = value => typeof value === 'string' && /^[a-f0-9:.]{3,45}$/i.test(value) ? value : '';
      const clientIp = validIp(addresses.clientIp) || publicIp, destinationIp = selectedServer === 'billing' ? validIp(addresses.serverIp) : '';
      get('wifiSpeedPublicIp').textContent = clientIp || 'Belum tersedia';
      const destination = get('wifiSpeedDestinationIp');
      if (destination) destination.textContent = destinationIp || (selectedServer === 'cloudflare' ? 'Server otomatis' : 'Belum tersedia');
      get('wifiSpeedCurrent').textContent = format(current);
      get('wifiSpeedPhase').textContent = phase === 'latency' ? 'Mengukur Latensi' : phase === 'download' ? 'Download' : phase === 'upload' ? 'Upload' : 'Tes Kecepatan';
      setGaugeTarget(current);
      updateButton(); paint();
    }
    function stop(message = 'Tes dihentikan.') {
      if (serverDialog.open) serverDialog.close();
      if (!running && !pending) return;
      revision++; running = false; pending = false; clearTimeout(timer); cancelAnimation(); preparation?.abort();
      launchWindow?.close(); launchWindow = null;
      if (engine) { engine.onResultsChange = () => {}; engine.onFinish = () => {}; engine.onError = () => {}; engine.pause(); engine = null; }
      status(message); render();
    }
    function reset() { stop(); cacheOwner = ''; selectedServer = 'billing'; publicIp = ''; values = { download: null, upload: null, latency: null }; current = null; gaugeLimit = 100; phase = 'ready'; get('wifiSpeedFinishedAt').textContent = ''; status('Siap diuji.'); render(); }
    async function start() {
      if (running) { stop(); return; }
      if (pending || !active() || remaining()) return;
      const owner = String(identity() || ''); if (!owner) return;
      const own = ++revision, controller = new AbortController(); preparation = controller;
      const alive = () => own === revision && active() && String(identity() || '') === owner;
      const preparationTimer = setTimeout(() => controller.abort(), 15000);
      pending = true; phase = 'ready'; render(); status('Menghubungkan server uji...');
      try {
        let inlineMode = false, inlinePermit = '', targetOrigin = '';
        if (localUrl() && inlineEnabled() && location.protocol === 'https:' && navigator.permissions?.query) {
          for (const name of ['local-network','local-network-access']) {
            let permission;
            try { permission = await navigator.permissions.query({ name }); } catch { continue; }
            if (permission.state === 'denied') throw Object.assign(Error('LAN permission denied'), { userMessage: 'Akses jaringan lokal ditolak. Izinkan melalui pengaturan situs.' });
            inlineMode = true; break;
          }
          if (inlineMode) {
            targetOrigin = new URL(localUrl()).origin;
            status('Memeriksa akses jaringan lokal...');
            try {
              const probe = await fetch(targetOrigin + '/speedtest/inline', { credentials: 'omit', mode: 'cors', referrerPolicy: 'no-referrer', targetAddressSpace: 'local', signal: controller.signal });
              if (!probe.ok) throw Error('LAN endpoint unavailable');
              await probe.arrayBuffer();
            } catch (error) { if (error.name !== 'AbortError') error.userMessage = 'Server lokal belum dapat diakses. Periksa izin jaringan lokal dan koneksi.'; throw error; }
            if (!alive()) { if (own === revision) reset(); return; }
          }
        }
        if (localUrl() && !inlineMode) {
          launchWindow = window.open('about:blank', '_blank');
          if (!launchWindow) throw Object.assign(Error('popup blocked'), { userMessage: 'Izinkan pop-up untuk membuka tes kecepatan.' });
          launchWindow.opener = null;
          const permission = await abortable(authorize({ signal: controller.signal }), controller.signal);
          if (!alive()) { if (own === revision) reset(); return; }
          if (permission.localUrl !== localUrl() || typeof permission.ticket !== 'string' || permission.ticket.length > 1024 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(permission.ticket)) throw Error('Invalid local destination');
          launchWindow.location.replace(permission.localUrl + '#ticket=' + encodeURIComponent(permission.ticket));
          launchWindow = null; pending = false; render(); status('Tes kecepatan dibuka.'); return;
        }
        // Load the public module while permission is checked; measurements still wait for permission.
        const loading = abortable(Promise.resolve().then(engineLoader), controller.signal);
        loading.catch(() => {});
        const permission = await abortable(authorize({ signal: controller.signal, ...(inlineMode ? { inline: true } : {}) }), controller.signal);
        if (!alive()) { if (own === revision) reset(); return; }
        if (inlineMode) {
          if (permission.mode !== 'inline' || permission.localUrl !== localUrl() || typeof permission.ticket !== 'string' || permission.ticket.length > 1024 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(permission.ticket)) throw Error('Invalid local destination');
          const response = await fetch(targetOrigin + '/speedtest/inline', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: permission.ticket }), credentials: 'omit', mode: 'cors', referrerPolicy: 'no-referrer', targetAddressSpace: 'local', signal: controller.signal });
          const result = await response.json();
          if (!response.ok) throw Object.assign(Error('Local permission failed'), { status: response.status });
          if (typeof result.permit !== 'string' || result.permit.length > 1024 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(result.permit)) throw Error('Invalid local permit');
          inlinePermit = result.permit;
          if (!alive()) { if (own === revision) reset(); return; }
        }
        {
          const target = inlineMode ? targetOrigin + '/speedtest/download?bytes=0' : selectedServer === 'cloudflare' ? 'https://speed.cloudflare.com/__down?bytes=0' : '/speedtest/download?bytes=0';
          const probe = await fetch(target, { cache: 'no-store', credentials: inlineMode || selectedServer === 'cloudflare' ? 'omit' : 'same-origin', referrerPolicy: 'no-referrer', signal: controller.signal, ...(inlineMode ? { headers: { Authorization: 'Bearer ' + inlinePermit }, targetAddressSpace: 'local', mode: 'cors' } : {}) });
          if (!alive()) { await probe.body?.cancel(); if (own === revision) reset(); return; }
          if (!probe.ok) throw Object.assign(Error('Server uji sedang sibuk.'), { status: probe.status });
          const ip = probe.headers.get(selectedServer === 'cloudflare' ? 'cf-meta-ip' : 'x-speedtest-client-ip');
          await probe.arrayBuffer();
          if (!alive()) { if (own === revision) reset(); return; }
          publicIp = ip && /^[a-f0-9:.]{3,45}$/i.test(ip) ? ip : '';
        }
        const loaded = await loading;
        if (!alive()) { if (own === revision) reset(); return; }
        if (remaining()) { pending = false; render(); status('Tunggu sebentar sebelum mengulang tes.'); return; }
        const engineConfig = inlineMode ? { ...config('billing', targetOrigin), authorizationEnabled: true, authorizationToken: inlinePermit, allowInsecureAuthorizationToken: true } : config(selectedServer);
        const Engine = loaded.default; engine = new Engine(engineConfig);
        pending = false; running = true; lastStart = Date.now();
        try { localStorage.setItem(storageKey, String(lastStart)); } catch {}
        values = { download: null, upload: null, latency: null }; current = null; gaugeLimit = 100; gaugeShown = gaugeFrom = gaugeTarget = 0; phase = 'latency';
        const read = () => {
          if (!running || own !== revision) return;
          if (!alive()) { reset(); return; }
          const result = engine.results;
          values = { download: result.getDownloadBandwidth() > 0 ? result.getDownloadBandwidth() / 1000000 : null,
            upload: result.getUploadBandwidth() > 0 ? result.getUploadBandwidth() / 1000000 : null, latency: result.getUnloadedLatency() };
          const samples = phase === 'upload' ? result.getUploadBandwidthPoints() : result.getDownloadBandwidthPoints();
          const latest = samples.at(-1)?.bps;
          current = positive(latest) ? latest / 1000000 : null; render();
        };
        engine.onResultsChange = event => { if (!running || own !== revision) return; phase = event.type; status(phase === 'upload' ? 'Mengukur kecepatan upload...' : phase === 'download' ? 'Mengukur kecepatan download...' : 'Mengukur latensi...'); read(); };
        engine.onError = () => { if (own === revision) stop('Tes belum berhasil. Periksa koneksi lalu coba lagi.'); };
        engine.onFinish = () => {
          if (!running || own !== revision) return; read();
          if (!running || !alive()) return;
          running = false; clearTimeout(timer); cancelAnimation();
          const complete = positive(values.download) && positive(values.upload) && positive(values.latency);
          phase = complete ? 'finished' : 'incomplete';
          if (complete) {
            const testedAt = new Date().toISOString(); setResultTime(testedAt);
            try { localStorage.setItem(resultKey, JSON.stringify({ customerId: owner, testedAt, ...values, server: selectedServer, ip: publicIp })); } catch {}
          }
          status(complete ? 'Tes selesai.' : 'Hasil belum lengkap. Coba lagi setelah jeda.'); render(); engine = null;
        };
        timer = setTimeout(() => stop('Batas waktu tes tercapai. Hasil sementara ditampilkan.'), MAX_DURATION_MS);
        render(); engine.play();
      } catch (error) {
        if (own === revision) {
          if (error.status === 429) {
            const seconds = Math.max(1, Math.min(60, Number(error.retryAfter) || 5));
            lastStart = Date.now() - COOLDOWN_MS + seconds * 1000;
            try { localStorage.setItem(storageKey, String(lastStart)); } catch {}
          }
          stop(error.userMessage || (error.code === 'SPEEDTEST_NETWORK_DENIED' ? 'Tes hanya tersedia melalui jaringan lokal.' : error.status === 429 ? 'Server sedang sibuk. Tunggu sebentar sebelum mencoba lagi.' : [401, 403].includes(error.status) ? 'Sesi berakhir. Silakan masuk kembali.' : error.name === 'AbortError' ? 'Persiapan tes melewati batas waktu. Coba lagi nanti.' : 'Server uji belum dapat dihubungi. Coba lagi nanti.'));
        }
      } finally { clearTimeout(preparationTimer); if (preparation === controller) preparation = null; }
    }
    button.addEventListener('click', start);
    get('wifiSpeedServerButton').addEventListener('click', () => {
      if (running || pending || !active()) return;
      serverDialog.querySelector(`input[value="${selectedServer}"]`).checked = true; serverDialog.showModal();
    });
    document.getElementById('wifiSpeedServerClose').addEventListener('click', () => serverDialog.close());
    document.getElementById('wifiSpeedServerForm').addEventListener('submit', event => {
      event.preventDefault();
      const value = new FormData(event.currentTarget).get('speedServer') === 'cloudflare' ? 'cloudflare' : 'billing';
      if (value !== selectedServer) { reset(); cacheOwner = String(identity() || ''); selectedServer = value; render(); }
      serverDialog.close();
    });
    window.addEventListener('pagehide', () => stop());
    window.addEventListener('offline', () => stop('Koneksi internet terputus.'));
    document.addEventListener('visibilitychange', () => { if (document.hidden && !launchWindow) stop(); });
    window.addEventListener('wifiku-theme-change', paint);
    const observer = new ResizeObserver(paint); observer.observe(root);
    restoreResult(); render();
    return { show: () => { restoreResult(); render(); }, refreshBrand: render, stop, reset };
  }
  const api = { config, gaugeValue, resultRecord, cooldownRemaining, abortable, mount, MAX_DURATION_MS, COOLDOWN_MS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.FakenetWifiSpeedtest = api;
})();
