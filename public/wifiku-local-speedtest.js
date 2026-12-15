'use strict';
(() => {
  const ticket = new URLSearchParams(location.hash.slice(1)).get('ticket') || '';
  history.replaceState(null, '', location.pathname);
  const get = id => document.getElementById(id);
  let ready = false, owner = '', company = 'Internet', controller, cachedPermission = null, endpoints = {};
  get('localSpeedClose').addEventListener('click', () => { controller?.stop(); window.close(); });
  async function request(method = 'GET', payload, signal) {
    const response = await fetch('/speedtest/session', { method, body: payload ? JSON.stringify(payload) : undefined, headers: payload ? { 'Content-Type': 'application/json' } : {}, cache: 'no-store', credentials: 'same-origin', signal: signal || AbortSignal.timeout(6000) });
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(Error(value.error || 'Tes belum dapat dibuka.'), { status: response.status, retryAfter: Number(response.headers.get('retry-after')) || 0 });
    return value;
  }
  async function initialize() {
    try {
      const session = ticket ? await request('POST', { ticket }) : (cachedPermission = await request());
      owner = session.owner;
      endpoints = session.endpoints || {};
      if (!/^[a-f0-9]{64}$/.test(owner)) throw Error('Buka kembali tes dari WifiKu.');
      ready = true;
      controller = window.FakenetWifiSpeedtest.mount({ root: get('wifiSpeedPanel'), identity: () => owner, business: () => company, endpoints: () => endpoints, active: () => ready,
        authorize: async ({ signal }) => {
          if (cachedPermission && cachedPermission.expiresAt > Date.now() + 5000) { const value = cachedPermission; cachedPermission = null; return value; }
          const value = await request('GET', undefined, signal);
          endpoints = value.endpoints || endpoints; return value;
        }
      });
      void fetch('/api/branding', { cache: 'no-store', signal: AbortSignal.timeout(4000) }).then(response => response.json()).then(value => {
        const branding = value.branding || value; company = branding.businessName || 'Internet';
        get('wifiSpeedBusiness').textContent = company; get('wifiSpeedOriginName').textContent = company; get('wifiSpeedBillingServerName').textContent = company; document.title = company + ' - Tes Kecepatan'; controller.refreshBrand();
        if (typeof branding.logoUrl === 'string' && branding.logoUrl.startsWith('/') && !branding.logoUrl.startsWith('//')) { get('localSpeedLogo').src = branding.logoUrl; get('localSpeedLogo').hidden = false; }
      }).catch(() => {});
      if (ticket && !document.hidden) { controller.reset(); get('wifiSpeedStart').click(); }
    } catch (error) {
      ready = false; get('wifiSpeedStart').disabled = true; get('wifiSpeedServerButton').disabled = true;
      get('wifiSpeedStatus').textContent = error.message || 'Buka kembali tes dari WifiKu.';
    }
  }
  window.addEventListener('offline', () => { ready = false; controller?.stop('Koneksi jaringan terputus.'); get('wifiSpeedStart').disabled = true; });
  let networkType = navigator.connection?.type || '';
  navigator.connection?.addEventListener('change', () => {
    const nextType = navigator.connection?.type || '', changed = Boolean(networkType && nextType && networkType !== nextType);
    networkType = nextType;
    if (changed) { ready = false; controller?.stop('Jaringan berubah. Buka kembali tes dari WifiKu.'); get('wifiSpeedStart').disabled = true; }
  });
  void initialize();
})();
