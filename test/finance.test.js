'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  addExpense,
  addExternalIncome,
  addMonthsToPeriod,
  cancelInvoice,
  currentPeriod,
  dueDateForPeriod,
  generateInvoices,
  invoiceRuntimeStatus,
  deleteExpense,
  deleteExternalIncome,
  markInvoicePaid,
  markInvoiceUnpaid,
  paymentIsActive,
  summarize,
  updateExternalIncome,
  updateExpense,
  upsertCustomers,
  upsertMonthlyEarning
} = require('../src/finance');
const { createDefaultStore, ensureShape, publicSettings } = require('../src/store');
const {
  createRadiusHotspotUser,
  createRadiusPppDhcpUser,
  deleteRadiusHotspotUser,
  deleteRadiusPppDhcpUser,
  enrichInvoicesWithPppUsers,
  generateManualInvoice,
  getBillingMemberContactDetail,
  getBillingMemberPaymentDetail,
  invoiceMonitorStatus,
  isBillingInvoiceOverdue,
  listCashierTransactions,
  listBillingMembers,
  listRadiusHotspot,
  listRadiusPppDhcp,
  listRadiusSettings,
  normalizeBillingInvoice,
  normalizeBillingMember,
  normalizeCustomer,
  normalizeDailyReport,
  normalizeInvoice,
  normalizeMonthlyEarning,
  normalizePppSession,
  normalizePppUser,
  normalizeXenditBalanceMovement,
  normalizeXenditPendingMovement,
  normalizeXenditTransaction,
  normalizeXenPlatformReport,
  parseHtmlTables,
  payInvoice,
  previewManualInvoice,
  requestXenditWithdraw,
  rollbackInvoice,
  sendInvoiceReminder,
  syncDailyReport,
  syncMonthlyEarning,
  updateRadiusHotspotUser,
  updateRadiusPppDhcpUser,
  updateBillingMemberContactDetail,
  updateBillingMemberPaymentDetail,
  xenditGatewayStatus,
  verifyXenditWithdraw
} = require('../src/radboox');
const { __test: serverInternals } = require('../src/server');

test('NAS address matching ignores PostgreSQL inet host masks', () => {
  assert.equal(serverInternals.radiusNasAddressKey('172.16.125.254/32'), '172.16.125.254');
  assert.equal(serverInternals.radiusNasAddressKey('2001:DB8::1/128'), '2001:db8::1');
});

test('Hotspot user NAS falls back to package assignment and active session address', () => {
  const data = createDefaultStore();
  data.monitoringTargets.push(
    { id: 'site-a', name: 'SITE-A', host: '10.0.0.1', radius: { enabled: true, name: 'SITE-A', address: '10.0.0.1' } },
    { id: 'site-b', name: 'SITE-B', host: '10.0.0.2', radius: { enabled: true, name: 'SITE-B', address: '10.0.0.2' } }
  );
  data.radiusProfiles.push(
    { id: 'profile-a', name: 'Voucher A', serviceType: 'hotspot', validity: '12h', validitySeconds: 43200, quota: '1G', sharedUsers: 1 },
    { id: 'profile-b', name: 'Voucher B', serviceType: 'hotspot' }
  );
  data.settings.hotspotVoucherOnline.packages = {
    'profile-a': { enabled: true, nasId: 'site-a' }
  };
  data.radiusUsers.push(
    { id: 'user-a', username: 'voucher-a', password: 'voucher-a', serviceType: 'hotspot', profileId: 'profile-a', nasId: '' },
    { id: 'user-b', username: 'voucher-b', password: 'voucher-b', serviceType: 'hotspot', profileId: 'profile-b', nasId: '' }
  );
  const sessions = new Map([
    ['voucher-b', { username: 'voucher-b', nasIpAddress: '10.0.0.2/32', framedIpAddress: '192.0.2.2' }]
  ]);

  const rows = serverInternals.radiusUserRowsLocal(data, 'hotspot', sessions);
  assert.equal(rows.find((row) => row.id === 'user-a').nas, 'SITE-A');
  assert.equal(rows.find((row) => row.id === 'user-a').validity, '12h');
  assert.equal(rows.find((row) => row.id === 'user-a').quota, '1G');
  assert.equal(rows.find((row) => row.id === 'user-b').nas, 'SITE-B');
  assert.equal(rows.find((row) => row.id === 'user-b').nasId, 'site-b');
});
const {
  createUser,
  deleteUser,
  ensureDefaultUsers,
  hasPermission,
  publicUser,
  radbooxCredentialsForUser,
  sessionCookie,
  updateOwnProfile,
  updateUser,
  verifyPassword
} = require('../src/auth');
const { encryptSecret } = require('../src/secure-secrets');

test('generates monthly invoices for active customers', () => {
  const data = createDefaultStore();
  data.settings.billing.invoiceNumberFormat = '001/INV-BOGUS/{ROMAN}/{YEAR}';
  upsertCustomers(data, [
    {
      externalId: '1',
      username: 'udin@kampung.net',
      name: 'Udin',
      packageName: 'PAKET B SILVER 20 Mb',
      status: 'active'
    },
    {
      externalId: '2',
      username: 'nonaktif@kampung.net',
      name: 'Nonaktif',
      packageName: 'PAKET C GOLD 30 Mb',
      status: 'inactive'
    }
  ]);

  const created = generateInvoices(data, '2026-06');

  assert.equal(created.length, 1);
  assert.equal(created[0].amount, 150000);
  assert.equal(created[0].dueDate, '2026-06-10');
  assert.equal(created[0].invoiceNo, '000001');
  assert.equal(generateInvoices(data, '2026-06').length, 0);
});

test('postpaid billing cycle uses billing setting due date while fixed uses member due date', () => {
  const data = createDefaultStore();
  data.settings.billing.postpaidDueDay = 10;
  data.customers.push(
    {
      id: 'cus-fixed',
      username: 'fixed@kampung.net',
      name: 'Fixed',
      packageName: 'Paket Fixed',
      status: 'active',
      price: 100000,
      paymentType: 'postpaid',
      billingPeriod: 'fixed',
      dueDay: 20
    },
    {
      id: 'cus-cycle',
      username: 'cycle@kampung.net',
      name: 'Cycle',
      packageName: 'Paket Cycle',
      status: 'active',
      price: 100000,
      paymentType: 'postpaid',
      billingPeriod: 'cycle',
      dueDay: 20
    }
  );

  const created = generateInvoices(data, '2026-08');
  const fixed = created.find((invoice) => invoice.customerId === 'cus-fixed');
  const cycle = created.find((invoice) => invoice.customerId === 'cus-cycle');

  assert.equal(fixed.dueDate, '2026-08-20');
  assert.equal(cycle.dueDate, '2026-08-10');
});

test('first postpaid billing cycle invoice is prorated from active date to cycle due date', () => {
  const data = createDefaultStore();
  data.settings.billing.postpaidDueDay = 15;
  data.customers.push(
    {
      id: 'cus-cycle-after',
      username: 'cycle-after@kampung.net',
      name: 'Cycle After',
      packageName: 'Paket Cycle',
      status: 'active',
      price: 150000,
      paymentType: 'postpaid',
      billingPeriod: 'cycle',
      activeDate: '2026-07-20',
      firstInvoiceStatus: 'unpaid',
      dueDay: 20
    },
    {
      id: 'cus-cycle-before',
      username: 'cycle-before@kampung.net',
      name: 'Cycle Before',
      packageName: 'Paket Cycle',
      status: 'active',
      price: 150000,
      paymentType: 'postpaid',
      billingPeriod: 'cycle',
      activeDate: '2026-07-10',
      firstInvoiceStatus: 'unpaid',
      dueDay: 10
    }
  );

  const july = generateInvoices(data, '2026-07');
  assert.equal(july.length, 1);
  assert.equal(july[0].customerId, 'cus-cycle-before');
  assert.equal(july[0].dueDate, '2026-07-15');
  assert.equal(july[0].amount, 30000);
  assert.equal(july[0].prorated, true);
  assert.equal(july[0].proration.usedDays, 6);

  const august = generateInvoices(data, '2026-08');
  const firstAfterCycle = august.find((invoice) => invoice.customerId === 'cus-cycle-after');
  const nextBeforeCycle = august.find((invoice) => invoice.customerId === 'cus-cycle-before');
  assert.equal(firstAfterCycle.dueDate, '2026-08-15');
  assert.equal(firstAfterCycle.amount, 135000);
  assert.equal(firstAfterCycle.prorated, true);
  assert.equal(firstAfterCycle.proration.usedDays, 27);
  assert.equal(nextBeforeCycle.amount, 150000);
  assert.equal(nextBeforeCycle.prorated, false);
});

test('postpaid billing cycle records paid prorata when first invoice was paid', () => {
  const data = createDefaultStore();
  data.settings.billing.postpaidDueDay = 15;
  data.customers.push(
    {
      id: 'cus-cycle-paid',
      username: 'cycle-paid@kampung.net',
      name: 'Cycle Paid',
      packageName: 'Paket Cycle',
      status: 'active',
      price: 150000,
      paymentType: 'postpaid',
      billingPeriod: 'cycle',
      activeDate: '2026-07-15',
      firstInvoiceStatus: 'paid'
    },
    {
      id: 'cus-cycle-default',
      username: 'cycle-default@kampung.net',
      name: 'Cycle Default',
      packageName: 'Paket Cycle',
      status: 'active',
      price: 150000,
      paymentType: 'postpaid',
      billingPeriod: 'cycle',
      activeDate: '2026-07-15'
    }
  );

  const july = generateInvoices(data, '2026-07');
  assert.equal(july.length, 1);
  assert.equal(july[0].customerId, 'cus-cycle-paid');
  assert.equal(july[0].status, 'paid');
  assert.equal(july[0].amount, 5000);
  assert.equal(july[0].paidAt, '2026-07-15');
  assert.equal(july[0].paymentMethod, 'Pembayaran Awal');
  assert.equal(july[0].prorated, true);

  const august = generateInvoices(data, '2026-08');
  assert.equal(august.length, 2);
  assert.deepEqual(august.map((invoice) => invoice.customerId).sort(), ['cus-cycle-default', 'cus-cycle-paid']);
  assert.equal(august.every((invoice) => invoice.amount === 150000), true);
  assert.equal(august.every((invoice) => invoice.prorated === false), true);
});

test('paid registration does not settle next-month postpaid cycle prorata', () => {
  const data = createDefaultStore();
  data.settings.billing.postpaidDueDay = 15;
  const cases = [
    { id: 'cus-psb-september-18', activeDate: '2026-09-18', price: 150000, expected: 140000, days: 28 },
    { id: 'cus-psb-september-21', activeDate: '2026-09-21', price: 180000, expected: 150000, days: 25 }
  ];
  for (const row of cases) data.customers.push({
    id: row.id,
    username: `${row.id}@isp.test`,
    name: row.id,
    status: 'active',
    paymentType: 'postpaid',
    billingPeriod: 'cycle',
    activeDate: row.activeDate,
    createdAt: `${row.activeDate}T01:00:00.000Z`,
    firstInvoiceStatus: 'paid',
    initialInvoiceStatus: 'paid',
    nextDue: '2026-10-15',
    dueDate: '2026-10-15',
    price: row.price
  });

  assert.equal(generateInvoices(data, '2026-09').length, 0);
  const october = generateInvoices(data, '2026-10');
  assert.equal(october.length, cases.length);
  for (const row of cases) {
    const invoice = october.find(item => item.customerId === row.id);
    assert.equal(invoice.status, 'pending');
    assert.equal(invoice.paidAt, '');
    assert.equal(invoice.paymentMethod, '');
    assert.equal(invoice.dueDate, '2026-10-15');
    assert.equal(invoice.amount, row.expected);
    assert.equal(invoice.proration.usedDays, row.days);
    assert.doesNotMatch(invoice.notes, /dibayar awal/i);
    assert.equal(data.customers.find(item => item.id === row.id).firstInvoiceStatus, 'paid');
  }
  assert.equal(generateInvoices(data, '2026-10').length, 0);
  const november = generateInvoices(data, '2026-11');
  assert.equal(november.length, cases.length);
  for (const row of cases) {
    const invoice = november.find(item => item.customerId === row.id);
    assert.equal(invoice.amount, row.price);
    assert.equal(invoice.status, 'pending');
    assert.equal(invoice.prorated, false);
  }
});

test('paid registration never settles the following cycle across due-day and year boundaries', () => {
  for (const dueDay of [5, 10, 15, 20]) {
    const data = createDefaultStore();
    data.settings.billing.postpaidDueDay = dueDay;
    data.customers.push({
      id: `cus-december-${dueDay}`, username: `psb-${dueDay}@isp.test`, status: 'active',
      paymentType: 'postpaid', billingPeriod: 'cycle', activeDate: '2026-12-21',
      firstInvoiceStatus: 'paid', initialInvoiceStatus: 'paid', price: 150000,
      nextDue: `2027-01-${String(dueDay).padStart(2, '0')}`
    });
    const january = generateInvoices(data, '2027-01');
    assert.equal(january.length, 1);
    assert.equal(january[0].status, 'pending');
    assert.equal(january[0].paidAt, '');
  }
});

test('a first postpaid cycle in the following month is generated without an explicit registration status', () => {
  const data = createDefaultStore();
  data.settings.billing.postpaidDueDay = 15;
  data.customers.push({
    id: 'cus-psb-unspecified', username: 'unspecified@isp.test', status: 'active',
    paymentType: 'postpaid', billingPeriod: 'cycle', activeDate: '2026-09-21', price: 180000,
    nextDue: '2026-10-15'
  });
  const created = generateInvoices(data, '2026-10');
  assert.equal(created.length, 1);
  assert.equal(created[0].status, 'pending');
  assert.equal(created[0].amount, 150000);
});

test('restored next-month cycle invoices stay unpaid during store normalization and generation', () => {
  const data = ensureShape({
    settings: { billing: { postpaidDueDay: 15 } },
    customers: [{
      id: 'cus-restored-psb', username: 'restored@isp.test', status: 'active',
      paymentType: 'postpaid', billingPeriod: 'cycle', activeDate: '2026-09-21', price: 180000,
      firstInvoiceStatus: 'paid', initialInvoiceStatus: 'paid', nextDue: '2026-11-15'
    }],
    invoices: [{
      id: 'inv-restored-october', invoiceNo: '000123', customerId: 'cus-restored-psb',
      source: 'generated', period: '2026-10', coveredPeriods: ['2026-10'], status: 'pending',
      amount: 150000, totalAmount: 150000, dueDate: '2026-10-15', paidAt: '', paymentMethod: '',
      prorated: true, notes: 'Prorata 25/30 hari'
    }]
  });
  assert.equal(data.invoices[0].status, 'pending');
  assert.equal(generateInvoices(data, '2026-10').length, 0);
  assert.equal(ensureShape(data).invoices[0].status, 'pending');
});

test('paid PSB in Fixed billing leaves the next month unpaid at the customer due date', () => {
  for (const sample of [
    { paymentType: 'postpaid', activeDate: '2026-09-18', dueDay: 18, nextDue: '2026-10-18' },
    { paymentType: 'postpaid', activeDate: '2026-09-21', dueDay: 21, nextDue: '2026-10-21' },
    { paymentType: 'prepaid', activeDate: '2026-09-21', dueDay: 21, nextDue: '2026-10-21' },
    { paymentType: 'postpaid', activeDate: '2026-09-21', dueDay: 21, billingDueDayOverride: 10, nextDue: '2026-10-10' }
  ]) {
    const data = createDefaultStore();
    data.settings.billing.postpaidDueDay = 15;
    data.customers.push({
      id: 'cus-fixed-paid-psb', username: 'fixed-paid-psb@isp.test', status: 'active',
      billingPeriod: 'fixed', firstInvoiceStatus: 'paid', initialInvoiceStatus: 'paid',
      price: 180000, ...sample
    });
    assert.equal(generateInvoices(data, '2026-09').length, 0);
    const october = generateInvoices(data, '2026-10');
    assert.equal(october.length, 1);
    assert.equal(october[0].status, 'pending');
    assert.equal(october[0].paidAt, '');
    assert.equal(october[0].paymentMethod, '');
    assert.equal(october[0].amount, 180000);
    assert.equal(october[0].dueDate, sample.nextDue);
    assert.equal(october[0].prorated, false);
    assert.equal(generateInvoices(data, '2026-10').length, 0);
    assert.equal(data.customers[0].firstInvoiceStatus, 'paid');
  }
});

test('invoice generation respects a paid member next due period', () => {
  const data = createDefaultStore();
  data.customers.push(
    {
      id: 'cus-migrated-paid',
      username: 'migrated-paid@kampung.net',
      name: 'Migrated Paid',
      packageName: 'Paket Fixed',
      status: 'active',
      price: 150000,
      paymentType: 'postpaid',
      billingPeriod: 'fixed',
      activeDate: '2026-01-10',
      firstInvoiceStatus: 'paid',
      nextDue: '2026-08-10'
    },
    {
      id: 'cus-migrated-unpaid',
      username: 'migrated-unpaid@kampung.net',
      name: 'Migrated Unpaid',
      packageName: 'Paket Fixed',
      status: 'active',
      price: 150000,
      paymentType: 'postpaid',
      billingPeriod: 'fixed',
      activeDate: '2026-01-10',
      firstInvoiceStatus: 'unpaid',
      nextDue: '2026-08-10'
    }
  );

  const july = generateInvoices(data, '2026-07');
  assert.deepEqual(july.map((invoice) => invoice.customerId), ['cus-migrated-unpaid']);

  const august = generateInvoices(data, '2026-08');
  assert.deepEqual(august.map((invoice) => invoice.customerId).sort(), ['cus-migrated-paid', 'cus-migrated-unpaid']);
});

test('fixed member schedule moves only the next invoice and preserves existing invoice', () => {
  const data = createDefaultStore();
  data.settings.billing.postpaidDueDay = 15;
  data.customers.push({
    id: 'cus-fixed-shift',
    username: 'fixed-shift@kampung.net',
    name: 'Fixed Shift',
    packageName: 'Paket Fixed',
    status: 'active',
    price: 150000,
    paymentType: 'postpaid',
    billingPeriod: 'fixed',
    activeDate: '2026-01-10',
    firstInvoiceStatus: 'paid',
    nextDue: '2026-08-24',
    dueDate: '2026-08-24',
    dueDay: 24,
    billingDueDayOverride: 24
  });
  data.invoices.push({
    id: 'inv-fixed-july',
    customerId: 'cus-fixed-shift',
    period: '2026-07',
    amount: 150000,
    status: 'pending',
    dueDate: '2026-07-10'
  });

  assert.equal(generateInvoices(data, '2026-07').length, 0);
  assert.equal(data.invoices.find((invoice) => invoice.id === 'inv-fixed-july').dueDate, '2026-07-10');
  assert.equal(data.customers[0].nextDue, '2026-08-24');

  const august = generateInvoices(data, '2026-08');
  assert.equal(august.length, 1);
  assert.equal(august[0].dueDate, '2026-08-24');
  assert.equal(data.customers[0].nextDue, '2026-09-24');
});

test('postpaid billing cycle ignores a fixed-date customer override', () => {
  const data = createDefaultStore();
  data.settings.billing.postpaidDueDay = 15;
  data.customers.push({
    id: 'cus-cycle-global',
    username: 'cycle-global@kampung.net',
    name: 'Cycle Global',
    status: 'active',
    price: 150000,
    paymentType: 'postpaid',
    billingPeriod: 'cycle',
    activeDate: '2026-01-10',
    firstInvoiceStatus: 'paid',
    nextDue: '2026-08-24',
    billingDueDayOverride: 24
  });

  const august = generateInvoices(data, '2026-08');
  assert.equal(august.length, 1);
  assert.equal(august[0].dueDate, '2026-08-15');
});

test('manual fixed invoice advances the customer next invoice date', () => {
  const data = createDefaultStore();
  const customer = {
    id: 'cus-manual-fixed-shift',
    username: 'manual-fixed-shift@kampung.net',
    name: 'Manual Fixed Shift',
    status: 'active',
    price: 150000,
    paymentType: 'postpaid',
    billingPeriod: 'fixed',
    activeDate: '2026-01-24',
    firstInvoiceStatus: 'paid',
    nextDue: '2026-08-24',
    dueDate: '2026-08-24',
    dueDay: 24,
    billingDueDayOverride: 24
  };
  data.customers.push(customer);

  const result = serverInternals.createLocalManualInvoice(data, customer, 1, { name: 'Admin' }, { queueWa: false });

  assert.equal(result.invoice.dueDate, '2026-08-24');
  assert.equal(customer.nextDue, '2026-09-24');
});

test('generates invoices only after the active date month', () => {
  const data = createDefaultStore();
  data.customers.push(
    {
      id: 'cus-active-current',
      username: 'baru@kampung.net',
      name: 'Pelanggan Baru',
      packageName: 'PAKET B SILVER 20 Mb',
      status: 'active',
      activeDate: '2026-07-14'
    },
    {
      id: 'cus-active-old',
      username: 'lama@kampung.net',
      name: 'Pelanggan Lama',
      packageName: 'PAKET B SILVER 20 Mb',
      status: 'active',
      activeDate: '14/05/2026'
    }
  );

  const july = generateInvoices(data, '2026-07');
  assert.equal(july.length, 1);
  assert.equal(july[0].customerId, 'cus-active-old');
  assert.equal(july[0].period, '2026-07');
  assert.equal(generateInvoices(data, '2026-05').length, 0);

  const august = generateInvoices(data, '2026-08');
  assert.equal(august.length, 2);
  assert.deepEqual(august.map((invoice) => invoice.customerId).sort(), ['cus-active-current', 'cus-active-old']);
});

test('generated invoices include member PPN and nominal discount in total amount', () => {
  const data = createDefaultStore();
  data.customers.push({
    id: 'cus-taxed',
    username: 'taxed@kampung.net',
    name: 'Pelanggan Pajak',
    packageName: 'Paket 10 Mbps',
    status: 'active',
    price: 150000,
    ppn: '11',
    discount: '15000'
  });

  const created = generateInvoices(data, '2026-07');

  assert.equal(created.length, 1);
  assert.equal(created[0].subtotal, 150000);
  assert.equal(created[0].discountRate, 0);
  assert.equal(created[0].discountAmount, 15000);
  assert.equal(created[0].ppnRate, 11);
  assert.equal(created[0].ppnAmount, 16500);
  assert.equal(created[0].amount, 151500);
  assert.equal(created[0].totalAmount, 151500);
});

test('nominal discount is applied after PPN so VAT-sized discount returns to base price', () => {
  const data = createDefaultStore();
  data.customers.push({
    id: 'cus-vat-offset',
    username: 'vat-offset@kampung.net',
    name: 'VAT Offset',
    packageName: 'Paket 10 Mbps',
    status: 'active',
    price: 150000,
    ppn: '11',
    discount: '16500'
  });

  const created = generateInvoices(data, '2026-07');

  assert.equal(created.length, 1);
  assert.equal(created[0].subtotal, 150000);
  assert.equal(created[0].ppnAmount, 16500);
  assert.equal(created[0].discountAmount, 16500);
  assert.equal(created[0].amount, 150000);
  assert.equal(created[0].totalAmount, 150000);
});

test('generated invoices include recurring member add-ons before PPN and discount', () => {
  const data = createDefaultStore();
  data.customers.push({
    id: 'cus-addon-taxed',
    username: 'addon-taxed@kampung.net',
    name: 'Add-on Taxed',
    packageName: 'Paket 10 Mbps',
    status: 'active',
    price: 150000,
    addOns: [
      { name: 'Sewa CCTV', quantity: 1, unitPrice: 50000 },
      { name: 'STB TV', quantity: 2, unitPrice: 25000 }
    ],
    ppn: '11',
    discount: '10000'
  });

  const created = generateInvoices(data, '2026-07');

  assert.equal(created.length, 1);
  assert.equal(created[0].packageSubtotal, 150000);
  assert.equal(created[0].addOnSubtotal, 100000);
  assert.equal(created[0].subtotal, 250000);
  assert.equal(created[0].ppnAmount, 27500);
  assert.equal(created[0].discountAmount, 10000);
  assert.equal(created[0].amount, 267500);
  assert.equal(created[0].addOns.length, 2);
});

test('VAT-offset discount follows recurring add-ons so invoice total stays at monthly subtotal', () => {
  const data = createDefaultStore();
  data.customers.push({
    id: 'cus-addon-vat-offset',
    username: 'addon-vat-offset@kampung.net',
    name: 'Add-on VAT Offset',
    packageName: 'Paket 20 Mbps',
    status: 'active',
    price: 200000,
    addOns: [
      { name: 'Sewa CCTV', quantity: 1, unitPrice: 30000 }
    ],
    ppn: '11',
    discount: '22000'
  });

  const created = generateInvoices(data, '2026-07');

  assert.equal(created.length, 1);
  assert.equal(created[0].subtotal, 230000);
  assert.equal(created[0].ppnAmount, 25300);
  assert.equal(created[0].discountAmount, 25300);
  assert.equal(created[0].amount, 230000);
});

test('local manual invoice skips active month when first invoice was paid', () => {
  const data = createDefaultStore();
  data.settings.billing = { postpaidDueDay: 10 };
  const activePeriod = currentPeriod();
  const nextPeriod = addMonthsToPeriod(activePeriod, 1);
  const dueDay = 20;
  const customer = {
    id: 'cus-manual-paid',
    username: 'rahul',
    name: 'Rahul',
    packageName: 'Paket 10 Mbps',
    amount: 150000,
    status: 'active',
    activeDate: `${activePeriod}-${String(dueDay).padStart(2, '0')}`,
    firstInvoiceStatus: 'paid'
  };
  data.customers.push(customer);

  const preview = serverInternals.localManualInvoicePreview(data, customer, 1);

  assert.equal(preview.period, nextPeriod);
  assert.equal(preview.dueDate, dueDateForPeriod(nextPeriod, dueDay));
  assert.deepEqual(preview.coveredPeriods, [nextPeriod]);
});

test('local manual invoice preview applies member PPN and nominal discount for multi-month billing', () => {
  const data = createDefaultStore();
  const customer = {
    id: 'cus-manual-taxed',
    username: 'manual-taxed@kampung.net',
    name: 'Manual Taxed',
    packageName: 'Paket 10 Mbps',
    status: 'active',
    price: 150000,
    ppn: '11',
    discount: '15000',
    addOns: [
      { name: 'STB TV', quantity: 1, unitPrice: 25000 }
    ],
    activeDate: '2026-06-15',
    firstInvoiceStatus: 'paid'
  };

  const preview = serverInternals.localManualInvoicePreview(data, customer, 2);

  assert.equal(preview.packageSubtotal, 300000);
  assert.equal(preview.addOnSubtotal, 50000);
  assert.equal(preview.addOnsText, 'STB TV x1: Rp 25.000');
  assert.equal(preview.subtotal, 350000);
  assert.equal(preview.discountAmount, 30000);
  assert.equal(preview.ppnAmount, 38500);
  assert.equal(preview.totalAmount, 358500);
});

test('local manual invoice stores PPN and nominal discount fields', () => {
  const data = createDefaultStore();
  const customer = {
    id: 'cus-manual-taxed-store',
    username: 'manual-taxed-store@kampung.net',
    name: 'Manual Taxed Store',
    packageName: 'Paket 10 Mbps',
    status: 'active',
    price: 150000,
    ppn: '11',
    discount: '15000',
    addOns: [
      { name: 'STB TV', quantity: 1, unitPrice: 25000 }
    ],
    activeDate: '2026-06-15',
    firstInvoiceStatus: 'paid'
  };
  data.customers.push(customer);

  const { invoice } = serverInternals.createLocalManualInvoice(data, customer, 2, { name: 'Admin', username: 'admin' }, { queueWa: false });

  assert.equal(invoice.packageSubtotal, 300000);
  assert.equal(invoice.addOnSubtotal, 50000);
  assert.equal(invoice.subtotal, 350000);
  assert.equal(invoice.discountAmount, 30000);
  assert.equal(invoice.ppnAmount, 38500);
  assert.equal(invoice.amount, 358500);
  assert.equal(invoice.addOns.length, 1);
});

test('invoice WA template values render add-ons and fallback dash', () => {
  const data = createDefaultStore();
  const invoiceWithAddOn = {
    id: 'inv-addon-wa',
    invoiceNo: '000001',
    customerId: 'cus-addon-wa',
    customerName: 'Add-on WA',
    username: 'addon-wa@kampung.net',
    packageName: 'Paket 20 Mbps',
    period: '2026-07',
    subtotal: 230000,
    ppnAmount: 25300,
    discountAmount: 25300,
    total: 230000,
    addOns: [
      { name: 'Sewa CCTV', quantity: 1, unitPrice: 30000 }
    ]
  };
  const invoiceWithoutAddOn = {
    id: 'inv-no-addon-wa',
    invoiceNo: '000002',
    customerName: 'No Add-on WA',
    username: 'no-addon-wa@kampung.net',
    packageName: 'Paket 10 Mbps',
    period: '2026-07',
    total: 150000
  };

  assert.equal(serverInternals.invoiceWaTemplateValues(data, invoiceWithAddOn).add_ons, 'Sewa CCTV x1: Rp 30.000');
  assert.equal(serverInternals.invoiceWaTemplateValues(data, invoiceWithoutAddOn).add_ons, '-');
  const publicInvoice = serverInternals.publicPaymentGatewayInvoicePayload(data, invoiceWithAddOn);
  assert.equal(publicInvoice.addOnsText, 'Sewa CCTV x1: Rp 30.000');
  assert.equal(publicInvoice.ppnText, 'Rp 25.300');
  assert.equal(publicInvoice.discountText, 'Rp 25.300');
});

test('cancelled local manual invoice releases period for recreation with updated price', () => {
  const data = createDefaultStore();
  const period = currentPeriod();
  const customer = {
    id: 'cus-manual-cancel-recreate',
    username: 'cancel-recreate@kampung.net',
    name: 'Cancel Recreate',
    packageName: 'Paket 10 Mbps',
    status: 'active',
    price: 150000,
    activeDate: `${period}-10`,
    firstInvoiceStatus: 'unpaid'
  };
  data.customers.push(customer);

  const { invoice: oldInvoice } = serverInternals.createLocalManualInvoice(data, customer, 1, { name: 'Admin', username: 'admin' }, { queueWa: false });
  cancelInvoice(data, oldInvoice.id, { actorName: 'Admin', actorUsername: 'admin' });
  customer.price = 180000;
  customer.amount = 180000;
  customer.packageName = 'Paket 15 Mbps';
  const { invoice: newInvoice } = serverInternals.createLocalManualInvoice(data, customer, 1, { name: 'Admin', username: 'admin' }, { queueWa: false });

  assert.equal(oldInvoice.status, 'cancelled');
  assert.equal(newInvoice.period, oldInvoice.period);
  assert.deepEqual(newInvoice.coveredPeriods, oldInvoice.coveredPeriods);
  assert.equal(newInvoice.amount, 180000);
  assert.equal(newInvoice.packageName, 'Paket 15 Mbps');
});

test('paid invoice cannot be cancelled', () => {
  const data = createDefaultStore();
  const customer = {
    id: 'cus-paid-cancel-blocked',
    username: 'paid-cancel@kampung.net',
    name: 'Paid Cancel',
    packageName: 'Paket 10 Mbps',
    status: 'active',
    price: 150000,
    activeDate: `${currentPeriod()}-10`,
    firstInvoiceStatus: 'unpaid'
  };
  data.customers.push(customer);
  const { invoice } = serverInternals.createLocalManualInvoice(data, customer, 1, { name: 'Admin', username: 'admin' }, { queueWa: false });
  markInvoicePaid(data, invoice.id, { createdByName: 'Admin' });

  assert.throws(() => cancelInvoice(data, invoice.id, { actorName: 'Admin' }), /sudah lunas/);
  assert.equal(invoice.status, 'paid');
});

test('local manual invoice allows active month when first invoice is unpaid', () => {
  const data = createDefaultStore();
  data.settings.billing = { postpaidDueDay: 10 };
  const activePeriod = currentPeriod();
  const dueDay = 20;
  const customer = {
    id: 'cus-manual-unpaid',
    username: 'dayat',
    name: 'Dayat',
    packageName: 'Paket 10 Mbps',
    amount: 150000,
    status: 'active',
    activeDate: `${activePeriod}-${String(dueDay).padStart(2, '0')}`,
    firstInvoiceStatus: 'unpaid'
  };
  data.customers.push(customer);

  const preview = serverInternals.localManualInvoicePreview(data, customer, 1);

  assert.equal(preview.period, activePeriod);
  assert.equal(preview.dueDate, dueDateForPeriod(activePeriod, dueDay));
  assert.deepEqual(preview.coveredPeriods, [activePeriod]);
});

test('invoice due day supports end-of-month anchors', () => {
  assert.equal(dueDateForPeriod('2026-01', 31), '2026-01-31');
  assert.equal(dueDateForPeriod('2026-02', 31), '2026-02-28');
  assert.equal(dueDateForPeriod('2028-02', 31), '2028-02-29');
});

test('changelog summary returns three newest release sections', () => {
  const summary = serverInternals.changelogSummaryFromText(`# Changelog

## [1.0.4] - 2026-07-15
- Empat

## [1.0.3] - 2026-07-15
- Tiga

## [1.0.2] - 2026-07-15
- Dua

## [1.0.1] - 2026-07-15
- Satu
`, 3);

  assert.match(summary, /\[1\.0\.4\]/);
  assert.match(summary, /\[1\.0\.3\]/);
  assert.match(summary, /\[1\.0\.2\]/);
  assert.doesNotMatch(summary, /\[1\.0\.1\]/);
  assert.ok(summary.indexOf('[1.0.4]') < summary.indexOf('[1.0.3]'));
});

test('changelog summary defaults to ten newest release sections', () => {
  const releases = Array.from({ length: 11 }, (_, index) => {
    const version = 11 - index;
    return `## [1.0.${version}] - 2026-07-16\n- Perubahan ${version}`;
  }).join('\n\n');
  const summary = serverInternals.changelogSummaryFromText(`# Changelog\n\n${releases}`);

  assert.match(summary, /\[1\.0\.11\]/);
  assert.match(summary, /\[1\.0\.2\]/);
  assert.doesNotMatch(summary, /\[1\.0\.1\]/);
});

test('archive updates detect same-version release notes without suggesting older versions',()=>{
 assert.equal(serverInternals.archiveReleaseChanged('4.5.0','4.5.0','New changes','Old changes'),true);
 assert.equal(serverInternals.archiveReleaseChanged('4.5.0','4.5.0',' Same notes\n','Same notes'),false);
 assert.equal(serverInternals.archiveReleaseChanged('4.4.0','4.5.0','Older notes','Current notes'),false);
 assert.equal(serverInternals.archiveReleaseChanged('4.6.0','4.5.0','',''),true);
 assert.equal(serverInternals.archiveReleaseChanged('4.5.0','4.5.0','','Current notes'),false);
});

test('commit log summary formats same-version update fallback', () => {
  const summary = serverInternals.commitLogSummaryFromText(`abc1234 Fix updater status
def5678 Add billing docs
`, 1);

  assert.match(summary, /Revisi remote/);
  assert.match(summary, /abc1234 Fix updater status/);
  assert.doesNotMatch(summary, /def5678/);
});

test('update fallback summary avoids stale changelog when update exists', () => {
  const summary = serverInternals.updateAvailableFallbackSummary({
    updateAvailable: true,
    currentVersion: '1.0.20',
    remoteVersion: '1.0.20',
    currentCommitShort: 'abc1234',
    remoteCommitShort: 'def5678'
  });

  assert.match(summary, /Revisi remote tersedia/);
  assert.match(summary, /abc1234/);
  assert.match(summary, /def5678/);
  assert.match(summary, /belum bisa dibaca atau belum diperbarui/);
});

test('deleting radius user removes linked member but keeps transaction history', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-07-15T04:00:00Z') });
  const data = createDefaultStore();
  const customer = {
    id: 'cus-radius-1',
    source: 'radius',
    username: 'hapus@ppp.test',
    name: 'Pelanggan Hapus',
    status: 'active',
    price: 100000
  };
  const radiusUser = {
    id: 'rad-user-1',
    serviceType: 'pppoe',
    username: 'hapus@ppp.test',
    customerId: customer.id,
    status: 'active'
  };
  data.customers.push(customer);
  data.radiusUsers.push(radiusUser);
  data.invoices.push(
    { id: 'inv-unpaid-1', customerId: customer.id, customerName: customer.name, period: '2026-07', amount: 100000, status: 'pending', dueDate: '2026-07-10' },
    { id: 'inv-paid-1', customerId: customer.id, customerName: customer.name, period: '2026-06', amount: 100000, status: 'paid', paidAt: '2026-06-09', dueDate: '2026-06-10' }
  );
  data.payments.push({ id: 'pay-1', invoiceId: 'inv-paid-1', customerId: customer.id, amount: 100000, paidAt: '2026-06-09', method: 'Tunai' });

  data.radiusUsers = data.radiusUsers.filter((user) => user.id !== radiusUser.id);
  const deleteReason = serverInternals.radiusDeleteReasonPayload({
    reasonCode: 'pindah_provider',
    reasonNote: 'Berpindah ke provider lain',
    countedAsCabut: true
  });
  const removed = serverInternals.deleteRadiusLinkedMember(data, radiusUser, { name: 'Admin' }, deleteReason);

  assert.equal(removed.id, customer.id);
  assert.equal(data.customers.some((item) => item.id === customer.id), false);
  assert.equal(data.payments.length, 1);
  assert.equal(data.payments[0].invoiceId, 'inv-paid-1');
  assert.equal(data.invoices.find((invoice) => invoice.id === 'inv-paid-1').status, 'paid');
  assert.equal(data.invoices.find((invoice) => invoice.id === 'inv-unpaid-1').status, 'cancelled');
  assert.equal(data.radiusRemovedRecords.length, 1);
  assert.equal(data.radiusRemovedRecords[0].status, 'removed');
  assert.equal(data.radiusRemovedRecords[0].username, 'hapus@ppp.test');
  assert.equal(data.radiusRemovedRecords[0].source, 'ppp-delete');
  assert.equal(data.radiusRemovedRecords[0].customerId, customer.id);
  assert.equal(data.radiusRemovedRecords[0].reasonCode, 'pindah_provider');
  assert.equal(data.radiusRemovedRecords[0].reasonLabel, 'Pindah provider');
  assert.equal(data.radiusRemovedRecords[0].reasonNote, 'Berpindah ke provider lain');
  assert.equal(serverInternals.removedCustomerReasonText(data.radiusRemovedRecords[0]), 'Pindah provider');
  assert.equal(serverInternals.dashboardRadiusServiceSummary(data, 'pppoe', currentPeriod()).removed, 1);
  assert.equal(serverInternals.dashboardRadiusServiceSummary(data, 'pppoe', addMonthsToPeriod(currentPeriod(), 1)).removed, 0);
});

