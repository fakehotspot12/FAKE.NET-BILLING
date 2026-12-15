'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { messageJobId, messagePriority, redisConnectionOptions } = require('../src/whatsapp-queue');
const { createDefaultStore } = require('../src/store');
const { __test: serverInternals } = require('../src/server');

test('new installations keep Whatsapp gateway disabled until owner enables it', () => {
  const data = createDefaultStore();
  assert.equal(data.settings.waGateway.enabled, false);
  assert.equal(data.settings.waGateway.provider, 'waha');
  assert.equal(data.settings.waGateway.sender, 'default');
  assert.equal(data.settings.waGateway.quietStart, '00:00');
  assert.equal(data.settings.waGateway.quietEnd, '23:59');
});

test('BullMQ Whatsapp job ID is deterministic per message revision', () => {
  const first = messageJobId('wa-message-1', 0);
  const duplicate = messageJobId('wa-message-1', 0);
  const retry = messageJobId('wa-message-1', 1);

  assert.equal(first, duplicate);
  assert.notEqual(first, retry);
  assert.match(first, /^wa-[a-f0-9]{32}-0$/);
});

test('BullMQ connection follows REDIS_URL including database and TLS', () => {
  const plain = redisConnectionOptions('redis://queue-user:queue-pass@127.0.0.1:6380/4');
  assert.equal(plain.host, '127.0.0.1');
  assert.equal(plain.port, 6380);
  assert.equal(plain.username, 'queue-user');
  assert.equal(plain.password, 'queue-pass');
  assert.equal(plain.db, 4);
  assert.equal(plain.tls, undefined);

  const secure = redisConnectionOptions('rediss://redis.example.test/2');
  assert.deepEqual(secure.tls, {});
  assert.equal(secure.db, 2);
});

test('WifiKu OTP has the highest Whatsapp queue priority', () => {
  assert.equal(messagePriority('wifiku-otp'), 1);
  assert.ok(messagePriority('wifiku-otp') < messagePriority('paymentPaid'));
  assert.ok(messagePriority('paymentPaid') < messagePriority('broadcast'));
});
test('fault tickets precede reminder and broadcast queues without outranking OTP or payment receipts',()=>{
 assert(messagePriority('wifiku-otp')<messagePriority('oltTicket'));assert(messagePriority('paymentPaid')<messagePriority('oltTicket'));assert(messagePriority('oltTicket')<messagePriority('paymentReminder'));assert(messagePriority('oltTicket')<messagePriority('invoiceIssued'));assert(messagePriority('oltTicket')<messagePriority('broadcast'));
});

test('Whatsapp outbox never drops queued messages above history limit', () => {
  const data = createDefaultStore();
  data.settings.waGateway.enabled = true;
  data.settings.waGateway.minDelaySeconds = 15;
  data.settings.waGateway.maxPerBatch = 200;

  for (let index = 0; index < 650; index += 1) {
    serverInternals.queueWaGatewayMessage(data, {
      phone: `08123456${String(index).padStart(4, '0')}`,
      subject: `Reminder ${index}`,
      text: `Pesan ${index}`
    });
  }

  assert.equal(data.waMessages.length, 650);
  assert.equal(data.waMessages.every((message) => message.status === 'queued'), true);
  assert.equal(data.waMessages.every((message) => message.queueRevision === 0), true);
});

test('transactional Whatsapp messages are immediate and pending duplicates are reused', () => {
  const data = createDefaultStore();
  data.settings.waGateway.enabled = true;
  data.settings.waGateway.minDelaySeconds = 45;
  const before = Date.now();

  const first = serverInternals.queueWaGatewayMessage(data, {
    type: 'paymentPaid',
    phone: '081234567890',
    invoiceId: 'inv-paid-1',
    invoiceNo: '000001',
    text: 'Pembayaran diterima'
  });
  const duplicate = serverInternals.queueWaGatewayMessage(data, {
    type: 'paymentPaid',
    phone: '081234567890',
    invoiceId: 'inv-paid-1',
    invoiceNo: '000001',
    text: 'Pembayaran diterima'
  });

  assert.equal(first.id, duplicate.id);
  assert.equal(data.waMessages.length, 1);
  assert.equal(first.deliveryMode, 'transactional');
  assert.ok(new Date(first.scheduledAt).getTime() - before < 1000);
});

