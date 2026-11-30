'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const urls=require('../src/olt-zte-url-sync'),acs=require('../src/olt-zte-acs'),tr=require('../src/olt-zte-tr069'),policy=require('../src/olt-onu-policy'),fns=require('./helpers/olt-settings-fixture');
const URL='http://192.0.2.10:7547/',OLD='http://192.0.2.20:7547/';
function fixture(){const f=fns.fixture();f.device.onuAcs={enabled:true,managementEnabled:false,acsUrl:URL};f.snapshot={inventoryAvailable:true,status:'online',checkedAt:new Date().toISOString(),onus:[{id:f.model.onu.address,serialNumber:f.model.onu.serialNumber,name:'Pelanggan Uji',status:'online',model:f.model.onu.type,modelSource:'zte-configured-type'}]};f.model.extra=['tr069-mgmt 1 state unlock tag pri 2 vlan 101 acs '+OLD];return f;}
function reply(command,model){
 const direct=command.match(/^tr069-mgmt (\d+) acs (\S+)$/);if(direct){let found=false;model.extra=model.extra.map(line=>{if(line.startsWith('tr069-mgmt '+direct[1]+' ')&&/ acs \S+$/.test(line)){found=true;return line.replace(/ acs \S+$/,' acs '+direct[2]);}return line;});if(!found)model.extra.push(command);return`OLT(gpon-onu-mng ${model.onu.address})#`;}
 if(/^tr069-mgmt \d+ state /.test(command)){model.extra=model.extra.filter(line=>!line.startsWith(command.split(' ').slice(0,2).join(' ')+' '));model.extra.push(command);return`OLT(gpon-onu-mng ${model.onu.address})#`;}
 return fns.reply(command,model);
}
const response=(commands,model)=>({success:true,submitted:commands.includes('configure terminal'),outputs:commands.map(command=>({command,stdout:reply(command,model)}))});
const options=(f,sent=[])=>({snapshot:async()=>f.snapshot,persist:async(device,id,item)=>urls.record(device,id,item),validate:async()=>{},transportOptions:{transports:{commands:async({commands})=>{sent.push(...commands);return response(commands,f.model);}}}});
test('URL-only update preserves locked state, native VLAN/priority, every IP Host and Internet service',()=>{
 const f=fixture();f.model.extra[0]=f.model.extra[0].replace('unlock','lock');f.model.extra.push('ip-host 2 dhcp-enable enable ping-response enable traceroute-response enable','vlan-filter iphost 2 pri 0 vlan 101');const before=fns.snapshot(f),native=acs.buildUrl(before.state,URL,[OLD]),spec={device:f.device,...before,value:{...before.value,operation:'url-sync',tr069:native.config},native};
 assert.deepEqual(native.managementWrites,['tr069-mgmt 1 acs '+URL]);assert.deepEqual(native.interfaceAdd,[]);assert(acs.authorize(spec));const original=structuredClone(f.model.onu),hosts=before.state.hosts,result=acs.verifyResult(response(acs.writeCommands(spec),f.model),spec);assert(result.configured);assert.deepEqual(f.model.onu,original);assert(f.model.extra[0].includes('state lock tag pri 2 vlan 101'));assert.deepEqual(fns.snapshot(f).state.hosts,hosts);
});
test('missing TR069 can use existing VLAN100 service without adding DHCP, IP Host, GEM or VLAN',()=>{
 const f=fixture();f.model.extra=[];f.model.onu.services[0].vlan=f.model.onu.services[0].userVlan=100;f.model.management[0].vlan=100;const before=fns.snapshot(f),native=acs.buildUrl(before.state,URL,[]),spec={device:f.device,...before,value:{...before.value,operation:'url-sync',tr069:native.config},native};assert.equal(native.managementWrites.length,1);assert.match(native.managementWrites[0],/^tr069-mgmt /);assert.deepEqual(native.interfaceAdd,[]);assert(acs.verifyResult(response(acs.writeCommands(spec),f.model),spec).configured);
});
test('missing routes, foreign ACS, multiple TR069 entries and changed policy are held before mutations',()=>{
 const f=fixture();assert.throws(()=>acs.buildUrl(fns.snapshot(f).state,URL,[]),/berbeda/);f.model.extra=[];assert.throws(()=>acs.buildUrl(fns.snapshot(f).state,URL,[]),/Jalur TR069/);
 f.model.extra=['tr069-mgmt 1 state unlock tag pri 2 vlan 101 acs '+OLD,'tr069-mgmt 2 state unlock tag pri 2 vlan 101 acs '+OLD];assert.throws(()=>acs.buildUrl(fns.snapshot(f).state,URL,[OLD]));
 const g=fixture(),before=fns.snapshot(g),native=acs.buildUrl(before.state,URL,[OLD]),spec={device:g.device,...before,value:{...before.value,operation:'url-sync'},native};g.device.onuAcs.enabled=false;assert.throws(()=>acs.authorize(spec),/Pengaturan/);g.device.onuAcs.enabled=true;policy.save(g.device,g.model.onu.serialNumber,{acs:'disabled'});assert.throws(()=>acs.authorize(spec),/pengecualian/);
});
test('queue includes pre-checkbox registrations with zero billing registration history and does not adopt manual exceptions',()=>{
 const f=fixture();assert.equal(f.device.onuRegistrationJobs,undefined);urls.enqueue(f.data,f.device,f.snapshot,f.actor,{acsUrl:OLD});assert.equal(urls.summary(f.device).total,1);assert.equal(urls.summary(f.device).counts.pending,1);const id=urls.summary(f.device).id;assert.equal(urls.enqueue(f.data,f.device,f.snapshot,f.actor,{acsUrl:OLD}).id,id);
 const g=fixture();policy.save(g.device,g.model.onu.serialNumber,{acs:'manual',acsUrl:'http://192.0.2.99/'});urls.enqueue(g.data,g.device,g.snapshot,g.actor,{acsUrl:OLD});assert.equal(urls.summary(g.device).counts.protected,1);
});
test('new URL replaces only the exact inherited prior URL; probe already/no-route paths never submit writes',async()=>{
 const f=fixture(),sent=[];urls.enqueue(f.data,f.device,f.snapshot,f.actor,{acsUrl:OLD});const before=structuredClone(f.model.onu);await urls.tick(f.data,options(f,sent));assert.equal(urls.summary(f.device).counts.applied,1);assert.deepEqual(f.model.onu,before);assert.equal(sent.filter(row=>row==='configure terminal').length,1);assert(f.model.extra[0].endsWith(URL));
 const g=fixture(),other=[];g.model.extra[0]=g.model.extra[0].replace(OLD,URL);urls.enqueue(g.data,g.device,g.snapshot,g.actor,{acsUrl:OLD});await urls.tick(g.data,options(g,other));assert.equal(urls.summary(g.device).counts.already,1);assert(!other.includes('configure terminal'));
 const h=fixture();h.model.extra=[];urls.enqueue(h.data,h.device,h.snapshot,h.actor,{acsUrl:OLD});await urls.tick(h.data,options(h));assert.equal(urls.summary(h.device).counts.applied,1);assert.equal(h.model.onu.services.length,1);assert.equal(h.model.onu.services[0].vlan,101);
});
test('offline, moved SN, revoked actor and switched-off URL push never receive native writes',async()=>{
 const f=fixture(),sent=[];urls.enqueue(f.data,f.device,f.snapshot,f.actor,{acsUrl:OLD});f.snapshot.onus[0].status='offline';await urls.tick(f.data,options(f,sent));assert.equal(sent.length,0);assert.equal(urls.summary(f.device).counts.offline,1);f.device.onuAcs.enabled=false;await urls.tick(f.data,options(f,sent));assert.equal(sent.length,0);
 const g=fixture();urls.enqueue(g.data,g.device,g.snapshot,g.actor,{acsUrl:OLD});g.actor.active=false;await urls.tick(g.data,options(g,sent));assert.equal(sent.length,0);
});
test('report exposes per-ONU reasons and status without raw CLI, secrets, actor or opaque policy fields',()=>{
 const f=fixture();urls.enqueue(f.data,f.device,f.snapshot,f.actor,{acsUrl:OLD});const report=urls.report(f.data,f.device,{search:'uji'});assert.equal(report.total,1);assert.equal(report.items[0].name,'Pelanggan Uji');assert.equal(report.items[0].serialNumber,f.model.onu.serialNumber);assert.equal(report.limit,25);assert(!JSON.stringify(report).includes('connection'));assert(!JSON.stringify(report).includes('cliPassword'));assert.equal(urls.report(f.data,f.device,{status:'applied'}).total,0);
});
test('crashed running job only reconciles, never blindly sends a second URL command',async()=>{
 const f=fixture(),sent=[];urls.enqueue(f.data,f.device,f.snapshot,f.actor,{acsUrl:OLD});f.device.onuUrlSync.items[0].status='running';await urls.tick(f.data,options(f,sent));assert.equal(urls.summary(f.device).counts.uncertain,1);assert(!sent.includes('configure terminal'));
 const g=fixture();urls.enqueue(g.data,g.device,g.snapshot,g.actor,{acsUrl:OLD});g.device.onuUrlSync.items[0].status='running';g.model.extra[0]=g.model.extra[0].replace(OLD,URL);await urls.tick(g.data,options(g));assert.equal(urls.summary(g.device).counts.applied,1);
});
test('native transport checks ONU identity and mode before URL-only writes and verifies the result',async()=>{
 const f=fixture(),before=fns.snapshot(f),native=acs.buildUrl(before.state,URL,[OLD]),spec={phase:'acs-onu',device:f.device,...before,value:{...before.value,operation:'url-sync',tr069:native.config},native},vendors=require('../src/olt-vendors'),[,context,transport]=await vendors.loadLibrary(),{PassThrough}=require('node:stream');
 const raw=await context.withContext(f.data,f.device,()=>{context.authorizeRegistrationOperation(spec);context.current().registrationGrant.used=true;return transport.shellSession({olt:vendors.legacyDevice(f.device),password:'unit',commands:acs.writeCommands(spec),timeoutMs:3000},({ready})=>{const stream=new PassThrough();stream.write=chunk=>{const text=reply(String(chunk).trim(),f.model);queueMicrotask(()=>stream.emit('data',text));return true;};ready(stream,()=>{},true);queueMicrotask(()=>stream.emit('data','OLT#'));});},{registrationActionAllowed:true});assert(raw.success,raw.error);assert(raw.verified);assert(raw.submitted);assert(f.model.extra[0].endsWith(URL));
});
test('source hooks schedule URL sync independently and ship the worker/report with installer release',()=>{
 const server=fs.readFileSync('src/server.js','utf8'),ui=fs.readFileSync('public/olt-settings.js','utf8'),manifest=fs.readFileSync('deploy/release-files.list','utf8');assert.match(server,/urls.enqueue\(store,row,cleanupSnapshot,context.user/);assert.match(server,/\/onu-url-sync/);assert.match(ui,/Hasil Sinkronisasi/);assert.match(ui,/name="acsEnabled"/);assert.match(ui,/enabled:form.elements.acsEnabled.checked/);assert.match(manifest,/src\/olt-zte-url-sync.js/);assert.match(manifest,/test\/olt-zte-url-sync.test.js/);
});