test('labels local legacy PPP deletions without a stored reason as permanent removal', () => {
  assert.deepEqual(serverInternals.radiusDeleteReasonPayload({}), {
    reasonCode: 'cabut_permanen',
    reasonLabel: 'Cabut permanen',
    reasonNote: '',
    countedAsCabut: true
  });
  assert.equal(serverInternals.removedCustomerReasonText({
    source: 'ppp-delete',
    countedAsCabut: true
  }), 'Cabut permanen');
  assert.equal(serverInternals.removedCustomerReasonText({
    source: 'migration',
    countedAsCabut: true
  }), '-');
  assert.equal(serverInternals.removedCustomerReasonText({
    reasonCode: 'lainnya',
    reasonLabel: 'Lainnya',
    reasonNote: 'Pelanggan pindah keluar kota'
  }), 'Pelanggan pindah keluar kota');
});

test('dashboard PPP-DHCP PSB counts linked members for selected period only', () => {
  const data = createDefaultStore();
  const period = currentPeriod();
  data.customers.push({
    id: 'cus-psb-1',
    username: 'psb-1@ppp.test',
    name: 'Pelanggan PSB',
    activeDate: `${period}-05`,
    createdAt: `${period}-05T09:00:00.000Z`,
    status: 'active'
  });
  data.radiusUsers.push(
    { id: 'rad-psb-1', serviceType: 'pppoe', username: 'psb-1@ppp.test', customerId: 'cus-psb-1', status: 'active', createdAt: `${period}-05T09:00:00.000Z` },
    { id: 'rad-psb-duplicate', serviceType: 'pppoe', username: 'psb-1-backup@ppp.test', customerId: 'cus-psb-1', status: 'active', createdAt: `${period}-06T09:00:00.000Z` },
    { id: 'rad-no-member', serviceType: 'pppoe', username: 'tanpa-member@ppp.test', customerId: '', status: 'active', createdAt: `${period}-07T09:00:00.000Z` },
    { id: 'rad-hotspot-member', serviceType: 'hotspot', username: 'voucher-psb', customerId: 'cus-psb-1', status: 'active', createdAt: `${period}-07T09:00:00.000Z` }
  );

  assert.equal(serverInternals.dashboardRadiusServiceSummary(data, 'pppoe', period).psb, 1);
  assert.equal(serverInternals.dashboardRadiusServiceSummary(data, 'hotspot', period).psb, 0);
  assert.equal(serverInternals.dashboardRadiusServiceSummary(data, 'pppoe', addMonthsToPeriod(period, 1)).psb, 0);
});

test('dashboard PPP-DHCP PSB ignores imported historical members', () => {
  const data = createDefaultStore();
  const period = currentPeriod();
  data.customers.push({
    id: 'cus-import-existing',
    username: 'existing@ppp.test',
    name: 'Pelanggan Existing',
    activeDate: `${period}-05`,
    countsAsPsb: false,
    recordOrigin: 'import',
    createdAt: `${period}-05T09:00:00.000Z`,
    status: 'active'
  });
  data.radiusUsers.push({
    id: 'rad-import-existing',
    serviceType: 'pppoe',
    username: 'existing@ppp.test',
    customerId: 'cus-import-existing',
    status: 'active',
    createdAt: `${period}-05T09:00:00.000Z`
  });

  assert.equal(serverInternals.dashboardRadiusServiceSummary(data, 'pppoe', period).psb, 0);
});

test('Radius profiles are sorted ascending without changing user order', () => {
  const data = createDefaultStore();
  data.radiusProfiles.push(
    { id: 'profile-z', name: 'Zeta 20', serviceType: 'pppoe' },
    { id: 'profile-a10', name: 'Alpha 10', serviceType: 'pppoe' },
    { id: 'profile-a2', name: 'Alpha 2', serviceType: 'pppoe' },
    { id: 'profile-hotspot', name: 'Voucher A', serviceType: 'hotspot' }
  );
  data.radiusUsers.push(
    { id: 'user-z', username: 'z-user', serviceType: 'pppoe' },
    { id: 'user-a', username: 'a-user', serviceType: 'pppoe' }
  );

  assert.deepEqual(
    serverInternals.radiusProfileRowsLocal(data, 'pppoe').map((profile) => profile.name),
    ['Alpha 2', 'Alpha 10', 'Zeta 20']
  );
  assert.deepEqual(data.radiusUsers.map((user) => user.username), ['z-user', 'a-user']);
});

test('Monitoring Site exposes Radius secret only to users allowed to edit Site', () => {
  const target = {
    id: 'site-secret-test',
    name: 'SITE TEST',
    host: '192.0.2.1',
    radius: {
      enabled: true,
      secret: 'radius-secret-test',
      port: 3799,
      type: 'mikrotik'
    }
  };

  const readonly = serverInternals.publicMonitoringTarget(target);
  const editable = serverInternals.publicMonitoringTarget(target, {}, { includeRadiusSecret: true });
  assert.equal(readonly.radius.secret, '');
  assert.equal(readonly.radius.serverAddress, '');
  assert.equal(editable.radius.secret, 'radius-secret-test');
  assert.equal(editable.radius.credentialStored, true);
});

test('PPP member price follows selected profile instead of stale form payload', () => {
  const data = createDefaultStore();
  data.radiusProfiles.push({
    id: 'prof-10m',
    name: '10 Mbps',
    serviceType: 'pppoe',
    price: 150000
  });
  const radiusUser = {
    id: 'rad-rahul',
    username: 'rahul',
    profileId: 'prof-10m',
    serviceType: 'pppoe'
  };

  const member = serverInternals.radiusMemberFromPayload(data, {
    addToMember: true,
    memberName: 'Rahul',
    memberPhone: '085200000001',
    memberActiveDate: '2026-07-15',
    memberInvoiceStatus: 'paid',
    memberCode: '123456789',
    memberPrice: 300
  }, radiusUser, { name: 'Admin', username: 'admin' });

  assert.equal(member.price, 150000);
  assert.equal(data.customers[0].price, 150000);
  assert.match(member.code, /^22\d{9}$/);
  assert.notEqual(member.code, '123456789');
});

test('PPP member add-ons are saved and included in initial unpaid invoice', () => {
  const data = createDefaultStore();
  data.radiusProfiles.push({
    id: 'prof-addon',
    name: '10 Mbps',
    serviceType: 'pppoe',
    price: 150000
  });
  const next = {
    id: 'rad-addon',
    username: 'addon-user',
    profileId: 'prof-addon',
    serviceType: 'pppoe'
  };

  const member = serverInternals.radiusMemberFromPayload(data, {
    addToMember: true,
    memberName: 'Add-on User',
    memberPhone: '085200000011',
    memberActiveDate: '2026-07-15',
    memberInvoiceStatus: 'unpaid',
    memberAddons: JSON.stringify([
      { name: 'Sewa CCTV', quantity: 1, unitPrice: 50000 },
      { name: 'STB TV', quantity: 2, unitPrice: 25000 }
    ])
  }, next, { name: 'Admin', username: 'admin' });

  assert.equal(member.addOnMonthlyTotal, 100000);
  assert.equal(member.addOns.length, 2);
  data.radiusUsers.push({ ...next, customerId: member.id });
  const created = serverInternals.createLocalManualInvoice(data, member, 1, { name: 'Admin', username: 'admin' }, { queueWa: false });

  assert.equal(created.invoice.packageSubtotal, 150000);
  assert.equal(created.invoice.addOnSubtotal, 100000);
  assert.equal(created.invoice.amount, 250000);
  assert.equal(created.invoice.addOns.length, 2);
});

test('legacy 9 digit Member ID migrates to Radboox pattern without breaking linked records', () => {
  const oldCode = '718456321';
  const data = ensureShape({
    settings: {},
    customers: [{
      id: 'cus-member-code-migration',
      code: oldCode,
      accountId: oldCode,
      username: 'member-code@test'
    }],
    radiusUsers: [{
      id: 'rad-member-code-migration',
      customerId: 'cus-member-code-migration',
      username: 'member-code@test',
      memberCode: oldCode
    }],
    invoices: [{
      id: 'inv-member-code-migration',
      customerId: 'cus-member-code-migration',
      accountId: oldCode,
      amount: 150000
    }],
    payments: [{
      id: 'pay-member-code-migration',
      invoiceId: 'inv-member-code-migration',
      customerId: 'cus-member-code-migration',
      memberId: oldCode,
      amount: 150000
    }],
    waMessages: [{
      id: 'wa-member-code-migration',
      payload: { uid: oldCode }
    }]
  });

  assert.equal(data.customers[0].code, `22${oldCode}`);
  assert.equal(data.customers[0].accountId, `22${oldCode}`);
  assert.equal(data.radiusUsers[0].memberCode, `22${oldCode}`);
  assert.equal(data.invoices[0].accountId, `22${oldCode}`);
  assert.equal(data.payments[0].memberId, `22${oldCode}`);
  assert.equal(data.waMessages[0].payload.uid, `22${oldCode}`);
  assert.equal(data.invoices[0].customerId, 'cus-member-code-migration');
  assert.equal(data.payments[0].invoiceId, 'inv-member-code-migration');
  assert.equal(data.payments[0].customerId, 'cus-member-code-migration');
  assert.equal(data.radiusSyncState.memberIdPatternMigratedCount, 1);

  const shapedAgain = ensureShape(data);
  assert.equal(shapedAgain.customers[0].code, `22${oldCode}`);
  assert.equal(shapedAgain.radiusSyncState.memberIdPatternMigratedCount, 1);
});

test('PPP postpaid billing cycle member next due follows billing setting day', () => {
  const data = createDefaultStore();
  data.settings.billing.postpaidDueDay = 15;
  data.radiusProfiles.push({
    id: 'prof-cycle-15m',
    name: '15 Mbps',
    serviceType: 'pppoe',
    price: 180000
  });
  const radiusUser = {
    id: 'rad-azizah-cycle',
    username: 'rt01.azizah@pt',
    profileId: 'prof-cycle-15m',
    serviceType: 'pppoe'
  };

  const member = serverInternals.radiusMemberFromPayload(data, {
    addToMember: true,
    memberName: 'Azizah',
    memberPhone: '085200000002',
    memberActiveDate: '2026-07-16',
    memberInvoiceStatus: 'paid',
    memberPaymentType: 'postpaid',
    memberBillingPeriod: 'cycle'
  }, radiusUser, { name: 'Admin', username: 'admin' });

  assert.equal(member.dueDay, 15);
  assert.equal(member.dueDate, '2026-08-15');
  assert.equal(member.nextDue, '2026-08-15');
});

test('PPP fixed date and prepaid renewal stay anchored to member active date', () => {
  const data = createDefaultStore();
  data.settings.billing.postpaidDueDay = 15;
  data.radiusProfiles.push({
    id: 'prof-fixed-renewal',
    name: '10 Mbps',
    serviceType: 'pppoe',
    price: 150000
  });

  const fixed = serverInternals.radiusMemberFromPayload(data, {
    addToMember: true,
    memberName: 'Fixed Date',
    memberPhone: '085200000003',
    memberActiveDate: '2026-07-16',
    memberInvoiceStatus: 'paid',
    memberPaymentType: 'postpaid',
    memberBillingPeriod: 'fixed'
  }, {
    id: 'rad-fixed-date',
    username: 'fixed-date@ppp.test',
    profileId: 'prof-fixed-renewal',
    serviceType: 'pppoe'
  }, { name: 'Admin', username: 'admin' });

  const renewal = serverInternals.radiusMemberFromPayload(data, {
    addToMember: true,
    memberName: 'Prepaid Renewal',
    memberPhone: '085200000004',
    memberActiveDate: '2026-07-16',
    memberInvoiceStatus: 'paid',
    memberPaymentType: 'prepaid',
    memberBillingPeriod: 'renewal'
  }, {
    id: 'rad-prepaid-renewal',
    username: 'prepaid-renewal@ppp.test',
    profileId: 'prof-fixed-renewal',
    serviceType: 'pppoe'
  }, { name: 'Admin', username: 'admin' });

  assert.equal(fixed.dueDay, 16);
  assert.equal(fixed.dueDate, '2026-08-16');
  assert.equal(fixed.nextDue, '2026-08-16');
  assert.equal(renewal.paymentType, 'prepaid');
  assert.equal(renewal.billingPeriod, 'renewal');
  assert.equal(renewal.dueDay, 16);
  assert.equal(renewal.dueDate, '2026-08-16');
  assert.equal(renewal.nextDue, '2026-08-16');
});

test('PPP profile update syncs linked member price without touching existing invoices', () => {
  const data = createDefaultStore();
  data.radiusProfiles.push(
    {
      id: 'prof-150',
      name: 'Paket 150',
      serviceType: 'pppoe',
      price: 150000
    },
    {
      id: 'prof-180',
      name: 'Paket 180',
      serviceType: 'pppoe',
      price: 180000
    }
  );
  data.customers.push({
    id: 'cus-azizah',
    source: 'radius',
    username: 'azizah',
    name: 'Azizah',
    customerName: 'Azizah',
    packageName: 'Paket 150',
    price: 150000,
    amount: 150000,
    status: 'active'
  });
  const radiusUser = {
    id: 'rad-azizah',
    username: 'azizah',
    customerId: 'cus-azizah',
    profileId: 'prof-180',
    serviceType: 'pppoe',
    status: 'active'
  };
  data.radiusUsers.push(radiusUser);
  data.invoices.push({
    id: 'inv-azizah',
    customerId: 'cus-azizah',
    invoiceNo: '000001',
    packageName: 'Paket 150',
    subtotal: 150000,
    baseAmount: 150000,
    total: 150000,
    totalAmount: 150000,
    amount: 150000,
    status: 'pending',
    dueDate: '2026-07-10'
  });

  const result = serverInternals.syncRadiusMemberProfile(data, radiusUser, { name: 'Admin', username: 'admin' });

  assert.equal(result.changed, true);
  assert.equal(data.customers[0].packageName, 'Paket 180');
  assert.equal(data.customers[0].price, 180000);
  assert.equal(data.customers[0].amount, 180000);
  assert.equal(data.invoices[0].packageName, 'Paket 150');
  assert.equal(data.invoices[0].amount, 150000);
  assert.equal(data.invoices[0].totalAmount, 150000);
});

test('PPP profile price edit syncs every linked member without touching existing invoices', () => {
  const data = createDefaultStore();
  const profile = {
    id: 'prof-azizah',
    name: 'Paket 180',
    serviceType: 'pppoe',
    price: 180000
  };
  data.radiusProfiles.push(profile);
  data.customers.push(
    {
      id: 'cus-azizah-profile',
      source: 'radius',
      username: 'azizah',
      name: 'Azizah',
      packageName: 'Paket Lama',
      price: 150000,
      amount: 150000,
      status: 'active'
    },
    {
      id: 'cus-budi-profile',
      source: 'radius',
      username: 'budi',
      name: 'Budi',
      packageName: 'Paket Lama',
      price: 150000,
      amount: 150000,
      status: 'active'
    }
  );
  data.radiusUsers.push(
    { id: 'rad-azizah-profile', username: 'azizah', customerId: 'cus-azizah-profile', profileId: 'prof-azizah', serviceType: 'pppoe', status: 'active' },
    { id: 'rad-budi-profile', username: 'budi', customerId: 'cus-budi-profile', profileId: 'prof-azizah', serviceType: 'pppoe', status: 'active' }
  );
  data.invoices.push({
    id: 'inv-azizah-profile',
    customerId: 'cus-azizah-profile',
    invoiceNo: '000010',
    packageName: 'Paket Lama',
    amount: 150000,
    totalAmount: 150000,
    status: 'pending',
    dueDate: '2026-07-10'
  });

  const synced = serverInternals.syncRadiusMembersForProfile(data, profile, { name: 'Admin', username: 'admin' });

  assert.equal(synced.length, 2);
  assert.equal(synced.filter((item) => item.changed).length, 2);
  assert.equal(data.customers.find((customer) => customer.username === 'azizah').packageName, 'Paket 180');
  assert.equal(data.customers.find((customer) => customer.username === 'azizah').price, 180000);
  assert.equal(data.customers.find((customer) => customer.username === 'budi').price, 180000);
  assert.equal(data.invoices[0].packageName, 'Paket Lama');
  assert.equal(data.invoices[0].amount, 150000);
});

test('manual radius user create requires a selected profile', () => {
  const data = createDefaultStore();
  data.radiusProfiles.push(
    {
      id: 'prof-ppp-10m',
      name: '10 Mbps',
      serviceType: 'pppoe',
      price: 150000
    },
    {
      id: 'prof-hotspot-3k',
      name: 'Voucher 3K',
      serviceType: 'hotspot',
      price: 3000
    }
  );

  assert.throws(
    () => serverInternals.requireRadiusUserProfile(data, {}, 'pppoe', 'PPP-DHCP'),
    /wajib dipilih/
  );
  assert.throws(
    () => serverInternals.requireRadiusUserProfile(data, { profile: 'None' }, 'pppoe', 'PPP-DHCP'),
    /wajib dipilih/
  );
  assert.doesNotThrow(
    () => serverInternals.requireRadiusUserProfile(data, { profile: '10 Mbps' }, 'pppoe', 'PPP-DHCP')
  );
  assert.doesNotThrow(
    () => serverInternals.requireRadiusUserProfile(data, { profileId: 'prof-hotspot-3k' }, 'hotspot', 'Hotspot')
  );
});

test('deleting radius user removes member linked by radius user id without customer id', () => {
  const data = createDefaultStore();
  const customer = {
    id: 'cus-radius-orphan-link',
    source: 'radius',
    radiusUserId: 'rad-user-old',
    username: 'member-lama@ppp.test',
    name: 'Member Lama',
    status: 'active',
    price: 100000
  };
  const radiusUser = {
    id: 'rad-user-old',
    serviceType: 'pppoe',
    username: 'ppp-berubah@ppp.test',
    customerId: '',
    status: 'active'
  };
  data.customers.push(customer);
  data.radiusUsers.push(radiusUser);

  data.radiusUsers = data.radiusUsers.filter((user) => user.id !== radiusUser.id);
  const removed = serverInternals.deleteRadiusLinkedMember(data, radiusUser, { name: 'Admin' });

  assert.equal(removed.id, customer.id);
  assert.equal(data.customers.some((item) => item.id === customer.id), false);
  assert.equal(data.radiusRemovedRecords.length, 0);
});

test('orphan radius member cleanup removes stale members and keeps paid history', () => {
  const data = createDefaultStore();
  data.customers.push({
    id: 'cus-orphan-radius',
    source: 'radius',
    radiusUserId: 'rad-missing',
    username: 'orphan@ppp.test',
    name: 'Orphan Radius',
    status: 'active',
    price: 100000
  });
  data.invoices.push(
    { id: 'inv-orphan-pending', customerId: 'cus-orphan-radius', customerName: 'Orphan Radius', period: '2026-07', amount: 100000, status: 'pending', dueDate: '2026-07-10' },
    { id: 'inv-orphan-paid', customerId: 'cus-orphan-radius', customerName: 'Orphan Radius', period: '2026-06', amount: 100000, status: 'paid', paidAt: '2026-06-09', dueDate: '2026-06-10' }
  );
  data.payments.push({ id: 'pay-orphan-paid', invoiceId: 'inv-orphan-paid', customerId: 'cus-orphan-radius', amount: 100000, paidAt: '2026-06-09', method: 'Tunai' });

  const removed = serverInternals.deleteOrphanRadiusMembers(data, { name: 'Admin' });

  assert.equal(removed.length, 1);
  assert.equal(removed[0].id, 'cus-orphan-radius');
  assert.equal(data.customers.some((item) => item.id === 'cus-orphan-radius'), false);
  assert.equal(data.invoices.find((invoice) => invoice.id === 'inv-orphan-pending').status, 'cancelled');
  assert.equal(data.invoices.find((invoice) => invoice.id === 'inv-orphan-paid').status, 'paid');
  assert.equal(data.payments.length, 1);
  assert.equal(data.radiusRemovedRecords.length, 0);
});

test('standalone billing automation isolates unpaid overdue and reactivates fully paid member', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.billing.suspendGraceDays = 1;
  data.settings.billing.autoSuspendTime = '00:00';
  data.customers.push(
    { id: 'cus-late', source: 'radius', username: 'late@ppp.test', name: 'Late', status: 'active', price: 100000 },
    { id: 'cus-paid', source: 'radius', username: 'paid@ppp.test', name: 'Paid', status: 'isolir', price: 100000 }
  );
  data.radiusUsers.push(
    { id: 'rad-late', serviceType: 'pppoe', username: 'late@ppp.test', customerId: 'cus-late', status: 'active' },
    { id: 'rad-paid', serviceType: 'pppoe', username: 'paid@ppp.test', customerId: 'cus-paid', status: 'isolated' }
  );
  data.invoices.push(
    { id: 'inv-late', customerId: 'cus-late', customerName: 'Late', username: 'late@ppp.test', period: '2000-01', amount: 100000, status: 'pending', dueDate: '2000-01-01' },
    { id: 'inv-paid', customerId: 'cus-paid', customerName: 'Paid', username: 'paid@ppp.test', period: '2000-01', amount: 100000, status: 'paid', paidAt: '2000-01-02', dueDate: '2000-01-01' },
    { id: 'inv-paid-current', customerId: 'cus-paid', customerName: 'Paid', username: 'paid@ppp.test', period: currentPeriod(), amount: 100000, status: 'paid', paidAt: `${currentPeriod()}-01`, dueDate: `${currentPeriod()}-10` }
  );

  const result = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' });

  assert.equal(data.radiusUsers.find((user) => user.id === 'rad-late').status, 'isolated');
  assert.equal(data.customers.find((customer) => customer.id === 'cus-late').status, 'isolir');
  assert.equal(data.radiusUsers.find((user) => user.id === 'rad-paid').status, 'active');
  assert.equal(data.customers.find((customer) => customer.id === 'cus-paid').status, 'active');
  assert.equal(result.isolatedUsers.some((user) => user.id === 'rad-late'), true);
  assert.equal(result.activatedUsers.some((user) => user.id === 'rad-paid'), true);
});

test('manual temporary activation remains active while unpaid billing continues', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.billing.suspendGraceDays = 1;
  data.settings.billing.autoSuspendTime = '00:00';
  data.customers.push({
    id: 'cus-manual-active',
    username: 'manual-active@ppp.test',
    name: 'Manual Active',
    status: 'active',
    billingIsolationOverride: true,
    manualActivatedAt: '2026-07-20T00:00:00.000Z',
    price: 100000
  });
  data.radiusUsers.push({
    id: 'rad-manual-active',
    serviceType: 'pppoe',
    username: 'manual-active@ppp.test',
    customerId: 'cus-manual-active',
    status: 'active',
    billingIsolationOverride: true
  });
  data.invoices.push({
    id: 'inv-manual-active',
    customerId: 'cus-manual-active',
    customerName: 'Manual Active',
    username: 'manual-active@ppp.test',
    period: '2000-01',
    amount: 100000,
    status: 'pending',
    dueDate: '2000-01-01'
  });

  const result = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' });

  assert.equal(data.radiusUsers[0].status, 'active');
  assert.equal(data.customers[0].status, 'active');
  assert.equal(result.isolatedUsers.length, 0);
  assert.equal(data.invoices[0].status, 'pending');
});

test('standalone billing automation does not requeue suspension for an already isolated member', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.waGateway.enabled = true;
  data.settings.billing.suspendGraceDays = 0;
  data.settings.billing.autoSuspendTime = '00:00';
  data.customers.push({
    id: 'cus-already-isolated',
    username: 'isolated@ppp.test',
    name: 'Already Isolated',
    phone: '081234567890',
    status: 'isolir'
  });
  data.radiusUsers.push({
    id: 'rad-already-isolated',
    serviceType: 'pppoe',
    username: 'isolated@ppp.test',
    customerId: 'cus-already-isolated',
    status: 'isolated'
  });
  data.invoices.push({
    id: 'inv-already-isolated',
    customerId: 'cus-already-isolated',
    customerName: 'Already Isolated',
    username: 'isolated@ppp.test',
    period: '2000-01',
    amount: 100000,
    status: 'pending',
    dueDate: '2000-01-01',
    invoiceNo: '000009'
  });

  const result = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' });

  assert.equal(result.isolatedUsers.length, 0);
  assert.equal(data.waMessages.filter((message) => message.type === 'accountSuspend').length, 0);
});

test('auto termination stops future invoices but preserves the last unpaid invoice', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.billing.autoTerminateAfterDays = 30;
  data.settings.billing.fixedInvoiceAdvanceDays = 31;
  data.customers.push({
    id: 'cus-auto-terminated',
    source: 'radius',
    username: 'auto-terminated@ppp.test',
    name: 'Auto Terminated',
    status: 'isolir',
    isolatedAt: '2000-02-01',
    isolationSource: 'billing',
    price: 100000
  });
  data.radiusUsers.push({
    id: 'rad-auto-terminated',
    serviceType: 'pppoe',
    username: 'auto-terminated@ppp.test',
    password: 'secret',
    customerId: 'cus-auto-terminated',
    status: 'isolated',
    isolatedAt: '2000-02-01',
    isolationSource: 'billing'
  });
  data.invoices.push({
    id: 'inv-auto-terminated',
    customerId: 'cus-auto-terminated',
    customerName: 'Auto Terminated',
    username: 'auto-terminated@ppp.test',
    period: '2000-02',
    amount: 100000,
    status: 'pending',
    dueDate: '2000-02-10'
  });

  const result = serverInternals.standaloneBillingAutomation(data, {
    username: 'billing-auto',
    name: 'Billing Auto',
    role: 'system'
  });

  assert.equal(result.terminatedUsers.length, 1);
  assert.equal(data.radiusUsers[0].status, 'terminated');
  assert.equal(data.radiusUsers[0].terminationSource, 'billing-auto-terminate');
  assert.equal(data.customers[0].status, 'terminate');
  assert.equal(data.invoices.length, 1);
  assert.equal(data.invoices[0].status, 'pending');
  assert.equal(generateInvoices(data, addMonthsToPeriod(currentPeriod(), 1)).length, 0);

  const publicInvoice = serverInternals.publicPaymentGatewayInvoicePayload(data, data.invoices[0]);
  assert.equal(publicInvoice.isTerminated, true);
  assert.equal(publicInvoice.canPay, true);
  assert.equal(publicInvoice.requiresAdminActivation, true);
});

test('auto termination default zero keeps billing-isolated customers invoiced', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.billing.autoTerminateAfterDays = 0;
  data.settings.billing.fixedInvoiceAdvanceDays = 31;
  data.customers.push({
    id: 'cus-isolated-continue',
    username: 'isolated-continue@ppp.test',
    status: 'isolir',
    isolationSource: 'billing',
    price: 100000
  });
  data.radiusUsers.push({
    id: 'rad-isolated-continue',
    serviceType: 'pppoe',
    username: 'isolated-continue@ppp.test',
    customerId: 'cus-isolated-continue',
    status: 'isolated',
    isolatedAt: '2000-01-01',
    isolationSource: 'billing'
  });
  data.invoices.push({
    id: 'inv-isolated-continue',
    customerId: 'cus-isolated-continue',
    username: 'isolated-continue@ppp.test',
    period: '2000-01',
    amount: 100000,
    status: 'pending',
    dueDate: '2000-01-10'
  });

  const result = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Auto' });

  assert.equal(result.terminatedUsers.length, 0);
  assert.equal(data.radiusUsers[0].status, 'isolated');
  assert.equal(data.customers[0].status, 'isolir');
  assert.ok(result.created.some((invoice) => invoice.customerId === 'cus-isolated-continue'));
});

test('manual isolation is never auto terminated by billing threshold', () => {
  const data = createDefaultStore();
  data.settings.billing.autoTerminateAfterDays = 1;
  data.customers.push({
    id: 'cus-manual-isolation-no-terminate',
    username: 'manual-isolation-no-terminate',
    status: 'isolir',
    isolationSource: 'manual'
  });
  data.radiusUsers.push({
    id: 'rad-manual-isolation-no-terminate',
    customerId: 'cus-manual-isolation-no-terminate',
    username: 'manual-isolation-no-terminate',
    serviceType: 'pppoe',
    status: 'isolated',
    isolatedAt: '2000-01-01',
    isolationSource: 'manual'
  });
  data.invoices.push({
    id: 'inv-manual-isolation-no-terminate',
    customerId: 'cus-manual-isolation-no-terminate',
    username: 'manual-isolation-no-terminate',
    period: '2000-01',
    amount: 100000,
    status: 'pending',
    dueDate: '2000-01-10'
  });

  assert.equal(serverInternals.autoTerminateOverdueCustomers(data, data.settings.billing, {}).length, 0);
  assert.equal(data.radiusUsers[0].status, 'isolated');
});

test('daily report uses payment creation time when paidAt only contains a date', () => {
  const data = createDefaultStore();
  data.invoices.push({
    id: 'inv-date-only-payment',
    customerId: 'cus-date-only-payment',
    invoiceNo: '000777',
    externalId: '000777',
    amount: 150000,
    status: 'paid',
    paidAt: '2026-07-18'
  });
  data.customers.push({
    id: 'cus-date-only-payment',
    name: 'Pelanggan Jam Bayar'
  });
  data.payments.push({
    id: 'pay-date-only-payment',
    invoiceId: 'inv-date-only-payment',
    customerId: 'cus-date-only-payment',
    amount: 150000,
    method: 'Tunai',
    status: 'paid',
    paidAt: '2026-07-18',
    createdAt: '2026-07-18T09:23:08.077Z'
  });
  data.invoices.push({
    id: 'inv-offset-payment',
    customerId: 'cus-offset-payment',
    invoiceNo: '000778',
    externalId: '000778',
    amount: 200000,
    status: 'paid',
    paidAt: '2026-07-18T14:36:43+08:00'
  });
  data.customers.push({ id: 'cus-offset-payment', name: 'Pelanggan Offset' });
  data.payments.push({
    id: 'pay-offset-payment',
    invoiceId: 'inv-offset-payment',
    customerId: 'cus-offset-payment',
    amount: 200000,
    method: 'Online',
    status: 'paid',
    paidAt: '2026-07-18T14:36:43+08:00',
    createdAt: '2026-07-18T06:36:43.000Z'
  });

  const report = serverInternals.localDailyReport(data, '2026-07-18');

  assert.equal(report.transactions.length, 2);
  assert.equal(report.transactions[0].invoiceNo, '000777');
  assert.equal(report.transactions[0].paymentAt, '2026-07-18T09:23:08.077Z');
  assert.equal(report.transactions[0].paymentTime, '17.23');
  assert.equal(report.transactions[1].invoiceNo, '000778');
  assert.equal(report.transactions[1].paymentTime, '14.36');
});

test('terminating radius user keeps unpaid invoice pending and skips future invoice generation', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.customers.push({
    id: 'cus-terminated-manual',
    source: 'radius',
    username: 'manual-terminated@ppp.test',
    name: 'Manual Terminated',
    status: 'active',
    price: 100000
  });
  const radiusUser = {
    id: 'rad-terminated-manual',
    serviceType: 'pppoe',
    username: 'manual-terminated@ppp.test',
    customerId: 'cus-terminated-manual',
    status: 'terminated',
    terminationSource: 'manual'
  };
  data.radiusUsers.push(radiusUser);
  data.invoices.push({
    id: 'inv-terminated-pending',
    customerId: 'cus-terminated-manual',
    customerName: 'Manual Terminated',
    username: 'manual-terminated@ppp.test',
    period: '2026-07',
    amount: 100000,
    status: 'pending',
    dueDate: '2026-07-10'
  });

  serverInternals.syncRadiusCustomerStatus(data, radiusUser);

  assert.equal(data.customers[0].status, 'terminate');
  assert.equal(data.customers[0].terminationSource, 'manual');
  assert.equal(data.invoices[0].status, 'pending');
  assert.equal(generateInvoices(data, '2026-08').length, 0);
});

function terminatedResumeFixture(overrides = {}) {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.waGateway.enabled = false;
  data.settings.billing.postpaidDueDay = 25;
  data.settings.billing.fixedInvoiceAdvanceDays = 3;
  data.customers.push({
    id: 'cus-resume', username: 'resume@isp.test', name: 'Pelanggan Uji',
    status: 'terminate', terminationSource: 'billing-auto-terminate', terminatedAt: '2026-10-30',
    price: 150000, paymentType: 'postpaid', billingPeriod: 'fixed', dueDay: 25,
    activeDate: '2025-01-25', nextDue: '2026-11-25', dueDate: '2026-11-25',
    firstInvoiceStatus: 'paid', ...overrides
  });
  data.radiusUsers.push({
    id: 'rad-resume', customerId: 'cus-resume', username: 'resume@isp.test',
    serviceType: 'pppoe', status: 'terminated', terminationSource: 'billing-auto-terminate',
    terminatedAt: '2026-10-30'
  });
  data.invoices.push({
    id: 'inv-resume-old', invoiceNo: '000101', customerId: 'cus-resume', username: 'resume@isp.test',
    customerName: 'Pelanggan Uji', period: '2026-10', coveredPeriods: ['2026-10'],
    amount: 150000, dueDate: '2026-10-25', status: 'pending'
  });
  return data;
}

for (const method of ['Tunai', 'Tunai - Loket', 'Transfer', 'Online']) {
  test(`terminated reactivation after ${method} does not backfill its stopped month`, () => {
    const data = terminatedResumeFixture({ firstInvoiceStatus: 'unpaid' });
    const paid = markInvoicePaid(data, 'inv-resume-old', { paymentMethod: method, paidAt: '2026-11-24' });
    const originalPaid = structuredClone(paid), payments = structuredClone(data.payments);
    const result = serverInternals.reactivateCustomerAfterPaidInvoice(data, paid, { name: 'Finance' }, { now: new Date('2026-11-24T04:00:00Z') });
    assert.ok(result.activatedUser);
    assert.equal(data.customers[0].nextDue, '2026-12-25');
    assert.equal(data.customers[0].dueDate, '2026-12-25');
    assert.equal(data.customers[0].billingResumedAt, '2026-11-24');
    assert.equal(data.customers[0].activeDate, '2025-01-25');
    assert.deepEqual(data.invoices[0], originalPaid);
    assert.deepEqual(data.payments, payments);
    assert.equal(generateInvoices(data, '2026-11').length, 0);
    assert.equal(generateInvoices(data, '2026-09').length, 0);
    serverInternals.standaloneBillingAutomation(data, undefined, { now: new Date('2026-12-21T04:00:00Z') });
    assert.equal(data.invoices.length, 1);
    serverInternals.standaloneBillingAutomation(data, undefined, { now: new Date('2026-12-22T04:00:00Z') });
    assert.equal(data.invoices.length, 2);
    assert.equal(data.invoices[1].period, '2026-12');
    assert.equal(data.invoices[1].dueDate, '2026-12-25');
    assert.equal(data.invoices[1].amount, 150000);
    assert.equal(data.invoices[1].status, 'pending');
    assert.equal(data.customers[0].nextDue, '2027-01-25');
    assert.equal(data.waMessages.length, 0);
    assert.equal(data.activity.filter(row => row.meta?.action === 'terminated-billing-resumed').length, 1);
  });
}

for (const day of [5, 10, 15, 20]) {
  test(`terminated cycle reactivation retains global due day ${day}`, () => {
    const data = terminatedResumeFixture({ billingPeriod: 'cycle', billingDueDayOverride: 28, firstInvoiceStatus: 'unpaid' });
    data.settings.billing.postpaidDueDay = day;
    const user = data.radiusUsers[0]; user.status = 'active'; user.terminatedAt = '';
    serverInternals.syncRadiusCustomerStatus(data, user, { previousStatus: 'terminated', now: new Date('2026-11-24T04:00:00Z') });
    assert.equal(data.customers[0].nextDue, `2026-12-${String(day).padStart(2, '0')}`);
    assert.equal(generateInvoices(data, '2026-11').length, 0);
    const next = generateInvoices(data, '2026-12');
    assert.equal(next.length, 1);
    assert.equal(next[0].dueDate, `2026-12-${String(day).padStart(2, '0')}`);
  });
}

for (const sample of [
  { date: '2026-12-31T04:00:00Z', day: 31, expected: '2027-01-31' },
  { date: '2027-01-31T04:00:00Z', day: 31, expected: '2027-02-28' },
  { date: '2028-01-31T04:00:00Z', day: 31, expected: '2028-02-29' },
  { date: '2026-11-30T17:30:00Z', day: 25, expected: '2027-01-25' }
]) test(`terminated reactivation respects local month and clamped due date ${sample.expected}`, () => {
  const data = terminatedResumeFixture({ dueDay: sample.day });
  data.radiusUsers[0].status = 'active';
  serverInternals.syncRadiusCustomerStatus(data, data.radiusUsers[0], { now: new Date(sample.date) });
  assert.equal(data.customers[0].nextDue, sample.expected);
});