test('bulk Whatsapp messages retain safe staggered delivery', () => {
  const data = createDefaultStore();
  data.settings.waGateway.enabled = true;
  data.settings.waGateway.minDelaySeconds = 45;

  const first = serverInternals.queueWaGatewayMessage(data, {
    type: 'paymentReminder', phone: '081234567891', text: 'Reminder satu', bulk: true
  });
  const second = serverInternals.queueWaGatewayMessage(data, {
    type: 'paymentReminder', phone: '081234567892', text: 'Reminder dua', bulk: true
  });

  assert.equal(first.deliveryMode, 'bulk');
  assert.equal(second.deliveryMode, 'bulk');
  assert.equal(first.bulkProfile, 'bulk');
  assert.equal(second.throttleVersion, 2);
  assert.ok(new Date(second.scheduledAt).getTime() - new Date(first.scheduledAt).getTime() >= 23000);
});

test('transactional Whatsapp messages stay fast even when batch flag is sent', () => {
  const data = createDefaultStore();
  data.settings.waGateway.enabled = true;
  const message = serverInternals.queueWaGatewayMessage(data, {
    type: 'paymentPaid',
    phone: '081234567893',
    invoiceId: 'inv-paid-batch',
    invoiceNo: '000777',
    text: 'Pembayaran diterima',
    bulk: true
  });

  assert.equal(message.deliveryMode, 'transactional');
  assert.equal(message.bulkProfile, 'transactional');
  assert.equal(message.throttleDelaySeconds, 6);
});

test('WifiKu OTP stays transactional and retains its delivery expiry', () => {
  const data = createDefaultStore();
  data.settings.waGateway.enabled = true;
  const expiresAt = '2026-08-23T12:05:00.000Z';
  const message = serverInternals.queueWaGatewayMessage(data, {
    type: 'wifiku-otp',
    phone: '081234567894',
    text: 'Kode OTP WifiKu',
    expiresAt,
    bulk: true
  });

  assert.equal(message.deliveryMode, 'transactional');
  assert.equal(message.expiresAt, expiresAt);
});

test('new WifiKu OTP supersedes an older queued code for the same phone', () => {
  const data = createDefaultStore();
  data.settings.waGateway.enabled = true;
  const first = serverInternals.queueWaGatewayMessage(data, {
    type: 'wifiku-otp',
    phone: '081234567895',
    text: 'Kode lama'
  });

  assert.equal(serverInternals.supersedeQueuedWifiKuOtp(data, '6281234567895'), 1);
  assert.equal(first.status, 'failed');
  assert.equal(first.text.includes('Kode lama'), false);
  assert.equal(first.queueRevision, 1);
});

test('WAHA provider response ID is normalized and ACK advances to read', () => {
  const data = createDefaultStore();
  data.settings.waGateway.sender = 'default';
  const providerMessageId = serverInternals.wahaProviderMessageId({
    key: {
      remoteJid: '6281234567890@c.us',
      fromMe: true,
      id: 'AABBCCDDEEFF00112233445566778899'
    }
  });
  data.waMessages.push({
    id: 'wa-ack-1',
    providerMessageId,
    status: 'sent',
    sentAt: '2026-07-19T00:00:00.000Z'
  });

  const result = serverInternals.applyWahaAckEvent(data, {
    event: 'message.ack',
    session: 'default',
    payload: {
      id: providerMessageId,
      ack: 3,
      ackName: 'READ'
    }
  });

  assert.equal(result.matched, true);
  assert.equal(data.waMessages[0].status, 'read');
  assert.ok(data.waMessages[0].deliveredAt);
  assert.ok(data.waMessages[0].readAt);
});

