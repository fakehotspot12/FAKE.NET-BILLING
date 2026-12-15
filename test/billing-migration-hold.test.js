'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const finance=require('../src/finance'),app=require('../src/server').__test;
const { createDefaultStore, ensureShape } = require('../src/store');
function fixture(){return{settings:{billing:{migrationHold:true},waGateway:{enabled:true}},customers:[{id:'member',name:'Sample',username:'account',status:'active',price:0}],invoices:[{id:'invoice',customerId:'member',status:'pending',amount:100000,dueDate:'2020-01-01'}],payments:[],radiusUsers:[{id:'user',customerId:'member',username:'account',status:'active',serviceType:'pppoe'}],waMessages:[]};}
test('migration hold produces no invoice records even at zero price or a due generation date',()=>{const data=fixture(),before=structuredClone(data);assert.deepEqual(finance.generateInvoices(data,'2026-12'),[]);assert.deepEqual(data,before);});
test('migration hold blocks invoice posting, manual creation and checkout without mutations',async()=>{const data=fixture(),before=structuredClone(data);assert.throws(()=>finance.markInvoicePaid(data,'invoice'),/Penagihan ditahan/);assert.throws(()=>app.createLocalManualInvoice(data,data.customers[0],1),/Penagihan ditahan/);await assert.rejects(app.createTripayCheckout(data,{reference:'sample',amount:100000,kind:'invoice'}),/Penagihan ditahan/);assert.deepEqual(data,before);});
test('migration hold prevents reminder, invoice, isolation, termination and activation tasks without changing service status',()=>{const data=fixture();data.settings.billing.suspendGraceDays=1;data.settings.billing.autoTerminateAfterDays=1;data.settings.billing.notificationBeforeDueDays=31;const before=structuredClone(data),result=app.standaloneBillingAutomation(data);assert(result.skipped);assert.equal(result.reason,'billing-migration-hold');for(const key of['created','invoiceIssuedInvoices','reminderInvoices','isolatedUsers','terminatedUsers','activatedUsers'])assert.deepEqual(result[key],[]);assert.deepEqual(data,before);});
test('hold is opt-in and preserved by billing settings edits until explicitly released',()=>{const current={migrationHold:true};assert.equal(app.sanitizeBillingSettings({},current).migrationHold,true);const data=fixture();data.settings.billing.migrationHold=false;assert.equal(app.standaloneBillingAutomation({...data,customers:[],invoices:[],radiusUsers:[]}).skipped,undefined);});
test('SQL synchronization preserves distinct RouterOS usernames when deleting and re-inserting managed rows',()=>{const names=['Sample','sample','sample '],rows={radcheck:names.map(username=>({username,attribute:'Cleartext-Password',op:':=',value:'unit'}))},result=require('../src/freeradius-sql').__test.buildSql(rows);assert.deepEqual(result.currentManaged.usernames,names);assert.match(result.sql,/DELETE FROM radcheck WHERE username IN \('Sample', 'sample', 'sample '\)/);});

function zeroScheduleFixture() {
  const data = createDefaultStore();
  data.settings.appMode = 'standalone';
  data.settings.billingSource = 'local';
  data.settings.waGateway.enabled = true;
  data.customers = [{ id: 'sample', username: 'sample', name: 'Sample', phone: '081111111111', status: 'active', price: 100000, activeDate: '2026-01-10', dueDay: 10 }];
  data.radiusUsers = [{ id: 'sample-user', customerId: 'sample', username: 'sample', status: 'active', serviceType: 'pppoe' }];
  return data;
}
const scheduleNow = new Date('2026-12-10T02:00:00Z');