test('terminated reactivation retains a later existing schedule and is not repeated on normal edits', () => {
  const data = terminatedResumeFixture({ nextDue: '2027-03-25', dueDate: '2027-03-25' });
  data.radiusUsers[0].status = 'active';
  serverInternals.syncRadiusCustomerStatus(data, data.radiusUsers[0], { now: new Date('2026-11-24T04:00:00Z') });
  assert.equal(data.customers[0].nextDue, '2027-03-25');
  serverInternals.syncRadiusCustomerStatus(data, data.radiusUsers[0], { now: new Date('2027-04-24T04:00:00Z') });
  assert.equal(data.customers[0].nextDue, '2027-03-25');
  assert.equal(data.customers[0].billingResumedAt, '2026-11-24');
  assert.equal(data.activity.filter(row => row.meta?.action === 'terminated-billing-resumed').length, 1);
});

test('terminated reactivation waits for all old invoices and keeps other existing bills unchanged', () => {
  const data = terminatedResumeFixture();
  data.invoices.push({ ...data.invoices[0], id: 'inv-resume-second', invoiceNo: '000102', period: '2026-09', coveredPeriods: ['2026-09'] });
  const paid = markInvoicePaid(data, 'inv-resume-old', { paymentMethod: 'Tunai' });
  assert.equal(serverInternals.reactivateCustomerAfterPaidInvoice(data, paid).activatedUser, null);
  assert.equal(data.customers[0].status, 'terminate');
  assert.equal(data.customers[0].nextDue, '2026-11-25');
  assert.equal(data.customers[0].billingResumedAt, undefined);
  const second = markInvoicePaid(data, 'inv-resume-second', { paymentMethod: 'Transfer' });
  const invoices = structuredClone(data.invoices);
  assert.ok(serverInternals.reactivateCustomerAfterPaidInvoice(data, second, {}, { now: new Date('2026-11-24T04:00:00Z') }).activatedUser);
  assert.deepEqual(data.invoices, invoices);
  assert.equal(data.customers[0].nextDue, '2026-12-25');
});

test('terminated reactivation preserves manual termination payment lock', () => {
  const data = terminatedResumeFixture();
  data.customers[0].terminationSource = 'manual'; data.radiusUsers[0].terminationSource = 'manual';
  const paid = markInvoicePaid(data, 'inv-resume-old', { paymentMethod: 'Tunai' });
  const result = serverInternals.reactivateCustomerAfterPaidInvoice(data, paid, {}, { now: new Date('2026-11-24T04:00:00Z') });
  assert.equal(result.requiresAdmin, true);
  assert.equal(data.customers[0].status, 'terminate');
  assert.equal(data.customers[0].billingResumedAt, undefined);
  data.radiusUsers[0].status = 'active';
  serverInternals.syncRadiusCustomerStatus(data, data.radiusUsers[0], { previousStatus: 'terminated', now: new Date('2026-11-24T04:00:00Z') });
  assert.equal(data.customers[0].nextDue, '2026-12-25');
});

test('ordinary isolated reactivation does not skip the current invoice period', () => {
  const data = terminatedResumeFixture({ status: 'isolir', terminationSource: '', terminatedAt: '' });
  data.radiusUsers[0].status = 'isolated';
  const paid = markInvoicePaid(data, 'inv-resume-old', { paymentMethod: 'Tunai' });
  assert.ok(serverInternals.reactivateCustomerAfterPaidInvoice(data, paid, {}, { now: new Date('2026-11-24T04:00:00Z') }).activatedUser);
  assert.equal(data.customers[0].nextDue, '2026-11-25');
  assert.equal(data.customers[0].billingResumedAt, undefined);
  assert.equal(generateInvoices(data, '2026-11').length, 1);
});

test('terminated Hotspot reactivation does not alter voucher or monthly billing dates', () => {
  const data = terminatedResumeFixture(); data.radiusUsers[0].serviceType = 'hotspot';
  const paid = markInvoicePaid(data, 'inv-resume-old', { paymentMethod: 'Tunai' });
  assert.ok(serverInternals.reactivateCustomerAfterPaidInvoice(data, paid, {}, { now: new Date('2026-11-24T04:00:00Z') }).activatedUser);
  assert.equal(data.customers[0].nextDue, '2026-11-25');
  assert.equal(data.customers[0].billingResumedAt, undefined);
});

test('non-terminated manual enable does not reset billing and pending is not a reactivation', () => {
  const data = terminatedResumeFixture({ status: 'inactive' }); data.radiusUsers[0].status = 'active';
  serverInternals.syncRadiusCustomerStatus(data, data.radiusUsers[0], { previousStatus: 'disabled', now: new Date('2026-11-24T04:00:00Z') });
  assert.equal(data.customers[0].nextDue, '2026-11-25');
  assert.equal(data.customers[0].billingResumedAt, undefined);
  data.customers[0].status = 'terminate'; data.radiusUsers[0].status = 'pending';
  serverInternals.syncRadiusCustomerStatus(data, data.radiusUsers[0], { previousStatus: 'terminated', now: new Date('2026-11-24T04:00:00Z') });
  assert.equal(data.customers[0].nextDue, '2026-11-25');
  assert.equal(data.customers[0].billingResumedAt, undefined);
});

test('terminated manual reactivation preserves an existing current-month invoice', () => {
  const data = terminatedResumeFixture();
  data.invoices.push({ ...data.invoices[0], id: 'inv-existing-current', invoiceNo: '000102', period: '2026-11', coveredPeriods: ['2026-11'] });
  const invoices = structuredClone(data.invoices); data.radiusUsers[0].status = 'active';
  serverInternals.syncRadiusCustomerStatus(data, data.radiusUsers[0], { now: new Date('2026-11-24T04:00:00Z') });
  assert.deepEqual(data.invoices, invoices);
  assert.equal(data.customers[0].nextDue, '2026-12-25');
});

test('cancelled stopped-month invoice does not rewind a terminated reactivation schedule', () => {
  const data = terminatedResumeFixture({ status: 'active', billingResumedAt: '2026-11-24', nextDue: '2026-12-25', dueDate: '2026-12-25' });
  data.radiusUsers[0].status = 'active';
  data.invoices.push({ ...data.invoices[0], id: 'inv-resume-wrong', invoiceNo: '000102', period: '2026-11', coveredPeriods: ['2026-11'] });
  cancelInvoice(data, 'inv-resume-wrong', { reason: 'Koreksi masa terminated' });
  assert.equal(data.customers[0].nextDue, '2026-12-25');
  assert.equal(generateInvoices(data, '2026-11').length, 0);
  assert.equal(data.invoices.find(row => row.id === 'inv-resume-old').status, 'pending');
});

test('terminated online callback uses actual activation date rather than an old gateway payment date', () => {
  const data = terminatedResumeFixture();
  data.settings.paymentGateway.enabled = true; data.settings.paymentGateway.provider = 'tripay';
  serverInternals.fulfillPaymentGatewayCallback(data, { merchant_ref: '000101', reference: 'T-RESUME', status: 'PAID', total_amount: 150000, payment_method: 'QRIS', paid_at: '2026-10-31T04:00:00Z' }, { username: 'payment-gateway', name: 'Payment Gateway' });
  const nextPeriod = addMonthsToPeriod(currentPeriod(), 1);
  assert.equal(data.customers[0].status, 'active');
  assert.equal(data.customers[0].nextDue, `${nextPeriod}-25`);
  assert.equal(generateInvoices(data, currentPeriod()).length, 0);
});

test('terminated scheduler does not activate a stopped customer from historical paid invoices', () => {
  const data = terminatedResumeFixture();
  markInvoicePaid(data, 'inv-resume-old', { paymentMethod: 'Tunai', paidAt: '2026-10-15' });
  serverInternals.standaloneBillingAutomation(data, undefined, { now: new Date('2026-11-24T04:00:00Z') });
  assert.equal(data.customers[0].status, 'terminate');
  assert.equal(data.radiusUsers[0].status, 'terminated');
  assert.equal(data.customers[0].nextDue, '2026-11-25');
  assert.equal(data.customers[0].billingResumedAt, undefined);
});

test('terminated scheduler can recover a payment that happened after termination', () => {
  const data = terminatedResumeFixture();
  markInvoicePaid(data, 'inv-resume-old', { paymentMethod: 'Tunai', paidAt: '2026-11-24' });
  serverInternals.standaloneBillingAutomation(data, undefined, { now: new Date('2026-11-24T04:00:00Z') });
  assert.equal(data.customers[0].status, 'active');
  assert.equal(data.customers[0].nextDue, '2026-12-25');
  assert.equal(data.customers[0].billingResumedAt, '2026-11-24');
  assert.equal(generateInvoices(data, '2026-11').length, 0);
});

test('monthly statistics combines new ppp installs, removed users, and paid vouchers by period', async () => {
  const data = createDefaultStore();
  const period = currentPeriod();
  const nextPeriod = addMonthsToPeriod(period, 1);
  data.customers.push(
    {
      id: 'cus-stat-active',
      radiusUserId: 'rad-stat-active',
      username: 'stat-active',
      activeDate: `${period}-03`,
      price: 150000,
      status: 'active'
    },
    {
      id: 'cus-stat-import',
      radiusUserId: 'rad-stat-import',
      username: 'stat-import',
      activeDate: `${period}-05`,
      countsAsPsb: false,
      recordOrigin: 'import',
      status: 'active'
    }
  );
  data.radiusUsers.push(
    {
      id: 'rad-stat-active',
      customerId: 'cus-stat-active',
      serviceType: 'pppoe',
      username: 'stat-active',
      status: 'active',
      createdAt: `${period}-03T08:00:00.000Z`
    },
    {
      id: 'rad-stat-internal',
      serviceType: 'pppoe',
      username: 'stat-internal',
      status: 'active',
      createdAt: `${period}-04T08:00:00.000Z`
    },
    {
      id: 'rad-stat-import',
      customerId: 'cus-stat-import',
      serviceType: 'pppoe',
      username: 'stat-import',
      status: 'active',
      createdAt: `${period}-05T08:00:00.000Z`
    }
  );
  data.radiusRemovedRecords.push(
    {
      id: 'rad-stat-removed',
      key: 'rad-stat-removed',
      serviceType: 'pppoe',
      customerId: 'cus-stat-removed',
      username: 'stat-removed',
      installedAt: `${period}-02T08:00:00.000Z`,
      removedAt: `${period}-10T08:00:00.000Z`,
      monthlyAmount: 120000,
      status: 'removed'
    },
    {
      id: 'rad-stat-removed-next',
      key: 'rad-stat-removed-next',
      serviceType: 'pppoe',
      customerId: 'cus-stat-removed-next',
      username: 'stat-removed-next',
      installedAt: `${period}-04T08:00:00.000Z`,
      removedAt: `${nextPeriod}-01T08:00:00.000Z`,
      monthlyAmount: 180000,
      status: 'removed'
    }
  );
  data.hotspotVoucherOrders.push(
    {
      id: 'order-stat-paid',
      reference: 'VCH-001',
      status: 'paid',
      paidAt: `${period}-12T08:00:00.000Z`,
      amount: 6000,
      quantity: 2,
      paymentMethod: 'QRIS'
    },
    {
      id: 'order-stat-pending',
      reference: 'VCH-002',
      status: 'pending',
      createdAt: `${period}-12T09:00:00.000Z`,
      amount: 3000,
      quantity: 1
    }
  );

  const payload = await serverInternals.reportStatisticsPayload(data, period);

  assert.equal(payload.summary.newInstallCount, 3);
  assert.equal(payload.summary.newInstallAmount, 450000);
  assert.equal(payload.summary.removedCount, 1);
  assert.equal(payload.summary.removedAmount, 120000);
  assert.equal(payload.summary.netGrowth, 2);
  assert.equal(payload.summary.netGrowthAmount, 330000);
  assert.equal(payload.summary.voucherBuyerCount, 1);
  assert.equal(payload.summary.voucherCount, 2);
  assert.equal(payload.summary.voucherAmount, 6000);
  assert.equal(payload.dailyRows.find((row) => row.date === `${period}-10`).removedCount, 1);
  assert.equal(payload.dailyRows.find((row) => row.date === `${period}-10`).removedAmount, 120000);
  assert.equal(payload.dailyRows.find((row) => row.date === `${nextPeriod}-01`), undefined);
  assert.equal(payload.monthlyRows.length, 12);
  assert.equal(payload.monthlyRows.find((row) => row.period === period).newInstallCount, 3);
  assert.equal(payload.monthlyRows.find((row) => row.period === period).newInstallAmount, 450000);
  assert.equal(payload.monthlyRows.find((row) => row.period === period).removedCount, 1);
  assert.equal(payload.monthlyRows.find((row) => row.period === period).removedAmount, 120000);
  assert.equal(payload.monthlyRows.find((row) => row.period === period).voucherBuyerCount, 1);
  assert.equal(payload.monthlyRows.find((row) => row.period === period).activeCustomerCount, 3);
  assert.equal(payload.monthlyRows.find((row) => row.period === nextPeriod), undefined);
});

test('ensureShape restores invoices cancelled only because customer was terminated', () => {
  const data = ensureShape({
    settings: { businessName: 'Restore Test' },
    invoices: [
      {
        id: 'inv-restored',
        customerId: 'cus-restored',
        status: 'cancelled',
        notes: 'Dibatalkan otomatis karena pelanggan terminated.'
      },
      {
        id: 'inv-deleted-member',
        customerId: 'cus-deleted',
        status: 'cancelled',
        notes: 'Dibatalkan otomatis karena member dihapus bersama user Radius oleh Admin.'
      }
    ]
  });

  assert.equal(data.invoices.find((invoice) => invoice.id === 'inv-restored').status, 'pending');
  assert.equal(data.invoices.find((invoice) => invoice.id === 'inv-deleted-member').status, 'cancelled');
});

test('ensureShape syncs stale linked PPP members from radius profile without touching invoices', () => {
  const data = ensureShape({
    settings: {
      businessName: 'Linked Profile Sync',
      billing: {
        postpaidDueDay: 15
      }
    },
    radiusProfiles: [
      {
        id: 'prof-linked-180',
        serviceType: 'pppoe',
        name: 'Paket 180',
        price: 180000
      }
    ],
    radiusUsers: [
      {
        id: 'rad-linked-azizah',
        serviceType: 'pppoe',
        username: 'azizah',
        customerId: 'cus-linked-azizah',
        profileId: 'prof-linked-180'
      }
    ],
    customers: [
      {
        id: 'cus-linked-azizah',
        source: 'radius',
        username: 'azizah',
        name: 'Azizah',
        packageName: 'Paket Lama',
        price: 150000,
        amount: 150000,
        paymentType: 'postpaid',
        billingPeriod: 'cycle',
        dueDay: 16,
        dueDate: '2026-08-16',
        nextDue: '2026-08-16',
        activeDate: '2026-07-16',
        firstInvoiceStatus: 'paid',
        initialInvoiceStatus: 'paid',
        status: 'active'
      }
    ],
    invoices: [
      {
        id: 'inv-linked-azizah',
        customerId: 'cus-linked-azizah',
        invoiceNo: '000011',
        packageName: 'Paket Lama',
        amount: 150000,
        totalAmount: 150000,
        status: 'pending'
      }
    ]
  });

  const customer = data.customers.find((item) => item.id === 'cus-linked-azizah');
  assert.equal(customer.packageName, 'Paket 180');
  assert.equal(customer.price, 180000);
  assert.equal(customer.amount, 180000);
  assert.equal(customer.dueDay, 15);
  assert.equal(customer.dueDate, '2026-08-15');
  assert.equal(customer.nextDue, '2026-08-15');
  assert.equal(data.invoices[0].packageName, 'Paket Lama');
  assert.equal(data.invoices[0].amount, 150000);
});

test('ensureShape settles paid initial postpaid-cycle prorata invoices', () => {
  const data = ensureShape({
    settings: { businessName: 'Prorata Cleanup' },
    customers: [
      {
        id: 'cus-paid-cycle',
        username: 'paid-cycle@ppp.test',
        status: 'active',
        activeDate: '2026-07-15',
        paymentType: 'postpaid',
        billingPeriod: 'cycle',
        firstInvoiceStatus: 'paid',
        initialInvoiceStatus: 'paid'
      },
      {
        id: 'cus-unpaid-cycle',
        username: 'unpaid-cycle@ppp.test',
        status: 'active',
        activeDate: '2026-07-15',
        paymentType: 'postpaid',
        billingPeriod: 'cycle',
        firstInvoiceStatus: 'unpaid'
      }
    ],
    invoices: [
      {
        id: 'inv-paid-prorata',
        customerId: 'cus-paid-cycle',
        status: 'pending',
        source: 'generated',
        period: '2026-07',
        amount: 5000,
        prorated: true,
        notes: 'Prorata 1/30 hari'
      },
      {
        id: 'inv-unpaid-prorata',
        customerId: 'cus-unpaid-cycle',
        status: 'pending',
        source: 'generated',
        period: '2026-07',
        amount: 5000,
        prorated: true,
        notes: 'Prorata 1/30 hari'
      },
      {
        id: 'inv-paid-normal-next',
        customerId: 'cus-paid-cycle',
        status: 'pending',
        source: 'generated',
        period: '2026-08',
        amount: 150000,
        prorated: false,
        notes: ''
      }
    ]
  });

  const paidProrata = data.invoices.find((invoice) => invoice.id === 'inv-paid-prorata');
  assert.equal(paidProrata.status, 'paid');
  assert.equal(paidProrata.paidAt, '2026-07-15');
  assert.equal(paidProrata.paymentMethod, 'Pembayaran Awal');
  assert.doesNotMatch(paidProrata.notes, /Dibatalkan otomatis/i);
  assert.equal(data.invoices.find((invoice) => invoice.id === 'inv-unpaid-prorata').status, 'pending');
  assert.equal(data.invoices.find((invoice) => invoice.id === 'inv-paid-normal-next').status, 'pending');
});

test('standalone billing automation ignores pending invoice covered by paid multi-month invoice', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.billing.suspendGraceDays = 1;
  data.settings.billing.autoSuspendTime = '00:00';
  const period = currentPeriod();
  const nextPeriod = addMonthsToPeriod(period, 1);
  data.customers.push({
    id: 'cus-covered',
    source: 'radius',
    username: 'covered@ppp.test',
    name: 'Covered',
    status: 'active',
    price: 100000
  });
  data.radiusUsers.push({
    id: 'rad-covered',
    serviceType: 'pppoe',
    username: 'covered@ppp.test',
    customerId: 'cus-covered',
    status: 'active'
  });
  data.invoices.push(
    {
      id: 'inv-covered-paid',
      customerId: 'cus-covered',
      customerName: 'Covered',
      username: 'covered@ppp.test',
      period,
      coveredPeriods: [period, nextPeriod],
      subPeriodMonths: 2,
      amount: 200000,
      status: 'paid',
      paidAt: `${period}-01`,
      dueDate: `${period}-10`
    },
    {
      id: 'inv-covered-pending-duplicate',
      customerId: 'cus-covered',
      customerName: 'Covered',
      username: 'covered@ppp.test',
      period,
      amount: 100000,
      status: 'pending',
      dueDate: '2000-01-01'
    }
  );

  const result = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' });

  assert.equal(data.radiusUsers.find((user) => user.id === 'rad-covered').status, 'active');
  assert.equal(data.customers.find((customer) => customer.id === 'cus-covered').status, 'active');
  assert.equal(result.isolatedUsers.some((user) => user.id === 'rad-covered'), false);
});

test('standalone billing automation queues payment reminder once before due date', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.waGateway.enabled = true;
  data.settings.billing.notificationBeforeDueDays = 1;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Makassar',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const today = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const dueDate = `${today.year}-${today.month}-${today.day}`;
  data.customers.push({
    id: 'cus-reminder',
    source: 'radius',
    username: 'reminder@ppp.test',
    name: 'Reminder Test',
    status: 'active',
    phone: '081234567890',
    price: 100000
  });
  data.invoices.push({
    id: 'inv-reminder',
    customerId: 'cus-reminder',
    customerName: 'Reminder Test',
    username: 'reminder@ppp.test',
    period: currentPeriod(),
    amount: 100000,
    status: 'pending',
    dueDate,
    externalId: '000123',
    invoiceNo: '000123'
  });

  const first = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' }, { now: new Date(`${dueDate}T01:00:00.000Z`) });
  const second = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' }, { now: new Date(`${dueDate}T01:05:00.000Z`) });

  assert.equal(first.reminderInvoices.length, 1);
  assert.equal(second.reminderInvoices.length, 0);
  assert.equal(data.waMessages.filter((message) => message.type === 'paymentReminder').length, 1);
  assert.equal(data.waMessages.find((message) => message.type === 'paymentReminder').deliveryMode, 'transactional');
  assert.equal(data.invoices[0].paymentReminderDueDate, dueDate);
});

test('standalone billing automation queues postpaid cycle reminders as safe bulk messages', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.waGateway.enabled = true;
  data.settings.billing.notificationBeforeDueDays = 1;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Makassar',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const today = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const dueDate = `${today.year}-${today.month}-${today.day}`;
  data.customers.push({
    id: 'cus-cycle-reminder',
    source: 'radius',
    username: 'cycle-reminder@ppp.test',
    name: 'Cycle Reminder Test',
    status: 'active',
    phone: '081234567891',
    paymentType: 'postpaid',
    billingPeriod: 'cycle',
    price: 100000
  });
  data.invoices.push({
    id: 'inv-cycle-reminder',
    customerId: 'cus-cycle-reminder',
    customerName: 'Cycle Reminder Test',
    username: 'cycle-reminder@ppp.test',
    period: currentPeriod(),
    amount: 100000,
    status: 'pending',
    dueDate,
    externalId: '000124',
    invoiceNo: '000124'
  });

  const result = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' }, { now: new Date(`${dueDate}T01:00:00.000Z`) });
  const message = data.waMessages.find((item) => item.type === 'paymentReminder');

  assert.equal(result.reminderInvoices.length, 1);
  assert.equal(message.deliveryMode, 'bulk');
  assert.equal(message.bulkProfile, 'billingCycle');
  assert.equal(message.throttleDelaySeconds, 24);
});

test('standalone billing automation waits for notification send time', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.waGateway.enabled = true;
  data.settings.billing.notificationBeforeDueDays = 1;
  data.settings.billing.notificationSendTime = '09:00';
  const dueDate = '2026-07-26';
  data.customers.push({
    id: 'cus-reminder-time',
    source: 'radius',
    username: 'reminder-time@ppp.test',
    name: 'Reminder Time',
    status: 'active',
    phone: '081234567890',
    price: 100000
  });
  data.invoices.push({
    id: 'inv-reminder-time',
    customerId: 'cus-reminder-time',
    customerName: 'Reminder Time',
    username: 'reminder-time@ppp.test',
    period: '2026-07',
    amount: 100000,
    status: 'pending',
    dueDate,
    externalId: '000125',
    invoiceNo: '000125'
  });

  const before = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' }, { now: new Date('2026-07-26T00:30:00.000Z') });
  const after = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' }, { now: new Date('2026-07-26T01:00:00.000Z') });

  assert.equal(before.reminderInvoices.length, 0);
  assert.equal(after.reminderInvoices.length, 1);
  assert.equal(data.waMessages.filter((message) => message.type === 'paymentReminder').length, 1);
  assert.equal(data.invoices[0].paymentReminderDueDate, dueDate);
});

test('standalone billing automation sends deferred invoice issued notification at configured time', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.waGateway.enabled = true;
  data.settings.billing.fixedInvoiceAdvanceDays = 7;
  data.settings.billing.notificationBeforeDueDays = 0;
  data.settings.billing.notificationSendTime = '09:00';
  data.customers.push({
    id: 'cus-invoice-time',
    source: 'radius',
    username: 'invoice-time@ppp.test',
    name: 'Invoice Time',
    status: 'active',
    phone: '081234567890',
    price: 100000
  });
  data.invoices.push({
    id: 'inv-invoice-time',
    customerId: 'cus-invoice-time',
    customerName: 'Invoice Time',
    username: 'invoice-time@ppp.test',
    period: '2026-07',
    amount: 100000,
    status: 'pending',
    dueDate: '2026-07-26',
    externalId: '000126',
    invoiceNo: '000126',
    invoiceIssuedPending: true,
    invoiceIssuedDeferredDate: '2026-07-26',
    invoiceIssuedSendAfter: '09:00'
  });

  const before = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' }, { now: new Date('2026-07-26T00:30:00.000Z') });
  assert.equal(data.waMessages.filter((message) => message.type === 'invoiceIssued').length, 0);
  assert.equal(data.invoices[0].invoiceIssuedPending, true);
  assert.equal(before.invoiceIssuedInvoices.length, 0);

  const after = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' }, { now: new Date('2026-07-26T01:00:00.000Z') });
  assert.equal(data.waMessages.filter((message) => message.type === 'invoiceIssued').length, 1);
  assert.equal(data.invoices[0].invoiceIssuedPending, false);
  assert.ok(data.invoices[0].invoiceIssuedSentAt);
  assert.equal(after.invoiceIssuedInvoices.length, 1);
});

test('standalone billing automation does not send invoice issued WA for same-month paid initial prorata', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.waGateway.enabled = true;
  data.settings.billing.postpaidDueDay = 15;
  data.settings.billing.fixedInvoiceAdvanceDays = 14;
  data.settings.billing.notificationSendTime = '08:00';
  data.customers.push({
    id: 'cus-paid-prorata-wa',
    username: 'paid-prorata-wa@ppp.test',
    name: 'Paid Prorata WA',
    status: 'active',
    phone: '081234567890',
    price: 150000,
    paymentType: 'postpaid',
    billingPeriod: 'cycle',
    activeDate: '2026-08-10',
    firstInvoiceStatus: 'paid',
    nextDue: '2026-09-15',
    dueDate: '2026-09-15'
  });

  const result = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' }, { now: new Date('2026-08-10T00:10:00.000Z') });

  assert.equal(result.created.length, 1);
  assert.equal(result.created[0].status, 'paid');
  assert.equal(result.created[0].amount, 30000);
  assert.equal(result.created[0].paidAt, '2026-08-10');
  assert.equal(result.invoiceIssuedInvoices.length, 0);
  assert.equal(data.waMessages.filter((message) => message.type === 'invoiceIssued').length, 0);
});

test('standalone cycle automation issues next-month unpaid invoice and WA after paid PSB', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.waGateway.enabled = true;
  data.settings.billing.postpaidDueDay = 15;
  data.settings.billing.fixedInvoiceAdvanceDays = 14;
  data.settings.billing.notificationSendTime = '08:00';
  data.customers.push({
    id: 'cus-psb-next-month-wa', username: 'psb-next-month@isp.test', name: 'Paid PSB',
    status: 'active', phone: '081234567890', price: 180000,
    paymentType: 'postpaid', billingPeriod: 'cycle', activeDate: '2026-09-21',
    firstInvoiceStatus: 'paid', initialInvoiceStatus: 'paid',
    nextDue: '2026-10-15', dueDate: '2026-10-15'
  });
  const options = { now: new Date('2026-10-01T00:10:00.000Z') };
  const result = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' }, options);
  assert.equal(result.created.length, 1);
  assert.equal(result.created[0].period, '2026-10');
  assert.equal(result.created[0].status, 'pending');
  assert.equal(result.created[0].amount, 150000);
  assert.equal(result.created[0].paidAt, '');
  assert.equal(result.invoiceIssuedInvoices.length, 1);
  assert.equal(data.waMessages.filter(message => message.type === 'invoiceIssued').length, 1);
  const again = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' }, options);
  assert.equal(again.created.length, 0);
  assert.equal(data.waMessages.filter(message => message.type === 'invoiceIssued').length, 1);
});

test('manual invoice discount updates unpaid invoice without changing recurring member discount', () => {
  const data = createDefaultStore();
  const invoice = {
    id: 'inv-discount',
    customerId: 'cus-discount',
    customerName: 'Diskon Test',
    username: 'diskon@ppp.test',
    period: '2026-07',
    subtotal: 150000,
    baseAmount: 150000,
    ppnAmount: 15000,
    discountAmount: 0,
    amount: 165000,
    total: 165000,
    totalAmount: 165000,
    status: 'pending',
    dueDate: '2026-07-10',
    externalId: '000777',
    invoiceNo: '000777',
    paymentCheckout: {
      status: 'pending',
      externalReference: 'TRX-OLD',
      requestedAmount: 170000,
      checkoutUrl: 'https://checkout.example.test/old'
    }
  };
  data.invoices.push(invoice);

  const result = serverInternals.updateInvoiceManualDiscount(data, invoice, {
    manualDiscountAmount: 10000,
    discountNote: 'Diskon bulan ini'
  }, { name: 'Finance', username: 'finance', role: 'finance' });

  assert.equal(result.amount, 155000);
  assert.equal(invoice.amount, 155000);
  assert.equal(invoice.manualDiscountAmount, 10000);
  assert.equal(invoice.baseDiscountAmount, 0);
  assert.equal(invoice.discountAmount, 10000);
  assert.equal(invoice.discountNote, 'Diskon bulan ini');
  assert.equal(invoice.paymentCheckout.status, 'expired');
  assert.equal(invoice.paymentCheckout.invalidatedReason, 'Nominal invoice berubah karena diskon manual');
});

test('manual invoice discount preserves existing member discount as base discount', () => {
  const data = createDefaultStore();
  const invoice = {
    id: 'inv-discount-base',
    customerId: 'cus-discount-base',
    customerName: 'Diskon Base',
    username: 'diskon-base@ppp.test',
    period: '2026-07',
    subtotal: 150000,
    baseAmount: 150000,
    ppnAmount: 15000,
    discountAmount: 15000,
    amount: 150000,
    total: 150000,
    totalAmount: 150000,
    status: 'pending',
    dueDate: '2026-07-10',
    externalId: '000778',
    invoiceNo: '000778'
  };
  data.invoices.push(invoice);

  const result = serverInternals.updateInvoiceManualDiscount(data, invoice, {
    manualDiscountAmount: 10000
  }, { name: 'Finance', username: 'finance', role: 'finance' });

  assert.equal(result.baseDiscount, 15000);
  assert.equal(result.manualDiscount, 10000);
  assert.equal(invoice.discountAmount, 25000);
  assert.equal(invoice.amount, 140000);
});

test('daily billing report exposes discount audit fields for paid discounted invoices', () => {
  const data = createDefaultStore();
  data.customers.push({
    id: 'cus-daily-discount',
    name: 'Pelanggan Diskon',
    username: 'pelanggan-diskon@ppp.test'
  });
  const invoice = {
    id: 'inv-daily-discount',
    customerId: 'cus-daily-discount',
    customerName: 'Pelanggan Diskon',
    username: 'pelanggan-diskon@ppp.test',
    period: '2026-07',
    subtotal: 150000,
    baseAmount: 150000,
    ppnAmount: 15000,
    discountAmount: 0,
    amount: 165000,
    status: 'pending',
    dueDate: '2026-07-10',
    externalId: '000779',
    invoiceNo: '000779'
  };
  data.invoices.push(invoice);
  serverInternals.updateInvoiceManualDiscount(data, invoice, {
    manualDiscountAmount: 15000,
    discountNote: 'Kompensasi gangguan'
  }, { name: 'Finance', username: 'finance', role: 'finance' });
  markInvoicePaid(data, 'inv-daily-discount', {
    amount: invoice.amount,
    paidAt: '2026-07-18T10:00:00+08:00',
    paymentMethod: 'Tunai',
    actorName: 'Finance',
    actorUsername: 'finance',
    actorRole: 'finance'
  });

  const report = serverInternals.localDailyReport(data, '2026-07-18');
  assert.equal(report.transactionCount, 1);
  assert.equal(report.transactions[0].invoiceId, 'inv-daily-discount');
  assert.equal(report.transactions[0].amount, 150000);
  assert.equal(report.transactions[0].discountAmount, 15000);
  assert.equal(report.transactions[0].manualDiscountAmount, 15000);
  assert.equal(report.transactions[0].discountNote, 'Kompensasi gangguan');
  assert.equal(report.transactions[0].discountUpdatedBy, 'Finance');
});

test('standalone billing automation does not consume reminders while whatsapp is disabled', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.waGateway.enabled = false;
  data.settings.billing.notificationBeforeDueDays = 1;
  const dueDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Makassar', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
  data.customers.push({
    id: 'cus-reminder-disabled',
    username: 'reminder-disabled@ppp.test',
    name: 'Reminder Disabled',
    status: 'active',
    phone: '081234567890',
    price: 100000
  });
  data.invoices.push({
    id: 'inv-reminder-disabled',
    customerId: 'cus-reminder-disabled',
    period: currentPeriod(),
    amount: 100000,
    status: 'pending',
    dueDate,
    invoiceNo: '000124'
  });

  const result = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' });

  assert.equal(result.reminderInvoices.length, 0);
  assert.equal(data.waMessages.length, 0);
  assert.equal(data.invoices[0].paymentReminderSentAt, undefined);
});

test('billing settings allow H-1 invoice generation and disabled reminders', () => {
  const sanitized = serverInternals.sanitizeBillingSettings({
    postpaidDueDay: 10,
    fixedInvoiceAdvanceDays: 1,
    notificationBeforeDueDays: 0,
    notificationSendTime: '08:30'
  }, {});

  assert.equal(sanitized.fixedInvoiceAdvanceDays, 1);
  assert.equal(sanitized.notificationBeforeDueDays, 0);
  assert.equal(sanitized.notificationSendTime, '08:30');
  assert.equal(serverInternals.sanitizeBillingSettings({ notificationSendTime: '29:99' }, sanitized).notificationSendTime, '08:30');
  assert.equal(sanitized.autoTerminateAfterDays, 0);
  assert.equal(serverInternals.invoiceGenerationDue(sanitized, '2026-08', '2026-08-08'), false);
  assert.equal(serverInternals.invoiceGenerationDue(sanitized, '2026-08', '2026-08-09'), true);
  assert.equal(serverInternals.invoiceGenerationDue({ ...sanitized, fixedInvoiceAdvanceDays: 0 }, '2026-08', '2026-08-09'), false);
  assert.equal(serverInternals.invoiceGenerationDue({ ...sanitized, fixedInvoiceAdvanceDays: 0 }, '2026-08', '2026-08-10'), false);

  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.billing.notificationBeforeDueDays = 0;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Makassar',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const today = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const dueDate = `${today.year}-${today.month}-${today.day}`;
  data.customers.push({
    id: 'cus-reminder-disabled',
    source: 'radius',
    username: 'reminder-disabled@ppp.test',
    name: 'Reminder Disabled',
    status: 'active',
    phone: '081234567890',
    price: 100000
  });
  data.invoices.push({
    id: 'inv-reminder-disabled',
    customerId: 'cus-reminder-disabled',
    customerName: 'Reminder Disabled',
    username: 'reminder-disabled@ppp.test',
    period: currentPeriod(),
    amount: 100000,
    status: 'pending',
    dueDate,
    externalId: '000124',
    invoiceNo: '000124'
  });

  const result = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' });

  assert.equal(result.reminderInvoices.length, 0);
  assert.equal(data.waMessages.filter((message) => message.type === 'paymentReminder').length, 0);
});

test('invoice whatsapp templates use suspend grace from billing setting', () => {
  const shaped = ensureShape({
    settings: {
      waGateway: {
        templates: {
          paymentReminder: 'Jika belum bayar setelah *H+5 (5 hari)* dari tempo.'
        }
      }
    }
  });
  const data = createDefaultStore();
  data.settings.billing.suspendGraceDays = 3;
  data.settings.businessName = 'FAKE.NET';
  data.customers.push({
    id: 'cus-wa-template',
    source: 'radius',
    username: 'wa-template@ppp.test',
    name: 'WA Template',
    phone: '081234567890',
    price: 100000
  });
  const invoice = {
    id: 'inv-wa-template',
    customerId: 'cus-wa-template',
    customerName: 'WA Template',
    username: 'wa-template@ppp.test',
    period: '2026-07',
    amount: 100000,
    total: 100000,
    status: 'pending',
    dueDate: '2026-07-10',
    invoiceNo: '000125'
  };

  const values = serverInternals.invoiceWaTemplateValues(data, invoice);

  assert.equal(values.suspend_grace, 'H+3 (3 hari)');
  assert.equal(values.suspend_grace_days, '3');
  assert.equal(
    shaped.settings.waGateway.templates.paymentReminder,
    'Jika belum bayar setelah *H+[suspend_grace_days] ([suspend_grace_days] hari)* dari tempo.'
  );
  assert.equal(
    serverInternals.renderWaTemplate('Batas *H+[suspend_grace_days] ([suspend_grace_days] hari)*', values),
    'Batas *H+3 (3 hari)*'
  );
  assert.equal(
    serverInternals.renderWaTemplate('Batas *[suspend_grace]* / [suspend_grace_days]', values),
    'Batas *H+3 (3 hari)* / 3'
  );
  assert.equal(
    serverInternals.renderWaTemplate('Jika belum bayar setelah *H+5 (5 hari)* dari tempo.', values),
    'Jika belum bayar setelah *H+3 (3 hari)* dari tempo.'
  );
});

