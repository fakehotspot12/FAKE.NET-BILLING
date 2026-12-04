'use strict';

(function () {
  const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const params = new URLSearchParams(window.location.search);
  const invoiceRef = params.get('invoice') || params.get('id') || params.get('reference') || params.get('no') || '';
  const contextToken = params.get('context') || '';
  let paymentUrl = '/payment-invoice.html';
  let adminContact = null;

  function byId(id) {
    return document.getElementById(id);
  }

  function setText(id, value = '') {
    const element = byId(id);
    if (element) element.textContent = value || '-';
  }

  function showNotice(message = '') {
    const box = byId('notice');
    if (!box) return;
    box.hidden = !message;
    box.textContent = message || '';
  }

  async function api(path) {
    const response = await fetch(path, {
      headers: { 'Content-Type': 'application/json' }
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      throw new Error(payload.error || 'Request gagal');
    }
    return payload;
  }

  function periodText(value = '') {
    const text = String(value || '').trim();
    if (!text) return '-';
    return text.replace(/\b(\d{4})-(\d{2})(?!-\d{2})\b/g, (_, year, month) => {
      const index = Math.max(0, Math.min(11, Number(month) - 1));
      return `${MONTHS[index]} ${year}`;
    });
  }

  function dateText(value = '') {
    const text = String(value || '').trim();
    if (!text) return '-';
    const match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!match) return periodText(text);
    return `${String(Number(match[3])).padStart(2, '0')}/${String(Number(match[2])).padStart(2, '0')}/${match[1]}`;
  }

  function applyBranding(payload = {}) {
    const branding = payload.branding || payload.settings || payload;
    const businessName = branding.businessName || 'ISP Billing';
    const subtitle = branding.appSubtitle || 'RT/RW Net';
    const logoUrl = branding.logoUrl || '/fakenet-logo.png';
    setText('brandName', businessName);
    setText('brandSubtitle', subtitle);
    const logo = byId('brandLogo');
    if (logo) logo.src = logoUrl;
    const favicon = byId('appFavicon');
    if (favicon) favicon.href = logoUrl;
    document.title = `${businessName} - Layanan Diisolir`;
  }

  function adminMessage(invoice = {}) {
    const manualIsolation = invoice.manualIsolation === true || invoice.isolationMode === 'manual';
    const terminated = invoice.isTerminated === true || invoice.isolationMode === 'terminated';
    const parts = [
      terminated
        ? 'Halo Admin, layanan saya berstatus terminated. Mohon dibantu pengecekan dan aktivasi kembali.'
        : manualIsolation
        ? 'Halo Admin, layanan saya sedang ditangguhkan. Mohon dibantu pengecekan dan aktivasi kembali.'
        : 'Halo Admin, layanan saya sedang diisolir. Mohon dibantu cek tagihan.',
      invoice.invoiceNo || invoice.reference || invoiceRef ? `No Invoice: ${invoice.invoiceNo || invoice.reference || invoiceRef}` : '',
      invoice.customerName ? `Nama: ${invoice.customerName}` : ''
    ].filter(Boolean);
    return parts.join('\n');
  }

  function applyBillingIsolationText() {
    setText('statusPill', 'Layanan Diisolir');
    setText('heroTitle', 'Akses internet sementara ditangguhkan');
    setText('heroMessage', 'Layanan Anda belum aktif karena tagihan belum tercatat lunas atau akun sedang dalam masa isolir. Silakan lakukan pembayaran atau hubungi admin layanan.');
    setText('amountLabel', 'Total Tagihan');
    setText('footerLineOne', 'Status layanan diperbarui setelah pembayaran terkonfirmasi.');
    setText('footerLineTwo', 'Jika akses belum kembali, hubungi admin.');
    const amountRow = byId('amountRow');
    if (amountRow) amountRow.hidden = false;
    showNotice('');
  }

  function applyManualIsolationText(invoice = {}) {
    setText('statusPill', 'Konfirmasi Admin');
    setText('heroTitle', 'Akses internet sedang ditangguhkan');
    setText('heroMessage', 'Layanan Anda sedang ditangguhkan oleh admin. Silakan konfirmasi ke admin untuk pengecekan dan aktivasi kembali.');
    setText('footerLineOne', 'Hubungi admin layanan untuk memastikan alasan penangguhan.');
    setText('footerLineTwo', 'Siapkan nama pelanggan atau ID layanan agar pengecekan lebih cepat.');
    const amountRow = byId('amountRow');
    if (amountRow) amountRow.hidden = true;
    showNotice(invoice.isolatedByName
      ? `Layanan ditangguhkan oleh ${invoice.isolatedByName}. Silakan hubungi admin.`
      : 'Layanan ditangguhkan manual. Silakan hubungi admin layanan.');
  }

  function applyTerminatedText(invoice = {}) {
    const paid = String(invoice.status || '').toLowerCase() === 'paid';
    setText('statusPill', paid ? 'Pembayaran Diterima' : 'Layanan Terminated');
    setText('heroTitle', paid ? 'Aktivasi menunggu konfirmasi admin' : 'Layanan dihentikan sementara');
    setText('heroMessage', paid
      ? 'Pembayaran tagihan terakhir sudah diterima. Hubungi admin untuk verifikasi dan mengaktifkan kembali layanan.'
      : 'Invoice baru telah dihentikan. Selesaikan tagihan terakhir lalu hubungi admin untuk mengaktifkan kembali layanan.');
    setText('amountLabel', paid ? 'Tagihan Terbayar' : 'Total Tagihan Terakhir');
    setText('footerLineOne', paid
      ? 'Status layanan tetap terminated sampai diverifikasi admin.'
      : 'Pembayaran tagihan tidak langsung mengaktifkan akun terminated.');
    setText('footerLineTwo', 'Gunakan tombol Hubungi Admin setelah pembayaran selesai.');
    const amountRow = byId('amountRow');
    if (amountRow) amountRow.hidden = false;
    showNotice(paid ? 'Pembayaran berhasil dicatat. Aktivasi layanan memerlukan persetujuan admin.' : 'Invoice berikutnya tidak akan diterbitkan selama layanan berstatus terminated.');
  }

  function updateAdminLink(invoice = {}) {
    const link = byId('adminLink');
    if (!link) return;
    const waPhone = adminContact?.waPhone || '';
    if (!waPhone) {
      link.href = '#';
      link.classList.add('is-disabled');
      link.setAttribute('aria-disabled', 'true');
      link.title = adminContact?.error || 'Nomor admin belum terbaca dari Whatsapp Gateway';
      return;
    }
    const target = new URL(`https://wa.me/${waPhone}`);
    target.searchParams.set('text', adminMessage(invoice));
    link.href = target.toString();
    link.classList.remove('is-disabled');
    link.setAttribute('aria-disabled', 'false');
    link.title = adminContact?.name ? `Hubungi ${adminContact.name}` : 'Hubungi Admin';
  }

  function renderInvoice(payload = {}) {
    const invoice = payload.invoice || {};
    const terminated = invoice.isTerminated === true || invoice.isolationMode === 'terminated';
    const manualIsolation = invoice.manualIsolation === true || invoice.isolationMode === 'manual';
    const invoiceNo = invoice.invoiceNo || invoice.reference || invoiceRef || '-';
    if (terminated) applyTerminatedText(invoice);
    else if (manualIsolation) applyManualIsolationText(invoice);
    else applyBillingIsolationText();
    setText('invoiceNo', invoiceNo);
    setText('customerName', invoice.customerName || '-');
    setText('period', periodText(invoice.period || invoice.coverageText || invoice.coveredPeriodText || ''));
    setText('dueDate', dateText(invoice.dueDate || ''));
    setText('amount', invoice.gatewayAmountText || invoice.totalText || invoice.amountText || '-');
    const invoiceBox = byId('invoiceBox');
    if (invoiceBox) invoiceBox.hidden = false;
    const payLink = byId('payLink');
    if (payLink) {
      payLink.hidden = invoice.canPay !== true;
      if (invoice.canPay === true) {
        const host = window.location.hostname;
        const localAccess = window.location.protocol === 'http:'
          && (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host === 'localhost' || host.startsWith('['));
        const target = new URL(localAccess ? '/payment-invoice.html' : invoice.paymentGatewayLink || paymentUrl, window.location.href);
        if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
          payLink.hidden = true;
          return;
        }
        target.searchParams.set('id', invoice.reference || invoiceNo);
        payLink.href = target.toString();
      }
    }
    updateAdminLink(invoice);
  }

  function applySubwebLinks(payload = {}) {
    const urls = payload.urls || {};
    const payLink = byId('payLink');
    if (urls.payment) paymentUrl = urls.payment;
    if (payLink && invoiceRef) {
      const target = new URL(paymentUrl, window.location.href);
      target.searchParams.set('id', invoiceRef);
      payLink.href = target.toString();
    }
  }

  async function init() {
    let currentInvoice = {};
    const links = api('/api/public/subweb-config').then(applySubwebLinks).catch(() => applySubwebLinks({}));
    const branding = api('/api/branding').then(applyBranding).catch(() => applyBranding({}));
    const contact = api('/api/public/wa-admin-contact').then(value => { adminContact = value; updateAdminLink(currentInvoice); }).catch(() => { adminContact = { available: false }; updateAdminLink(currentInvoice); });
    const invoice = (contextToken
      ? api('/api/public/isolir/current-invoice?context=' + encodeURIComponent(contextToken))
      : invoiceRef
        ? api(`/api/public/payment-gateway/invoices/${encodeURIComponent(invoiceRef)}`)
        : api('/api/public/isolir/current-invoice')).then(payload => ({ payload }), error => ({ error }));
    await links;
    updateAdminLink({});

    try {
      const result = await invoice;
      if (result.error) throw result.error;
      const payload = result.payload;
      currentInvoice = payload.invoice || {};
      renderInvoice(payload);
      if (params.get('secure') === '1' && window.location.protocol === 'http:' && payload.securePageUrl) {
        const target = new URL(payload.securePageUrl);
        if (target.protocol === 'https:' && !target.username && !target.password) window.location.replace(target.toString());
      }
    } catch (error) {
      if (!invoiceRef) {
        applyManualIsolationText({});
      }
      showNotice(error.message || 'Invoice belum bisa dibaca. Hubungi admin layanan.');
    }
    await Promise.all([branding, contact]);
  }

  document.addEventListener('DOMContentLoaded', init);
}());