test('WAJS/WebJS provider response ID and ACK string statuses are normalized', () => {
  const data = createDefaultStore();
  data.settings.waGateway.sender = 'default';
  const providerMessageId = serverInternals.wahaProviderMessageId({
    message: {
      id: {
        remoteJid: '6281234567890@c.us',
        fromMe: true,
        id: 'WEBJSAABBCCDDEEFF001122334455'
      }
    }
  });
  data.waMessages.push({
    id: 'wa-webjs-ack',
    providerMessageId,
    status: 'sent',
    sentAt: '2026-07-19T00:00:00.000Z'
  });

  const result = serverInternals.applyWahaAckEvent(data, {
    event: 'message_ack',
    session: 'default',
    payload: {
      message: { id: { _serialized: providerMessageId } },
      ack: 'DELIVERED'
    }
  });

  assert.equal(providerMessageId.includes('WEBJSAABBCCDDEEFF001122334455'), true);
  assert.equal(result.matched, true);
  assert.equal(data.waMessages[0].status, 'delivered');
  assert.ok(data.waMessages[0].deliveredAt);
});

test('temporary Whatsapp Gateway session errors are treated as retryable', () => {
  assert.equal(serverInternals.isTransientWaGatewayError({
    status: 422,
    message: 'Session status is not as expected. Try again later or restart the session'
  }), true);
  assert.equal(serverInternals.isTransientWaGatewayError({
    message: 'fetch failed'
  }), true);
  assert.equal(serverInternals.isTransientWaGatewayError({
    status: 400,
    message: 'Nomor WhatsApp kosong'
  }), false);
  assert.equal(serverInternals.isTransientWaGatewayError({
    status: 500,
    message: 'No LID for user'
  }), false);
  assert.equal(serverInternals.waGatewayDeliveryMaxAttempts({ type: 'wifiku-otp' }), 3);
  assert.ok(serverInternals.waGatewayDeliveryMaxAttempts({ type: 'paymentReminder' }) > 3);
});

test('WAJS/WebJS connection states are recognized as online or QR-required', () => {
  assert.equal(serverInternals.wahaIsConnected({ engine: { state: 'CONNECTED' } }), true);
  assert.equal(serverInternals.wahaIsConnected({ status: 'OPEN' }), true);
  assert.equal(serverInternals.wahaNeedsQr({ status: 'SCAN_QR_CODE' }), true);
  assert.equal(serverInternals.wahaNeedsQr({ status: 'UNPAIRED' }), true);
});

test('WAHA webhook signature only accepts the raw body HMAC', () => {
  const raw = JSON.stringify({ event: 'message.ack', payload: { id: 'message-1', ack: 2 } });
  const secret = 'test-webhook-secret';
  const signature = crypto.createHmac('sha512', secret).update(raw).digest('hex');

  assert.equal(serverInternals.verifyWahaWebhookSignature({
    'x-webhook-hmac': signature,
    'x-webhook-hmac-algorithm': 'sha512'
  }, raw, secret), true);
  assert.throws(() => serverInternals.verifyWahaWebhookSignature({
    'x-webhook-hmac': `${signature.slice(0, -1)}0`
  }, raw, secret), /tidak cocok/);
});

test('disabled or missing gateway never creates an outbox record for any message type', () => {
  for (const enabled of [undefined, false, 'false', 'true', 0, 1]) {
    const data = { settings: { waGateway: { enabled } } };
    for (const type of ['broadcast', 'paymentPaid', 'invoiceIssued', 'paymentReminder', 'accountSuspend',
      'accountActive', 'voucherIssued', 'voucherExpired', 'hotspotVoucherPaid', 'wifiku-otp', 'oltTicket', 'other']) {
      const row = serverInternals.queueWaGatewayMessage(data, { type, phone: '081234567890', text: 'Test', status: 'queued' });
      assert.equal(row, null);
    }
    assert.equal(data.waMessages, undefined);
  }
});