test('standalone automation generates fixed-date invoices only inside each member window', () => {
  const settings = {
    postpaidDueDay: 10,
    fixedInvoiceAdvanceDays: 7
  };
  const fixedCustomer = {
    paymentType: 'postpaid',
    billingPeriod: 'fixed',
    dueDay: 20
  };
  const cycleCustomer = {
    paymentType: 'postpaid',
    billingPeriod: 'cycle',
    dueDay: 20
  };

  assert.equal(serverInternals.customerInvoiceGenerationDue(settings, fixedCustomer, '2026-08', '2026-08-12'), false);
  assert.equal(serverInternals.customerInvoiceGenerationDue(settings, fixedCustomer, '2026-08', '2026-08-13'), true);
  assert.equal(serverInternals.customerInvoiceGenerationDue(settings, cycleCustomer, '2026-08', '2026-08-02'), false);
  assert.equal(serverInternals.customerInvoiceGenerationDue(settings, cycleCustomer, '2026-08', '2026-08-03'), true);
  assert.equal(serverInternals.customerInvoiceGenerationDue(settings, {
    paymentType: 'postpaid',
    billingPeriod: 'cycle',
    activeDate: '2026-08-05'
  }, '2026-08', '2026-08-03'), false);
  assert.equal(serverInternals.customerInvoiceGenerationDue(settings, {
    paymentType: 'postpaid',
    billingPeriod: 'cycle',
    activeDate: '2026-08-05'
  }, '2026-08', '2026-08-05'), true);
});

test('standalone automation checks next invoice period while reminders and isolation stay date based', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.waGateway.enabled = true;
  data.settings.billing.fixedInvoiceAdvanceDays = 3;
  data.settings.billing.notificationBeforeDueDays = 1;
  data.settings.billing.notificationSendTime = '00:00';
  data.settings.billing.suspendGraceDays = 5;
  data.settings.billing.autoSuspendTime = '00:00';
  data.customers.push(
    {
      id: 'cus-due-first',
      source: 'radius',
      username: 'due-first@ppp.test',
      name: 'Due First',
      phone: '081111111111',
      status: 'active',
      paymentType: 'postpaid',
      billingPeriod: 'fixed',
      dueDay: 1,
      nextDue: '2026-08-01',
      dueDate: '2026-08-01',
      price: 100000
    },
    {
      id: 'cus-reminder-next-scan',
      source: 'radius',
      username: 'reminder-next-scan@ppp.test',
      name: 'Reminder Next Scan',
      phone: '082222222222',
      status: 'active',
      paymentType: 'postpaid',
      billingPeriod: 'fixed',
      dueDay: 29,
      price: 100000
    },
    {
      id: 'cus-isolate-next-scan',
      source: 'radius',
      username: 'isolate-next-scan@ppp.test',
      name: 'Isolate Next Scan',
      phone: '083333333333',
      status: 'active',
      paymentType: 'postpaid',
      billingPeriod: 'fixed',
      dueDay: 24,
      price: 100000
    }
  );
  data.radiusUsers.push(
    { id: 'rad-due-first', serviceType: 'pppoe', username: 'due-first@ppp.test', customerId: 'cus-due-first', status: 'active' },
    { id: 'rad-reminder-next-scan', serviceType: 'pppoe', username: 'reminder-next-scan@ppp.test', customerId: 'cus-reminder-next-scan', status: 'active' },
    { id: 'rad-isolate-next-scan', serviceType: 'pppoe', username: 'isolate-next-scan@ppp.test', customerId: 'cus-isolate-next-scan', status: 'active' }
  );
  data.invoices.push(
    {
      id: 'inv-reminder-next-scan',
      customerId: 'cus-reminder-next-scan',
      customerName: 'Reminder Next Scan',
      username: 'reminder-next-scan@ppp.test',
      period: '2026-07',
      amount: 100000,
      status: 'pending',
      dueDate: '2026-07-29',
      invoiceNo: '000201',
      externalId: '000201'
    },
    {
      id: 'inv-isolate-next-scan',
      customerId: 'cus-isolate-next-scan',
      customerName: 'Isolate Next Scan',
      username: 'isolate-next-scan@ppp.test',
      period: '2026-07',
      amount: 100000,
      status: 'pending',
      dueDate: '2026-07-24',
      invoiceNo: '000202',
      externalId: '000202'
    }
  );

  const result = serverInternals.standaloneBillingAutomation(data, {
    username: 'billing-auto',
    name: 'Billing Auto',
    role: 'system'
  }, { now: new Date('2026-07-28T16:30:00.000Z') });
  const augustInvoice = data.invoices.find((invoice) => invoice.customerId === 'cus-due-first' && invoice.period === '2026-08');
  const isolatedUser = data.radiusUsers.find((user) => user.id === 'rad-isolate-next-scan');

  assert.equal(result.created.length, 1);
  assert.equal(augustInvoice.dueDate, '2026-08-01');
  assert.equal(data.customers.find((customer) => customer.id === 'cus-due-first').nextDue, '2026-09-01');
  assert.equal(result.reminderInvoices.length, 1);
  assert.equal(data.waMessages.filter((message) => message.type === 'paymentReminder').length, 1);
  assert.equal(result.isolatedUsers.length, 1);
  assert.equal(isolatedUser.status, 'isolated');
  assert.equal(data.customers.find((customer) => customer.id === 'cus-isolate-next-scan').status, 'isolir');
  assert.equal(data.waMessages.filter((message) => message.type === 'accountSuspend').length, 1);
});

test('standalone automation creates fixed-date invoices for every due day when the advance window starts', () => {
  for (let dueDay = 1; dueDay <= 31; dueDay += 1) {
    const data = createDefaultStore();
    data.settings.appMode = 'standalone';
    data.settings.billingSource = 'local';
    data.settings.waGateway.enabled = false;
    data.settings.billing.fixedInvoiceAdvanceDays = 3;
    const dueDate = dueDateForPeriod('2026-08', dueDay);
    const advanceStart = serverInternals.addDaysIso(dueDate, -3);
    data.customers.push({
      id: `cus-fixed-${dueDay}`,
      source: 'radius',
      username: `fixed-${dueDay}@ppp.test`,
      name: `Fixed ${dueDay}`,
      status: 'active',
      paymentType: 'postpaid',
      billingPeriod: 'fixed',
      dueDay,
      nextDue: dueDate,
      dueDate,
      price: 100000
    });

    const result = serverInternals.standaloneBillingAutomation(data, { name: 'Billing Test' }, {
      now: new Date(`${advanceStart}T00:30:00+08:00`)
    });
    const invoice = data.invoices.find((item) => item.period === '2026-08');

    assert.equal(result.created.length, 1, `due day ${dueDay}`);
    assert.equal(invoice.dueDate, dueDate, `due day ${dueDay}`);
    assert.equal(data.customers[0].nextDue, dueDateForPeriod('2026-09', dueDay), `due day ${dueDay}`);
  }
});

test('expired hotspot voucher remove-record keeps terminated record', () => {
  const data = createDefaultStore();
  data.radiusProfiles.push({ id: 'profile-voucher', serviceType: 'hotspot', name: 'Voucher 1D', expiredMode: 'remove-record' });
  data.radiusUsers.push({
    id: 'voucher-expired',
    serviceType: 'hotspot',
    username: 'voucher-expired',
    profileId: 'profile-voucher',
    status: 'active',
    validUntil: '2000-01-01T00:00:00.000Z'
  });

  const result = serverInternals.applyHotspotVoucherExpirations(data, { name: 'Billing Test' });
  const user = data.radiusUsers.find((item) => item.id === 'voucher-expired');
  const record = data.radiusVoucherRecords.find((item) => item.id === 'voucher-expired');

  assert.equal(result.updated.length, 1);
  assert.equal(result.removed.length, 0);
  assert.equal(user, undefined);
  assert.equal(record.status, 'terminated');
  assert.ok(record.terminatedAt);
  assert.ok(record.archivedAt);
});

test('expired hotspot voucher remove deletes user without archive', () => {
  const data = createDefaultStore();
  data.radiusProfiles.push({ id: 'profile-voucher-remove', serviceType: 'hotspot', name: 'Voucher Remove', expiredMode: 'remove' });
  data.radiusUsers.push({
    id: 'voucher-remove',
    serviceType: 'hotspot',
    username: 'voucher-remove',
    profileId: 'profile-voucher-remove',
    status: 'active',
    validUntil: '2000-01-01T00:00:00.000Z'
  });

  const result = serverInternals.applyHotspotVoucherExpirations(data, { name: 'Billing Test' });

  assert.equal(result.removed.length, 1);
  assert.equal(result.updated.length, 0);
  assert.equal(data.radiusUsers.some((item) => item.id === 'voucher-remove'), false);
  assert.equal((data.radiusVoucherRecords || []).some((item) => item.id === 'voucher-remove'), false);
});

test('expired hotspot voucher notice modes keep user as terminated', () => {
  for (const mode of ['notice', 'notice-record']) {
    const data = createDefaultStore();
    data.radiusProfiles.push({ id: `profile-voucher-${mode}`, serviceType: 'hotspot', name: `Voucher ${mode}`, expiredMode: mode });
    data.radiusUsers.push({
      id: `voucher-${mode}`,
      serviceType: 'hotspot',
      username: `voucher-${mode}`,
      profileId: `profile-voucher-${mode}`,
      status: 'active',
      validUntil: '2000-01-01T00:00:00.000Z'
    });

    const result = serverInternals.applyHotspotVoucherExpirations(data, { name: 'Billing Test' });
    const user = data.radiusUsers.find((item) => item.id === `voucher-${mode}`);

    assert.equal(result.removed.length, 0);
    assert.equal(result.updated.length, 1);
    assert.equal(user.status, 'terminated');
    assert.equal(user.voucherRecordMode, mode);
    assert.ok(user.terminatedAt);
    assert.equal((data.radiusVoucherRecords || []).some((item) => item.id === `voucher-${mode}`), false);
  }
});

test('hotspot voucher validity is stamped from first online before expiration', () => {
  const data = createDefaultStore();
  data.radiusProfiles.push({
    id: 'profile-voucher-first-online',
    serviceType: 'hotspot',
    name: 'Voucher 1H',
    validity: '1h',
    validitySeconds: 3600,
    expiredMode: 'remove-record'
  });
  data.radiusUsers.push({
    id: 'voucher-first-online',
    serviceType: 'hotspot',
    username: '3000',
    password: '3000',
    profileId: 'profile-voucher-first-online',
    status: 'active',
    validUntil: ''
  });

  const stamped = serverInternals.stampHotspotVoucherValidityFromFirstOnline(data, new Map([
    ['3000', '2000-01-01T00:00:00.000Z']
  ]), { name: 'Billing Test' });
  const result = serverInternals.applyHotspotVoucherExpirations(data, { name: 'Billing Test' });
  const user = data.radiusUsers.find((item) => item.id === 'voucher-first-online');
  const record = data.radiusVoucherRecords.find((item) => item.id === 'voucher-first-online');

  assert.equal(stamped.length, 1);
  assert.equal(record.validUntil, '2000-01-01T01:00:00.000Z');
  assert.equal(record.voucherFirstOnlineAt, '2000-01-01T00:00:00.000Z');
  assert.equal(result.updated.length, 1);
  assert.equal(user, undefined);
  assert.equal(record.status, 'terminated');
});

test('summary separates paid, pending, overdue, and expenses', () => {
  const data = createDefaultStore();
  data.invoices.push(
    { id: '1', period: '2026-06', amount: 100000, status: 'paid', dueDate: '2026-06-10' },
    { id: '2', period: '2026-06', amount: 150000, status: 'pending', dueDate: '2026-06-10' },
    { id: '3', period: '2026-06', amount: 200000, status: 'pending', dueDate: '2026-06-01' }
  );
  data.expenses.push({ id: '1', date: '2026-06-05', amount: 25000 });

  const result = summarize(data, '2026-06');

  assert.equal(result.paidRevenue, 100000);
  assert.equal(result.expenseTotal, 25000);
  assert.equal(result.netCash, 75000);
  assert.equal(result.overdueRevenue >= 0, true);
});

test('summary includes Radboox monthly earning', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'ops';
  data.settings.billingSource = 'radboox';
  upsertMonthlyEarning(data, {
    source: 'radboox',
    period: '2026-06',
    amount: 4500000,
    transactionCount: 40
  });
  data.expenses.push({ id: '1', date: '2026-06-05', amount: 500000 });

  const result = summarize(data, '2026-06');

  assert.equal(result.radbooxRevenue, 4500000);
  assert.equal(result.paidRevenue, 4500000);
  assert.equal(result.netCash, 4000000);
});

test('empty Radboox sync does not overwrite existing monthly earning', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'ops';
  data.settings.billingSource = 'radboox';
  upsertMonthlyEarning(data, {
    source: 'radboox',
    period: '2026-06',
    amount: 4500000,
    transactionCount: 40
  });

  const result = upsertMonthlyEarning(data, {
    source: 'radboox',
    period: '2026-06',
    amount: 0,
    transactionCount: 0,
    note: 'Radboox monthly report returned no income amount',
    raw: {
      jumlahPemasukanTunai: 'Rp 0',
      jumlahPemasukanTransfer: 'Rp 0',
      jumlahTotalPemasukan: 'Rp 0'
    }
  });

  assert.equal(result.amount, 4500000);
  assert.match(result.syncWarning, /laporan kosong/);
  assert.equal(summarize(data, '2026-06').radbooxRevenue, 4500000);
});

test('standalone summary ignores remote monthly earning source', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  upsertMonthlyEarning(data, {
    source: 'radboox',
    period: '2026-06',
    amount: 4500000,
    transactionCount: 40
  });

  const result = summarize(data, '2026-06');

  assert.equal(result.radbooxRevenue, 0);
  assert.equal(result.paidRevenue, 0);
});

test('updates and deletes expenses', () => {
  const data = createDefaultStore();
  data.expenses.push({
    id: 'exp_1',
    date: '2026-06-05',
    category: 'Listrik',
    vendor: 'PLN',
    description: 'Token',
    amount: 250000,
    paymentMethod: 'Transfer',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });

  const updated = updateExpense(data, 'exp_1', {
    date: '2026-06-06',
    category: 'Bandwidth',
    payee: 'Upstream',
    description: 'Bulanan',
    amount: 1000000,
    paymentMethod: 'Transfer'
  });

  assert.equal(updated.payee, 'Upstream');
  assert.equal(updated.vendor, 'Upstream');
  assert.equal(updated.amount, 1000000);
  assert.equal(summarize(data, '2026-06').expenseTotal, 1000000);

  const deleted = deleteExpense(data, 'exp_1');

  assert.equal(deleted.id, 'exp_1');
  assert.equal(summarize(data, '2026-06').expenseTotal, 0);
});

test('external incomes are included in net cash and can be managed', () => {
  const data = createDefaultStore();
  const income = addExternalIncome(data, {
    date: '2026-06-12',
    category: 'Barang/Jasa',
    payerName: 'PT Contoh',
    itemName: 'Jasa instalasi jaringan',
    amount: 750000,
    paymentMethod: 'Transfer'
  });

  assert.equal(summarize(data, '2026-06').externalIncomeTotal, 750000);
  assert.equal(summarize(data, '2026-06').netCash, 750000);
  assert.equal(income.receiptNo, '001/INV-ISP/VI/2026');

  const updated = updateExternalIncome(data, income.id, {
    date: '2026-06-13',
    category: 'Perangkat',
    payerName: 'PT Contoh',
    itemName: 'Router',
    amount: 900000,
    paymentMethod: 'Tunai'
  });

  assert.equal(updated.amount, 900000);
  assert.equal(updated.receiptNo, '001/INV-ISP/VI/2026');
  assert.equal(summarize(data, '2026-06').externalIncomeTotal, 900000);

  const deleted = deleteExternalIncome(data, income.id);

  assert.equal(deleted.id, income.id);
  assert.equal(deleted.status, 'cancelled');
  assert.equal(summarize(data, '2026-06').externalIncomeTotal, 0);

  const nextIncome = addExternalIncome(data, {
    date: '2026-06-14',
    category: 'Barang/Jasa',
    payerName: 'PT Lanjut',
    itemName: 'Jasa survey',
    amount: 500000,
    paymentMethod: 'Tunai'
  });

  assert.equal(nextIncome.receiptNo, '002/INV-ISP/VI/2026');
  assert.equal(summarize(data, '2026-06').externalIncomeTotal, 500000);

  const julyIncome = addExternalIncome(data, {
    date: '2026-07-01',
    category: 'Barang/Jasa',
    payerName: 'PT Bulan Baru',
    itemName: 'Jasa aktivasi',
    amount: 600000,
    paymentMethod: 'Transfer'
  });

  assert.equal(julyIncome.receiptNo, '001/INV-ISP/VII/2026');
  assert.equal(summarize(data, '2026-07').externalIncomeTotal, 600000);
});

test('external income receipt uses configured business code while billing invoice format stays fixed', () => {
  const data = createDefaultStore();
  data.settings.receiptBusinessCode = 'KAMPUNG.NET';
  data.settings.billing.invoiceNumberFormat = '001/INV-KAMPUNG/{ROMAN}/{YEAR}';

  const income = addExternalIncome(data, {
    date: '2026-06-18',
    category: 'Barang/Jasa',
    payerName: 'Pelanggan',
    itemName: 'Router',
    amount: 350000,
    paymentMethod: 'Tunai'
  });
  data.customers.push({
    id: 'cus-format-1',
    username: 'format@kampung.net',
    name: 'Format Test',
    status: 'active',
    price: 100000
  });
  const invoice = generateInvoices(data, '2026-06')[0];

  assert.equal(income.receiptNo, '001/INV-KAMPUNG.NET/VI/2026');
  assert.equal(invoice.invoiceNo, '000001');
});

test('external income PPN is optional and adds to total only when enabled', () => {
  const data = createDefaultStore();
  const withoutPpn = addExternalIncome(data, {
    date: '2026-06-15',
    category: 'Barang/Jasa',
    payerName: 'PT Tanpa PPN',
    itemName: 'Jasa konfigurasi',
    amount: 100000,
    taxEnabled: false,
    taxRate: 11
  });
  const withPpn = addExternalIncome(data, {
    date: '2026-06-15',
    category: 'Barang/Jasa',
    payerName: 'PT PPN',
    itemName: 'Jasa instalasi',
    amount: 100000,
    taxEnabled: true,
    taxRate: 11
  });

  assert.equal(withoutPpn.subtotal, 100000);
  assert.equal(withoutPpn.taxAmount, 0);
  assert.equal(withoutPpn.amount, 100000);
  assert.equal(withPpn.subtotal, 100000);
  assert.equal(withPpn.taxAmount, 11000);
  assert.equal(withPpn.amount, 111000);
  assert.equal(summarize(data, '2026-06').externalIncomeTotal, 211000);
});

test('external income can contain multiple sales items under one receipt', () => {
  const data = createDefaultStore();
  const income = addExternalIncome(data, {
    date: '2026-06-16',
    category: 'Barang/Jasa',
    payerName: 'PT Pembeli',
    paymentMethod: 'Transfer',
    description: 'Pembelian perangkat dan jasa',
    taxEnabled: true,
    taxRate: 11,
    items: [
      { category: 'Perangkat', itemName: 'Router', quantity: 2, unitPrice: 500000 },
      { category: 'Barang/Jasa', itemName: 'Jasa setting', quantity: 1, unitPrice: 250000 }
    ]
  });

  assert.equal(data.externalIncomes.length, 1);
  assert.equal(income.receiptNo, '001/INV-ISP/VI/2026');
  assert.equal(income.category, '2 kategori: Perangkat, Barang/Jasa');
  assert.equal(income.items.length, 2);
  assert.equal(income.items[0].category, 'Perangkat');
  assert.equal(income.items[1].category, 'Barang/Jasa');
  assert.equal(income.items[0].quantity, 2);
  assert.equal(income.items[0].unitPrice, 500000);
  assert.equal(income.items[0].amount, 1000000);
  assert.equal(income.subtotal, 1250000);
  assert.equal(income.taxAmount, 137500);
  assert.equal(income.amount, 1387500);
  assert.equal(summarize(data, '2026-06').externalIncomeTotal, 1387500);
});

test('external income stores receipt creator for signer', () => {
  const data = createDefaultStore();
  const income = addExternalIncome(data, {
    date: '2026-06-17',
    category: 'Barang/Jasa',
    payerName: 'PT Pembeli',
    itemName: 'Jasa setting',
    amount: 250000,
    createdByName: 'Billing Admin',
    createdByUsername: 'admin'
  });

  assert.equal(income.createdByName, 'Billing Admin');
  assert.equal(income.createdByUsername, 'admin');

  const updated = updateExternalIncome(data, income.id, {
    date: '2026-06-17',
    payerName: 'PT Pembeli',
    itemName: 'Jasa setting ulang',
    amount: 300000,
    updatedByName: 'Operator'
  });

  assert.equal(updated.createdByName, 'Billing Admin');
  assert.equal(updated.updatedByName, 'Operator');
});

test('expense category Teknisi is normalized to Gaji without PPN', () => {
  const data = createDefaultStore();
  const expense = addExpense(data, {
    date: '2026-06-15',
    category: 'Teknisi',
    payee: 'Tim Lapangan',
    description: 'Honor bulanan',
    amount: 1000000,
    taxEnabled: true,
    taxRate: 11,
    paymentMethod: 'Transfer'
  });

  assert.equal(expense.category, 'Gaji');
  assert.equal(expense.payee, 'Tim Lapangan');
  assert.equal(expense.vendor, 'Tim Lapangan');
  assert.equal(expense.subtotal, 1000000);
  assert.equal(expense.taxAmount, 0);
  assert.equal(expense.amount, 1000000);
});

test('expense can contain multiple transaction items without PPN', () => {
  const data = createDefaultStore();
  const expense = addExpense(data, {
    date: '2026-06-16',
    payee: 'Toko Jaringan',
    noteNo: 'NT-001',
    paymentMethod: 'Transfer',
    description: 'Belanja perangkat dan tools',
    taxEnabled: true,
    taxRate: 11,
    items: [
      { category: 'Perangkat', itemName: 'Router', quantity: 2, unitPrice: 250000 },
      { category: 'Operasional', itemName: 'Ongkir', quantity: 1, unitPrice: 30000 }
    ]
  });

  assert.equal(data.expenses.length, 1);
  assert.equal(expense.category, '2 kategori: Perangkat, Operasional');
  assert.equal(expense.payee, 'Toko Jaringan');
  assert.equal(expense.noteNo, 'NT-001');
  assert.equal(expense.items.length, 2);
  assert.equal(expense.items[0].amount, 500000);
  assert.equal(expense.subtotal, 530000);
  assert.equal(expense.taxAmount, 0);
  assert.equal(expense.amount, 530000);
  assert.equal(summarize(data, '2026-06').expenseTotal, 530000);
});

test('invoice runtime status marks late unpaid invoice as overdue', () => {
  assert.equal(invoiceRuntimeStatus({
    status: 'pending',
    dueDate: '2026-06-01'
  }, '2026-06-20'), 'overdue');
});

test('radboox normalizers accept common API field names', () => {
  const customer = normalizeCustomer({
    id: 15,
    username: 'ana@kampung.net',
    full_name: 'Ana',
    profile: 'PAKET A BASIC 10 Mb',
    whatsapp: '0812',
    status: 'aktif'
  });
  const invoice = normalizeInvoice({
    invoice_id: 'INV-1',
    username: 'ana@kampung.net',
    total: 'Rp 100.000',
    due_date: '2026-06-10',
    status: 'lunas'
  });

  assert.equal(customer.externalId, '15');
  assert.equal(customer.status, 'active');
  assert.equal(invoice.amount, 100000);
  assert.equal(invoice.status, 'paid');
});

test('radboox billing invoice normalizer detects isolated customers', () => {
  const invoice = normalizeBillingInvoice({
    id: 5512,
    uuid: 'abc',
    no_invoice: 'INV-1',
    acc_id: 'UID-1',
    full_name: 'Ana',
    item: 'Internet bulanan ana@kampung.net paket silver',
    total: 'Rp 125.000',
    due_date: '2026-07-10',
    status: 'unpaid',
    member_status: 'suspend',
    wa: '0812'
  });

  assert.equal(invoice.invoiceNo, 'INV-1');
  assert.equal(invoice.radbooxInvoiceId, '5512');
  assert.equal(invoice.reminderId, '5512');
  assert.equal(invoice.amount, 125000);
  assert.equal(invoice.username, 'ana@kampung.net');
  assert.equal(invoice.status, 'unpaid');
  assert.equal(invoice.serviceStatus, 'suspend');
  assert.equal(invoice.isIsolated, true);
});

test('radboox invoice reminder posts to invoice reminder endpoint', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return new Response(JSON.stringify({ status: 'success', message: 'Reminder sent' }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const result = await sendInvoiceReminder({
      radboox: {
        mode: 'api',
        apiBaseUrl: 'https://ssr.radboox.test',
        token: 'token-1'
      }
    }, {
      invoiceId: '5512'
    });

    assert.equal(result.ok, true);
    assert.equal(result.invoiceId, '5512');
    assert.equal(result.message, 'Reminder sent');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://ssr.radboox.test/api-v1/billing/invoice/reminder/5512');
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].options.headers.Authorization, 'Bearer token-1');
  } finally {
    global.fetch = originalFetch;
  }
});

test('radboox action credentials are encrypted and hidden from public payloads', () => {
  const data = createDefaultStore();
  data.settings.appMode = 'ops';
  data.settings.billingSource = 'radboox';
  const user = createUser(data, {
    username: 'irfan',
    name: 'Irfan',
    password: 'secret12',
    role: 'finance',
    radbooxUsername: 'irfansyahranie31',
    radbooxPassword: 'testpass10'
  });
  data.settings.radboox.actionPasswordEnc = encryptSecret(data, 'default-pass');

  assert.equal(user.radbooxUsername, 'irfansyahranie31');
  assert.equal(user.hasRadbooxPassword, true);
  assert.equal(user.radbooxPasswordEnc, undefined);
  assert.notEqual(data.users[0].radbooxPasswordEnc, 'testpass10');

  const credentials = radbooxCredentialsForUser(data, data.users[0]);
  assert.equal(credentials.username, 'irfansyahranie31');
  assert.equal(credentials.password, 'testpass10');

  const settings = publicSettings(data.settings);
  assert.equal(settings.radboox.hasActionPassword, true);
  assert.equal(settings.radboox.actionPasswordEnc, undefined);
  assert.deepEqual(settings.security, { loginVerificationEnabled: true });
  assert.equal(settings.security.secretKey, undefined);
});

test('xendit transactions normalize amount, fee, settlement, and customer context', () => {
  const transaction = normalizeXenditTransaction({
    status: 'Success',
    type: 'Payment',
    payment_method: 'Virtual Account',
    channel: 'Bri-9200154324844811',
    amount: 'Rp 205,000',
    referensi: '009767',
    date: '08:16:16 08/07/2026',
    id: 'txn_1',
    settle: 'SETTLED',
    obj: {
      type: 'PAYMENT',
      status: 'SUCCESS',
      channel_category: 'VIRTUAL_ACCOUNT',
      channel_code: 'BRI',
      reference_id: '009767',
      amount: 205000,
      net_amount: 201115,
      cashflow: 'MONEY_IN',
      settlement_status: 'SETTLED',
      payment_date: '2026-07-08T01:16:16.000Z',
      account_name: 'RBX Mamaalfin',
      fee: {
        xendit_fee: 3500,
        value_added_tax: 385,
        status: 'COMPLETED'
      }
    }
  });
  const report = normalizeXenPlatformReport({
    id: 20083,
    status: 'Paid',
    periode: 'Mei 2026',
    volume_trx: 'Rp 63,210,000',
    jumlah_trx: 322,
    jumlah_fee: 'Rp 766,108',
    invoice: 'https://www.radboox.com/info/xenplatform/report?token=',
    faktur: '-'
  });
  const balanceMovement = normalizeXenditBalanceMovement({
    tanggal: '08:16:16 08/07/2026',
    tipe: 'PAYMENT',
    channel: 'BRI',
    deskripsi: '009767',
    jumlah: 'Rp 205,000',
    balance: 'Rp 2,226,007'
  });
  const pendingMovement = normalizeXenditPendingMovement({
    tanggal: '08:16:16 08/07/2026',
    settle: '09:16:16 08/07/2026',
    tipe: 'PAYMENT',
    channel: 'BRI',
    deskripsi: '009767',
    jumlah: 'Rp 205,000',
    fee: 'Rp 3,885',
    net: 'Rp 201,115'
  });

  assert.equal(transaction.amount, 205000);
  assert.equal(transaction.netAmount, 201115);
  assert.equal(transaction.fee, 3885);
  assert.equal(transaction.reference, '009767');
  assert.equal(transaction.customerName, 'RBX Mamaalfin');
  assert.equal(transaction.paymentMethod, 'VIRTUAL_ACCOUNT');
  assert.equal(transaction.settlementRaw, 'SETTLED');
  assert.equal(transaction.moneyIn, true);
  assert.equal(transaction.moneyOut, false);
  assert.equal(transaction.date, '2026-07-08T01:16:16.000Z');

  assert.equal(report.period, 'Mei 2026');
  assert.equal(report.volumeAmount, 63210000);
  assert.equal(report.transactionCount, 322);
  assert.equal(report.feeAmount, 766108);
  assert.equal(report.hasInvoice, true);
  assert.equal(report.hasTaxInvoice, false);

  assert.equal(balanceMovement.amount, 205000);
  assert.equal(balanceMovement.balance, 2226007);
  assert.equal(balanceMovement.reference, '009767');
  assert.equal(pendingMovement.amount, 205000);
  assert.equal(pendingMovement.fee, 3885);
  assert.equal(pendingMovement.netAmount, 201115);
});