test('fresh billing defaults disable every scheduled charge trigger', () => {
  const billing = createDefaultStore().settings.billing;
  for (const field of ['fixedInvoiceAdvanceDays', 'notificationBeforeDueDays', 'suspendGraceDays', 'autoTerminateAfterDays']) assert.equal(billing[field], 0);
  assert.equal(app.sanitizeBillingSettings().fixedInvoiceAdvanceDays, 0);
});
test('zero invoice advance never schedules an invoice even at or past due date for fixed and cycle', () => {
  const settings = { fixedInvoiceAdvanceDays: 0, postpaidDueDay: 10 };
  for (const today of ['2026-12-09', '2026-12-10', '2026-12-31']) {
    assert.equal(app.invoiceGenerationDue(settings, '2026-12', today), false);
    for (const billingPeriod of ['fixed', 'cycle']) assert.equal(app.customerInvoiceGenerationDue(settings, { dueDay: 10, paymentType: 'postpaid', billingPeriod }, '2026-12', today), false);
  }
});
test('zero schedules leave invoice, reminder and service state unchanged', () => {
  const data = zeroScheduleFixture();
  data.invoices = [{ id: 'old', customerId: 'sample', period: '2026-11', amount: 100000, status: 'pending', dueDate: '2026-11-10', invoiceIssuedPending: true }];
  const before = structuredClone(data);
  const result = app.standaloneBillingAutomation(data, {}, { now: scheduleNow });
  for (const key of ['created', 'invoiceIssuedInvoices', 'reminderInvoices', 'isolatedUsers', 'terminatedUsers']) assert.deepEqual(result[key], []);
  assert.deepEqual(data, before);
});
test('an explicitly enabled invoice schedule runs once without enabling reminder or isolation', () => {
  const data = zeroScheduleFixture();
  data.settings.billing = app.sanitizeBillingSettings({ fixedInvoiceAdvanceDays: 1 }, data.settings.billing);
  const first = app.standaloneBillingAutomation(data, {}, { now: scheduleNow });
  assert.equal(first.created.length, 1);
  assert.equal(first.invoiceIssuedInvoices.length, 1);
  assert.equal(first.reminderInvoices.length, 0);
  assert.equal(first.isolatedUsers.length, 0);
  assert.equal(app.standaloneBillingAutomation(data, {}, { now: scheduleNow }).created.length, 0);
  assert.equal(data.invoices.length, 1);
});
test('returning invoice schedule to zero stops new and deferred automatic invoice messages', () => {
  const data = zeroScheduleFixture();
  data.settings.billing.fixedInvoiceAdvanceDays = 7;
  app.standaloneBillingAutomation(data, {}, { now: scheduleNow });
  const original = data.invoices[0];
  data.settings.billing = app.sanitizeBillingSettings({ fixedInvoiceAdvanceDays: 0 }, data.settings.billing);
  data.waMessages = [];
  delete original.invoiceIssuedSentAt;
  original.invoiceIssuedPending = true;
  const before = structuredClone(data);
  const result = app.standaloneBillingAutomation(data, {}, { now: new Date('2027-01-10T02:00:00Z') });
  assert.deepEqual(result.created, []);
  assert.deepEqual(result.invoiceIssuedInvoices, []);
  assert.deepEqual(data, before);
});
test('reminder trigger is independent and zero never sends a reminder', () => {
  const data = zeroScheduleFixture();
  data.invoices = [{ id: 'unpaid', customerId: 'sample', period: '2026-12', amount: 100000, status: 'pending', dueDate: '2026-12-10' }];
  assert.equal(app.standaloneBillingAutomation(data, {}, { now: scheduleNow }).reminderInvoices.length, 0);
  data.settings.billing.notificationBeforeDueDays = 1;
  const enabled = app.standaloneBillingAutomation(data, {}, { now: scheduleNow });
  assert.equal(enabled.reminderInvoices.length, 1);
  assert.equal(enabled.created.length, 0);
});
test('activation skips missed reminders and deferred notices but keeps future reminders', () => {
  const data = zeroScheduleFixture();
  data.settings.waGateway.enabled = false;
  Object.assign(data.settings.billing, { notificationBeforeDueDays: 2, notificationSendTime: '08:00', fixedInvoiceAdvanceDays: 0 });
  data.invoices = [{ id: 'unpaid', customerId: 'sample', period: '2026-12', amount: 100000, status: 'pending',
    dueDate: '2026-12-10', createdAt: '2026-12-01T00:00:00Z', invoiceIssuedPending: true, invoiceIssuedDeferredDate: '2026-12-07' }];
  app.updateWaGatewaySettings(data, { enabled: true }, new Date('2026-12-08T05:00:00Z'));
  const run = () => app.standaloneBillingAutomation(data, {}, { now: new Date('2026-12-09T05:00:00Z') });
  assert.equal(run().reminderInvoices.length, 0);
  assert.deepEqual(data.waMessages, []);
  data.invoices[0].dueDate = '2026-12-11';
  assert.equal(run().reminderInvoices.length, 1);
  assert.equal(data.waMessages.length, 1);
  data.settings.billing.fixedInvoiceAdvanceDays = 7;
  assert.equal(run().invoiceIssuedInvoices.some(row => row.id === 'unpaid'), false);
});
test('saved schedule values survive shape loading and partial settings saves', () => {
  const billing = { postpaidDueDay: 15, fixedInvoiceAdvanceDays: 3, notificationBeforeDueDays: 2, suspendGraceDays: 5, autoTerminateAfterDays: 30, notifyInvoiceIssued: false, notifyPaymentStatus: false, notifyMemberStatus: false, mergeInvoice: true, bhpUsoEnabled: true };
  const shaped = ensureShape({ settings: { billing } }).settings.billing;
  const next = app.sanitizeBillingSettings({ notificationSendTime: '09:00' }, shaped);
  for (const [field, value] of Object.entries(billing)) assert.equal(next[field], value, field);
  assert.equal(next.notificationSendTime, '09:00');
  assert.equal(app.sanitizeBillingSettings({ fixedInvoiceAdvanceDays: 0 }, next).fixedInvoiceAdvanceDays, 0);
});
test('migration hold is released only by explicitly saving a positive schedule', () => {
  const current = { ...createDefaultStore().settings.billing, migrationHold: true, fixedInvoiceAdvanceDays: 7 };
  for (const payload of [{}, { notificationSendTime: '09:00' }, { fixedInvoiceAdvanceDays: 0 }, { fixedInvoiceAdvanceDays: 'invalid' }, { migrationHold: false }]) assert.equal(app.sanitizeBillingSettings(payload, current).migrationHold, true);
  for (const field of ['fixedInvoiceAdvanceDays', 'notificationBeforeDueDays', 'suspendGraceDays', 'autoTerminateAfterDays']) {
    const next = app.sanitizeBillingSettings({ [field]: 1 }, current);
    assert.equal(next.migrationHold, false);
    assert.equal(next[field], 1);
  }
  assert.equal(current.migrationHold, true);
});
test('zero schedules do not prevent an explicitly recorded manual payment', () => {
  const data = zeroScheduleFixture();
  data.invoices = [{ id: 'pay-manual', customerId: 'sample', period: '2026-12', amount: 100000, status: 'pending', dueDate: '2026-12-10' }];
  finance.markInvoicePaid(data, 'pay-manual', { method: 'cash' });
  assert.equal(data.invoices[0].status, 'paid');
  assert.equal(data.payments.length, 1);
});