test('disabled gateway skips invoice and voucher notices, but keeps the underlying records', () => {
  const data = createDefaultStore();
  const invoice = { id: 'inv', status: 'paid', phone: '081234567890' };
  data.invoices.push(invoice);
  const original = structuredClone(data);
  assert.equal(serverInternals.queueInvoiceWaMessage(data, invoice, 'paymentPaid'), null);
  assert.equal(serverInternals.queueHotspotVoucherWa(data, { whatsapp: invoice.phone }, [{ username: 'unit' }]), null);
  assert.deepEqual(data, original);
});

test('disabled gateway rejects broadcast before expanding the recipient list', () => {
  const data = createDefaultStore();
  assert.throws(() => serverInternals.queueBroadcastMessages(data, { text: 'Info' }), /nonaktif/);
  assert.deepEqual(data.waMessages, []);
});

test('enabling the gateway never promotes old drafts or queues from a disabled installation', () => {
  const data = createDefaultStore();
  data.waMessages = [
    { id: 'old-draft', type: 'paymentPaid', status: 'draft' },
    { id: 'old-queue', type: 'paymentPaid', status: 'queued', queueRevision: 3 },
    { id: 'delivered', type: 'broadcast', status: 'delivered' }
  ];
  const now = new Date('2026-12-15T09:00:00Z');
  assert.equal(serverInternals.updateWaGatewaySettings(data, { enabled: true }, now), 1);
  assert.deepEqual(data.waMessages.map(m => m.status), ['draft', 'cancelled', 'delivered']);
  assert.equal(data.waMessages[1].queueRevision, 4);
  assert.equal(data.settings.waGateway.enabledSince, now.toISOString());
  const queued = serverInternals.queueWaGatewayMessage(data, { type: 'broadcast', phone: '081234567890', text: 'Baru' });
  assert.equal(serverInternals.updateWaGatewaySettings(data, { enabled: true }), 0);
  assert.equal(queued.status, 'queued');
  assert.equal(data.settings.waGateway.enabledSince, now.toISOString());
});

test('an explicit disable invalidates waiting jobs and prevents a replay on re-enable', () => {
  const data = createDefaultStore();
  data.settings.waGateway.enabled = true;
  const row = serverInternals.queueWaGatewayMessage(data, { type: 'wifiku-otp', phone: '081234567890', text: '112233' });
  assert.equal(serverInternals.updateWaGatewaySettings(data, { enabled: false }), 1);
  assert.equal(row.status, 'cancelled');
  assert.equal(row.queueRevision, 1);
  assert(!row.text.includes('112233'));
  assert.equal(serverInternals.updateWaGatewaySettings(data, { enabled: true }), 0);
  assert.equal(row.status, 'cancelled');
});

test('unpaired gateway checks once per due group without burning delivery attempts', async () => {
  const due = [{ type: 'paymentPaid', attempts: 9 }, { type: 'broadcast', attempts: 0 }];
  const original = structuredClone(due);
  let checks = 0;
  const offline = async () => { checks++; throw new Error('SCAN_QR_CODE'); };
  assert.deepEqual(await serverInternals.waGatewayRelayReady({}, due, offline), []);
  assert.equal(checks, 1);
  assert.deepEqual(due, original);
  assert.deepEqual(await serverInternals.waGatewayRelayReady({}, due, async () => ({})), original);
  const otp = { type: 'wifiku-otp' };
  assert.deepEqual(await serverInternals.waGatewayRelayReady({}, [otp, ...due], offline), [otp]);
});

test('worker deferral after session loss invalidates old jobs without changing retries or sent records', () => {
  const msg = { status: 'queued', queueRevision: 1, attempts: 9, queueJobId: 'old', enqueuedAt: 'before' };
  const next = Date.now() + 30000;
  assert.equal(serverInternals.deferWaGatewayJob(msg, 1, next), true);
  assert.equal(msg.queueRevision, 2);
  assert.equal(msg.queueJobId, '');
  assert.equal(msg.enqueuedAt, '');
  assert.equal(msg.attempts, 9);
  assert.equal(msg.status, 'queued');
  assert.equal(Date.parse(msg.scheduledAt), next);
  assert.equal(serverInternals.deferWaGatewayJob(msg, 1, next), false);
  msg.status = 'sent';
  assert.equal(serverInternals.deferWaGatewayJob(msg, 2, next), false);
});

