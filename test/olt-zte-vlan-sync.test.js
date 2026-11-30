'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const sync=require('../src/olt-zte-vlan-sync'),cleanup=require('../src/olt-zte-management-cleanup'),acs=require('../src/olt-zte-acs'),pnp=require('../src/olt-zte-pnp'),reg=require('../src/olt-zte-registration'),fns=require('./helpers/olt-settings-fixture');
const REV='11111111-1111-4111-8111-111111111111';
function fixture(){
 const f=fns.fixture(),key=f.model.onu.address.split(':')[0],connection=cleanup.connection(f.device);f.key=key;f.device.onuAcs={enabled:false,managementEnabled:false,acsUrl:''};
 f.device.onuPnpPresets={[key]:{ponKey:key,vlans:[101,1011,1012,1013],vlanMode:'selected',bandwidthMode:'auto60',bandwidth:'UP60',onuType:'',requestedEnabled:true,tr069:f.device.onuAcs,connection,revision:REV,updatedAt:new Date().toISOString()}};
 f.device.onuRegistration={[key]:{enabled:true,presetRevision:REV,connection,actorId:f.actor.id,updatedAt:new Date().toISOString()}};
 f.snapshot={inventoryAvailable:true,checkedAt:new Date().toISOString(),onus:[{id:f.model.onu.address,serialNumber:f.model.onu.serialNumber,status:'online',ponKey:key,model:f.model.onu.type,modelSource:'zte-configured-type'}]};return f;
}
function response(commands,model){return{success:true,submitted:commands.includes('configure terminal'),outputs:commands.map(command=>({command,stdout:/^show vlan \d+$/.test(command)?'vlanid :'+command.split(' ')[2]+'\nOLT#':fns.reply(command,model)}))};}
function options(f,sent=[]){return{snapshot:async()=>f.snapshot,persist:async(device,id,item)=>sync.record(device,id,item),validate:async()=>{},transportOptions:{transports:{commands:async({commands})=>{sent.push(...commands);return response(commands,f.model);}}}};}
test('existing services gain VLAN1011 without removing a VLAN, changing bandwidth, IP Hosts, TR069 or LAN/WLAN',()=>{
 const f=fixture();f.model.extra=['vlan port wifi_0/1 mode tag vlan 101','tr069-mgmt 1 state unlock tag pri 0 vlan 101 acs http://192.0.2.10/'];
 const before=fns.snapshot(f),native=acs.buildVlans(before.state,[1011]),spec={device:f.device,...before,value:{...before.value,operation:'vlan-sync',presetRevision:REV,tr069:native.config},native},original=structuredClone(f.model.onu),extra=[...f.model.extra];assert(acs.authorize(spec));assert(!native.interfaceAdd.some(line=>/^no |^tcont /.test(line)));assert.deepEqual(native.managementWrites,['service FBV1011 gemport 2 vlan 1011']);
 const result=acs.verifyResult(response(acs.writeCommands(spec),f.model),spec);assert(result.configured);assert.deepEqual(result.addedVlans,[1011]);assert.deepEqual(f.model.onu.tcont,original.tcont);assert.deepEqual(f.model.onu.services[0],original.services[0]);assert.deepEqual(f.model.extra,extra);assert.equal(f.model.onu.services.length,2);
});
test('at most two missing VLANs are added per phase and existing service indexes remain stable',()=>{
 const f=fixture(),before=fns.snapshot(f),native=acs.buildVlans(before.state,[1011,1012,1013]);assert.equal(native.managementAdd.length,2);assert.equal(native.interfaceAdd.length,6);const spec={device:f.device,...before,value:{...before.value,operation:'vlan-sync',presetRevision:'new',tr069:native.config},native},result=acs.verifyResult(response(acs.writeCommands(spec),f.model),spec);assert(result.remaining);assert.equal(f.model.onu.services[0].id,1);assert(!f.model.onu.services.some(row=>row.vlan===1013));
});
test('capacity, changed preset, translation and incomplete previous writes never cause replacement or replay',()=>{
 const f=fixture(),before=fns.snapshot(f);for(const alter of[state=>state.unit.limits.gem=1,state=>state.unit.tcont.push({id:2,profile:'UP60'}),state=>state.management.push('service FBV1011 gemport 2 vlan 1011'),state=>state.unit.services.push({id:2,gem:1,vlan:1011,userVlan:101})]){const copy=structuredClone(before.state);alter(copy);assert.throws(()=>acs.buildVlans(copy,[1011]));}
 const native=acs.buildVlans(before.state,[1011]),spec={device:f.device,...before,value:{...before.value,operation:'vlan-sync',presetRevision:'other'},native};assert.throws(()=>acs.authorize(spec),/Preset/);
});
test('one PON queue only targets its own exact SNs and processes one ONU at a time without IP Host provisioning',async()=>{
 const f=fixture(),sent=[];f.snapshot.onus.push({...f.snapshot.onus[0],id:'1/1/7:1',ponKey:'1/1/7',serialNumber:'HWTCDDCCBBAA'});sync.enqueue(f.device,f.snapshot,f.actor,f.key,[1011]);assert.equal(sync.jobs(f.device)[0].items.length,1);
 const result=await sync.tick(f.data,options(f,sent));assert.equal(result.processed,1);assert.equal(sync.summary(f.device)[0].counts.done,1);assert(f.model.onu.services.some(row=>row.vlan===1011));assert(!sent.some(command=>/^ip-host |^tr069-mgmt |^no |gpon-onu_1\/1\/7:/.test(command)));
});
test('offline targets defer while manual PONs, revoked actors and changed presets never receive mutations',async()=>{
 const f=fixture(),sent=[];sync.enqueue(f.device,f.snapshot,f.actor,f.key,[1011]);f.snapshot.onus[0].status='offline';await sync.tick(f.data,options(f,sent));assert.equal(sent.length,0);assert.equal(sync.summary(f.device)[0].counts.offline,1);
 f.device.onuRegistration[f.key].enabled=false;assert(!sync.pending(f.device,sync.jobs(f.device)[0]));await sync.tick(f.data,options(f,sent));assert.equal(sent.length,0);
});
test('saving VLAN-only changes retains an already enabled automatic PON and only queues newly added VLANs',()=>{
 const f=fixture(),after=pnp.presets(f.device)[f.key],before={...after,vlans:[101],revision:'old'},automatic=reg.settings(f.device)[f.key],job=sync.presetSaved(f.device,f.snapshot,f.actor,before,automatic,after);assert.deepEqual(job.vlans,[101,1011,1012,1013]);assert(reg.settings(f.device)[f.key].enabled);
 const g=fixture(),next=pnp.presets(g.device)[g.key];assert.equal(sync.presetSaved(g.device,g.snapshot,g.actor,{...next,bandwidth:'other'},reg.settings(g.device)[g.key],next),null);assert.equal(sync.jobs(g.device).length,0);
});
test('interrupted VLAN work never repeats a batch that is still missing',async()=>{
 const f=fixture(),sent=[];sync.enqueue(f.device,f.snapshot,f.actor,f.key,[1011]);Object.assign(sync.jobs(f.device)[0].items[0],{status:'running',sentVlans:[1011]});await sync.tick(f.data,options(f,sent));assert.equal(sync.summary(f.device)[0].counts.protected,1);assert(!sent.includes('configure terminal'));
});
test('public progress follows the existing modal polling and installer manifest includes both job modules',()=>{
 const ui=fs.readFileSync('public/olt-registration.js','utf8'),manifest=fs.readFileSync('deploy/release-files.list','utf8');assert.match(ui,/oltVlanSyncStatus/);assert.match(ui,/vlanSync=value.vlanSync\|\|\[\]/);assert.match(manifest,/src\/olt-zte-vlan-sync.js/);assert.match(manifest,/src\/olt-zte-management-cleanup.js/);
});
test('native session verifies the OLT VLAN before any write and rejects a missing VLAN without creating it',async()=>{
 const f=fixture(),before=fns.snapshot(f),native=acs.buildVlans(before.state,[1011]),spec={phase:'acs-onu',device:f.device,...before,value:{...before.value,operation:'vlan-sync',presetRevision:REV,tr069:native.config},native},vendors=require('../src/olt-vendors'),[,context,transport]=await vendors.loadLibrary(),{PassThrough}=require('node:stream');
 const run=available=>context.withContext(f.data,f.device,()=>{context.authorizeRegistrationOperation(spec);context.current().registrationGrant.used=true;return transport.shellSession({olt:vendors.legacyDevice(f.device),password:'unit',commands:acs.writeCommands(spec),timeoutMs:3000},({ready})=>{const stream=new PassThrough();stream.write=chunk=>{const command=String(chunk).trim(),text=command==='show vlan 1011'&&!available?'vlanid :102\nOLT#':response([command],f.model).outputs[0].stdout;queueMicrotask(()=>stream.emit('data',text));return true;};ready(stream,()=>{},true);queueMicrotask(()=>stream.emit('data','OLT#'));});},{registrationActionAllowed:true});
 const held=await run(false);assert(!held.success);assert.equal(held.submitted,false);assert.equal(f.model.onu.services.length,1);
 const written=await run(true);assert(written.success,written.error);assert(written.verified);assert(written.submitted);assert.equal(f.model.onu.services.length,2);
});