test('xendit transactions attach and search cashier transaction description', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    const parsed = new URL(href);
    calls.push(href);

    if (href.includes('/auth/web/login') || href.endsWith('/login')) {
      return new Response(JSON.stringify({ status: 'success', message: { token: 'xendit-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=xendit' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'success', message: 'xendit-token-2' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/pg/xendit/data')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: { id: 'acct-search', status: 'LIVE', tipe: 'OWNED', bank: [] }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/pg/xendit/xp-balance/acct-search')) {
      return new Response(JSON.stringify({ status: 'success', message: 'Rp 200,000' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/transaction/data')) {
      const search = parsed.searchParams.get('search') || '';
      const rows = ['', 'rizky'].includes(search) ? [{
        id: 'trx-radboox-1',
        no_invoice: '009778',
        item: 'Invoice',
        description: 'Pembayaran internet Rizky #009778',
        price: 'Rp 150.000',
        date_submit: '08:11:00 08/07/2026',
        payment_method: 'Transfer',
        admin: 'Wahyudi'
      }] : [];
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          total_rows: rows.length,
          data: rows
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/pg/xendit/xp-transactions/acct-search')) {
      const search = parsed.searchParams.get('search') || '';
      const rows = search === 'rizky' ? [] : [{
        id: 'xen-1',
        status: 'Success',
        type: 'Payment',
        payment_method: 'Virtual Account',
        channel: 'BRI',
        amount: 'Rp 150.000',
        referensi: '009778',
        date: '08:11:00 08/07/2026',
        settle: 'SETTLED',
        obj: {
          id: 'xen-1',
          type: 'PAYMENT',
          status: 'SUCCESS',
          channel_category: 'VIRTUAL_ACCOUNT',
          channel_code: 'BRI',
          reference_id: '009778',
          amount: 150000,
          cashflow: 'MONEY_IN',
          settlement_status: 'SETTLED',
          description: 'VA 009778'
        }
      }];
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          nextpage: false,
          data: rows
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    return new Response(JSON.stringify({ status: 'error', message: '' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const result = await xenditGatewayStatus({
      radboox: {
        mode: 'web',
        baseUrl: 'https://my.radboox-xendit.test',
        apiBaseUrl: 'https://ssr.radboox-xendit.test',
        username: 'user',
        password: 'pass',
        loginPath: '/auth/web/login'
      }
    }, {
      tab: 'transactions',
      from: '2026-07-01',
      to: '2026-07-08',
      search: 'rizky',
      forceSession: true,
      cache: false
    });

    assert.equal(result.transactions.length, 1);
    assert.equal(result.transactions[0].reference, '009778');
    assert.equal(result.transactions[0].radbooxDescription, 'Pembayaran internet Rizky #009778');
    assert.ok(calls.some((href) => href.includes('/api-v1/pg/xendit/xp-transactions/acct-search') && href.includes('search=009778')));
  } finally {
    global.fetch = originalFetch;
  }
});

test('xendit read-only status does not fetch or return account balance', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    calls.push(href);

    if (href.includes('/auth/web/login') || href.endsWith('/login')) {
      return new Response(JSON.stringify({ status: 'success', message: { token: 'xendit-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=xendit-readonly' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'success', message: 'xendit-token-2' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/pg/xendit/data')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          id: 'acct-readonly',
          status: 'LIVE',
          tipe: 'OWNED',
          bank: [{ index: 0, bank: 'BRI', name: 'Owner', number: '1234567890' }]
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/pg/xendit/xp-balance/acct-readonly')) {
      throw new Error('read-only xendit status must not fetch balance');
    }
    if (href.includes('/api-v1/billing/transaction/data')) {
      return new Response(JSON.stringify({ status: 'success', message: { total_rows: 0, data: [] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/pg/xendit/xp-transactions/acct-readonly')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          nextpage: false,
          data: [{
            id: 'xen-readonly-1',
            referensi: '009779',
            amount: 'Rp 100.000',
            obj: {
              id: 'xen-readonly-1',
              type: 'PAYMENT',
              status: 'SUCCESS',
              reference_id: '009779',
              amount: 100000,
              cashflow: 'MONEY_IN',
              settlement_status: 'SETTLED'
            }
          }]
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    return new Response(JSON.stringify({ status: 'error', message: '' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const result = await xenditGatewayStatus({
      radboox: {
        mode: 'web',
        baseUrl: 'https://my.radboox-xendit-readonly.test',
        apiBaseUrl: 'https://ssr.radboox-xendit-readonly.test',
        username: 'user',
        password: 'pass',
        loginPath: '/auth/web/login'
      }
    }, {
      tab: 'transactions',
      from: '2026-07-01',
      to: '2026-07-08',
      includeBalance: false,
      forceSession: true,
      cache: false
    });

    assert.equal(result.canViewBalance, false);
    assert.equal(result.account, null);
    assert.equal(result.balance, null);
    assert.equal(result.transactions.length, 1);
    assert.equal(calls.some((href) => href.includes('/api-v1/pg/xendit/xp-balance/acct-readonly')), false);
  } finally {
    global.fetch = originalFetch;
  }
});

test('xendit withdraw flow requests otp and verifies with masked account only', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, method: options.method || 'GET', body, headers: options.headers || {} });

    if (href.includes('/auth/web/login') || href.endsWith('/login')) {
      assert.deepEqual(body, { username: 'fakenet', password: 'secret' });
      return new Response(JSON.stringify({ status: 'success', message: { token: 'login-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=session' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'success', message: 'fresh-token' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/pg/xendit/data')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          id: 'acct-1',
          status: 'LIVE',
          tipe: 'OWNED',
          bank: [
            { index: 0, bank: 'MANDIRI', name: 'Owner', number: '1234567890' }
          ]
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/pg/xendit/xp-balance/acct-1')) {
      return new Response(JSON.stringify({ status: 'success', message: 'Rp 100,000' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/pg/xendit/xp-withdraw/acct-1')) {
      assert.deepEqual(body, {
        pin: '123456',
        amount: '50000',
        bankIndex: 0,
        number: '1234567890'
      });
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          amount: 'Rp 50,000',
          number: '1234567890',
          name: 'Owner',
          bank: 'MANDIRI',
          sign: 'sign-1'
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/pg/xendit/verify-xp-withdraw/acct-1')) {
      assert.deepEqual(body, { otp: '654321', sign: 'sign-1' });
      return new Response(JSON.stringify({ status: 'success', message: { message: 'Withdraw success' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    throw new Error(`Unexpected fetch ${href}`);
  };

  try {
    const settings = { radboox: { baseUrl: 'https://ssr.radboox.test' } };
    const request = await requestXenditWithdraw(settings, {
      username: 'fakenet',
      password: 'secret',
      amount: 50000,
      bankIndex: '0',
      pin: '123456',
      mode: 'web',
      cache: false
    });
    const verify = await verifyXenditWithdraw(settings, {
      username: 'fakenet',
      password: 'secret',
      otp: '654321',
      sign: request.sign,
      mode: 'web',
      cache: false,
      forceSession: true
    });

    assert.equal(request.ok, true);
    assert.equal(request.amount, 50000);
    assert.equal(request.balanceAmount, 100000);
    assert.equal(request.reserveAmount, 10000);
    assert.equal(request.availableAmount, 90000);
    assert.equal(request.bank, 'MANDIRI');
    assert.equal(request.accountNumberMasked, '****7890');
    assert.equal(request.sign, 'sign-1');
    assert.equal(request.raw, undefined);
    assert.equal(verify.ok, true);
    assert.equal(verify.message, 'Withdraw success');
    assert.equal(verify.raw, undefined);
    assert.equal(calls.some((call) => call.href.includes('/api-v1/pg/xendit/xp-withdraw/acct-1')), true);
    assert.equal(calls.some((call) => call.href.includes('/api-v1/pg/xendit/verify-xp-withdraw/acct-1')), true);
  } finally {
    global.fetch = originalFetch;
  }
});

test('xendit withdraw keeps ten thousand rupiah balance reserve', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, body });

    if (href.includes('/auth/web/login') || href.endsWith('/login')) {
      return new Response(JSON.stringify({ status: 'success', message: { token: 'login-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=session' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'success', message: 'fresh-token' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/pg/xendit/data')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          id: 'acct-1',
          status: 'LIVE',
          tipe: 'OWNED',
          bank: [{ index: 0, bank: 'MANDIRI', name: 'Owner', number: '1234567890' }]
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/pg/xendit/xp-balance/acct-1')) {
      return new Response(JSON.stringify({ status: 'success', message: 'Rp 55,000' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/pg/xendit/xp-withdraw/acct-1')) {
      throw new Error('Withdraw endpoint should not be called when reserve would be violated');
    }

    throw new Error(`Unexpected fetch ${href}`);
  };

  try {
    await assert.rejects(
      () => requestXenditWithdraw({ radboox: { baseUrl: 'https://ssr.radboox.test' } }, {
        username: 'fakenet',
        password: 'secret',
        amount: 50000,
        bankIndex: '0',
        pin: '123456',
        mode: 'web',
        cache: false
      }),
      /Rp 45\.000 available|Rp 45,000 available/
    );
    assert.equal(calls.some((call) => call.href.includes('/api-v1/pg/xendit/xp-withdraw/acct-1')), false);
  } finally {
    global.fetch = originalFetch;
  }
});

test('radboox pay invoice finds invoice id before posting payment', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, method: options.method || 'GET', body, headers: options.headers || {} });

    if (href.includes('/auth/web/login')) {
      assert.deepEqual(body, { username: 'irfan', password: 'testpass10' });
      return new Response(JSON.stringify({ status: 'success', message: { token: 'login-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=session' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'success', message: 'fresh-token' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/invoice/find/009986')) {
      return new Response(JSON.stringify({
        status: 'success',
        detail: {
          id: 12242,
          no_invoice: '009986',
          status: 'unpaid'
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/invoice/payment')) {
      assert.deepEqual(body, { id: 12242, method: '2' });
      return new Response(JSON.stringify({ status: 'success', message: 1 }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    return new Response(JSON.stringify({ status: 'error', message: 'not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const result = await payInvoice({
      radboox: {
        mode: 'web',
        baseUrl: 'https://my.radboox.test',
        apiBaseUrl: 'https://ssr.radboox-action.test',
        loginPath: '/auth/web/login'
      }
    }, {
      invoiceNo: '009986',
      username: 'irfan',
      password: 'testpass10',
      paymentMethod: '2',
      forceSession: true
    });

    assert.equal(result.ok, true);
    assert.equal(result.invoiceNo, '009986');
    assert.equal(result.invoiceId, '12242');
    assert.equal(result.paymentMethod, '2');
    assert.ok(calls.some((item) => item.href.includes('/api-v1/billing/invoice/find/009986')));
    assert.ok(calls.some((item) => item.href.includes('/api-v1/billing/invoice/payment')));
  } finally {
    global.fetch = originalFetch;
  }
});

test('radboox manual invoice wizard uses member list, preview, and generate endpoints', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, method: options.method || 'GET', body });

    if (href.includes('/auth/web/login')) {
      return new Response(JSON.stringify({ status: 'success', message: { token: 'manual-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=manual' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'success', message: 'manual-token-2' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/member/data?page=1&limit=5&search=rizky')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          total_rows: 1,
          data: [
            {
              id: 77,
              fullname: 'Rizky',
              'user-id': 'rizky-kampung',
              whatsapp: '62812'
            }
          ]
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/invoice/generate/77?sub_period=2')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          fullname: 'Rizky',
          due_date: '2026-07-10',
          Subscribe: '2 Month',
          item: 'PAKET B SILVER 20 Mb',
          amount: 'Rp 300.000',
          ppn: 'Rp 0',
          discount: 'Rp 0',
          total: 'Rp 300.000'
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/invoice/generate') && options.method === 'POST') {
      assert.deepEqual(body, { id_member: '77', sub_period: '2' });
      return new Response(JSON.stringify({ status: 'success', message: 'Invoice Created' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    return new Response(JSON.stringify({ status: 'error', message: 'not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const settings = {
      radboox: {
        mode: 'web',
        baseUrl: 'https://my.radboox.test',
        apiBaseUrl: 'https://ssr.radboox-manual.test',
        loginPath: '/auth/web/login'
      }
    };
    const runtime = {
      username: 'irfan',
      password: 'testpass10',
      forceSession: true
    };
    const members = await listBillingMembers(settings, {
      ...runtime,
      search: 'rizky',
      page: 1,
      limit: 5
    });
    assert.equal(members.members.length, 1);
    assert.equal(members.members[0].id, '77');
    assert.equal(members.members[0].userId, 'rizky-kampung');

    const preview = await previewManualInvoice(settings, {
      ...runtime,
      memberId: '77',
      subPeriod: '2'
    });
    assert.equal(preview.preview.fullName, 'Rizky');
    assert.equal(preview.preview.total, 'Rp 300.000');

    const generated = await generateManualInvoice(settings, {
      ...runtime,
      memberId: '77',
      subPeriod: '2'
    });
    assert.equal(generated.ok, true);
    assert.equal(generated.message, 'Invoice Created');
    assert.ok(calls.some((item) => item.href.includes('/api-v1/billing/member/data?page=1&limit=5&search=rizky')));
  } finally {
    global.fetch = originalFetch;
  }
});

test('radboox billing member detail update falls back when primary endpoint is missing', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, method: options.method || 'GET', body });

    if (href.includes('/auth/web/login')) {
      return new Response(JSON.stringify({ status: 'success', message: { token: 'member-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=member' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'success', message: 'member-token-2' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/member/contact-detail/77') && (options.method || 'GET') === 'GET') {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          fullname: 'Rizky',
          whatsapp: '62812',
          email: 'rizky@example.test',
          ktp: '1234567890123456',
          address: 'Jl. Fiber',
          map: { lat: '-1.1', lng: '116.8' }
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/member/payment-detail/77') && (options.method || 'GET') === 'GET') {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          payment_type: 'Postpaid',
          billing_period: 'Cycle',
          next_due: '10/07/2026',
          price: 'Rp 150.000',
          ppn: '11',
          discount: ''
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/member/contact-detail/77') && options.method === 'PUT') {
      return new Response(JSON.stringify({ status: 'error', message: 'endpoint not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/member/contact-detail/77') && options.method === 'POST') {
      assert.deepEqual(body, {
        full_name: 'Rizky Putra',
        wa: '628123456789',
        email: 'rizky@example.test',
        ktp: '1234567890123456',
        address: 'Jl. Fiber Baru'
      });
      return new Response(JSON.stringify({ status: 'success', message: 'Contact Updated' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/member/payment-detail/77') && options.method === 'PUT') {
      return new Response(JSON.stringify({ status: 'error', message: 'endpoint not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/member/payment-detail/77') && options.method === 'POST') {
      assert.deepEqual(body, {
        payment_type: 1,
        billing_period: 2,
        next_due: '2026-07-10',
        ppn: '11',
        discount: ''
      });
      return new Response(JSON.stringify({ status: 'success', message: 'Payment Updated' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    return new Response(JSON.stringify({ status: 'error', message: 'not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const settings = {
      radboox: {
        mode: 'web',
        baseUrl: 'https://my.radboox.test',
        apiBaseUrl: 'https://ssr.radboox-member.test',
        loginPath: '/auth/web/login'
      }
    };
    const runtime = {
      username: 'irfan',
      password: 'testpass10',
      forceSession: true,
      memberId: '77'
    };

    const contact = await getBillingMemberContactDetail(settings, runtime);
    assert.equal(contact.contact.fullName, 'Rizky');
    assert.equal(contact.contact.map.lng, '116.8');

    const payment = await getBillingMemberPaymentDetail(settings, runtime);
    assert.equal(payment.payment.paymentType, 'Postpaid');
    assert.equal(payment.payment.billingPeriod, 'Cycle');

    const contactUpdate = await updateBillingMemberContactDetail(settings, {
      ...runtime,
      fullName: 'Rizky Putra',
      whatsapp: '628123456789',
      email: 'rizky@example.test',
      ktp: '1234567890123456',
      address: 'Jl. Fiber Baru'
    });
    assert.equal(contactUpdate.message, 'Contact Updated');

    const paymentUpdate = await updateBillingMemberPaymentDetail(settings, {
      ...runtime,
      paymentType: 'postpaid',
      billingPeriod: 'cycle',
      nextDue: '10/07/2026',
      ppn: '11',
      discount: ''
    });
    assert.equal(paymentUpdate.message, 'Payment Updated');
    assert.ok(calls.some((item) => item.method === 'PUT' && item.href.includes('/api-v1/billing/member/contact-detail/77')));
    assert.ok(calls.some((item) => item.method === 'POST' && item.href.includes('/api-v1/billing/member/contact-detail/77')));
    assert.ok(calls.some((item) => item.method === 'PUT' && item.href.includes('/api-v1/billing/member/payment-detail/77')));
    assert.ok(calls.some((item) => item.method === 'POST' && item.href.includes('/api-v1/billing/member/payment-detail/77')));
  } finally {
    global.fetch = originalFetch;
  }
});

test('radboox rollback invoice uses verified cancel endpoint', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    calls.push({ href, method: options.method || 'GET' });

    if (href.includes('/auth/web/login')) {
      return new Response(JSON.stringify({ status: 'success', message: { token: 'rollback-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=rollback' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'success', message: 'rollback-token-2' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/invoice/find/009591')) {
      return new Response(JSON.stringify({
        status: 'success',
        detail: {
          id: 11848,
          no_invoice: '009591',
          status: 'paid'
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/invoice/cancel/11848')) {
      return new Response(JSON.stringify({ status: 'success', message: 'Invoice Cancelled' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    return new Response(JSON.stringify({ status: 'error', message: 'not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const result = await rollbackInvoice({
      radboox: {
        mode: 'web',
        baseUrl: 'https://my.radboox.test',
        apiBaseUrl: 'https://ssr.radboox-rollback.test',
        loginPath: '/auth/web/login'
      }
    }, {
      invoiceNo: '009591',
      username: 'irfan',
      password: 'testpass10',
      forceSession: true
    });

    assert.equal(result.ok, true);
    assert.equal(result.invoiceId, '11848');
    assert.equal(result.message, 'Invoice Cancelled');
    assert.ok(calls.some((item) => item.href.includes('/api-v1/billing/invoice/cancel/11848') && item.method === 'POST'));
  } finally {
    global.fetch = originalFetch;
  }
});

test('radboox invoice monitor includes filtered amount for standard unpaid filter', async () => {
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    const href = String(url);
    if (href.includes('/api-v1/billing/invoice/topinfo')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          unpaid: 144,
          unpaidAmount: 'Rp 25.575.000',
          paid: 74,
          paidAmount: 'Rp 14.500.000',
          overdue: 9,
          overdueAmount: 'Rp 1.500.000'
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/invoice/data')) {
      return new Response(JSON.stringify({
        status: 'success',
        recordsTotal: 144,
        data: [
          {
            id: 12122,
            no_invoice: '009865',
            full_name: 'Supandi',
            username: 'supandi@fake.net',
            total: 'Rp 150.000',
            status: 'unpaid'
          }
        ]
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/member/data') || href.includes('/api-v1/radius/ppp/')) {
      return new Response(JSON.stringify({ status: 'success', recordsTotal: 0, data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ status: 'error', message: '' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const result = await invoiceMonitorStatus({
      radboox: {
        mode: 'api',
        apiBaseUrl: 'https://ssr.radboox.test',
        token: 'token-1'
      }
    }, {
      status: 'unpaid',
      page: 1,
      limit: 1,
      cache: false,
      pppLookupTimeoutMs: 1000
    });

    assert.equal(result.summary.filteredCount, 144);
    assert.equal(result.summary.filteredAmount, 25575000);
  } finally {
    global.fetch = originalFetch;
  }
});

test('radboox invoice monitor limits all and paid filters to selected monitoring period', async () => {
  const originalFetch = global.fetch;
  const invoices = [
    {
      id: 1,
      no_invoice: 'JUL-UNPAID',
      full_name: 'Pelanggan Juli Belum Bayar',
      username: 'juli-unpaid@fake.net',
      subscribe: '01/07/2026 - 01/08/2026',
      invoice_date: '2026-07-01',
      due_date: '2026-07-10',
      total: 'Rp 100.000',
      status: 'unpaid'
    },
    {
      id: 2,
      no_invoice: 'JUL-PAID',
      full_name: 'Pelanggan Juli Lunas',
      username: 'juli-paid@fake.net',
      subscribe: '01/07/2026 - 01/08/2026',
      invoice_date: '2026-07-01',
      due_date: '2026-07-10',
      paid_date: '2026-07-03',
      total: 'Rp 200.000',
      status: 'paid'
    },
    {
      id: 3,
      no_invoice: 'JUN-PAID',
      full_name: 'Pelanggan Juni Lunas',
      username: 'juni-paid@fake.net',
      subscribe: '01/06/2026 - 01/07/2026',
      invoice_date: '2026-06-01',
      due_date: '2026-06-10',
      paid_date: '2026-07-02',
      total: 'Rp 300.000',
      status: 'paid'
    }
  ];

  global.fetch = async (url) => {
    const href = String(url);
    if (href.includes('/api-v1/billing/invoice/topinfo')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          total: 3,
          totalAmount: 'Rp 600.000',
          paid: 2,
          paidAmount: 'Rp 500.000',
          unpaid: 1,
          unpaidAmount: 'Rp 100.000'
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/invoice/data')) {
      const parsed = new URL(href);
      const status = parsed.searchParams.get('status');
      const search = String(parsed.searchParams.get('search') || '').trim().toLowerCase();
      const matchesSearch = (invoice) => !search || [
        invoice.no_invoice,
        invoice.full_name,
        invoice.username
      ].some((value) => String(value || '').toLowerCase().includes(search));
      const rows = search
        ? invoices.filter(matchesSearch)
        : invoices;
      const filteredRows = status === 'unpaid'
        ? rows.filter((invoice) => invoice.status === 'unpaid')
        : rows;
      return new Response(JSON.stringify({
        status: 'success',
        recordsTotal: filteredRows.length,
        data: filteredRows
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/report/daily')) {
      const parsed = new URL(href);
      const date = parsed.searchParams.get('date');
      const rows = {
        '2026-07-01': [
          {
            uuid: 'trx-jul-paid',
            no_invoice: 'JUL-PAID',
            full_name: 'Pelanggan Juli Lunas',
            info: 'Payment #JUL-PAID - Pelanggan Juli Lunas',
            pemasukan: 'Rp 200.000',
            metode: 'Transfer',
            date_submit: '08:00 01/07/2026'
          }
        ],
        '2026-07-02': [
          {
            uuid: 'trx-jun-paid',
            no_invoice: 'JUN-PAID',
            full_name: 'Pelanggan Juni Lunas',
            info: 'Payment #JUN-PAID - Pelanggan Juni Lunas',
            pemasukan: 'Rp 300.000',
            metode: 'Transfer',
            date_submit: '09:00 02/07/2026'
          }
        ]
      }[date] || [];
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          jumlah: { jumlahTotalPemasukan: rows.reduce((sum, row) => sum + Number(String(row.pemasukan).replace(/\D/g, '')), 0) },
          data: rows
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/member/data') || href.includes('/api-v1/radius/ppp/')) {
      return new Response(JSON.stringify({ status: 'success', recordsTotal: 0, data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ status: 'error', message: '' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const settings = {
      radboox: {
        mode: 'api',
        apiBaseUrl: 'https://ssr.radboox.test',
        token: 'token-1'
      }
    };
    const baseQuery = {
      period: '2026-07',
      page: 1,
      limit: 10,
      cache: false,
      pppLookupTimeoutMs: 1000
    };

    const allResult = await invoiceMonitorStatus(settings, {
      ...baseQuery,
      status: 'all'
    });
    const paidResult = await invoiceMonitorStatus(settings, {
      ...baseQuery,
      status: 'paid'
    });
    const allSearchResult = await invoiceMonitorStatus(settings, {
      ...baseQuery,
      status: 'all',
      search: 'Juli'
    });
    const paidSearchResult = await invoiceMonitorStatus(settings, {
      ...baseQuery,
      status: 'paid',
      search: 'Juli'
    });

    assert.equal(allResult.summary.filteredCount, 3);
    assert.equal(allResult.summary.filteredAmount, 600000);
    assert.deepEqual(allResult.invoices.map((invoice) => invoice.invoiceNo), ['JUL-UNPAID', 'JUN-PAID', 'JUL-PAID']);
    assert.equal(paidResult.summary.filteredCount, 2);
    assert.equal(paidResult.summary.filteredAmount, 500000);
    assert.equal(paidResult.summary.periodPaidCount, 2);
    assert.equal(paidResult.summary.periodPaidAmount, 500000);
    assert.deepEqual(paidResult.invoices.map((invoice) => invoice.invoiceNo), ['JUN-PAID', 'JUL-PAID']);
    assert.equal(allSearchResult.summary.filteredCount, 2);
    assert.deepEqual(allSearchResult.invoices.map((invoice) => invoice.invoiceNo), ['JUL-UNPAID', 'JUL-PAID']);
    assert.equal(paidSearchResult.summary.filteredCount, 1);
    assert.deepEqual(paidSearchResult.invoices.map((invoice) => invoice.invoiceNo), ['JUL-PAID']);
  } finally {
    global.fetch = originalFetch;
  }
});

test('radboox billing member normalizer accepts Radboox member fields', () => {
  const member = normalizeBillingMember({
    id: 1008,
    'user-id': '22096671012',
    fullname: 'Rusli',
    internet: 'rusli@kampung.net',
    whatsapp: '082250720011',
    status: 'suspend',
    type_payment: 'Postpaid',
    billing_period: 'Fixed',
    active_date: '27/06/2026',
    next_due: '27/07/2026'
  });

  assert.equal(member.customerName, 'Rusli');
  assert.equal(member.username, 'rusli@kampung.net');
  assert.equal(member.phone, '082250720011');
  assert.equal(member.serviceStatus, 'suspend');
  assert.equal(member.isIsolated, true);
  assert.equal(member.dueDate, '2026-07-27');
});

test('radboox ppp user normalizer keeps last active timestamp', () => {
  const pppUser = normalizePppUser({
    username: 'selfi@fake.net',
    full_name: 'Selfi',
    nas: 'FAKE.NET',
    last_login: '01/07/2026 21:15:09',
    status: 'active'
  });

  assert.equal(pppUser.username, 'selfi@fake.net');
  assert.equal(pppUser.site, 'FAKE.NET');
  assert.equal(pppUser.lastActiveAt, '2026-07-01T21:15:09+08:00');

  const invoice = normalizeBillingInvoice({
    no_invoice: 'INV-SELFI',
    full_name: 'Selfi',
    item: 'Internet bulanan selfi@fake.net',
    total: 'Rp 150.000',
    due_date: '04/07/2026',
    status: 'unpaid'
  });
  const [enriched] = enrichInvoicesWithPppUsers([invoice], [pppUser]);

  assert.equal(enriched.lastActiveAt, '2026-07-01T21:15:09+08:00');
  assert.equal(enriched.pppoeUsername, 'selfi@fake.net');
});

test('radboox ppp session normalizer uses accounting update as last active', () => {
  const session = normalizePppSession({
    id: 278986,
    username: 'aina@kampung.net',
    nas: 'KAMPUNG.NET',
    start: '20:54:09 28/06/2026',
    stop: '00:40:21 02/07/2026',
    update: '01:34:13 02/07/2026',
    uptime: '3d4h'
  });

  assert.equal(session.username, 'aina@kampung.net');
  assert.equal(session.site, 'KAMPUNG.NET');
  assert.equal(session.lastActiveAt, '2026-07-02T01:34:13+08:00');

  const pppUser = normalizePppUser({
    id: 1068,
    username: 'aina@kampung.net',
    nas: 'KAMPUNG.NET',
    status: 'active'
  });
  const invoice = normalizeBillingInvoice({
    no_invoice: 'INV-AINA',
    full_name: 'Aina',
    item: 'Internet : aina@kampung.net - PAKET B SILVER',
    total: 'Rp 200.000',
    due_date: '04/07/2026',
    status: 'unpaid'
  });
  const [enriched] = enrichInvoicesWithPppUsers([invoice], [pppUser, session]);

  assert.equal(enriched.lastActiveAt, '2026-07-02T01:34:13+08:00');
});

test('radboox billing invoice normalizer converts local due dates for overdue checks', () => {
  const futureInvoice = normalizeBillingInvoice({
    no_invoice: '009755',
    full_name: 'Selfi',
    total: 'Rp 150.000',
    due_date: '04/07/2026',
    status: 'unpaid'
  });
  const overdueInvoice = normalizeBillingInvoice({
    no_invoice: '009700',
    full_name: 'Budi',
    total: 'Rp 150.000',
    due_date: '01/07/2026',
    status: 'unpaid'
  });

  assert.equal(futureInvoice.dueDate, '2026-07-04');
  assert.equal(isBillingInvoiceOverdue(futureInvoice, '2026-07-02'), false);
  assert.equal(isBillingInvoiceOverdue(overdueInvoice, '2026-07-02'), true);
});

test('normalizes Radboox monthly earning payload', () => {
  const earning = normalizeMonthlyEarning({
    data: [
      { period: '2026-05', total_paid: '1.000.000' },
      { period: '2026-06', total_paid: 'Rp 5.500.000', paid_count: 55 }
    ]
  }, '2026-06');

  assert.equal(earning.period, '2026-06');
  assert.equal(earning.amount, 5500000);
  assert.equal(earning.transactionCount, 55);
});

test('normalizes Radboox monthly report total income', () => {
  const earning = normalizeMonthlyEarning({
    status: 'success',
    message: {
      data: [],
      jumlah: {
        jumlahPemasukanTunai: 'Rp 1.000.000',
        jumlahPemasukanTransfer: 'Rp 2.000.000',
        jumlahTotalPemasukan: 'Rp 3.000.000',
        jumlahTotalPengeluaran: 'Rp 500.000',
        jumlahTotalPendapatan: 'Rp 2.500.000'
      }
    }
  }, '2026-06');

  assert.equal(earning.amount, 3000000);
});

test('radboox web sync ignores rejected refresh token when monthly endpoint works', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.includes('/auth/web/login')) {
      return new Response(JSON.stringify({ status: 'success', message: { token: 'fresh-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=session' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'error', message: '' }), {
        status: 406,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/report/monthly?date=2026-06-01&type=&admin=')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          jumlah: { jumlahTotalPemasukan: 'Rp 4.250.000' },
          data: []
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ status: 'error', message: '' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const result = await syncMonthlyEarning({
      radboox: {
        mode: 'web',
        baseUrl: 'https://my.radboox.com',
        apiBaseUrl: 'https://ssr.radboox.com',
        username: 'user',
        password: 'pass',
        loginPath: '/auth/web/login',
        webEarningsPath: '/api-v1/billing/report/monthly?date={date}&type=&admin='
      }
    }, { period: '2026-06' });

    assert.equal(result.earning.amount, 4250000);
    assert.ok(calls.some((item) => item.includes('/auth/web/refreshToken')));
  } finally {
    global.fetch = originalFetch;
  }
});

test('radboox web sync tries fallback monthly endpoints after 406', async () => {
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    const href = String(url);
    if (href.includes('/auth/web/login')) {
      return new Response(JSON.stringify({ status: 'success', message: { token: 'fresh-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=session' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'error', message: '' }), {
        status: 406,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/report/monthly?date=2026-06-01&type=&admin=')) {
      return new Response(JSON.stringify({ status: 'error', message: '' }), {
        status: 406,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/report/monthly?date=2026-06-01')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          jumlah: { jumlahPemasukanTunai: 'Rp 1.000.000', jumlahPemasukanTransfer: 'Rp 2.000.000' },
          data: []
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ status: 'error', message: '' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const result = await syncMonthlyEarning({
      radboox: {
        mode: 'web',
        baseUrl: 'https://my.radboox.com',
        apiBaseUrl: 'https://ssr.radboox.com',
        username: 'user',
        password: 'pass',
        loginPath: '/auth/web/login',
        webEarningsPath: '/api-v1/billing/report/monthly?date={date}&type=&admin='
      }
    }, { period: '2026-06' });

    assert.equal(result.earning.amount, 3000000);
  } finally {
    global.fetch = originalFetch;
  }
});

test('normalizes Radboox daily report payload', () => {
  const report = normalizeDailyReport({
    status: 'success',
    message: {
      jumlah: {
        jumlahPemasukanTunai: 'Rp 0',
        jumlahPemasukanTransfer: 'Rp 2,825,000',
        jumlahTotalPemasukan: 'Rp 2,825,000',
        jumlahTotalPengeluaran: 'Rp 0',
        jumlahTotalPendapatan: 'Rp 2,825,000'
      },
      data: [
        {
          uuid: 'abc',
          info: 'Payment #001 - Udin',
          pemasukan: 'Rp 155,000',
          pengeluaran: 'Rp 0',
          metode: 2,
          admin: 47304,
          nas: 'KAMPUNG.NET',
          date_submit: '20:52:35 01/07/2026'
        }
      ]
    }
  }, '2026-07-01');

  assert.equal(report.date, '2026-07-01');
  assert.equal(report.totalIncome, 2825000);
  assert.equal(report.transferIncome, 2825000);
  assert.equal(report.transactionCount, 1);
  assert.equal(report.transactions[0].method, 'Transfer');
  assert.equal(report.transactions[0].adminId, '47304');
  assert.equal(report.transactions[0].income, 155000);
  assert.equal(report.transactions[0].invoiceNo, '001');
  assert.equal(report.transactions[0].site, 'KAMPUNG.NET');
  assert.equal(report.transactions[0].paymentAt, '2026-07-01T20:52:35+07:00');
  assert.equal(report.transactions[0].paymentTime, '21:52');
});

test('radboox daily report enriches transactions with NAS site from invoice data', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.includes('/api-v1/billing/report/daily?date=2026-07-01')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          jumlah: { jumlahTotalPemasukan: 'Rp 200.000', jumlahTotalPengeluaran: 'Rp 0' },
          data: [{
            uuid: 'daily-1',
            info: 'Payment #009849 - Dhedy',
            pemasukan: 'Rp 200.000',
            pengeluaran: 'Rp 0',
            metode: 1,
            admin: 47304,
            date_submit: '08:01:02 01/07/2026'
          }]
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/transaction/data')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: { total_rows: 0, data: [] }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/invoice/data')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          total_rows: 1,
          data: [{
            id: 12106,
            no_invoice: '009849',
            username: 'dhedy@kampung.net',
            full_name: 'Dhedy',
            item: 'Internet : dhedy@kampung.net - PAKET B SILVER 20 Mb',
            total: 'Rp 200.000',
            status: 'paid'
          }]
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ status: 'error', message: '' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const result = await syncDailyReport({
      radboox: {
        mode: 'api',
        baseUrl: 'https://ssr.radboox.test',
        dailyReportPath: '/api-v1/billing/report/daily?date={date}',
        token: 'token-1'
      }
    }, {
      date: '2026-07-01',
      sites: [
        { id: 'fake', name: 'FAKE.NET' },
        { id: 'kampung', name: 'KAMPUNG.NET' }
      ]
    });

    assert.equal(result.report.transactions[0].siteId, 'kampung');
    assert.equal(result.report.transactions[0].siteName, 'KAMPUNG.NET');
    assert.ok(calls.some((item) => item.includes('/api-v1/billing/invoice/data')));
  } finally {
    global.fetch = originalFetch;
  }
});

test('radboox web daily report uses daily endpoint without monthly parameters', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.includes('/auth/web/login')) {
      return new Response(JSON.stringify({ status: 'success', message: { token: 'fresh-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=session' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'success', message: 'refreshed-token' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/report/daily?date=2026-07-01')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          jumlah: { jumlahTotalPemasukan: 'Rp 1.250.000', jumlahTotalPengeluaran: 'Rp 0' },
          data: [{ uuid: '1', info: 'Payment #1', pemasukan: 'Rp 1.250.000', pengeluaran: 'Rp 0', metode: 2, admin: 52901 }]
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/transaction/data')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          total_rows: 1,
          data: [{
            uuid: 'tx-1',
            description: 'Payment #1',
            price: 'Rp 1.250.000',
            date_submit: '09:15:04 01/07/2026',
            payment_method: 'Transfer',
            admin: 'Wahyudi'
          }]
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/account/admin/users')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: [
          { id_admin: 47304, username: 'fakenet', name: 'NURDIANSYAH', role: 1 },
          { id_admin: 52901, username: 'yudi31385', name: 'Wahyudi', role: 5 }
        ]
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/account/admin/detail')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: { admin_id: 56968, username: 'billingadmin', name: 'Billing Admin' }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ status: 'error', message: '' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const result = await syncDailyReport({
      radboox: {
        mode: 'web',
        baseUrl: 'https://my.radboox.com',
        apiBaseUrl: 'https://ssr.radboox.com',
        username: 'user',
        password: 'pass',
        loginPath: '/auth/web/login',
        webDailyReportPath: '/api-v1/billing/report/daily?date={date}'
      }
    }, { date: '2026-07-01' });

    assert.equal(result.report.totalIncome, 1250000);
    assert.equal(result.report.adminDirectory['47304'], 'fakenet');
    assert.equal(result.report.adminDirectory['52901'], 'Wahyudi');
    assert.equal(result.report.transactions[0].adminName, 'Wahyudi');
    assert.equal(result.report.transactions[0].paymentTime, '10:15');
    assert.equal(result.report.transactions[0].paymentAt, '2026-07-01T09:15:04+07:00');
    assert.ok(calls.some((item) => item.includes('/api-v1/billing/report/daily?date=2026-07-01')));
    assert.equal(calls.some((item) => item.includes('type=&admin=')), false);
  } finally {
    global.fetch = originalFetch;
  }
});

test('radboox cashier transactions use billing transaction endpoint', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.includes('/auth/web/login')) {
      return new Response(JSON.stringify({ status: 'success', message: { token: 'cashier-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=cashier' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'success', message: 'cashier-token-2' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/transaction/data')) {
      const isTableRequest = href.includes('limit=10');
      assert.ok(href.includes(isTableRequest ? 'page=2' : 'page=1'));
      assert.ok(href.includes(isTableRequest ? 'limit=10' : 'limit=500'));
      assert.ok(href.includes('start=2026-07-01'));
      assert.ok(href.includes('end=2026-07-08'));
      assert.ok(href.includes('type='));
      assert.ok(href.includes('payment_method=transfer'));
      assert.ok(href.includes('search=rizky'));
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          total_rows: 21,
          data: [{
            id: 'tx-1',
            item: 'Invoice',
            description: 'Payment #INV-001 Rizky',
            type: 'Revenue',
            price: 'Rp 150.000',
            date_submit: '09:15:04 08/07/2026',
            payment_method: 'Transfer',
            admin: 'Wahyudi'
          }]
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/billing/transaction/topinfo')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          profit: 'Rp 3.150.000',
          total_invoice_paid: 21
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ status: 'error', message: '' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const result = await listCashierTransactions({
      radboox: {
        mode: 'web',
        baseUrl: 'https://my.radboox.test',
        apiBaseUrl: 'https://ssr.radboox-kasir.test',
        username: 'user',
        password: 'pass',
        loginPath: '/auth/web/login'
      }
    }, {
      page: 2,
      limit: 10,
      from: '2026-07-01',
      to: '2026-07-08',
      method: 'transfer',
      search: 'rizky',
      forceSession: true
    });

    assert.equal(result.transactions.length, 1);
    assert.equal(result.transactions[0].method, 'Transfer');
    assert.equal(result.transactions[0].item, 'Invoice');
    assert.equal(result.transactions[0].type, 'Revenue');
    assert.equal(result.transactions[0].admin, 'Wahyudi');
    assert.equal(result.transactions[0].amount, 150000);
    assert.equal(result.transactions[0].submittedTime, '10:15');
    assert.equal(result.summary.totalAmount, 150000);
    assert.equal(result.summary.topInfo.totalAmount, 3150000);
    assert.equal(result.summary.totalPaid, 21);
    assert.equal(result.totalRows, 21);
    assert.ok(calls.some((item) => item.includes('/api-v1/billing/transaction/topinfo')));
  } finally {
    global.fetch = originalFetch;
  }
});

test('radboox radius views use ppp, hotspot, and nas endpoints read-only', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, method: options.method || 'GET', body });

    if (href.includes('/auth/web/login')) {
      return new Response(JSON.stringify({ status: 'success', message: { token: 'radius-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=radius' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'success', message: 'radius-token-2' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if ((options.method || 'GET') === 'GET' && href.includes('/api-v1/radius/ppp/users')) {
      assert.ok(href.includes('page=3'));
      assert.ok(href.includes('limit=10'));
      assert.ok(href.includes('status=active'));
      assert.ok(href.includes('search=ana'));
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          total_rows: 12,
          data: [{
            id: 'ppp-1',
            username: 'ana@fake.net',
            full_name: 'Ana',
            profile_name: '20M',
            nas: 'FAKE.NET',
            status: 'active',
            ip_address: '10.10.10.5',
            caller_id: 'AA:BB:CC',
            password: 'hidden'
          }]
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/radius/ppp/topinfo')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          total_user: 12,
          total_online: 7,
          isolir: 2,
          terminate: 1
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/radius/ppp/profile')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: [{
          id: 'profile-1',
          name: '20M',
          price: '150000',
          rate_limit: '20M/20M'
        }]
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/radius/hotspot/session')) {
      assert.ok(href.includes('page=2'));
      assert.ok(href.includes('nas=KAMPUNG.NET'));
      assert.ok(href.includes('search=hp'));
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          total_rows: 3,
          data: [{
            session_id: 'hs-1',
            username: 'voucher01',
            nas: 'KAMPUNG.NET',
            framed_ip_address: '172.16.1.20',
            uptime: '00:10:12',
            status: 'online'
          }]
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/radius/hotspot/topinfo')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          total: 3,
          online: 1
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/radius/hotspot/profile')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: [{
          id: 'hotspot-profile-1',
          name: 'Voucher 1 Hari',
          price: '5000'
        }]
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (href.includes('/api-v1/radius/nas/data')) {
      return new Response(JSON.stringify({
        status: 'success',
        message: {
          data: [{
            id: 'nas-1',
            name: 'FAKE.NET',
            ip: '10.10.10.1',
            timezone: 'Asia/Makassar',
            connected: 1,
            secret: 'secret-value'
          }]
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ status: 'error', message: 'not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const settings = {
      radboox: {
        mode: 'web',
        baseUrl: 'https://my.radboox.test',
        apiBaseUrl: 'https://ssr.radboox-radius.test',
        username: 'admin',
        password: 'secret',
        loginPath: '/auth/web/login'
      }
    };

    const ppp = await listRadiusPppDhcp(settings, {
      tab: 'users',
      page: 3,
      limit: 10,
      status: 'active',
      search: 'ana',
      forceSession: true,
      cache: false
    });
    const hotspot = await listRadiusHotspot(settings, {
      tab: 'sessions',
      page: 2,
      limit: 10,
      nas: 'KAMPUNG.NET',
      search: 'hp',
      forceSession: true,
      cache: false
    });
    const radiusSettings = await listRadiusSettings(settings, {
      page: 1,
      limit: 10,
      search: 'fake',
      forceSession: true,
      cache: false
    });
    const pppProfiles = await listRadiusPppDhcp(settings, {
      tab: 'profiles',
      page: 1,
      limit: 10,
      forceSession: true,
      cache: false
    });
    const hotspotProfiles = await listRadiusHotspot(settings, {
      tab: 'profiles',
      page: 1,
      limit: 10,
      forceSession: true,
      cache: false
    });

    assert.equal(ppp.ok, true);
    assert.equal(ppp.rows[0].username, 'ana@fake.net');
    assert.equal(ppp.rows[0].customerName, 'Ana');
    assert.equal(ppp.rows[0].credentialStored, true);
    assert.equal(ppp.rows[0].password, undefined);
    assert.equal(ppp.pagination.total, 12);
    assert.equal(ppp.topInfo.active, 7);
    assert.equal(hotspot.rows[0].username, 'voucher01');
    assert.equal(hotspot.rows[0].status, 'active');
    assert.equal(hotspot.pagination.total, 3);
    assert.equal(radiusSettings.rows[0].name, 'FAKE.NET');
    assert.equal(radiusSettings.rows[0].connected, true);
    assert.equal(radiusSettings.rows[0].credentialStored, true);
    assert.equal(radiusSettings.rows[0].secret, undefined);
    assert.equal(pppProfiles.rows[0].name, '20M');
    assert.equal(hotspotProfiles.rows[0].name, 'Voucher 1 Hari');
    assert.ok(calls.some((call) => call.href.includes('/api-v1/radius/ppp/users')));
    assert.ok(calls.some((call) => call.href.includes('/api-v1/radius/hotspot/session')));
    assert.ok(calls.some((call) => call.href.includes('/api-v1/radius/nas/data')));
  } finally {
    global.fetch = originalFetch;
  }
});

test('radboox radius user mutations keep login credentials separate from radius user data', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, method, body });

    if (href.includes('/auth/web/login')) {
      assert.deepEqual(body, { username: 'radboox-admin', password: 'login-pass' });
      return new Response(JSON.stringify({ status: 'success', message: { token: 'radius-write-token' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'rb=radius-write' }
      });
    }
    if (href.includes('/auth/web/refreshToken')) {
      return new Response(JSON.stringify({ status: 'success', message: 'radius-write-token-2' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (method === 'POST' && href.endsWith('/api-v1/radius/ppp/users')) {
      assert.equal(body.username, 'baru@fake.net');
      assert.equal(body.password, 'radius-pass');
      assert.equal(body.billing, 0);
      return new Response(JSON.stringify({ status: 'success', message: 'PPP created' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (method === 'POST' && href.endsWith('/api-v1/radius/ppp/users/ppp-1')) {
      assert.equal(body.username, 'edit@fake.net');
      assert.equal(body.password, undefined);
      assert.equal(body.profile, '20M');
      return new Response(JSON.stringify({ status: 'success', message: 'PPP updated' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (method === 'DELETE' && href.endsWith('/api-v1/radius/ppp/delete/ppp-1')) {
      return new Response(JSON.stringify({ status: 'success', message: { status: 'success', message: 'PPP deleted' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (method === 'POST' && href.endsWith('/api-v1/radius/hotspot/users/one')) {
      assert.equal(body.username, 'voucher01');
      assert.equal(body.password, 'voucher-pass');
      assert.equal(body.profile, 'Voucher 1 Hari');
      return new Response(JSON.stringify({ status: 'success', message: 'Hotspot created' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (method === 'PUT' && href.endsWith('/api-v1/radius/hotspot/users/hotspot-1')) {
      assert.equal(body.username, 'voucher01');
      assert.equal(body.password, undefined);
      assert.equal(body.profile, 'Voucher 2 Hari');
      return new Response(JSON.stringify({ status: 'success', message: 'Hotspot updated' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (method === 'DELETE' && href.endsWith('/api-v1/radius/hotspot/users/hotspot-1')) {
      return new Response(JSON.stringify({ status: 'success', message: 'Hotspot deleted' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ status: 'error', message: 'not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const settings = {
      radboox: {
        mode: 'web',
        baseUrl: 'https://my.radboox.test',
        apiBaseUrl: 'https://ssr.radboox-radius-write.test',
        loginPath: '/auth/web/login'
      }
    };
    const login = {
      username: 'radboox-admin',
      password: 'login-pass',
      mode: 'web',
      forceSession: true,
      cache: false
    };

    const createdPpp = await createRadiusPppDhcpUser(settings, {
      ...login,
      type: 'PPPoE',
      radiusUsername: 'baru@fake.net',
      radiusPassword: 'radius-pass',
      profile: '20M',
      nas: '10.10.10.1'
    });
    const updatedPpp = await updateRadiusPppDhcpUser(settings, {
      ...login,
      id: 'ppp-1',
      type: 'PPPoE',
      radiusUsername: 'edit@fake.net',
      profile: '20M'
    });
    const deletedPpp = await deleteRadiusPppDhcpUser(settings, {
      ...login,
      id: 'ppp-1',
      radiusUsername: 'edit@fake.net'
    });
    const createdHotspot = await createRadiusHotspotUser(settings, {
      ...login,
      radiusUsername: 'voucher01',
      radiusPassword: 'voucher-pass',
      profile: 'Voucher 1 Hari',
      routerNas: '10.10.10.1'
    });
    const updatedHotspot = await updateRadiusHotspotUser(settings, {
      ...login,
      id: 'hotspot-1',
      radiusUsername: 'voucher01',
      profile: 'Voucher 2 Hari',
      routerNas: '10.10.10.1'
    });
    const deletedHotspot = await deleteRadiusHotspotUser(settings, {
      ...login,
      id: 'hotspot-1',
      radiusUsername: 'voucher01'
    });

    assert.equal(createdPpp.ok, true);
    assert.equal(updatedPpp.message, 'PPP updated');
    assert.equal(deletedPpp.ok, true);
    assert.equal(createdHotspot.ok, true);
    assert.equal(updatedHotspot.message, 'Hotspot updated');
    assert.equal(deletedHotspot.ok, true);
    assert.ok(calls.some((call) => call.href.endsWith('/api-v1/radius/ppp/users') && call.method === 'POST'));
    assert.ok(calls.some((call) => call.href.endsWith('/api-v1/radius/hotspot/users/hotspot-1') && call.method === 'DELETE'));
  } finally {
    global.fetch = originalFetch;
  }
});

test('parses simple HTML table rows for web-login mode', () => {
  const tables = parseHtmlTables(`
    <table>
      <tr><th>Username</th><th>Nama</th></tr>
      <tr><td>udin@kampung.net</td><td>Udin</td></tr>
    </table>
  `);

  assert.equal(tables.length, 1);
  assert.equal(tables[0][0].username, 'udin@kampung.net');
  assert.equal(tables[0][0].nama, 'Udin');
});

test('settings include configurable default logo', () => {
  const data = createDefaultStore();
  assert.equal(data.settings.logoUrl, '/fakenet-logo.png');

  data.settings.logoUrl = 'https://cdn.example.test/logo.png';
  assert.equal(publicSettings(data.settings).logoUrl, 'https://cdn.example.test/logo.png');

  data.settings.logoUrl = 'data:image/png;base64,aGVsbG8=';
  assert.equal(publicSettings(data.settings).logoUrl, 'data:image/png;base64,aGVsbG8=');

  const legacy = ensureShape({ settings: { businessName: 'Legacy ISP' } });
  assert.equal(legacy.settings.logoUrl, '/fakenet-logo.png');
});

test('collector daily bonus uses default tier and ignores legacy percent fields', () => {
  const data = createDefaultStore();
  data.settings.collectorDailyBonusPercent = 10;
  data.settings.collectorDailyBonusAmount = 50000;
  data.payments.push({
    id: 'pay-collector-1',
    amount: 900000,
    paidAt: '2026-07-12',
    createdByUsername: 'collector1',
    createdByName: 'Collector Satu',
    createdByRole: 'collector'
  });

  const scope = serverInternals.dashboardCollectorScope(data, {
    username: 'collector1',
    name: 'Collector Satu',
    role: 'collector'
  }, '2026-07');

  assert.equal(scope.earning, 15000);
  assert.equal(scope.fixedDailyAmount, 0);
  assert.equal(scope.activeDays, 1);
  assert.equal(scope.qualifiedDays, 1);
  assert.equal(scope.bonusEnabled, true);

  data.settings.collectorDailyBonusEnabled = false;
  const disabledScope = serverInternals.dashboardCollectorScope(data, {
    username: 'collector1',
    name: 'Collector Satu',
    role: 'collector'
  }, '2026-07');
  assert.equal(disabledScope.earning, 0);
  assert.equal(disabledScope.bonusEnabled, false);
});

test('rollback payment removes collector dashboard earnings', () => {
  const data = createDefaultStore();
  data.invoices.push({
    id: 'inv-collector-rollback',
    customerId: 'cus-collector',
    customerName: 'Pelanggan Collector',
    period: '2026-07',
    amount: 900000,
    status: 'pending',
    dueDate: '2026-07-20'
  });
  const collector = {
    username: 'collector1',
    name: 'Collector Satu',
    role: 'collector'
  };

  markInvoicePaid(data, 'inv-collector-rollback', {
    amount: 900000,
    paidAt: '2026-07-12',
    paymentMethod: 'Tunai',
    actorName: collector.name,
    actorUsername: collector.username,
    actorRole: collector.role
  });

  const paidScope = serverInternals.dashboardCollectorScope(data, collector, '2026-07');
  assert.equal(paidScope.earning, 15000);
  assert.equal(paidScope.transactionCount, 1);
  assert.equal(summarize(data, '2026-07').invoicePaidRevenue, 900000);

  markInvoiceUnpaid(data, 'inv-collector-rollback');

  const rollbackScope = serverInternals.dashboardCollectorScope(data, collector, '2026-07');
  assert.equal(data.payments.length, 1);
  assert.equal(data.payments[0].status, 'void');
  assert.equal(paymentIsActive(data.payments[0]), false);
  assert.equal(rollbackScope.earning, 0);
  assert.equal(rollbackScope.transactionCount, 0);
  assert.equal(rollbackScope.activeDays, 0);
  assert.equal(summarize(data, '2026-07').invoicePaidRevenue, 0);

  data.payments[0].status = '';
  const legacyRollbackScope = serverInternals.dashboardCollectorScope(data, collector, '2026-07');
  assert.equal(paymentIsActive(data.payments[0]), true);
  assert.equal(legacyRollbackScope.earning, 0);
  assert.equal(legacyRollbackScope.transactionCount, 0);
});

test('online payment cannot be rolled back manually', () => {
  const data = createDefaultStore();
  data.invoices.push({
    id: 'inv-online-locked',
    customerId: 'cus-online-locked',
    customerName: 'Pelanggan Online',
    period: '2026-07',
    amount: 155000,
    status: 'pending',
    dueDate: '2026-07-20'
  });

  markInvoicePaid(data, 'inv-online-locked', {
    amount: 155000,
    paidAt: '2026-07-20',
    paymentMethod: 'QRIS',
    paymentCategory: 'online',
    provider: 'tripay',
    actorUsername: 'payment-gateway'
  });

  assert.throws(
    () => markInvoiceUnpaid(data, 'inv-online-locked'),
    /Pembayaran online dikunci/
  );
  assert.equal(data.invoices[0].status, 'paid');
  assert.equal(data.payments[0].status, 'paid');
  assert.equal(paymentIsActive(data.payments[0]), true);
});

test('paying the same invoice twice stays idempotent and preserves the first actor', () => {
  const data = createDefaultStore();
  data.invoices.push({
    id: 'inv-idempotent-pay',
    customerId: 'cus-idempotent-pay',
    customerName: 'Pelanggan Idempoten',
    period: '2026-07',
    amount: 150000,
    status: 'pending',
    dueDate: '2026-07-20'
  });

  markInvoicePaid(data, 'inv-idempotent-pay', {
    paidAt: '2026-07-19T10:00:00+08:00',
    paymentMethod: 'Tunai',
    actorName: 'Wahyudi',
    actorUsername: 'yudi31385',
    actorRole: 'collector'
  });
  markInvoicePaid(data, 'inv-idempotent-pay', {
    paidAt: '2026-07-19T10:05:00+08:00',
    paymentMethod: 'Transfer',
    actorName: 'Admin',
    actorUsername: 'admin',
    actorRole: 'admin'
  });

  const payments = data.payments.filter((payment) => payment.invoiceId === 'inv-idempotent-pay' && paymentIsActive(payment));
  assert.equal(payments.length, 1);
  assert.equal(payments[0].createdByUsername, 'yudi31385');
  assert.equal(data.invoices[0].paymentMethod, 'Tunai');
  assert.equal(data.activity.filter((item) => item.meta?.action === 'invoice-paid').length, 1);
});

test('billing revision changes when another account pays an invoice', () => {
  const data = createDefaultStore();
  data.customers.push({ id: 'cus-shared-payment', name: 'Herdin', status: 'active' });
  data.invoices.push({
    id: 'inv-shared-payment',
    customerId: 'cus-shared-payment',
    customerName: 'Herdin',
    period: '2026-07',
    amount: 150000,
    status: 'pending',
    dueDate: '2026-07-20'
  });

  const before = serverInternals.localBillingRevision(data, '2026-07');
  markInvoicePaid(data, 'inv-shared-payment', {
    paidAt: '2026-07-19T10:00:00+08:00',
    paymentMethod: 'Tunai',
    actorName: 'Wahyudi',
    actorUsername: 'yudi31385',
    actorRole: 'collector'
  });
  const after = serverInternals.localBillingRevision(data, '2026-07');

  assert.notEqual(after, before);
});

test('collector reports are scoped to own collected payments', () => {
  const data = createDefaultStore();
  const collector = {
    username: 'collector1',
    name: 'Collector Satu',
    role: 'collector'
  };
  data.customers.push(
    { id: 'cus-collector-a', name: 'Pelanggan A', username: 'pelanggan-a', site: 'NAS A' },
    { id: 'cus-collector-b', name: 'Pelanggan B', username: 'pelanggan-b', site: 'NAS B' },
    { id: 'cus-due-only', name: 'Pelanggan Tempo', username: 'tempo-only', site: 'NAS A' }
  );
  data.invoices.push(
    {
      id: 'inv-collector-a',
      customerId: 'cus-collector-a',
      customerName: 'Pelanggan A',
      period: '2026-07',
      amount: 100000,
      status: 'pending',
      dueDate: '2026-07-12'
    },
    {
      id: 'inv-collector-b',
      customerId: 'cus-collector-b',
      customerName: 'Pelanggan B',
      period: '2026-07',
      amount: 150000,
      status: 'pending',
      dueDate: '2026-07-12'
    },
    {
      id: 'inv-due-only',
      customerId: 'cus-due-only',
      customerName: 'Pelanggan Tempo',
      period: '2026-07',
      amount: 200000,
      status: 'pending',
      dueDate: '2026-07-12'
    }
  );
  data.expenses.push({
    id: 'expense-global',
    date: '2026-07-12',
    amount: 50000,
    paymentMethod: 'Tunai'
  });

  markInvoicePaid(data, 'inv-collector-a', {
    amount: 100000,
    paidAt: '2026-07-12T09:00:00+08:00',
    paymentMethod: 'Tunai',
    actorName: collector.name,
    actorUsername: collector.username,
    actorRole: collector.role
  });
  markInvoicePaid(data, 'inv-collector-b', {
    amount: 150000,
    paidAt: '2026-07-12T10:00:00+08:00',
    paymentMethod: 'Transfer',
    actorName: 'Collector Dua',
    actorUsername: 'collector2',
    actorRole: 'collector'
  });

  const scopedPayments = serverInternals.collectorReportPayments(data, collector);
  assert.equal(scopedPayments.length, 1);
  assert.equal(scopedPayments[0].invoiceId, 'inv-collector-a');

  const dailyReport = serverInternals.localDailyReport(data, '2026-07-12', {
    payments: scopedPayments,
    includeDueInvoices: false
  });
  assert.equal(dailyReport.transactionCount, 1);
  assert.equal(dailyReport.totalIncome, 100000);
  assert.equal(dailyReport.transactions[0].invoiceId, 'inv-collector-a');
  assert.equal(dailyReport.transactions.some((item) => item.invoiceId === 'inv-collector-b'), false);
  assert.equal(dailyReport.transactions.some((item) => item.invoiceId === 'inv-due-only'), false);

  const monthlyRows = serverInternals.monthlyBillingDailyRows(data, '2026-07', {
    payments: scopedPayments,
    includeExpenses: false
  });
  const row = monthlyRows.find((item) => item.date === '2026-07-12');
  assert.equal(row.incomeCash, 100000);
  assert.equal(row.incomeTransfer, 0);
  assert.equal(row.expenseCash, 0);
  assert.equal(row.incomeTotal, 100000);
});

test('daily billing report only contains completed payments by default', () => {
  const data = createDefaultStore();
  data.customers.push(
    { id: 'cus-daily-paid', name: 'Pelanggan Lunas', username: 'paid@example.net' },
    { id: 'cus-daily-unpaid', name: 'Pelanggan Belum Bayar', username: 'unpaid@example.net' }
  );
  data.invoices.push(
    {
      id: 'inv-daily-paid',
      customerId: 'cus-daily-paid',
      customerName: 'Pelanggan Lunas',
      period: '2026-07',
      amount: 150000,
      status: 'pending',
      dueDate: '2026-07-18'
    },
    {
      id: 'inv-daily-unpaid',
      customerId: 'cus-daily-unpaid',
      customerName: 'Pelanggan Belum Bayar',
      period: '2026-07',
      amount: 200000,
      status: 'pending',
      dueDate: '2026-07-18'
    }
  );
  markInvoicePaid(data, 'inv-daily-paid', {
    amount: 155000,
    paidAt: '2026-07-18T09:00:00+08:00',
    paymentMethod: 'Online',
    paymentCategory: 'online'
  });

  const report = serverInternals.localDailyReport(data, '2026-07-18');

  assert.equal(report.transactionCount, 1);
  assert.equal(report.totalIncome, 155000);
  assert.equal(report.transactions[0].invoiceId, 'inv-daily-paid');
  assert.equal(report.transactions[0].amount, 155000);
  assert.equal(report.transactions[0].method, 'Online');
  assert.equal(report.transactions[0].paymentCategory, 'online');
  assert.equal(report.transactions.some((item) => item.invoiceId === 'inv-daily-unpaid'), false);
  assert.equal(report.transactions.some((item) => ['pending', 'overdue'].includes(item.status)), false);
});

test('online payments with Unix timestamps remain visible in daily and monthly reports', async () => {
  const data = createDefaultStore();
  data.customers.push({
    id: 'cus-sepri-regression',
    name: 'Sepri',
    username: 'sepri@example.net'
  });
  data.invoices.push({
    id: 'inv-sepri-regression',
    customerId: 'cus-sepri-regression',
    customerName: 'Sepri',
    period: '2026-07',
    amount: 150000,
    status: 'pending',
    dueDate: '2026-07-26'
  });
  const paidAt = Math.floor(Date.parse('2026-07-18T12:47:38.000Z') / 1000);
  markInvoicePaid(data, 'inv-sepri-regression', {
    amount: 155000,
    paidAt,
    paymentMethod: 'QRIS',
    paymentCategory: 'online',
    provider: 'tripay',
    actorUsername: 'payment-gateway'
  });

  const daily = serverInternals.localDailyReport(data, '2026-07-18');
  assert.equal(daily.transactionCount, 1);
  assert.equal(daily.transactions[0].customerName, 'Sepri');
  assert.equal(daily.transactions[0].method, 'QRIS');
  assert.equal(daily.transactions[0].paymentCategory, 'online');
  assert.equal(daily.transactions[0].paymentAt, '2026-07-18T12:47:38.000Z');
  assert.equal(daily.onlineIncome, 155000);

  const monthly = serverInternals.monthlyBillingDailyRows(data, '2026-07', { includeExpenses: false });
  const monthlyRow = monthly.find((row) => row.date === '2026-07-18');
  assert.equal(monthlyRow.incomeOnline, 155000);

  const dashboard = serverInternals.dashboardBillingSummary(data, '2026-07');
  assert.equal(dashboard.monthlyPaidCount, 1);
  assert.equal(dashboard.monthlyPaidAmount, 155000);
  assert.equal(dashboard.monthlyPaymentCount, 1);
  assert.equal(dashboard.monthlyPaymentAmount, 155000);

  const statistics = await serverInternals.reportStatisticsPayload(data, '2026-07');
  assert.equal(statistics.summary.onlineRevenueAmount, 155000);
});

test('local billing reports use the NAS site name instead of its address', () => {
  const data = createDefaultStore();
  data.monitoringTargets.push({
    id: 'site-utama',
    name: 'SITE-UTAMA',
    location: 'Lokasi Site',
    host: '192.0.2.10',
    status: 'up',
    radius: { name: 'SITE-UTAMA', address: '192.0.2.10' }
  });
  data.customers.push({
    id: 'cus-site-label',
    name: 'Pelanggan Site',
    username: 'site@example.net',
    nas: 'SITE-UTAMA',
    site: 'Lokasi Site',
    siteName: 'Lokasi Site'
  });
  data.invoices.push({
    id: 'inv-site-label',
    customerId: 'cus-site-label',
    customerName: 'Pelanggan Site',
    period: '2026-07',
    amount: 150000,
    status: 'pending',
    dueDate: '2026-07-18'
  });
  markInvoicePaid(data, 'inv-site-label', {
    amount: 150000,
    paidAt: '2026-07-18T09:00:00+08:00',
    paymentMethod: 'Tunai'
  });

  const site = serverInternals.localBillingSite(data, data.customers[0], data.invoices[0]);
  const report = serverInternals.localDailyReport(data, '2026-07-18');

  assert.deepEqual(site, { id: 'site-utama', name: 'SITE-UTAMA', location: 'Lokasi Site' });
  assert.equal(report.transactions[0].siteId, 'site-utama');
  assert.equal(report.transactions[0].siteName, 'SITE-UTAMA');
});

test('daily billing report includes migrated payments without an invoice relation', () => {
  const data = createDefaultStore();
  data.payments.push({
    id: 'pay-migrated-orphan',
    invoiceId: '',
    customerId: '',
    sourceInvoiceNo: '009889',
    customerName: 'Pelanggan Migrasi',
    description: 'Payment #009889 - Pelanggan Migrasi',
    amount: 75000,
    paidAt: '2026-07-15T17:40:08+08:00',
    method: 'Cash',
    status: 'paid',
    migrationSource: 'radboox'
  });

  const report = serverInternals.localDailyReport(data, '2026-07-15');

  assert.equal(report.transactionCount, 1);
  assert.equal(report.totalIncome, 75000);
  assert.equal(report.transactions[0].status, 'paid');
  assert.equal(report.transactions[0].legacyInvoiceNo, '009889');
  assert.equal(report.transactions[0].customerName, 'Pelanggan Migrasi');
});

test('dashboard monthly invoice counts issued invoices while unpaid includes collectible arrears', () => {
  const data = createDefaultStore();
  data.invoices.push(
    {
      id: 'inv-issued-june',
      period: '2026-06',
      coveredPeriods: ['2026-06', '2026-07'],
      amount: 150000,
      status: 'pending'
    },
    {
      id: 'inv-issued-july',
      period: '2026-07',
      coveredPeriods: ['2026-07'],
      amount: 200000,
      status: 'pending'
    },
    {
      id: 'inv-issued-august-in-july',
      period: '2026-08',
      coveredPeriods: ['2026-08'],
      amount: 250000,
      status: 'pending',
      createdAt: '2026-07-29T06:00:00.000Z',
      dueDate: '2026-08-01'
    },
    {
      id: 'inv-old-overdue',
      period: '2026-06',
      coveredPeriods: ['2026-06'],
      amount: 120000,
      status: 'pending',
      createdAt: '2026-06-01T06:00:00.000Z',
      dueDate: '2000-01-01'
    }
  );
  markInvoicePaid(data, 'inv-issued-june', {
    amount: 155000,
    paidAt: '2026-07-18T09:00:00+08:00',
    paymentMethod: 'Online',
    paymentCategory: 'online'
  });

  const summary = serverInternals.dashboardBillingSummary(data, '2026-07');

  assert.equal(summary.monthlyInvoiceCount, 2);
  assert.equal(summary.monthlyInvoiceAmount, 450000);
  assert.equal(summary.dashboardInvoiceCount, 2);
  assert.equal(summary.dashboardInvoiceAmount, 450000);
  assert.equal(summary.totalUnpaidCount, 2);
  assert.equal(summary.totalUnpaidAmount, 320000);
  assert.equal(summary.overdueCount, 1);
  assert.equal(summary.monthlyPaidCount, 0);
  assert.equal(summary.monthlyPaidAmount, 0);
  assert.equal(summary.monthlyPaymentCount, 1);
  assert.equal(summary.monthlyPaymentAmount, 155000);
});

test('report payment channels separate cash, manual transfer, and online settlement', async () => {
  const data = createDefaultStore();
  data.invoices.push(
    { id: 'inv-channel-cash', amount: 100000, status: 'pending', period: '2026-07' },
    { id: 'inv-channel-transfer', amount: 200000, status: 'pending', period: '2026-07' },
    { id: 'inv-channel-online', amount: 300000, status: 'pending', period: '2026-07' }
  );
  markInvoicePaid(data, 'inv-channel-cash', {
    amount: 100000,
    paidAt: '2026-07-13T08:00:00+08:00',
    paymentMethod: 'Tunai'
  });
  markInvoicePaid(data, 'inv-channel-transfer', {
    amount: 200000,
    paidAt: '2026-07-13T09:00:00+08:00',
    paymentMethod: 'Transfer Bank'
  });
  markInvoicePaid(data, 'inv-channel-online', {
    amount: 300000,
    paidAt: '2026-07-13T10:00:00+08:00',
    paymentMethod: 'BRIVA',
    paymentCategory: 'online',
    actorUsername: 'payment-gateway'
  });

  assert.equal(serverInternals.paymentCategoryForRecord({}, 'Tunai'), 'cash');
  assert.equal(serverInternals.paymentCategoryForRecord({}, 'Transfer Bank'), 'transfer');
  assert.equal(serverInternals.paymentCategoryForRecord({}, 'QRIS'), 'online');
  assert.equal(serverInternals.paymentCategoryForRecord({ source: 'generated' }, 'First Online'), 'cash');
  assert.equal(serverInternals.paymentCategoryForRecord({ createdByUsername: 'payment-gateway' }, 'Transfer'), 'online');
  assert.equal(data.payments.find((payment) => payment.invoiceId === 'inv-channel-online').paymentCategory, 'online');

  const dailyReport = serverInternals.localDailyReport(data, '2026-07-13', { includeDueInvoices: false });
  assert.equal(dailyReport.cashIncome, 100000);
  assert.equal(dailyReport.transferIncome, 200000);
  assert.equal(dailyReport.onlineIncome, 300000);
  assert.equal(dailyReport.totalIncome, 600000);

  const billingRows = serverInternals.monthlyBillingDailyRows(data, '2026-07', { includeExpenses: false });
  const billingRow = billingRows.find((row) => row.date === '2026-07-13');
  assert.equal(billingRow.incomeCash, 100000);
  assert.equal(billingRow.incomeTransfer, 200000);
  assert.equal(billingRow.incomeOnline, 300000);
  assert.equal(billingRow.incomeTotal, 600000);

  const voucherRows = serverInternals.monthlyVoucherDailyRows(data, '2026-07', [
    { date: '2026-07-13', amount: 5000, paymentMethod: 'First Online', source: 'generated' },
    { date: '2026-07-13', amount: 6000, paymentMethod: 'Transfer', source: 'manual', paymentCategory: 'transfer' },
    { date: '2026-07-13', amount: 7000, paymentMethod: 'QRIS', source: 'online', paymentProvider: 'tripay' }
  ]);
  const voucherRow = voucherRows.find((row) => row.date === '2026-07-13');
  assert.equal(voucherRow.cashAmount, 5000);
  assert.equal(voucherRow.transferAmount, 6000);
  assert.equal(voucherRow.onlineAmount, 7000);

  const statistics = await serverInternals.reportStatisticsPayload(data, '2026-07');
  assert.equal(statistics.summary.cashRevenueAmount, 100000);
  assert.equal(statistics.summary.transferRevenueAmount, 200000);
  assert.equal(statistics.summary.onlineRevenueAmount, 300000);
});

test('hotspot voucher templates have editable local default rows', () => {
  const data = createDefaultStore();
  const rows = serverInternals.radiusTemplateRowsLocal(data);

  assert.deepEqual(rows.map((row) => row.id), ['default', 'thermal', 'small']);
  assert.equal(rows.every((row) => row.editable), true);
  assert.equal(rows.find((row) => row.id === 'default').active, true);
  assert.equal(rows.find((row) => row.id === 'thermal').layout, 'thermal');
  assert.equal(rows.find((row) => row.id === 'small').layout, 'small');
});

test('reseller voucher visibility only allows own generated hotspot vouchers', () => {
  const user = { username: 'reseller1', name: 'Reseller Satu', role: 'reseller_voucher' };

  assert.equal(serverInternals.resellerHotspotVoucherRowVisible({
    username: 'voucher-own',
    createdByUsername: 'reseller1'
  }, user), true);
  assert.equal(serverInternals.resellerHotspotVoucherRowVisible({
    username: 'voucher-other',
    createdByUsername: 'admin'
  }, user), false);
  assert.equal(serverInternals.resellerHotspotVoucherRowVisible({
    username: 'voucher-online',
    createdByUsername: 'reseller1',
    onlineOrderId: 'order-1'
  }, user), false);

  const lockedUser = { ...user, lockedNasId: 'nas-site-1' };
  assert.equal(serverInternals.resellerHotspotVoucherRowVisible({
    username: 'voucher-locked',
    createdByUsername: 'reseller1',
    nasId: 'nas-site-1'
  }, lockedUser), true);
  assert.equal(serverInternals.resellerHotspotVoucherRowVisible({
    username: 'voucher-other-nas',
    createdByUsername: 'reseller1',
    nasId: 'nas-site-2'
  }, lockedUser), false);

  const multiNasUser = { ...user, lockedNasIds: ['nas-site-1', 'nas-site-2'] };
  assert.equal(serverInternals.resellerHotspotVoucherRowVisible({
    username: 'voucher-second-site',
    createdByUsername: 'reseller1',
    nasId: 'nas-site-2'
  }, multiNasUser), true);
  assert.equal(serverInternals.resellerHotspotVoucherRowVisible({
    username: 'voucher-outside-target',
    createdByUsername: 'reseller1',
    nasId: 'nas-site-3'
  }, multiNasUser), false);
});

test('technician hotspot write scope only accepts manual free users', () => {
  assert.equal(serverInternals.hotspotFreeUserWritable({
    serviceType: 'hotspot',
    username: 'free-user',
    paymentStatus: 'free'
  }), true);
  assert.equal(serverInternals.hotspotFreeUserWritable({
    serviceType: 'hotspot',
    username: 'paid-user',
    paymentStatus: 'paid'
  }), false);
  assert.equal(serverInternals.hotspotFreeUserWritable({
    serviceType: 'hotspot',
    username: 'generated-free',
    paymentStatus: 'free',
    voucherBatchId: 'batch-1'
  }), false);
  assert.equal(serverInternals.hotspotFreeUserWritable({
    serviceType: 'hotspot',
    username: 'online-free',
    paymentStatus: 'free',
    onlineOrderId: 'order-1'
  }), false);
  assert.equal(serverInternals.hotspotFreeUserWritable({
    serviceType: 'hotspot',
    username: 'reseller-free',
    paymentStatus: 'free',
    createdByRole: 'reseller_voucher'
  }), false);
});

test('reseller NAS lock only shows hotspot profiles for the locked NAS or All', async () => {
  const data = createDefaultStore();
  data.monitoringTargets.push(
    { id: 'nas-site-1', name: 'SITE-1', host: '10.0.0.1', radius: { enabled: true, name: 'SITE-1', address: '10.0.0.1' } },
    { id: 'nas-site-2', name: 'SITE-2', host: '10.0.0.2', radius: { enabled: true, name: 'SITE-2', address: '10.0.0.2' } }
  );
  data.radiusProfiles.push(
    {
      id: 'profile-all',
      serviceType: 'hotspot',
      name: 'V-All',
      price: 3000,
      active: true
    },
    {
      id: 'profile-site-1',
      serviceType: 'hotspot',
      name: 'V-Site-1',
      price: 3000,
      active: true
    },
    {
      id: 'profile-site-2',
      serviceType: 'hotspot',
      name: 'V-Site-2',
      price: 3000,
      active: true
    }
  );
  data.settings.hotspotVoucherOnline.packages = {
    'profile-site-1': { enabled: true, nasId: 'nas-site-1' },
    'profile-site-2': { enabled: true, nasId: 'nas-site-2' }
  };

  const payload = await serverInternals.radiusPayloadLocal(data, 'hotspot', {
    tab: 'profiles',
    nas: 'nas-site-1',
    viewer: {
      username: 'anduy',
      name: 'anduy',
      role: 'reseller_voucher',
      lockedNasId: 'nas-site-1'
    }
  });

  assert.deepEqual(payload.rows.map((row) => row.name), ['V-All', 'V-Site-1']);

  const multiPayload = await serverInternals.radiusPayloadLocal(data, 'hotspot', {
    tab: 'profiles',
    viewer: {
      username: 'anduy',
      name: 'anduy',
      role: 'reseller_voucher',
      lockedNasIds: ['nas-site-1', 'nas-site-2']
    }
  });
  assert.deepEqual(multiPayload.rows.map((row) => row.name), ['V-All', 'V-Site-1', 'V-Site-2']);

  const selected = serverInternals.applyResellerVoucherNasLock(data, {
    nasId: 'nas-site-2'
  }, {
    username: 'anduy',
    role: 'reseller_voucher',
    lockedNasIds: ['nas-site-1', 'nas-site-2']
  });
  assert.equal(selected.nasId, 'nas-site-2');
  const managedUser = serverInternals.prepareManagedUserPayload(data, {
    role: 'reseller_voucher',
    lockedNasIds: ['nas-site-1', 'nas-site-2']
  });
  assert.deepEqual(managedUser.lockedNasIds, ['nas-site-1', 'nas-site-2']);
  const reducedManagedUser = serverInternals.prepareManagedUserPayload(data, {
    role: 'reseller_voucher',
    lockedNasIds: ['nas-site-2']
  }, {
    role: 'reseller_voucher',
    lockedNasId: 'nas-site-1',
    lockedNasIds: ['nas-site-1', 'nas-site-2']
  });
  assert.deepEqual(reducedManagedUser.lockedNasIds, ['nas-site-2']);
  assert.throws(() => serverInternals.applyResellerVoucherNasLock(data, {
    nasId: 'nas-outside'
  }, {
    username: 'anduy',
    role: 'reseller_voucher',
    lockedNasIds: ['nas-site-1', 'nas-site-2']
  }), /tidak termasuk target reseller/i);
});

test('managed user NAS assignment replaces the previous selection exactly', () => {
  const data = createDefaultStore();
  ensureDefaultUsers(data);
  const collector = createUser(data, {
    username: 'collector-nas-test',
    password: 'Password123!',
    name: 'Collector NAS Test',
    role: 'collector',
    lockedNasIds: ['nas-site-1', 'nas-site-2'],
    lockedNasName: 'SITE-1, SITE-2',
    lockedNasNames: 'SITE-1, SITE-2'
  });

  const reduced = updateUser(data, collector.id, {
    role: 'collector',
    lockedNasIds: ['nas-site-2'],
    lockedNasName: 'SITE-2',
    lockedNasNames: 'SITE-2'
  });
  assert.deepEqual(reduced.lockedNasIds, ['nas-site-2']);
  assert.equal(reduced.lockedNasId, 'nas-site-2');
  assert.equal(reduced.lockedNasNames, 'SITE-2');
});

test('radius PPP-DHCP and Hotspot users are sorted by newest created date first', async () => {
  const data = createDefaultStore();
  data.radiusUsers = [
    { id: 'ppp-old', serviceType: 'pppoe', username: 'ppp-old', status: 'active', createdAt: '2026-07-01T08:00:00.000Z' },
    { id: 'ppp-new', serviceType: 'pppoe', username: 'ppp-new', status: 'active', createdAt: '2026-07-20T08:00:00.000Z' },
    { id: 'hot-old', serviceType: 'hotspot', username: 'hot-old', status: 'active', createdAt: '2026-07-02T08:00:00.000Z' },
    { id: 'hot-new', serviceType: 'hotspot', username: 'hot-new', status: 'active', createdAt: '2026-07-21T08:00:00.000Z' }
  ];

  const ppp = await serverInternals.radiusPayloadLocal(data, 'ppp-dhcp', { tab: 'users', page: 1, limit: 10 });
  const hotspot = await serverInternals.radiusPayloadLocal(data, 'hotspot', { tab: 'users', page: 1, limit: 10 });

  assert.deepEqual(ppp.rows.map((row) => row.username), ['ppp-new', 'ppp-old']);
  assert.deepEqual(hotspot.rows.map((row) => row.username), ['hot-new', 'hot-old']);
});

test('monitoring members are sorted by newest created date first', () => {
  const data = createDefaultStore();
  data.customers = [
    {
      id: 'member-old',
      code: '22000000001',
      username: 'pppoe-old',
      name: 'Alpha Old',
      status: 'active',
      paymentType: 'postpaid',
      billingPeriod: 'cycle',
      activeDate: '2026-07-01',
      createdAt: '2026-07-01T08:00:00.000Z'
    },
    {
      id: 'member-new',
      code: '22000000002',
      username: 'pppoe-new',
      name: 'Zeta New',
      status: 'active',
      paymentType: 'postpaid',
      billingPeriod: 'cycle',
      activeDate: '2026-07-02',
      createdAt: '2026-07-20T08:00:00.000Z'
    },
    {
      id: 'member-fallback',
      code: '22000000003',
      username: 'pppoe-fallback',
      name: 'Beta Fallback',
      status: 'active',
      paymentType: 'postpaid',
      billingPeriod: 'cycle',
      activeDate: '2026-07-18'
    }
  ];
  data.radiusUsers = [
    { id: 'user-old', customerId: 'member-old', serviceType: 'pppoe', username: 'pppoe-old', status: 'active', createdAt: '2026-07-01T08:00:00.000Z' },
    { id: 'user-new', customerId: 'member-new', serviceType: 'pppoe', username: 'pppoe-new', status: 'active', createdAt: '2026-07-20T08:00:00.000Z' },
    { id: 'user-fallback', customerId: 'member-fallback', serviceType: 'pppoe', username: 'pppoe-fallback', status: 'active', createdAt: '2026-07-18T08:00:00.000Z' }
  ];

  const result = serverInternals.localMonitoringMemberRows(data, {});
  const az = serverInternals.localMonitoringMemberRows(data, { sort: 'az' });

  assert.deepEqual(result.members.map((member) => member.username), ['pppoe-new', 'pppoe-fallback', 'pppoe-old']);
  assert.deepEqual(az.members.map((member) => member.fullName), ['Alpha Old', 'Beta Fallback', 'Zeta New']);
});

test('member data validation requires name, address, location and house photo, never KTP', () => {
  const completeCustomer = {
    id: 'member-complete',
    username: 'member-complete',
    name: 'Pelanggan Lengkap',
    ktpName: 'PELANGGAN LENGKAP',
    ktp: '6472041309960005',
    address: 'Jalan Pelanggan No. 1',
    latitude: '-0.5021',
    longitude: '117.1536',
    housePhotoUrl: '/uploads/member-house/rumah.webp',
    ktpPhoto: {
      id: 'ktp-member-1',
      file: 'ktp-member-1.fnbktp',
      mime: 'image/webp'
    }
  };
  const complete = serverInternals.memberDataValidation(completeCustomer);
  assert.equal(complete.valid, true);
  assert.deepEqual(Object.values(complete.checks), [true, true, true, true]);
  const withoutKtp=serverInternals.memberDataValidation({...completeCustomer,ktpName:'',ktp:'',ktpPhoto:null});
  assert.equal(withoutKtp.valid,true);
  assert.deepEqual(Object.keys(withoutKtp.checks),['name','address','location','housePhoto']);

  const withoutKtpPhoto = serverInternals.memberDataValidation({
    ...completeCustomer,
    ktpPhoto: null
  });
  assert.equal(withoutKtpPhoto.valid, true);
  assert.equal(Object.prototype.hasOwnProperty.call(withoutKtpPhoto.checks, 'ktpPhoto'), false);

  const incomplete = serverInternals.memberDataValidation({
    name: 'Pelanggan Belum Lengkap',
    ktpName: '',
    ktp: '647204130996000',
    address: 'Jalan Pelanggan No. 2',
    latitude: '0.0',
    longitude: '0.0'
  });
  assert.equal(incomplete.valid, false);
  assert.equal(Object.hasOwn(incomplete.checks,'ktpName'), false);
  assert.equal(Object.hasOwn(incomplete.checks,'ktpNumber'), false);
  assert.equal(incomplete.checks.location, false);
  assert.equal(incomplete.checks.housePhoto, false);
  assert.equal(Object.prototype.hasOwnProperty.call(incomplete.checks, 'ktpPhoto'), false);

  const data = createDefaultStore();
  data.customers = [completeCustomer, {
    id: 'member-incomplete',
    username: 'member-incomplete',
    name: 'Pelanggan Belum Lengkap',
    ktpName: '',
    ktp: '647204130996000',
    address: 'Jalan Pelanggan No. 2',
    latitude: '0.0',
    longitude: '0.0'
  }];
  assert.deepEqual(
    serverInternals.localMonitoringMemberRows(data, { search: 'data valid' }).members.map((member) => member.id),
    ['member-complete']
  );
  assert.deepEqual(
    serverInternals.localMonitoringMemberRows(data, { search: 'belum valid' }).members.map((member) => member.id),
    ['member-incomplete']
  );
});

test('finance recap includes paid vouchers and splits multi-item categories', async () => {
  const data = createDefaultStore();
  data.invoices = [{
    id: 'invoice-recap-1',
    customerId: 'customer-recap-1',
    customerName: 'Pelanggan Rekap',
    username: 'rekap@example.net',
    status: 'paid',
    amount: 100000,
    period: '2026-08',
    paidAt: '2026-08-01T01:00:00.000Z',
    updatedAt: '2026-08-01T01:00:00.000Z'
  }];
  data.payments = [{
    id: 'payment-recap-1',
    invoiceId: 'invoice-recap-1',
    customerId: 'customer-recap-1',
    amount: 100000,
    method: 'Tunai',
    status: 'paid',
    paidAt: '2026-08-01T01:00:00.000Z',
    createdAt: '2026-08-01T01:00:00.000Z'
  }];
  data.hotspotVoucherOrders = [{
    id: 'voucher-recap-1',
    reference: 'VO-RECAP-1',
    status: 'paid',
    paymentStatus: 'paid',
    source: 'online',
    buyerName: 'Pembeli Voucher',
    amount: 10000,
    quantity: 1,
    paymentMethod: 'QRIS',
    paidAt: '2026-08-01T02:00:00.000Z',
    createdAt: '2026-08-01T02:00:00.000Z',
    vouchers: [{ id: 'voucher-user-1', username: 'VOUCHER1', password: 'VOUCHER1' }]
  }];
  data.externalIncomes = [{
    id: 'income-recap-1',
    date: '2026-08-01',
    status: 'active',
    category: '2 kategori: Perangkat, Jasa',
    amount: 166500,
    subtotal: 150000,
    taxEnabled: true,
    taxAmount: 16500,
    paymentMethod: 'Transfer',
    items: [
      { id: 'income-line-1', category: 'Perangkat', quantity: 1, unitPrice: 100000, amount: 100000 },
      { id: 'income-line-2', category: 'Jasa', quantity: 1, unitPrice: 50000, amount: 50000 }
    ]
  }];
  data.expenses = [{
    id: 'expense-recap-1',
    date: '2026-08-01',
    category: '2 kategori: Gaji, Operasional',
    amount: 70000,
    items: [
      { id: 'expense-line-1', category: 'Gaji', quantity: 1, unitPrice: 50000, amount: 50000 },
      { id: 'expense-line-2', category: 'Operasional', quantity: 1, unitPrice: 20000, amount: 20000 }
    ]
  }];

  const result = await serverInternals.buildFinanceRecapPayload(data, '2026-08');
  const incomeGroups = Object.fromEntries(result.incomeGroups.map((row) => [row.category, row]));
  const expenseGroups = Object.fromEntries(result.expenseGroups.map((row) => [row.category, row]));

  assert.deepEqual(result.summary, {
    incomeCount: 3,
    incomeTotal: 276500,
    expenseCount: 1,
    expenseTotal: 70000,
    profit: 206500,
    cashCount: 1,
    cashAmount: 100000,
    transferCount: 1,
    transferAmount: 166500,
    onlineCount: 1,
    onlineAmount: 10000
  });
  assert.equal(incomeGroups['Tagihan Internet'].amount, 100000);
  assert.equal(incomeGroups['Voucher Hotspot'].amount, 10000);
  assert.equal(incomeGroups.Perangkat.amount, 100000);
  assert.equal(incomeGroups.Jasa.amount, 50000);
  assert.equal(incomeGroups.PPN.amount, 16500);
  assert.equal(expenseGroups.Gaji.amount, 50000);
  assert.equal(expenseGroups.Operasional.amount, 20000);
});

test('voucher report scopes reseller revenue and calculates commission', () => {
  const data = createDefaultStore();
  data.settings.voucherRevenueSharePercent = 20;
  data.users.push(
    { id: 'usr-anduy', username: 'anduy', name: 'Anduy', role: 'reseller_voucher' },
    { id: 'usr-other', username: 'other', name: 'Other Reseller', role: 'reseller_voucher' }
  );
  const orders = [
    {
      id: 'voucher-anduy',
      reference: 'V001',
      source: 'generated',
      amount: 10000,
      quantity: 2,
      createdByUsername: 'anduy',
      createdByName: 'Anduy',
      nasId: 'nas-1',
      nasName: 'NAS 1',
      profileName: 'V-3000',
      paymentMethod: 'Cash'
    },
    {
      id: 'voucher-other',
      reference: 'V002',
      source: 'generated',
      amount: 15000,
      quantity: 3,
      createdByUsername: 'other',
      createdByName: 'Other Reseller',
      nasId: 'nas-1',
      nasName: 'NAS 1',
      profileName: 'V-3000',
      paymentMethod: 'QRIS'
    }
  ];

  const scoped = serverInternals.filterVoucherReportOrders(data, orders, {}, data.users[0]);
  assert.equal(scoped.length, 1);
  assert.equal(scoped[0].reference, 'V001');
  assert.equal(scoped[0].commissionAmount, 2000);
  assert.equal(scoped[0].netAmount, 8000);

  const adminFiltered = serverInternals.filterVoucherReportOrders(data, orders, { reseller: 'other' }, { role: 'admin' });
  assert.equal(adminFiltered.length, 1);
  assert.equal(adminFiltered[0].reference, 'V002');
  assert.equal(adminFiltered[0].commissionAmount, 3000);
});

test('free hotspot vouchers are excluded from voucher reports and statistics', async () => {
  const data = createDefaultStore();
  const period = currentPeriod();
  data.radiusProfiles.push({
    id: 'profile-voucher-report',
    serviceType: 'hotspot',
    name: 'Voucher Report',
    price: 5000,
    active: true
  });
  data.radiusUsers.push(
    {
      id: 'voucher-free-manual',
      serviceType: 'hotspot',
      username: 'free-manual',
      profileId: 'profile-voucher-report',
      paymentStatus: 'free',
      amount: 0,
      createdAt: `${period}-06T08:00:00.000Z`
    },
    {
      id: 'voucher-paid-manual',
      serviceType: 'hotspot',
      username: 'paid-manual',
      profileId: 'profile-voucher-report',
      paymentStatus: 'paid',
      amount: 5000,
      paidAt: `${period}-07T08:00:00.000Z`,
      createdAt: `${period}-07T08:00:00.000Z`
    }
  );
  data.radiusVoucherRecords.push({
    id: 'voucher-free-record',
    serviceType: 'hotspot',
    username: 'free-record',
    profileId: 'profile-voucher-report',
    paymentStatus: 'free',
    amount: 0,
    createdAt: `${period}-08T08:00:00.000Z`
  });
  data.hotspotVoucherOrders.push({
    id: 'voucher-free-online',
    reference: 'FREE-ONLINE',
    status: 'paid',
    paymentStatus: 'free',
    amount: 0,
    quantity: 1,
    paidAt: `${period}-09T08:00:00.000Z`
  });

  const orders = await serverInternals.paidVoucherOrdersForReport(data, period);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].reference, 'paid-manual');

  const statistics = await serverInternals.reportStatisticsPayload(data, period);
  assert.equal(statistics.summary.voucherCount, 1);
  assert.equal(statistics.summary.voucherAmount, 5000);
});

test('migrated hotspot sales remain available in voucher reports without radius users', async () => {
  const data = createDefaultStore();
  data.hotspotVoucherSalesHistory.push({
    id: 'mkh-history-001',
    reference: 'voucher-lama-001',
    profileName: 'V-1Hari',
    packageLabel: 'V-1Hari',
    nasId: 'site-fake',
    nasName: 'FAKE.NET',
    quantity: 1,
    amount: 5000,
    status: 'paid',
    paymentStatus: 'paid',
    paymentMethod: 'Cash',
    source: 'mikhmon-import',
    paidAt: '2026-07-01T10:00:00+08:00'
  });

  const orders = await serverInternals.paidVoucherOrdersForReport(data, '2026-07', new Map());
  assert.equal(orders.length, 1);
  assert.equal(orders[0].reference, 'voucher-lama-001');
  assert.equal(orders[0].amount, 5000);
  const filtered = serverInternals.filterVoucherReportOrders(data, orders, {}, { role: 'admin' });
  assert.equal(filtered[0].sourceLabel, 'Migrasi');
  assert.equal(filtered[0].methodGroup, 'cash');
});

test('voucher reports normalize unix second paidAt and expose voucher usernames', async () => {
  const data = createDefaultStore();
  const paidAt = Math.floor(Date.parse('2026-07-19T16:12:39.000Z') / 1000);
  data.hotspotVoucherOrders.push({
    id: 'order-unix-paidat',
    reference: 'VO-20260720-002',
    status: 'paid',
    amount: 3000,
    quantity: 1,
    paymentMethod: 'QRIS',
    paidAt,
    createdAt: '2026-07-19T16:12:21.407Z',
    voucherUserIds: ['voucher-user-unix']
  });
  data.radiusUsers.push({
    id: 'voucher-user-unix',
    serviceType: 'hotspot',
    username: 'A1B2C3',
    onlineOrderId: 'order-unix-paidat',
    onlineOrderReference: 'VO-20260720-002'
  });

  const orders = await serverInternals.paidVoucherOrdersForReport(data, '2026-07', new Map());
  const order = serverInternals.filterVoucherReportOrders(data, orders, {}, { role: 'admin' })
    .find((row) => row.reference === 'VO-20260720-002');

  assert.equal(order.date, '2026-07-20');
  assert.equal(order.paidAt, '2026-07-19T16:12:39.000Z');
  assert.equal(order.voucherUsernames, 'A1B2C3');
  assert.equal(order.vouchers[0].username, 'A1B2C3');
});

test('online hotspot storefront filters packages by their assigned NAS', () => {
  const data = createDefaultStore();
  data.monitoringTargets.push(
    { id: 'site-fake', name: 'FAKE.NET', host: '10.0.0.1', hotspot: { loginUrl: 'http://login.fake.test/login' }, radius: { enabled: true, name: 'FAKE.NET', address: '10.0.0.1' } },
    { id: 'site-kampung', name: 'KAMPUNG.NET', host: '10.0.0.2', hotspot: { loginUrl: 'http://login.kampung.test/login' }, radius: { enabled: true, name: 'KAMPUNG.NET', address: '10.0.0.2' } }
  );
  data.radiusProfiles.push(
    { id: 'profile-fake', name: 'V-1Hari', serviceType: 'hotspot', price: 5000, validity: '1d', active: true },
    { id: 'profile-kampung', name: 'Voucher-5000', serviceType: 'hotspot', price: 5000, validity: '1d', active: true }
  );
  data.settings.hotspotVoucherOnline = serverInternals.sanitizeHotspotVoucherOnlineSettings({
    enabled: true,
    packages: {
      'profile-fake': { enabled: true, label: 'V-1Hari', nasId: 'site-fake' },
      'profile-kampung': { enabled: true, label: 'Voucher-5000', nasId: 'site-kampung' }
    }
  }, {}, data);

  const fake = serverInternals.publicHotspotVoucherStorefrontPayload(data, { nas: 'FAKE.NET' });
  const kampung = serverInternals.publicHotspotVoucherStorefrontPayload(data, { nas: 'KAMPUNG.NET' });
  const withoutSite = serverInternals.publicHotspotVoucherStorefrontPayload(data);
  assert.deepEqual(fake.packages.map((row) => row.id), ['profile-fake']);
  assert.deepEqual(kampung.packages.map((row) => row.id), ['profile-kampung']);
  assert.equal(fake.packages[0].nasId, 'site-fake');
  assert.equal(fake.loginUrl, 'http://login.fake.test/login');
  assert.equal(kampung.loginUrl, 'http://login.kampung.test/login');
  assert.equal(withoutSite.nasRequired, true);
  assert.equal(withoutSite.packages.length, 0);
  assert.deepEqual(withoutSite.sites.map((row) => row.name), ['FAKE.NET', 'KAMPUNG.NET']);
});

test('online hotspot order rejects missing or cross-site NAS context', () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.enabled = true;
  data.settings.hotspotVoucherOnline.enabled = true;
  data.settings.hotspotVoucherOnline.requireWhatsapp = false;
  data.monitoringTargets.push(
    { id: 'site-fake', name: 'FAKE.NET', host: '10.0.0.1', radius: { enabled: true, name: 'FAKE.NET', address: '10.0.0.1' } },
    { id: 'site-kampung', name: 'KAMPUNG.NET', host: '10.0.0.2', radius: { enabled: true, name: 'KAMPUNG.NET', address: '10.0.0.2' } }
  );
  data.radiusProfiles.push({
    id: 'profile-fake',
    name: 'V-1Hari',
    serviceType: 'hotspot',
    price: 5000,
    active: true
  });
  data.settings.hotspotVoucherOnline.packages = {
    'profile-fake': { enabled: true, label: 'V-1Hari', nasId: 'site-fake', maxPerOrder: 1 }
  };

  assert.throws(() => serverInternals.createHotspotVoucherOrder(data, {
    profileId: 'profile-fake',
    nasId: 'site-kampung'
  }), /tidak tersedia pada site/);
  assert.throws(() => serverInternals.createHotspotVoucherOrder(data, {
    profileId: 'profile-fake'
  }), /Pilih site hotspot/);

  const order = serverInternals.createHotspotVoucherOrder(data, {
    profileId: 'profile-fake',
    nasId: 'site-fake'
  });
  assert.equal(order.nasId, 'site-fake');
  assert.equal(order.nasName, 'FAKE.NET');
});

test('online voucher order only creates payment gateway transaction after paid', () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.enabled = true;
  data.settings.paymentGateway.provider = 'tripay';
  data.settings.hotspotVoucherOnline.enabled = true;
  data.settings.hotspotVoucherOnline.requireWhatsapp = false;
  data.monitoringTargets.push({
    id: 'site-voucher-online',
    name: 'SITE VOUCHER',
    host: '10.0.0.10',
    radius: { enabled: true, name: 'SITE VOUCHER', address: '10.0.0.10' }
  });
  data.radiusProfiles.push({
    id: 'profile-voucher-online',
    serviceType: 'hotspot',
    name: 'Voucher Online',
    price: 5000,
    active: true
  });
  data.settings.hotspotVoucherOnline.packages = {
    'profile-voucher-online': {
      enabled: true,
      label: 'Voucher Online',
      nasId: 'site-voucher-online',
      maxPerOrder: 5
    }
  };

  const order = serverInternals.createHotspotVoucherOrder(data, {
    profileId: 'profile-voucher-online',
    nasId: 'site-voucher-online',
    quantity: 2,
    buyerName: 'Pembeli Test'
  });

  assert.equal(order.status, 'pending');
  assert.equal(order.adminFee, 826);
  assert.equal(order.gatewayAmount, 10826);
  assert.equal(data.hotspotVoucherOrders.length, 1);
  assert.equal(data.paymentGatewayTransactions.length, 0);
  assert.equal(serverInternals.paymentGatewayReportPayload(data, {}).transactions.length, 0);
  const pendingRevision = serverInternals.hotspotVoucherRevision(data, { role: 'finance' });

  const fulfilled = serverInternals.fulfillHotspotVoucherOrder(data, order.id, {
    status: 'paid',
    paidAt: '2026-07-12T10:00:00.000Z',
    externalId: 'trx-paid-1'
  }, {
    username: 'payment-gateway',
    name: 'Payment Gateway'
  });

  assert.equal(fulfilled.vouchers.length, 2);
  assert.equal(data.paymentGatewayTransactions.length, 1);
  assert.equal(data.paymentGatewayTransactions[0].status, 'paid');
  assert.equal(data.paymentGatewayTransactions[0].reference, order.reference);
  assert.equal(data.paymentGatewayTransactions[0].amount, 10000);
  assert.equal(data.paymentGatewayTransactions[0].customerAmount, 10826);
  assert.equal(data.paymentGatewayTransactions[0].gatewayAmount, 10826);
  assert.equal(data.paymentGatewayTransactions[0].fee, 826);
  assert.equal(data.paymentGatewayTransactions[0].amountReceived, 10000);
  const paidRevision = serverInternals.hotspotVoucherRevision(data, { role: 'finance' });
  assert.notEqual(paidRevision, pendingRevision);

  const reused = serverInternals.fulfillHotspotVoucherOrder(data, order.reference, {
    status: 'paid',
    paidAt: '2026-07-12T10:01:00.000Z',
    externalId: 'trx-paid-duplicate-callback'
  }, {
    username: 'payment-gateway',
    name: 'Payment Gateway'
  });
  assert.equal(reused.reused, true);
  assert.equal(reused.vouchers.length, 2);
  assert.equal(data.radiusUsers.filter((user) => user.onlineOrderId === order.id).length, 2);
  assert.equal(data.paymentGatewayTransactions.filter((row) => row.voucherOrderId === order.id).length, 1);
  assert.equal(serverInternals.hotspotVoucherRevision(data, { role: 'finance' }), paidRevision);
});

test('Tripay voucher QRIS records package price while keeping provider settlement fee', async () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.enabled = true;
  data.settings.paymentGateway.provider = 'tripay';
  data.settings.hotspotVoucherOnline.enabled = true;
  data.settings.hotspotVoucherOnline.requireWhatsapp = false;
  data.monitoringTargets.push({
    id: 'site-voucher-qris',
    name: 'SITE QRIS',
    host: '10.0.0.20',
    radius: { enabled: true, name: 'SITE QRIS', address: '10.0.0.20' }
  });
  data.radiusProfiles.push({
    id: 'profile-voucher-qris',
    serviceType: 'hotspot',
    name: 'Voucher 2K',
    price: 2000,
    active: true
  });
  data.settings.hotspotVoucherOnline.packages = {
    'profile-voucher-qris': {
      enabled: true,
      label: 'Voucher 2K',
      nasId: 'site-voucher-qris',
      maxPerOrder: 1
    }
  };

  const order = serverInternals.createHotspotVoucherOrder(data, {
    profileId: 'profile-voucher-qris',
    nasId: 'site-voucher-qris',
    quantity: 1,
    buyerName: 'Pembeli QRIS'
  });

  assert.equal(order.amount, 2000);
  assert.equal(order.adminFee, 770);
  assert.equal(order.gatewayAmount, 2770);

  const result = serverInternals.fulfillPaymentGatewayCallback(data, {
    merchant_ref: order.reference,
    reference: 'T-VOUCHER-QRIS-1',
    status: 'PAID',
    amount: 2770,
    fee: 770,
    fee_merchant: 770,
    amount_received: 2000,
    payment_method: 'QRIS',
    paid_at: '2026-07-25T04:00:00.000Z'
  }, {
    username: 'payment-gateway',
    name: 'Payment Gateway'
  });

  assert.equal(result.status, 'paid');
  assert.equal(data.paymentGatewayTransactions.length, 1);
  assert.equal(data.paymentGatewayTransactions[0].amount, 2000);
  assert.equal(data.paymentGatewayTransactions[0].customerAmount, 2770);
  assert.equal(data.paymentGatewayTransactions[0].gatewayAmount, 2770);
  assert.equal(data.paymentGatewayTransactions[0].providerFee, 770);
  assert.equal(data.paymentGatewayTransactions[0].amountReceived, 2000);

  const orders = await serverInternals.paidVoucherOrdersForReport(data, '2026-07');
  assert.equal(orders.length, 1);
  assert.equal(orders[0].amount, 2000);
  const rows = serverInternals.monthlyVoucherDailyRows(data, '2026-07', orders);
  assert.equal(rows.find((row) => row.date === '2026-07-25').onlineAmount, 2000);
  const paymentReport = serverInternals.paymentGatewayReportPayload(data, { kind: 'hotspot-voucher' });
  assert.equal(paymentReport.transactions[0].amount, 2000);
  assert.equal(paymentReport.summary.paidAmount, 2000);
  assert.equal(paymentReport.summary.netReceivedAmount, 2000);
});

test('payment gateway report normalizes billing and voucher references without losing merchant fee', () => {
  const data = createDefaultStore();
  const paidAt = new Date().toISOString();
  data.customers.push({
    id: 'customer-agus',
    name: 'Agus Budi Utomo',
    username: 'agusbudiutomo@fake.net',
    packageName: 'Paket Bronze 10 Mbps'
  });
  data.invoices.push({
    id: 'invoice-agus',
    externalId: '010224',
    invoiceNo: '010224',
    customerId: 'customer-agus',
    customerName: 'Agus Budi Utomo',
    username: 'agusbudiutomo@fake.net',
    packageName: 'Internet : agusbudiutomo@fake.net - Paket Bronze 10 Mbps',
    amount: 150000,
    status: 'paid'
  });
  data.hotspotVoucherOrders.push({
    id: 'voucher-order-q',
    reference: 'VO-20260723-001',
    buyerName: 'q',
    packageLabel: 'V-12 Jam',
    amount: 3000,
    baseAmount: 3000
  });
  data.paymentGatewayTransactions.push(
    {
      id: 'pg-monthly',
      provider: 'tripay',
      transactionKind: 'monthly-package',
      reference: '010224',
      description: 'Paket Bulanan Internet : agusbudiutomo@fake.net - Paket Bronze 10 Mbps',
      amount: 155000,
      feeMerchant: 4250,
      amountReceived: 150750,
      status: 'paid',
      paidAt,
      createdAt: paidAt
    },
    {
      id: 'pg-voucher',
      provider: 'tripay',
      transactionKind: 'hotspot-voucher',
      reference: 'VO-20260723-001',
      voucherOrderId: 'voucher-order-q',
      customerName: 'q',
      amount: 3771,
      feeMerchant: 777,
      amountReceived: 2994,
      status: 'paid',
      paidAt,
      createdAt: paidAt
    }
  );

  const report = serverInternals.paymentGatewayReportPayload(data, {});
  const monthly = report.transactions.find((row) => row.id === 'pg-monthly');
  const voucher = report.transactions.find((row) => row.id === 'pg-voucher');
  assert.equal(monthly.description, 'Internet Bulanan: Agus Budi Utomo — Paket Bronze 10 Mbps');
  assert.equal(voucher.description, 'Voucher Hotspot: q — V-12 Jam');
  assert.equal(monthly.amount, 150000);
  assert.equal(voucher.amount, 3000);
  assert.equal(report.summary.paidAmount, 153000);
  assert.equal(report.summary.merchantFees, 5027);
  assert.equal(report.summary.netReceivedAmount, 153744);
  assert.equal(report.summary.clearingBalance, 153744);
  const monthlyReport = serverInternals.paymentGatewayReportPayload(data, { kind: 'monthly-package' });
  assert.equal(monthlyReport.summary.netReceivedAmount, 150750);
});

test('Tunai - Loket is grouped with manual transfer reports', () => {
  assert.equal(serverInternals.paymentCategoryForRecord({}, 'Tunai - Loket'), 'transfer');
});

test('hotspot summary keeps offline count scoped to usable hotspot vouchers', () => {
  const future = new Date(Date.now() + 86400000).toISOString();
  const past = new Date(Date.now() - 86400000).toISOString();
  const rows = [
    { username: 'available', status: 'active', sessionOnline: false },
    { username: 'running', status: 'active', voucherFirstOnlineAt: past, validUntil: future, sessionOnline: true },
    { username: 'unpaid-manual', status: 'active', paymentStatus: 'unpaid', sessionOnline: false },
    { username: 'expired', status: 'terminated', validUntil: past, voucherExpiredAt: past, sessionOnline: false },
    { username: 'disabled', status: 'terminated', sessionOnline: false }
  ];
  const summary = serverInternals.radiusSummaryInfo(rows, { serviceType: 'hotspot', archivedExpired: 2 });
  assert.equal(summary.available, 1);
  assert.equal(summary.running, 1);
  assert.equal(summary.expired, 3);
  assert.equal(summary.inactive, 1);
  assert.equal(summary.online, 1);
  assert.equal(summary.offline, 1);
});

test('manual unpaid hotspot users are not synced to FreeRADIUS but generated vouchers remain synced', () => {
  const freeradius = require('../src/freeradius-core');
  const data = createDefaultStore();
  data.radiusProfiles.push({
    id: 'profile-hotspot-sync',
    serviceType: 'hotspot',
    name: 'Voucher Sync',
    active: true
  });
  data.radiusUsers.push(
    {
      id: 'hotspot-unpaid-manual',
      serviceType: 'hotspot',
      username: 'unpaid-manual',
      password: 'unpaid-manual',
      profileId: 'profile-hotspot-sync',
      status: 'active',
      paymentStatus: 'unpaid'
    },
    {
      id: 'hotspot-generated',
      serviceType: 'hotspot',
      username: 'generated-stock',
      password: 'generated-stock',
      profileId: 'profile-hotspot-sync',
      status: 'active',
      voucherBatchId: 'batch-1'
    }
  );

  const rows = freeradius.freeradiusRows(data);
  const usernames = rows.radcheck.map((row) => row.username);
  assert.equal(usernames.includes('unpaid-manual'), false);
  assert.equal(usernames.includes('generated-stock'), true);
});

test('Tripay voucher checkout resolves QRIS before creating the transaction', async () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.enabled = true;
  data.settings.paymentGateway.provider = 'tripay';
  data.settings.paymentGateway.mode = 'production';
  data.settings.paymentGateway.callbackUrl = 'https://billing.example.test/payment-gateway/webhook';
  data.settings.paymentGateway.tripay = {
    merchantCode: 'T0001',
    apiKey: 'api-key',
    privateKey: 'private-key'
  };
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/merchant/payment-channel')) {
      return {
        ok: true,
        text: async () => JSON.stringify({
          success: true,
          data: [{ code: 'QRIS', name: 'QRIS', active: true }]
        })
      };
    }
    return {
      ok: true,
      text: async () => JSON.stringify({
        success: true,
        data: { reference: 'TRIPAY-001', checkout_url: 'https://example.test/checkout' }
      })
    };
  };

  try {
    const result = await serverInternals.createTripayCheckout(data, {
      kind: 'hotspot-voucher',
      reference: 'VO-20260718-001',
      amount: 10826,
      baseAmount: 10000,
      adminFee: 826,
      customerName: 'Pembeli Voucher',
      customerPhone: '081234567890',
      itemName: 'Voucher Hotspot'
    });
    const requestBody = JSON.parse(calls[1].options.body);

    assert.equal(calls.length, 2);
    assert.equal(requestBody.method, 'QRIS');
    assert.equal(requestBody.amount, 10826);
    assert.equal(requestBody.callback_url, 'https://billing.example.test/payment-gateway/webhook');
    assert.equal(result.method, 'QRIS');
    assert.equal(result.checkoutUrl, 'https://example.test/checkout');
  } finally {
    global.fetch = originalFetch;
  }
});

test('Tripay checkout expiry follows the selected channel limits', () => {
  const settings = {
    checkoutTtlMinutes: 60,
    checkoutVaTtlMinutes: 1440,
    checkoutRetailTtlMinutes: 1440
  };

  assert.equal(serverInternals.tripayCheckoutTtlMinutes(settings, 'QRIS'), 60);
  assert.equal(serverInternals.tripayCheckoutTtlMinutes(settings, 'PERMATAVA'), 1440);
  assert.equal(serverInternals.tripayCheckoutTtlMinutes(settings, 'MUAMALATVA'), 180);
  assert.equal(serverInternals.tripayCheckoutTtlMinutes(settings, 'INDOMARET'), 1440);
});

test('active payment checkout is reusable only for the same amount and method', () => {
  const invoice = {};
  serverInternals.storePaymentCheckout(invoice, {
    provider: 'tripay',
    method: 'BRIVA',
    externalReference: 'TRIPAY-ACTIVE-001',
    amount: 155000,
    checkoutUrl: 'https://example.test/checkout',
    expiredAt: Math.floor(Date.now() / 1000) + 3600,
    ttlMinutes: 60
  }, {
    provider: 'tripay',
    kind: 'monthly-package',
    method: 'BRIVA',
    reference: '009999',
    amount: 155000
  });

  const active = serverInternals.reusablePaymentCheckout(invoice, {
    provider: 'tripay',
    kind: 'monthly-package',
    method: 'BRIVA',
    amount: 155000
  });
  assert.equal(active.reused, true);
  assert.equal(active.externalReference, 'TRIPAY-ACTIVE-001');
  assert.equal(serverInternals.reusablePaymentCheckout(invoice, {
    provider: 'tripay',
    kind: 'monthly-package',
    method: 'PERMATAVA',
    amount: 155000
  }), null);
  assert.equal(serverInternals.reusablePaymentCheckout(invoice, {
    provider: 'tripay',
    kind: 'monthly-package',
    method: 'BRIVA',
    amount: 160000
  }), null);
});

test('tripay webhook path and callback signature are accepted', () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.provider = 'tripay';
  data.settings.paymentGateway.tripay.privateKey = 'tripay-private';
  const raw = JSON.stringify({
    merchant_ref: 'VO-20260713-001',
    reference: 'T0001',
    status: 'PAID',
    total_amount: 10000
  });
  const signature = crypto.createHmac('sha256', data.settings.paymentGateway.tripay.privateKey).update(raw).digest('hex');

  assert.equal(serverInternals.isPaymentGatewayWebhookPath('/tripay/webhook'), true);
  assert.equal(serverInternals.isPaymentGatewayWebhookPath('/api/public/payment-gateway/qris/callback'), true);
  assert.equal(serverInternals.paymentGatewayPayloadMerchantReference(JSON.parse(raw)), 'VO-20260713-001');
  assert.doesNotThrow(() => serverInternals.verifyPaymentGatewayCallback({
    headers: {
      'x-callback-signature': signature
    }
  }, JSON.parse(raw), data.settings.paymentGateway, raw));
  assert.throws(() => serverInternals.verifyPaymentGatewayCallback({
    headers: {
      'x-callback-signature': 'bad-signature'
    }
  }, JSON.parse(raw), data.settings.paymentGateway, raw), /Signature callback/);
});

test('voucher Whatsapp login URL opens the hotspot login endpoint with voucher credentials', () => {
  const direct = serverInternals.hotspotVoucherDirectLoginUrl('http://fake.hotspot/', {
    username: 'voucher-01',
    password: 'Rahasia 01'
  });
  const url = new URL(direct);
  assert.equal(url.pathname, '/login');
  const fragment = new URLSearchParams(url.hash.slice(1));
  assert.equal(url.search, '');
  assert.equal(fragment.get('fnb_autologin'), '1');
  assert.equal(fragment.get('username'), 'voucher-01');
  assert.equal(fragment.get('password'), 'Rahasia 01');
});

test('voucher status and direct login resolve from the order site', () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.publicBaseUrl = 'https://billing.example.net';
  data.monitoringTargets.push({
    id: 'site-kampung',
    name: 'KAMPUNG.NET',
    host: '10.0.0.2',
    hotspot: { loginUrl: 'http://login.kampung.test/login' },
    radius: { enabled: true, name: 'KAMPUNG.NET', address: '10.0.0.2', secret: 'test-secret' }
  });
  const order = {
    id: 'order-1',
    reference: 'VO-20260719-001',
    publicAccessToken: 'public-order-token',
    nasId: 'site-kampung',
    nasName: 'KAMPUNG.NET'
  };

  assert.equal(serverInternals.hotspotLoginUrlForNas(data, order.nasId), 'http://login.kampung.test/login');
  const statusUrl = new URL(serverInternals.hotspotVoucherPublicStatusUrl(data, order));
  assert.equal(statusUrl.origin, 'https://billing.example.net');
  assert.equal(statusUrl.pathname, '/status-order.html');
  assert.equal(statusUrl.searchParams.get('id'), order.id);
  assert.equal(statusUrl.searchParams.get('access_token'), order.publicAccessToken);
  assert.equal(statusUrl.searchParams.get('nas'), order.nasId);
});

test('expired voucher order resolves to expired status page instead of direct login', () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.publicBaseUrl = 'https://billing.example.net';
  data.hotspotVoucherOrders.push({
    id: 'order-expired-1',
    reference: 'VO-EXPIRED-001',
    status: 'paid',
    nasId: 'site-expired',
    vouchers: [{ id: 'voucher-expired-1', username: 'EXP001', password: 'EXP001' }]
  });
  data.radiusVoucherRecords.push({
    id: 'voucher-expired-1',
    radiusUserId: 'voucher-expired-1',
    username: 'EXP001',
    password: 'EXP001',
    onlineOrderId: 'order-expired-1',
    onlineOrderReference: 'VO-EXPIRED-001',
    status: 'terminated',
    voucherExpiredAt: '2026-07-01T00:00:00.000Z'
  });

  const order = data.hotspotVoucherOrders[0];
  assert.equal(serverInternals.hotspotVoucherOrderExpired(data, order), true);
  const statusUrl = new URL(serverInternals.hotspotVoucherPublicStatusUrl(data, order, { status: 'expired' }));
  assert.equal(statusUrl.searchParams.get('status'), 'expired');
});

test('Tripay history import is idempotent and preserves provider status and fee', () => {
  const data = createDefaultStore();
  const rows = [{
    reference: 'T-HISTORY-001',
    merchant_ref: 'INV-LEGACY-001',
    customer_name: 'Pelanggan History',
    payment_method: 'QRIS2',
    payment_name: 'QRIS',
    amount: 155000,
    fee_merchant: 1835,
    total_fee: 1835,
    status: 'EXPIRED',
    created_at: 1784364610
  }];

  const first = serverInternals.applyTripayTransactionHistory(data, rows, { username: 'admin' });
  const second = serverInternals.applyTripayTransactionHistory(data, rows, { username: 'admin' });

  assert.equal(first.summary.inserted, 1);
  assert.equal(second.summary.updated, 0);
  assert.equal(data.paymentGatewayTransactions.length, 1);
  assert.equal(data.paymentGatewayTransactions[0].externalId, 'T-HISTORY-001');
  assert.equal(data.paymentGatewayTransactions[0].status, 'expired');
  assert.equal(data.paymentGatewayTransactions[0].providerFee, 1835);
  assert.equal(serverInternals.tripayTimestampIso(1784364610), '2026-07-18T08:50:10.000Z');
});

test('Tripay history reconciles paid invoice even when the latest checkout reference is stale', () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.enabled = true;
  data.settings.paymentGateway.provider = 'tripay';
  data.settings.paymentGateway.monthlyAdminFee = 5000;
  data.customers.push({
    id: 'cus-stuck',
    name: 'Kahfi',
    username: 'kahfi@fake.net',
    packageName: 'Paket Gold',
    status: 'active'
  });
  data.invoices.push({
    id: 'inv-stuck',
    externalId: '010001',
    invoiceNo: '010001',
    customerId: 'cus-stuck',
    customerName: 'Kahfi',
    username: 'kahfi@fake.net',
    packageName: 'Paket Gold',
    period: '2026-08',
    dueDate: '2026-08-01',
    status: 'pending',
    amount: 250000,
    paymentCheckout: {
      externalReference: 'T-LATEST-EXPIRED',
      status: 'expired'
    }
  });

  const result = serverInternals.applyTripayTransactionHistory(data, [{
    reference: 'T-OLD-PAID',
    merchant_ref: '010001',
    payment_name: 'Mandiri Virtual Account',
    amount: 255000,
    total_fee: 4250,
    amount_received: 250750,
    status: 'PAID',
    paid_at: '2026-07-29T11:22:38.000Z',
    created_at: '2026-07-29T11:15:38.000Z'
  }], { username: 'tripay-auto-sync', name: 'Tripay Auto Sync', role: 'system' });

  assert.equal(result.summary.errors.length, 0);
  assert.equal(result.summary.reconciled, 1);
  assert.equal(invoiceRuntimeStatus(data.invoices[0]), 'paid');
  assert.equal(data.invoices[0].paymentCategory, 'online');
  assert.equal(data.payments.length, 1);
  assert.equal(data.payments[0].method, 'Mandiri Virtual Account');
  assert.equal(data.payments[0].paymentCategory, 'online');
  assert.equal(data.payments[0].amount, 250750);
  assert.equal(data.paymentGatewayTransactions.filter((row) => row.externalId === 'T-OLD-PAID').length, 1);
  assert.equal(data.paymentGatewayTransactions.find((row) => row.externalId === 'T-OLD-PAID').status, 'paid');
});

test('Tripay history reclassifies manual payment without creating a duplicate payment', () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.enabled = true;
  data.settings.paymentGateway.provider = 'tripay';
  data.settings.paymentGateway.monthlyAdminFee = 5000;
  data.customers.push({
    id: 'cus-manual-stuck',
    name: 'Pelanggan Manual',
    username: 'manual@fake.net',
    packageName: 'Paket Gold',
    status: 'active'
  });
  data.invoices.push({
    id: 'inv-manual-stuck',
    externalId: '010002',
    invoiceNo: '010002',
    customerId: 'cus-manual-stuck',
    customerName: 'Pelanggan Manual',
    username: 'manual@fake.net',
    packageName: 'Paket Gold',
    period: '2026-08',
    dueDate: '2026-08-01',
    status: 'pending',
    amount: 250000,
    paymentCheckout: {
      externalReference: 'T-LATEST-EXPIRED',
      status: 'expired'
    }
  });
  markInvoicePaid(data, 'inv-manual-stuck', {
    paymentMethod: 'Transfer Manual',
    paymentCategory: 'transfer',
    amount: 250000,
    createdByName: 'Finance',
    createdByUsername: 'finance'
  });

  const result = serverInternals.applyTripayTransactionHistory(data, [{
    reference: 'T-MANUAL-PAID',
    merchant_ref: '010002',
    payment_name: 'Mandiri Virtual Account',
    amount: 255000,
    total_fee: 4250,
    amount_received: 250750,
    status: 'PAID',
    paid_at: '2026-07-29T11:22:38.000Z',
    created_at: '2026-07-29T11:15:38.000Z'
  }], { username: 'tripay-auto-sync', name: 'Tripay Auto Sync', role: 'system' });

  assert.equal(result.summary.errors.length, 0);
  assert.equal(result.summary.reconciled, 0);
  assert.equal(result.summary.reclassified, 1);
  assert.equal(data.payments.length, 1);
  assert.equal(data.payments[0].method, 'Mandiri Virtual Account');
  assert.equal(data.payments[0].paymentCategory, 'online');
  assert.equal(data.payments[0].amount, 250750);
  assert.equal(data.invoices[0].paymentMethod, 'Mandiri Virtual Account');
  assert.equal(data.invoices[0].paymentCategory, 'online');
});

test('Tripay history cutoff removes older provider tests without affecting other providers', () => {
  const data = createDefaultStore();
  const rows = [
    { reference: 'T-OLD', merchant_ref: 'OLD', created_at: '2026-07-17T10:00:00.000Z' },
    { reference: 'T-NEW', merchant_ref: 'NEW', created_at: '2026-07-18T10:00:00.000Z' }
  ];
  const eligible = serverInternals.tripayHistoryRowsFromDate(rows, '2026-07-18');
  assert.deepEqual(eligible.map((row) => row.reference), ['T-NEW']);

  data.paymentGatewayTransactions = [
    { id: 'old-tripay', provider: 'tripay', createdAt: '2026-07-17T10:00:00.000Z' },
    { id: 'new-tripay', provider: 'tripay', createdAt: '2026-07-18T10:00:00.000Z' },
    { id: 'old-xendit', provider: 'xendit', createdAt: '2026-07-17T10:00:00.000Z' }
  ];
  assert.equal(serverInternals.prunePaymentGatewayHistoryBefore(data, '2026-07-18'), 1);
  assert.deepEqual(data.paymentGatewayTransactions.map((row) => row.id), ['new-tripay', 'old-xendit']);
});

test('online payment Web Push is emitted only once for paid billing and voucher callbacks', () => {
  const data = createDefaultStore();
  data.paymentGatewayTransactions.push({
    id: 'pg-push-monthly',
    reference: '000456',
    customerName: 'Pelanggan Online',
    amount: 155000,
    paymentMethod: 'QRIS',
    status: 'paid'
  });
  const monthly = serverInternals.onlinePaymentPushPayload(data, {
    type: 'monthly-package',
    status: 'paid',
    reused: false,
    reference: '000456'
  });
  const voucher = serverInternals.onlinePaymentPushPayload(data, {
    type: 'hotspot-voucher',
    status: 'paid',
    reused: false,
    reference: 'VO-20260720-001',
    order: {
      id: 'voucher-order-push',
      buyerName: 'Pembeli Voucher',
      gatewayAmount: 10750,
      paymentMethod: 'QRIS'
    }
  });

  assert.equal(monthly.title, 'Tagihan Online Dibayar');
  assert.match(monthly.body, /Pelanggan Online/);
  assert.match(monthly.body, /QRIS/);
  assert.equal(voucher.title, 'Voucher Online Dibayar');
  assert.match(voucher.body, /Pembeli Voucher/);
  assert.equal(serverInternals.onlinePaymentPushPayload(data, {
    type: 'monthly-package',
    status: 'paid',
    reused: true,
    reference: '000456'
  }), null);
  assert.equal(serverInternals.onlinePaymentPushPayload(data, {
    type: 'monthly-package',
    status: 'pending',
    reused: false,
    reference: '000457'
  }), null);
});

test('online payment Web Push resolves role permissions from stored users', () => {
  const data = createDefaultStore();
  data.users = [
    { id: 'admin-id', username: 'admin', role: 'admin', active: true },
    { id: 'owner-id', username: 'owner', role: 'owner', active: true },
    { id: 'finance-id', username: 'finance', role: 'finance', active: true },
    { id: 'viewer-id', username: 'viewer', role: 'viewer', active: true },
    { id: 'inactive-id', username: 'inactive', role: 'admin', active: false }
  ];
  data.webPushSubscriptions = data.users.map((user) => ({
    id: `push-${user.id}`,
    userId: user.id,
    sessionKey: `bound-${user.id}`,
    endpoint: `https://push.example.test/${user.id}`,
    enabled: true
  }));
  data.webPushSubscriptions.push({
    id: 'push-disabled',
    userId: 'admin-id',
    endpoint: 'https://push.example.test/disabled',
    enabled: false
  });

  const bindings = new Map(data.users.map(user => [`bound-${user.id}`, user.id]));
  const recipients = serverInternals.eligibleWebPushSubscriptions(data, bindings);
  assert.deepEqual(recipients.map((row) => row.userId), ['admin-id', 'owner-id', 'finance-id']);
});

test('Web Push service worker handles background push and notification clicks', async () => {
  const source = await fs.readFile(path.join(__dirname, '..', 'public', 'service-worker.js'), 'utf8');
  assert.match(source, /addEventListener\('push'/);
  assert.match(source, /showNotification/);
  assert.match(source, /addEventListener\('notificationclick'/);
  assert.match(source, /#paymentGateway/);
});

test('unified payment gateway callback pays monthly invoice without duplicating payment', () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.enabled = true;
  data.settings.paymentGateway.provider = 'tripay';
  data.settings.paymentGateway.callbackUrl = 'https://billing.example.net/payment-gateway/webhook';
  data.settings.paymentGateway.monthlyAdminFee = 2500;
  data.customers.push({
    id: 'cus-gateway-1',
    username: 'pppoe-gateway',
    name: 'Pelanggan Gateway',
    phone: '628123456789',
    packageName: 'Paket Bulanan',
    status: 'isolir',
    price: 100000,
    dueDay: 10,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z'
  });
  data.radiusUsers.push({
    id: 'rad-gateway-1',
    customerId: 'cus-gateway-1',
    username: 'pppoe-gateway',
    serviceType: 'pppoe',
    status: 'isolated',
    isolatedAt: '2026-07-10',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-10T00:00:00.000Z'
  });
  data.invoices.push({
    id: 'inv-gateway-1',
    source: 'generated',
    externalId: '000321',
    invoiceNo: '000321',
    customerId: 'cus-gateway-1',
    customerName: 'Pelanggan Gateway',
    username: 'pppoe-gateway',
    packageName: 'Paket Bulanan',
    period: '2026-07',
    coveredPeriods: ['2026-07'],
    amount: 100000,
    dueDate: '2026-07-10',
    status: 'pending',
    paidAt: '',
    paymentMethod: '',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z'
  });

  const callback = {
    merchant_ref: '000321',
    reference: 'T-GATEWAY-1',
    status: 'PAID',
    total_amount: 102500,
    payment_method: 'BRIVA',
    paid_at: '2026-07-13T04:00:00.000Z'
  };
  const offline = structuredClone(data);
  offline.settings.waGateway.enabled = false;
  serverInternals.fulfillPaymentGatewayCallback(offline, callback, { username: 'payment-gateway' });
  assert.equal(offline.invoices[0].status, 'paid');
  assert.equal(offline.radiusUsers[0].status, 'active');
  assert.equal(offline.payments.length, 1);
  assert.deepEqual(offline.waMessages, []);
  data.settings.waGateway.enabled = true;
  const first = serverInternals.fulfillPaymentGatewayCallback(data, callback, {
    username: 'payment-gateway',
    name: 'Payment Gateway'
  });

  assert.equal(first.type, 'monthly-package');
  assert.equal(first.reference, '000321');
  assert.equal(first.activatedUser.username, 'pppoe-gateway');
  assert.equal(data.invoices[0].status, 'paid');
  assert.equal(data.invoices[0].paymentMethod, 'BRI Virtual Account');
  assert.equal(data.customers[0].status, 'active');
  assert.equal(data.radiusUsers[0].status, 'active');
  assert.equal(data.payments.length, 1);
  assert.equal(data.payments[0].amount, 102500);
  assert.equal(data.payments[0].baseAmount, 100000);
  assert.equal(data.payments[0].fee, 2500);
  assert.equal(data.payments[0].gatewayAmount, 102500);
  assert.equal(data.payments[0].paymentCategory, 'online');
  assert.equal(data.paymentGatewayTransactions.length, 1);
  assert.equal(data.paymentGatewayTransactions[0].transactionKind, 'monthly-package');
  assert.equal(data.paymentGatewayTransactions[0].reference, '000321');
  assert.equal(data.paymentGatewayTransactions[0].externalId, 'T-GATEWAY-1');
  assert.equal(data.paymentGatewayTransactions[0].amount, 102500);
  assert.equal(data.paymentGatewayTransactions[0].fee, 2500);
  const paidWaText = data.waMessages.find((message) => message.type === 'paymentPaid').text;
  assert.equal(paidWaText.includes('Payment Method: BRI Virtual Account'), true);
  assert.equal(paidWaText.includes('Bukti pembayaran: https://billing.example.net/payment-invoice.html?id=000321'), true);
  const publicInvoice = serverInternals.publicPaymentGatewayInvoicePayload(data, data.invoices[0]);
  assert.equal(publicInvoice.gatewayAmount, 102500);
  assert.equal(publicInvoice.adminFee, 2500);
  assert.equal(publicInvoice.paymentGatewayLink, 'https://billing.example.net/payment-invoice.html?id=000321');

  const second = serverInternals.fulfillPaymentGatewayCallback(data, {
    merchant_ref: '000321',
    reference: 'T-GATEWAY-1',
    status: 'PAID',
    total_amount: 102500,
    payment_method: 'BRIVA',
    paid_at: '2026-07-13T04:00:00.000Z'
  }, {
    username: 'payment-gateway',
    name: 'Payment Gateway'
  });

  assert.equal(second.reused, true);
  assert.equal(data.payments.length, 1);
  assert.equal(data.paymentGatewayTransactions.length, 1);
});

test('public paid invoice uses actual manual payment without adding gateway fee', () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.enabled = true;
  data.settings.paymentGateway.provider = 'tripay';
  data.settings.paymentGateway.monthlyAdminFee = 5000;
  data.invoices.push({
    id: 'inv-paid-manual-public',
    externalId: '005482',
    invoiceNo: '005482',
    customerId: 'cus-paid-manual-public',
    customerName: 'Acil Pirang',
    username: 'acilpirang@cempaka.net',
    packageName: '1P - 165K - BRONZE',
    period: '2026-08',
    coveredPeriods: ['2026-08'],
    amount: 165000,
    dueDate: '2026-08-10',
    status: 'pending'
  });

  markInvoicePaid(data, 'inv-paid-manual-public', {
    paymentMethod: 'Tunai - Loket',
    paymentCategory: 'cash',
    amount: 165000,
    createdByName: 'Admin Loket'
  });

  const publicInvoice = serverInternals.publicPaymentGatewayInvoicePayload(data, data.invoices[0]);
  assert.equal(publicInvoice.status, 'paid');
  assert.equal(publicInvoice.adminFee, 0);
  assert.equal(publicInvoice.gatewayAmount, 165000);
  assert.equal(publicInvoice.paymentMethod, 'Loket');
  assert.equal(publicInvoice.paymentCategory, 'transfer');
});

test('Tripay monthly checkout keeps flat customer fee while retail cashier takes its share', () => {
  assert.equal(serverInternals.isTripayRetailChannel('Alfamart via Tripay'), true);
  assert.equal(serverInternals.isTripayRetailChannel('BCAVA'), false);
  const retail = serverInternals.tripayCheckoutAmountBreakdown({
    kind: 'monthly-package',
    method: 'ALFAMART',
    baseAmount: 150000,
    adminFee: 5000,
    amount: 155000
  });
  assert.equal(retail.retail, true);
  assert.equal(retail.checkoutAdminFee, 2000);
  assert.equal(retail.cashierFee, 3000);
  assert.equal(retail.gatewayAmount, 152000);
  assert.equal(retail.customerAmount, 155000);

  const bca = serverInternals.tripayCheckoutAmountBreakdown({
    kind: 'monthly-package',
    method: 'BCAVA',
    baseAmount: 150000,
    adminFee: 5000,
    amount: 155000
  });
  assert.equal(bca.retail, false);
  assert.equal(bca.checkoutAdminFee, 5000);
  assert.equal(bca.cashierFee, 0);
  assert.equal(bca.gatewayAmount, 155000);
  assert.equal(bca.customerAmount, 155000);

  const voucher = serverInternals.tripayCheckoutAmountBreakdown({
    kind: 'hotspot-voucher',
    method: 'ALFAMART',
    baseAmount: 10000,
    adminFee: 826,
    amount: 10826
  });
  assert.equal(voucher.retail, false);
  assert.equal(voucher.gatewayAmount, 10826);
});

test('Tripay retail callback keeps cashier fee outside billing income', () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.enabled = true;
  data.settings.paymentGateway.provider = 'tripay';
  data.settings.paymentGateway.monthlyAdminFee = 5000;
  data.customers.push({
    id: 'cus-tripay-retail',
    username: 'pppoe-tripay-retail',
    name: 'Pelanggan Tripay Gerai',
    packageName: 'Paket Bulanan',
    status: 'active',
    price: 150000
  });
  data.invoices.push({
    id: 'inv-tripay-retail',
    source: 'generated',
    externalId: '000551',
    invoiceNo: '000551',
    customerId: 'cus-tripay-retail',
    customerName: 'Pelanggan Tripay Gerai',
    username: 'pppoe-tripay-retail',
    packageName: 'Paket Bulanan',
    period: '2026-07',
    coveredPeriods: ['2026-07'],
    amount: 150000,
    dueDate: '2026-07-20',
    status: 'pending'
  });

  const result = serverInternals.fulfillPaymentGatewayCallback(data, {
    merchant_ref: '000551',
    reference: 'T-RETAIL-1',
    status: 'PAID',
    amount: 152000,
    fee: 3500,
    payment_method: 'ALFAMART',
    paid_at: '2026-07-17T04:00:00.000Z'
  }, {
    username: 'payment-gateway',
    name: 'Payment Gateway'
  });

  assert.equal(result.status, 'paid');
  assert.equal(data.invoices[0].status, 'paid');
  assert.equal(data.paymentGatewayTransactions.length, 1);
  assert.equal(data.paymentGatewayTransactions[0].amount, 148500);
  assert.equal(data.paymentGatewayTransactions[0].customerAmount, 152000);
  assert.equal(data.paymentGatewayTransactions[0].gatewayAmount, 152000);
  assert.equal(data.paymentGatewayTransactions[0].fee, 5000);
  assert.equal(data.paymentGatewayTransactions[0].providerFee, 3500);
  assert.equal(data.paymentGatewayTransactions[0].cashierFee, 3000);
  assert.equal(data.payments[0].amount, 148500);
  assert.equal(data.payments[0].customerAmount, 152000);
  assert.equal(data.payments[0].baseAmount, 150000);
  assert.equal(data.payments[0].fee, 5000);
  assert.equal(data.payments[0].gatewayAmount, 152000);
  assert.equal(data.payments[0].cashierFee, 3000);
});

test('payment gateway payment does not auto activate manually terminated customer', () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.enabled = true;
  data.settings.paymentGateway.provider = 'tripay';
  data.customers.push({
    id: 'cus-term-manual-pay',
    username: 'term-manual-pay',
    name: 'Terminated Manual Pay',
    phone: '081234567890',
    packageName: 'Paket Bulanan',
    status: 'terminate',
    terminationSource: 'manual',
    price: 100000
  });
  data.radiusUsers.push({
    id: 'rad-term-manual-pay',
    customerId: 'cus-term-manual-pay',
    username: 'term-manual-pay',
    serviceType: 'pppoe',
    status: 'terminated',
    terminationSource: 'manual'
  });
  data.invoices.push({
    id: 'inv-term-manual-pay',
    source: 'generated',
    externalId: '000411',
    invoiceNo: '000411',
    customerId: 'cus-term-manual-pay',
    customerName: 'Terminated Manual Pay',
    username: 'term-manual-pay',
    packageName: 'Paket Bulanan',
    period: '2026-07',
    coveredPeriods: ['2026-07'],
    amount: 100000,
    dueDate: '2026-07-10',
    status: 'pending',
    paidAt: '',
    paymentMethod: ''
  });

  const result = serverInternals.fulfillPaymentGatewayCallback(data, {
    merchant_ref: '000411',
    reference: 'T-MANUAL-TERM',
    status: 'PAID',
    total_amount: 100000,
    payment_method: 'QRIS',
    paid_at: '2026-07-13T04:00:00.000Z'
  }, {
    username: 'payment-gateway',
    name: 'Payment Gateway'
  });

  assert.equal(result.type, 'monthly-package');
  assert.equal(data.invoices[0].status, 'paid');
  assert.equal(data.customers[0].status, 'terminate');
  assert.equal(data.radiusUsers[0].status, 'terminated');
  assert.equal(data.activity.some((item) => item.meta?.action === 'terminated-payment-awaiting-admin'), true);
});

test('payment gateway payment auto activates billing-terminated customer after all invoices paid', () => {
  const data = createDefaultStore();
  data.settings.paymentGateway.enabled = true;
  data.settings.paymentGateway.provider = 'tripay';
  data.customers.push({
    id: 'cus-term-billing-pay',
    username: 'term-billing-pay',
    name: 'Terminated Billing Pay',
    phone: '081234567891',
    packageName: 'Paket Bulanan',
    status: 'terminate',
    terminationSource: 'billing',
    price: 100000
  });
  data.radiusUsers.push({
    id: 'rad-term-billing-pay',
    customerId: 'cus-term-billing-pay',
    username: 'term-billing-pay',
    serviceType: 'pppoe',
    status: 'terminated',
    terminationSource: 'billing'
  });
  data.invoices.push({
    id: 'inv-term-billing-pay',
    source: 'generated',
    externalId: '000412',
    invoiceNo: '000412',
    customerId: 'cus-term-billing-pay',
    customerName: 'Terminated Billing Pay',
    username: 'term-billing-pay',
    packageName: 'Paket Bulanan',
    period: '2026-07',
    coveredPeriods: ['2026-07'],
    amount: 100000,
    dueDate: '2026-07-10',
    status: 'pending',
    paidAt: '',
    paymentMethod: ''
  });

  const result = serverInternals.fulfillPaymentGatewayCallback(data, {
    merchant_ref: '000412',
    reference: 'T-BILLING-TERM',
    status: 'PAID',
    total_amount: 100000,
    payment_method: 'QRIS',
    paid_at: '2026-07-13T04:00:00.000Z'
  }, {
    username: 'payment-gateway',
    name: 'Payment Gateway'
  });

  assert.equal(result.type, 'monthly-package');
  assert.equal(data.invoices[0].status, 'paid');
  assert.equal(data.customers[0].status, 'active');
  assert.equal(data.radiusUsers[0].status, 'active');
});

test('cash, transfer, and online payments reactivate PPP or Hotspot through Radius sync then CoA', async () => {
  const cases = [
    { method: 'Tunai', category: 'cash', serviceType: 'pppoe', staticIp: '172.16.7.10' },
    { method: 'Transfer', category: 'transfer', serviceType: 'pppoe', staticIp: '' },
    { method: 'QRIS', category: 'online', serviceType: 'hotspot', staticIp: '' }
  ];

  for (const [index, paymentCase] of cases.entries()) {
    const data = createDefaultStore();
    const customerId = `cus-paid-reactivation-${index}`;
    const username = `paid-reactivation-${index}`;
    data.customers.push({
      id: customerId,
      username,
      name: `Pelanggan ${index}`,
      status: 'isolir',
      isolationSource: 'billing',
      price: 100000
    });
    data.radiusUsers.push({
      id: `rad-paid-reactivation-${index}`,
      customerId,
      username,
      serviceType: paymentCase.serviceType,
      staticIp: paymentCase.staticIp,
      status: 'isolated',
      isolationSource: 'billing'
    });
    data.invoices.push({
      id: `inv-paid-reactivation-${index}`,
      customerId,
      customerName: `Pelanggan ${index}`,
      username,
      period: '2026-07',
      coveredPeriods: ['2026-07'],
      amount: 100000,
      dueDate: '2026-07-10',
      status: 'pending'
    });

    const paid = markInvoicePaid(data, `inv-paid-reactivation-${index}`, {
      paymentMethod: paymentCase.method,
      paymentCategory: paymentCase.category,
      amount: 100000
    });
    const activation = serverInternals.reactivateCustomerAfterPaidInvoice(data, paid, {
      username: 'finance',
      name: 'Finance'
    });
    const calls = [];
    const network = await serverInternals.finalizePaidInvoiceRadiusActivation(
      data,
      activation,
      { username: 'finance', name: 'Finance' },
      'test-payment-reactivation',
      {
        sync: async () => {
          calls.push('sync');
          return { ok: true };
        },
        disconnect: async (_store, user) => {
          calls.push(`disconnect:${user.username}`);
          return { ok: true };
        }
      }
    );

    assert.equal(paid.status, 'paid');
    assert.equal(data.payments[0].method, paymentCase.method);
    assert.equal(data.payments[0].paymentCategory, paymentCase.category);
    assert.equal(data.customers[0].status, 'active');
    assert.equal(data.radiusUsers[0].status, 'active');
    assert.equal(data.radiusUsers[0].serviceType, paymentCase.serviceType);
    assert.equal(data.radiusUsers[0].staticIp, paymentCase.staticIp);
    assert.deepEqual(calls, ['sync', `disconnect:${username}`]);
    assert.equal(network.synced, true);
    assert.equal(network.disconnects[0].ok, true);
  }
});

test('manual termination stays terminated after cash payment and skips Radius activation', async () => {
  const data = createDefaultStore();
  data.customers.push({
    id: 'cus-manual-term-cash',
    username: 'manual-term-cash',
    status: 'terminate',
    terminationSource: 'manual'
  });
  data.radiusUsers.push({
    id: 'rad-manual-term-cash',
    customerId: 'cus-manual-term-cash',
    username: 'manual-term-cash',
    serviceType: 'pppoe',
    status: 'terminated',
    terminationSource: 'manual'
  });
  data.invoices.push({
    id: 'inv-manual-term-cash',
    customerId: 'cus-manual-term-cash',
    username: 'manual-term-cash',
    period: '2026-07',
    coveredPeriods: ['2026-07'],
    amount: 100000,
    dueDate: '2026-07-10',
    status: 'pending'
  });
  const paid = markInvoicePaid(data, 'inv-manual-term-cash', { paymentMethod: 'Tunai' });
  const activation = serverInternals.reactivateCustomerAfterPaidInvoice(data, paid, { username: 'finance' });
  let called = false;
  const network = await serverInternals.finalizePaidInvoiceRadiusActivation(data, activation, {}, 'test-manual-terminated', {
    sync: async () => {
      called = true;
    },
    disconnect: async () => {
      called = true;
      return { ok: true };
    }
  });

  assert.equal(activation.requiresAdmin, true);
  assert.equal(data.customers[0].status, 'terminate');
  assert.equal(data.radiusUsers[0].status, 'terminated');
  assert.equal(network.synced, false);
  assert.equal(called, false);
});

test('auth creates default admin and protects admin role', () => {
  const data = createDefaultStore();

  assert.equal(ensureDefaultUsers(data), true);
  assert.equal(data.users.length, 1);
  assert.equal(data.users[0].role, 'admin');
  assert.equal(verifyPassword('billing123', data.users[0].passwordHash), true);
  assert.equal(hasPermission(publicUser(data.users[0]), 'users:manage'), true);
  assert.equal(hasPermission(publicUser(data.users[0]), 'settings:write'), true);
  assert.equal(hasPermission(publicUser(data.users[0]), 'xendit:read'), true);
  assert.equal(hasPermission(publicUser(data.users[0]), 'xendit:balance'), true);
  assert.equal(hasPermission(publicUser(data.users[0]), 'xendit:withdraw'), true);
  assert.equal(hasPermission(publicUser(data.users[0]), 'radius:read'), true);
  assert.equal(hasPermission(publicUser(data.users[0]), 'radius:write'), true);
  assert.match(sessionCookie('session-test'), /Max-Age=86400/);

  const owner = createUser(data, {
    username: 'owner',
    name: 'Owner',
    role: 'owner',
    password: 'rahasia0'
  });

  assert.equal(owner.role, 'owner');
  assert.equal(hasPermission(publicUser(data.users[1]), 'dashboard:read'), true);
  assert.equal(hasPermission(publicUser(data.users[1]), 'reports:daily:read'), true);
  assert.equal(hasPermission(publicUser(data.users[1]), 'billing-monitor:read'), true);
  assert.equal(hasPermission(publicUser(data.users[1]), 'xendit:read'), true);
  assert.equal(hasPermission(publicUser(data.users[1]), 'xendit:balance'), true);
  assert.equal(hasPermission(publicUser(data.users[1]), 'xendit:withdraw'), true);
  assert.equal(hasPermission(publicUser(data.users[1]), 'radius:read'), true);
  assert.equal(hasPermission(publicUser(data.users[1]), 'radius:write'), true);
  assert.equal(hasPermission(publicUser(data.users[1]), 'settings:write'), false);
  assert.equal(hasPermission(publicUser(data.users[1]), 'users:manage'), false);

  const finance = createUser(data, {
    username: 'kasir',
    name: 'Kasir',
    role: 'finance',
    password: 'rahasia1'
  });

  assert.equal(finance.role, 'finance');
  assert.equal(hasPermission(publicUser(data.users[2]), 'expenses:write'), true);
  assert.equal(hasPermission(publicUser(data.users[2]), 'reports:daily:read'), true);
  assert.equal(hasPermission(publicUser(data.users[2]), 'billing-monitor:read'), true);
  assert.equal(hasPermission(publicUser(data.users[2]), 'xendit:read'), true);
  assert.equal(hasPermission(publicUser(data.users[2]), 'xendit:balance'), false);
  assert.equal(hasPermission(publicUser(data.users[2]), 'xendit:withdraw'), false);
  assert.equal(hasPermission(publicUser(data.users[2]), 'radius:read'), true);
  assert.equal(hasPermission(publicUser(data.users[2]), 'radius:write'), true);
  assert.equal(hasPermission(publicUser(data.users[2]), 'users:manage'), false);

  const technician = createUser(data, {
    username: 'teknisi',
    name: 'Teknisi Lapangan',
    role: 'technician',
    password: 'rahasia2'
  });

  assert.equal(technician.role, 'technician');
  assert.equal(hasPermission(publicUser(data.users[3]), 'dashboard:read'), true);
  assert.equal(hasPermission(publicUser(data.users[3]), 'inventory:write'), true);
  assert.equal(hasPermission(publicUser(data.users[3]), 'monitoring:check'), true);
  assert.equal(hasPermission(publicUser(data.users[3]), 'radius:read'), true);
  assert.equal(hasPermission(publicUser(data.users[3]), 'radius:ppp-users:write'), true);
  assert.equal(hasPermission(publicUser(data.users[3]), 'radius:hotspot-free:write'), true);
  assert.equal(hasPermission(publicUser(data.users[3]), 'radius:write'), false);
  assert.equal(hasPermission(publicUser(data.users[3]), 'members:read'), true);
  assert.equal(hasPermission(publicUser(data.users[3]), 'members:contact:write'), true);
  assert.equal(hasPermission(publicUser(data.users[3]), 'customers:manage'), false);
  assert.equal(hasPermission(publicUser(data.users[3]), 'expenses:read'), false);
  assert.equal(hasPermission(publicUser(data.users[3]), 'external-incomes:read'), false);
  assert.equal(hasPermission(publicUser(data.users[3]), 'reports:daily:read'), false);
  assert.equal(hasPermission(publicUser(data.users[3]), 'billing-monitor:read'), false);
  assert.equal(hasPermission(publicUser(data.users[3]), 'xendit:read'), false);
  assert.equal(hasPermission(publicUser(data.users[3]), 'xendit:withdraw'), false);
  const noc = createUser(data, {
    username: 'noc',
    name: 'NOC',
    role: 'noc',
    password: 'rahasia3'
  });
  const viewer = createUser(data, {
    username: 'viewer',
    name: 'Viewer',
    role: 'viewer',
    password: 'rahasia4'
  });
  const collector = createUser(data, {
    username: 'collector',
    name: 'Collector',
    role: 'collector',
    password: 'rahasia5'
  });
  const secretary = createUser(data, {
    username: 'sekretaris',
    name: 'Sekretaris',
    role: 'secretary',
    password: 'rahasia6'
  });
  assert.equal(noc.role, 'noc');
  assert.equal(viewer.role, 'viewer');
  assert.equal(collector.role, 'collector');
  assert.equal(secretary.role, 'secretary');
  assert.equal(hasPermission(publicUser(data.users[4]), 'dashboard:read'), true);
  assert.equal(hasPermission(publicUser(data.users[5]), 'dashboard:read'), true);
  assert.equal(hasPermission(publicUser(data.users[4]), 'radius:read'), true);
  assert.equal(hasPermission(publicUser(data.users[5]), 'radius:read'), false);
  assert.equal(hasPermission(publicUser(data.users[4]), 'radius:write'), true);
  assert.equal(hasPermission(publicUser(data.users[5]), 'radius:write'), false);
  assert.equal(hasPermission(publicUser(data.users[4]), 'xendit:read'), false);
  assert.equal(hasPermission(publicUser(data.users[5]), 'xendit:read'), false);
  assert.equal(hasPermission(publicUser(data.users[4]), 'xendit:withdraw'), false);
  assert.equal(hasPermission(publicUser(data.users[5]), 'xendit:withdraw'), false);
  assert.equal(hasPermission(publicUser(collector), 'reports:daily:read'), true);
  assert.equal(hasPermission(publicUser(collector), 'reports:voucher:read'), false);
  assert.equal(hasPermission(publicUser(collector), 'billing-monitor:read'), true);
  assert.equal(hasPermission(publicUser(collector), 'settings:write'), false);
  assert.equal(hasPermission(publicUser(secretary), 'dashboard:read'), true);
  assert.equal(hasPermission(publicUser(secretary), 'external-incomes:write'), true);
  assert.equal(hasPermission(publicUser(secretary), 'expenses:write'), true);
  assert.equal(hasPermission(publicUser(secretary), 'billing-monitor:read'), true);
  assert.equal(hasPermission(publicUser(secretary), 'customers:manage'), true);
  assert.equal(hasPermission(publicUser(secretary), 'invoices:manage'), true);
  assert.equal(hasPermission(publicUser(secretary), 'inventory:write'), true);
  assert.equal(hasPermission(publicUser(secretary), 'network-assets:write'), true);
  assert.equal(hasPermission(publicUser(secretary), 'radius:read'), true);
  assert.equal(hasPermission(publicUser(secretary), 'radius:write'), true);
  assert.equal(hasPermission(publicUser(secretary), 'genieacs:read'), true);
  assert.equal(hasPermission(publicUser(secretary), 'genieacs:write'), true);
  assert.equal(hasPermission(publicUser(secretary), 'monitoring:write'), true);
  assert.equal(hasPermission(publicUser(secretary), 'settings:write'), true);
  assert.equal(hasPermission(publicUser(secretary), 'users:manage'), true);
  assert.equal(hasPermission(publicUser(secretary), 'payment-gateway:manage'), true);
  assert.equal(hasPermission(publicUser(secretary), 'wa-gateway:manage'), true);
  assert.equal(hasPermission(publicUser(secretary), 'xendit:balance'), true);
  assert.equal(hasPermission(publicUser(secretary), 'xendit:withdraw'), true);
  assert.throws(() => updateUser(data, data.users[0].id, { active: false }), /admin aktif/);
  assert.throws(() => deleteUser(data, data.users[0].id, data.users[1].id), /admin aktif/);
});

test('auth lets any active user update own profile without changing role', () => {
  const data = createDefaultStore();
  const technician = createUser(data, {
    username: 'teknisi-profil',
    name: 'Teknisi Lama',
    role: 'technician',
    position: 'Teknisi Lapangan',
    password: 'rahasia2'
  });
  const stored = data.users.find((user) => user.id === technician.id);
  const beforeRole = stored.role;

  const updated = updateOwnProfile(data, technician.id, {
    name: 'Teknisi Lapangan',
    employeeId: '6171010101010001',
    position: 'Teknisi Lapangan',
    unit: 'Operasional',
    email: 'teknisi@example.net',
    phone: '081234567890',
    address: 'Jl. Contoh No. 10',
    photoUrl: '/uploads/profile/profil-test.jpg',
    role: 'admin',
    active: false
  });

  assert.equal(updated.name, 'Teknisi Lapangan');
  assert.equal(updated.employeeId, '6171010101010001');
  assert.equal(updated.nik, '6171010101010001');
  assert.equal(updated.position, 'Teknisi Lapangan');
  assert.equal(updated.unit, 'Teknisi');
  assert.equal(updated.email, 'teknisi@example.net');
  assert.equal(updated.phone, '081234567890');
  assert.equal(updated.address, 'Jl. Contoh No. 10');
  assert.equal(updated.photoUrl, '/uploads/profile/profil-test.jpg');
  assert.equal(stored.role, beforeRole);
  assert.equal(stored.active, true);
  assert.throws(() => updateOwnProfile(data, technician.id, {
    photoUrl: 'data:image/png;base64,aGVsbG8='
  }), /diupload/);
  assert.throws(() => updateOwnProfile(data, technician.id, {
    photoUrl: 'https://cdn.example.test/profile.jpg'
  }), /diupload/);

  assert.throws(() => updateOwnProfile(data, technician.id, {
    currentPassword: 'salah',
    newPassword: 'password-baru'
  }), /Password lama/);

  updateOwnProfile(data, technician.id, {
    currentPassword: 'rahasia2',
    newPassword: 'password-baru'
  });
  assert.equal(verifyPassword('password-baru', stored.passwordHash), true);
});

test('own profile cannot promote staff to a privileged job title or partially change their data', () => {
  const data = createDefaultStore();
  createUser(data, { username: 'unit-admin', role: 'admin', password: 'rahasia2' });
  for (const role of ['technician', 'noc']) {
    const user = createUser(data, {
      username: `staff-${role}`, role, position: 'Staf Teknisi dan Perlengkapan', password: 'rahasia2'
    });
    const before = structuredClone(data);
    assert.throws(() => updateOwnProfile(data, user.id, {
      name: 'Changed', phone: '081234567890', position: 'Kepala Teknisi dan Perlengkapan'
    }), /Jabatan hanya/);
    assert.deepEqual(data, before);
    const unchanged = updateOwnProfile(data, user.id, { position: user.position, phone: '081234567890' });
    assert.equal(unchanged.phone, '081234567890');
    assert.equal(hasPermission(unchanged, 'olt:reboot'), false);
    updateUser(data, user.id, { position: 'Kepala Teknisi dan Perlengkapan' });
    assert.equal(hasPermission(publicUser(data.users.find(row => row.id === user.id)), 'olt:reboot'), true);
  }
  const admin = data.users.find(user => user.role === 'admin');
  assert.equal(updateOwnProfile(data, admin.id, { position: 'Direktur' }).position, 'Direktur');
});

test('startup migration moves legacy base64 user and house photos to upload folders only', async () => {
  const uploadRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fakenet-upload-migration-'));
  const legacyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
  const data = createDefaultStore();
  data.settings.logoUrl = legacyPng;
  data.users.push({
    id: 'usr-photo',
    username: 'photo-user',
    name: 'Photo User',
    role: 'technician',
    active: true,
    passwordHash: 'hash',
    photoUrl: legacyPng
  });
  data.customers.push({
    id: 'cus-photo',
    username: 'member-photo',
    name: 'Member Photo',
    housePhotoUrl: legacyPng,
    note: 'jangan berubah'
  });

  const result = await serverInternals.migrateLegacyInlineImages(data, { uploadRoot });

  assert.equal(result.migrated, 3);
  assert.match(data.settings.logoUrl, /^\/uploads\/profile\/migrated-/);
  assert.match(data.users[0].photoUrl, /^\/uploads\/profile\/migrated-/);
  assert.match(data.customers[0].housePhotoUrl, /^\/uploads\/member-house\/migrated-/);
  assert.equal(data.customers[0].note, 'jangan berubah');
  await assert.doesNotReject(fs.stat(path.join(uploadRoot, data.settings.logoUrl.replace('/uploads/', ''))));
  await assert.doesNotReject(fs.stat(path.join(uploadRoot, data.users[0].photoUrl.replace('/uploads/', ''))));
  await assert.doesNotReject(fs.stat(path.join(uploadRoot, data.customers[0].housePhotoUrl.replace('/uploads/', ''))));

  const secondRun = await serverInternals.migrateLegacyInlineImages(data, { uploadRoot });
  assert.equal(secondRun.migrated, 0);
});