test('backlogged broadcasts pause after 100 actual sends even when the scheduled pause has passed', () => {
  const now = Date.now();
  const rows = Array.from({ length: 100 }, (_, index) => ({
    type: 'broadcast', sentAt: new Date(now - index * 30000).toISOString()
  }));
  assert.equal(serverInternals.waBroadcastPauseUntil(rows, now), now + 720000);
  assert.equal(serverInternals.waBroadcastPauseUntil(rows, now + 720000), 0);
  rows[99].type = 'paymentPaid';
  assert.equal(serverInternals.waBroadcastPauseUntil(rows, now), 0);
  rows[99] = { type: 'broadcast', sentAt: new Date(now - 5000000).toISOString() };
  assert.equal(serverInternals.waBroadcastPauseUntil(rows, now), 0);
});

test('enabled broadcasts count unique valid recipients and skip pending duplicates', () => {
  const data = createDefaultStore();
  data.settings.waGateway.enabled = true;
  data.customers = ['081234567890','6281234567890','081234567891','0812345678901234567'].map((phone, id) => ({
    id: String(id), name: 'Demo', phone, status: 'active'
  }));
  assert.equal(serverInternals.queueBroadcastMessages(data, { text: 'Info' }).queued.length, 2);
  assert.equal(serverInternals.queueBroadcastMessages(data, { text: 'Info' }).queued.length, 0);
  assert.equal(data.waMessages.length, 2);
});

test('paid online voucher notifications retain transactional priority', () => {
  const data = createDefaultStore();
  data.settings.waGateway.enabled = true;
  const message = serverInternals.queueWaGatewayMessage(data, {
    type: 'hotspotVoucherPaid', phone: '081234567899', text: 'Voucher online dibayar', bulk: true
  });
  assert.equal(messagePriority(message.type), messagePriority('voucherIssued'));
  assert.equal(message.deliveryMode, 'transactional');
  assert.equal(message.throttleDelaySeconds, 6);
});

test('enabled billing cycle batch retains stagger and pause', () => {
  const data = createDefaultStore();
  data.settings.waGateway.enabled = true;
  let previous = 0;
  for (let index = 0; index < 121; index++) {
    const m = serverInternals.queueWaGatewayMessage(data, {
      type: 'paymentReminder', bulk: true, bulkProfile: 'billingCycle', invoiceId: 'i-' + index,
      phone: '081234567890', text: 'Reminder'
    });
    const time = Date.parse(m.scheduledAt);
    assert.equal(m.throttleDelaySeconds, 24);
    if (index) assert(time - previous >= 24000);
    if (index === 120) assert(time - previous >= 624000);
    previous = time;
  }
});

test('broadcast batch is staggered while new paid notifications remain immediate', () => {
  const data = createDefaultStore();
  data.settings.waGateway.enabled = true;
  const batch = [];
  for (let index = 0; index < 101; index += 1) {
    batch.push(serverInternals.queueWaGatewayMessage(data, {
      type: 'broadcast', phone: `08123456${String(index).padStart(4, '0')}`, text: 'Broadcast audit'
    }));
  }
  for (let index = 1; index < batch.length; index += 1) {
    const delay = new Date(batch[index].scheduledAt) - new Date(batch[index - 1].scheduledAt);
    assert.ok(delay >= 30000);
    if (index === 100) assert.ok(delay >= 750000);
  }
  const before = Date.now();
  const payment = serverInternals.queueWaGatewayMessage(data, {
    type: 'paymentPaid', phone: '081234567899', invoiceId: 'paid-during-broadcast', text: 'Sudah dibayar'
  });
  assert.ok(new Date(payment.scheduledAt).getTime() - before < 1000);
  assert.ok(messagePriority(payment.type) < messagePriority('broadcast'));
});
