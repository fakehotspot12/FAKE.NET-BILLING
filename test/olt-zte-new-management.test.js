'use strict';

const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{PassThrough}=require('node:stream');
const vm=require('node:vm');
test('Huawei/FiberHome management is off for fresh installs or old settings without the new selector',()=>{
 for(const onuAcs of[undefined,{enabled:false,acsUrl:''}, {enabled:true,acsUrl:'http://192.0.2.10:7547/'}]){
  const device={onuAcs};assert.equal(fresh.enabled(device),false);assert.equal((policy.settings(device).newOnuManagementVendors||[]).length,0);
 }
});
test('one Huawei/FiberHome checkbox saves both vendors together and retains URL-only control',async()=>{
 const source=fs.readFileSync('public/olt-settings.js','utf8');
 for(const previous of[[],['huawei'],['fiberhome'],['huawei','fiberhome']]){
  let save,html,body,refreshes=0;const form={elements:{newManagementHuaweiFiberhome:{checked:previous.length>0},acsEnabled:{checked:true},acsUrl:{value:'http://192.0.2.10:7547/'}},querySelector:()=>({before:()=>{}})},sandbox={window:{},document:{querySelector:()=>({closest:()=>form}),createElement:()=>({}),getElementById:()=>({textContent:''})},URLSearchParams,setTimeout,clearTimeout};
  vm.runInNewContext(source,sandbox);const ctx={row:{id:'unit',revision:'old'},owner:{api:async(path,input)=>{if(!input)return{onuAcs:{enabled:true,newOnuManagementVendors:previous,acsUrl:'http://192.0.2.10:7547/'}};body=JSON.parse(input.body);},setToast:()=>{}},openForm:(title,value,handler)=>{html=value;save=handler;},esc:String,active:()=>true,refresh:async()=>{refreshes++;}};
  await sandbox.window.FakenetOltSettings.acs(ctx);assert.equal((html.match(/name="newManagementHuaweiFiberhome"/g)||[]).length,1);assert.equal(/name="newManagementHuaweiFiberhome" checked/.test(html),previous.length>0);
  form.elements.newManagementHuaweiFiberhome.checked=true;form.elements.acsEnabled.checked=false;form.elements.newManagementHuaweiFiberhome.onchange({target:{checked:true}});assert(form.elements.acsEnabled.checked);await save({},form);assert.deepEqual(body.onuAcs.newOnuManagementVendors,['huawei','fiberhome']);assert.equal(body.settingsRevision,'old');assert.equal(body.onuAcs.managementEnabled,false);assert.equal(body.onuAcs.huaweiManagementEnabled,false);
  form.elements.newManagementHuaweiFiberhome.checked=false;await save({},form);assert.deepEqual(body.onuAcs.newOnuManagementVendors,[]);assert.equal(body.onuAcs.enabled,true);assert.equal(refreshes,2);
 }
});
const fresh=require('../src/olt-zte-new-management'),reg=require('../src/olt-zte-registration'),policy=require('../src/olt-acs-policy'),acs=require('../src/olt-zte-acs'),pnp=require('../src/olt-zte-pnp'),vendors=require('../src/olt-vendors');
const fns=require('./helpers/olt-settings-fixture'),base=require('./helpers/olt-registration-fixture');
function equip(sn,model='EG8145V5',version='V5.3',omcc='a0'){return`Vendor ID: ${sn.slice(0,4)}\nVersion: ${version}\nSN: ${sn}\nEquipment ID: ${model}\nOMCC version: ${omcc}\nOLT#`;}
function snapshot(onus=[]){return{nativeComplete:true,checkedAt:new Date().toISOString(),onus};}
function fixture(serial='HWTC11223344'){
 const f=fns.fixture();f.model.onu.serialNumber=serial;f.device.onuAcs={enabled:true,managementEnabled:false,huaweiManagementEnabled:false,newOnuManagementVendors:['huawei','fiberhome'],acsUrl:'http://192.0.2.10:7547/'};
 f.model.onu.gems.push({id:2,tcont:1,downstream:'DOWN60'});f.model.onu.services.push({id:2,gem:2,userVlan:100,vlan:100});f.model.management.push({name:'FBV100',gem:2,vlan:100});
 fresh.configure(f.device,snapshot([{id:'1/1/1:99',serialNumber:'HWTC00000099',status:'offline'}]),f.actor);
 const job={id:'new-registration',ponKey:'1/1/13',serialNumber:f.model.onu.serialNumber,address:f.model.onu.address,type:f.model.onu.type,status:'verified',actorId:f.actor.id};job.managementEnrollment=fresh.enrollment(f.device,job);reg.record(f.device,job);fresh.registered(f.device,job,f.actor);
 return{...f,job};
}
function reply(command,f){
 if(command==='show gpon remote-onu equip gpon-onu_'+f.model.onu.address)return f.equip||equip(f.model.onu.serialNumber);
 if(command.startsWith('tr069-mgmt ')){if(!f.model.extra.includes(command))f.model.extra.push(command);return`OLT(gpon-onu-mng ${f.model.onu.address})#`;}
 return fns.reply(command,f.model);
}
function options(f,sent=[]){return{persist:async(device,id,item)=>fresh.record(device,id,item),validate:async()=>{},acsSources:async()=>[],transportOptions:{transports:{commands:async({commands})=>{sent.push(...commands);return{success:true,submitted:commands.includes('configure terminal'),outputs:commands.map(command=>({command,stdout:reply(command,f)}))};}}}};}
test('separate Huawei and FiberHome selections reject other vendors and default off',()=>{
 assert(!fresh.enabled({vendor:'zte'}));
 for(const value of [true,'huawei',['zte'],['huawei','huawei'],['huawei','fiberhome','zte']])assert.throws(()=>policy.normalize({enabled:true,acsUrl:'http://192.0.2.10/',newOnuManagementVendors:value}));
 assert.throws(()=>policy.normalize({enabled:true,acsUrl:'http://192.0.2.10/',newOnuManagementEnabled:true}));
 const ui=fs.readFileSync('public/olt-settings.js','utf8');assert.match(ui,/name="newManagementHuaweiFiberhome"/);assert(!ui.includes('name="newManagementHuawei"'));assert(!ui.includes('name="newManagementFiberhome"'));assert(!ui.includes('kecuali ZTE'));assert.match(fs.readFileSync('deploy/release-files.list','utf8'),/src\/olt-zte-new-management.js/);
});
test('activation requires complete fresh native identities, including offline ONUs; save does not enqueue them',()=>{
 for(const bad of[{...snapshot(),nativeComplete:false},{...snapshot(),checkedAt:'2000-01-01T00:00:00Z'},snapshot([{id:'1/1/1:1',serialNumber:'HWTC00000099'},{id:'1/1/2:1',serialNumber:'HWTC00000099'}]),snapshot([{id:'invalid',serialNumber:'HWTC00000099'}])]){
  const f=fixture();delete f.device.onuNewManagement;assert.throws(()=>fresh.configure(f.device,bad,f.actor));assert(!f.device.onuNewManagement);
 }
 const f=fixture(),before=structuredClone(f.model);assert.equal(fresh.summary(f.device).excluded,1);assert.equal(fresh.enrollment(f.device,{serialNumber:'HWTC00000099'}),null);fresh.configure(f.device,null,f.actor);assert.deepEqual(f.model,before);assert.equal(fresh.summary(f.device).total,1);
});
test('exclusions survive restart, toggle, history pruning and connection changes; late callbacks cannot enroll old devices',()=>{
 const f=fixture();f.device.onuAcs.newOnuManagementVendors=[];fresh.cancel(f.device);const old=JSON.parse(JSON.stringify(f.device));f.device=old;f.device.onuRegistrationJobs=[];f.device.cliUsername='changed-operator';f.device.onuAcs.newOnuManagementVendors=['huawei','fiberhome'];
 fresh.configure(f.device,snapshot([]),f.actor);assert(fresh.current(f.device).excluded.includes('HWTC00000099'));assert(!fresh.enrollment(f.device,{serialNumber:'HWTC00000099'}));
 const count=fresh.summary(f.device).total;fresh.registered(f.device,f.job,f.actor);fresh.registered(f.device,{...f.job,id:'old-job',managementEnrollment:undefined},f.actor);assert.equal(fresh.summary(f.device).total,count);
});
test('baseline, relocation, old epoch, incomplete jobs and manual maintenance cannot mint eligibility',()=>{
 for(const change of[job=>job.relocation={oldAddress:'1/1/1:1'},job=>job.managementEnrollment.revision='old',job=>job.managementEnrollment.startedAt='2000-01-01T00:00:00Z',job=>job.kind='tr069',job=>job.status='checking',job=>job.managementEnrollment=undefined]){
  const f=fixture();fresh.current(f.device).items=[];change(f.job);fresh.registered(f.device,f.job,f.actor);assert.equal(fresh.summary(f.device).total,0);
 }
});
test('legacy backfill and inline TR069 remain inactive in migration even when old settings or pending queues survive',async()=>{
 const f=fixture(),before=structuredClone(f.model);f.device.onuAcs.managementEnabled=true;f.device.onuAcs.huaweiManagementEnabled=true;
 f.device.onuHuaweiManagement={connection:reg.connection(f.device),status:'pending',items:[{serialNumber:f.model.onu.serialNumber,address:f.model.onu.address,status:'pending'}]};
 f.device.onuManagementCleanup={connection:reg.connection(f.device),status:'pending',items:[]};f.device.onuUrlSync={connection:reg.connection(f.device),status:'pending',url:f.device.onuAcs.acsUrl,items:[]};
 assert(!require('../src/olt-zte-huawei-iphost').enabled(f.device));assert(!require('../src/olt-zte-management-cleanup').pending(f.device));assert(!require('../src/olt-zte-url-sync').pending(f.device));
 assert.throws(()=>require('../src/olt-zte-url-sync').enqueue(f.data,f.device,snapshot(),f.actor));assert.throws(()=>require('../src/olt-zte-management-cleanup').enqueue(f.device,snapshot(),f.actor));
 assert.equal(require('../src/olt-zte-vlan-sync').enqueue(f.device,snapshot(),f.actor,'1/1/13',[100]),null);
 const preset=policy.preset(f.device,{vlanMode:'selected',vlans:[101,102],tr069:{enabled:true,acsUrl:f.device.onuAcs.acsUrl}});assert.deepEqual(preset.vlans,[100,101,102]);assert(!require('../src/olt-zte-tr069').active(preset.tr069));assert.deepEqual(f.model,before);
});
test('physical OMCI identity allows only Huawei and FiberHome, never configured template names',()=>{
 for(const sn of ['ZTEG11223344','ZTGE11223344','ZICG11223344','RTEG11223344'])assert.equal(fresh.classify(equip(sn,'F609'),sn).decision,'unsupported-vendor');
 for(const[sn,model,version,omcc]of[['HWTC11223344','EG8145V5','V5.3','a0'],['FHTT11223344','AN5506-04','V1.0','a0'],['FHTT11223344','HG6145F','V1.0','a0']])assert.equal(fresh.classify(equip(sn,model,version,omcc),sn).decision,'compatible');
 for(const[sn,text]of[['HWTC11223344',equip('HWTC55667788')],['HWTC11223344','Type: HUAWEI\n']])assert.equal(fresh.classify(text,sn).decision,'unknown');
});
test('new compatible ONU receives one IP Host and ACS URL with Internet/GEM/WiFi and other hosts preserved',async()=>{
 const f=fixture(),sent=[],before=structuredClone(f.model.onu);const result=await fresh.tick(f.data,options(f,sent));assert.equal(result.processed,1);assert.equal(fresh.summary(f.device).counts.done,1,JSON.stringify(fresh.current(f.device)));
 assert.deepEqual(f.model.onu,before);assert(sent.includes('wan 1 service tr069 voip'));assert(sent.some(line=>/^tr069-mgmt 1 .*vlan 100 acs /.test(line)));assert(!sent.some(line=>/^no |^service-port |^service |^gemport |^tcont |^wifi |^reboot|^shutdown/.test(line)));
 const count=sent.length;await fresh.tick(f.data,options(f,sent));assert.equal(sent.length,count);assert(fresh.current(f.device).excluded.includes(f.job.serialNumber));
});
test('a new verified FiberHome can receive management while unrelated vendors cannot enroll',async()=>{
 const f=fixture('FHTT11223344'),sent=[],before=structuredClone(f.model.onu);f.equip=equip(f.job.serialNumber,'AN5506-04','V1.0');
 await fresh.tick(f.data,options(f,sent));assert.equal(fresh.summary(f.device).counts.done,1);assert.deepEqual(f.model.onu,before);assert(sent.includes('wan 1 service tr069 voip'));
 for(const serialNumber of ['ZTEG11223344','ZTGE11223344','ZICG11223344','RTEG11223344'])assert.equal(fresh.enrollment(f.device,{serialNumber}),null);
 const g=fixture();g.device.onuAcs.newOnuManagementVendors=['huawei'];assert.equal(fresh.enrollment(g.device,{serialNumber:'FHTT55667788'}),null);
});
test('adding a vendor re-baselines existing ONUs and invalidates callbacks from the earlier selection',()=>{
 const f=fixture();f.device.onuAcs.newOnuManagementVendors=['huawei'];fresh.configure(f.device,snapshot([]),f.actor);
 const before=fresh.current(f.device).revision;f.device.onuAcs.newOnuManagementVendors=['huawei','fiberhome'];
 assert.throws(()=>fresh.configure(f.device,null,f.actor));assert(fresh.needsBaseline(f.device,['huawei','fiberhome']));
 fresh.configure(f.device,snapshot([{id:'1/1/2:2',serialNumber:'FHTT55667788'}]),f.actor);
 assert.notEqual(fresh.current(f.device).revision,before);assert.equal(fresh.enrollment(f.device,{serialNumber:'FHTT55667788'}),null);assert(!fresh.eligible(f.device,f.job));
});
test('native ZTE, unknown, occupied host, existing ACS and inconsistent ACS identity receive zero mutation commands',async()=>{
 for(const kind of['native','unknown','occupied','existing','acs']){
  const f=fixture(),sent=[];if(kind==='native')f.equip=equip(f.job.serialNumber,'F609').replace('Vendor ID: HWTC','Vendor ID: ZTEG');if(kind==='unknown')f.equip='Type: HUAWEI\n';
  if(kind==='occupied')f.model.extra.push('ip-host 1 ip 192.0.2.1 mask 255.255.255.0');if(kind==='existing')f.model.extra.push('tr069-mgmt 1 state unlock tag pri 0 vlan 100 acs http://192.0.2.9/');
  const opt=options(f,sent);if(kind==='acs')opt.acsSources=async()=>[{serialNumber:'HWTC55667788',deviceId:'wrong'}];await fresh.tick(f.data,opt);assert.equal(fresh.summary(f.device).counts.protected,1,kind);assert(!sent.includes('configure terminal'),kind);
 }
});
test('disable, manual override, moved SN and revoked role never write or delete existing configuration',async()=>{
 for(const kind of['disabled','manual','moved','revoked']){
  const f=fixture(),sent=[],before=structuredClone(f.model);if(kind==='disabled'){f.device.onuAcs.newOnuManagementVendors=[];fresh.cancel(f.device);}if(kind==='manual')require('../src/olt-onu-policy').save(f.device,f.job.serialNumber,{acs:'manual'});if(kind==='moved')f.device.onuRegistrationJobs[0].address='1/1/13:99';if(kind==='revoked')f.actor.active=false;
  await fresh.tick(f.data,options(f,sent));assert(!sent.includes('configure terminal'),kind);assert.deepEqual(f.model,before,kind);
 }
});
test('uncertain send is not replayed and the native grant rechecks identity immediately before writes',async()=>{
 const f=fixture(),sent=[],opt=options(f,sent),normal=opt.transportOptions.transports.commands;opt.transportOptions.transports.commands=async request=>request.commands.includes('configure terminal')?{success:false,submitted:true,error:'timeout',outputs:[]}:normal(request);
 await fresh.tick(f.data,opt);assert.equal(fresh.summary(f.device).counts.uncertain,1);const count=sent.length;await fresh.tick(f.data,opt);assert.equal(sent.length,count);
 const g=fixture(),item=fresh.current(g.device).items[0];item.status='running';const before=fns.snapshot(g),native=acs.build(before.state,{enabled:true,managementEnabled:true,acsUrl:g.device.onuAcs.acsUrl},'enable'),spec={phase:'acs-onu',device:g.device,...before,value:{...before.value,operation:'enable',newAutomatic:item.id,equipmentProof:equip(g.job.serialNumber),tr069:native.config},native};assert(acs.authorize(spec));
 assert.throws(()=>fresh.verifyEquipment([{command:'show gpon remote-onu equip gpon-onu_'+item.address,stdout:equip(g.job.serialNumber,'F609','V5.3')}],acs.authorize(spec)),/Identitas/);
 g.device.onuAcs.newOnuManagementVendors=[];assert.throws(()=>acs.authorize(spec),/Izin/);
});
test('real registration path records new enrollment, suppresses legacy TR069 and does not enroll baseline SNs',async()=>{
 for(const existing of[false,true]){
  const f=base.fixture();f.model.onu.serialNumber='HWTC11223344';f.device.onuAcs={enabled:true,managementEnabled:true,newOnuManagementVendors:['huawei','fiberhome'],acsUrl:'http://192.0.2.10:7547/'};
  fresh.configure(f.device,snapshot(existing?[{id:'1/1/1:1',serialNumber:f.model.onu.serialNumber}]:[]),f.actor);
  const sent=[],opt={explicitDevAccess:true,transportOptions:{transports:{commands:async({commands})=>{sent.push(...commands);return base.response(commands,f.model);}}}};
  await pnp.read(f.data,f.device,f.actor,base.key,opt);pnp.savePreset(f.data,f.device,f.actor,{ponKey:base.key,vlanMode:'selected',vlans:[101,102],bandwidthMode:'auto60',onuType:'',requestedEnabled:true,presetRevision:''});
  const job=await reg.processJob(f.data,f.device,f.actor,base.key,f.model.onu.serialNumber,{...opt,persist:async job=>{reg.record(f.device,job);fresh.registered(f.device,job,f.actor);}});
  assert.equal(job.status,'verified',job.message);assert.equal(Boolean(job.managementEnrollment),!existing);assert.equal(fresh.summary(f.device).total,existing?0:1);assert(!sent.some(line=>/^tr069-mgmt |^ip-host /.test(line)));assert.deepEqual(f.model.onu.services.map(row=>row.vlan),[100,101,102]);
 }
});
test('native interactive session enforces physical identity, mode, intent and full readback for the new grant',async()=>{
 const f=fixture(),item=fresh.current(f.device).items[0];item.status='running';const before=fns.snapshot(f),native=acs.build(before.state,{enabled:true,managementEnabled:true,acsUrl:f.device.onuAcs.acsUrl},'enable'),spec={phase:'acs-onu',device:f.device,...before,value:{...before.value,operation:'enable',newAutomatic:item.id,equipmentProof:equip(f.job.serialNumber),tr069:native.config},native},[,context,transport]=await vendors.loadLibrary();
 const result=await context.withContext(f.data,f.device,()=>{context.authorizeRegistrationOperation(spec);context.current().registrationGrant.used=true;return transport.shellSession({olt:vendors.legacyDevice(f.device),password:'unit',commands:acs.writeCommands(spec),timeoutMs:3000},({ready})=>{const stream=new PassThrough();stream.write=chunk=>{const text=reply(String(chunk).trim(),f);queueMicrotask(()=>stream.emit('data',text));return true;};ready(stream,()=>{},true);queueMicrotask(()=>stream.emit('data','OLT#'));});},{registrationActionAllowed:true});
 assert(result.success,result.error);assert(result.submitted);assert(result.verified);
});
