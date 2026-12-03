'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{PassThrough}=require('node:stream');
const registration=require('../src/olt-zte-registration'),pnp=require('../src/olt-zte-pnp'),vendors=require('../src/olt-vendors');
const{fixture,reply,response,key}=require('./helpers/olt-registration-fixture');
async function seeded(){const f=fixture(),options={explicitDevAccess:true,transportOptions:{transports:{commands:async({commands})=>response(commands,f.model)}}};await pnp.read(f.data,f.device,f.actor,key,options);pnp.savePreset(f.data,f.device,f.actor,{ponKey:key,vlanMode:'selected',vlans:[100,101,102],bandwidthMode:'auto60',onuType:'',requestedEnabled:true,presetRevision:''});return{...f,options};}
test('SN discovery, exact physical PON and 128-slot capacity are verified without inventing an ONU address',async()=>{
 const f=await seeded(),state=await registration.readState(f.data,f.device,key,f.options),config=registration.selection(f.device,state,key);assert.equal(config.createType,true);assert.equal(config.type,registration.TYPE);assert.deepEqual(config.vlans,[100,101,102]);assert(config.policy.profiles.every(row=>row.action==='create'));assert.equal(state.registered,0);
 const prepared=await registration.prepare(f.data,f.device,f.actor,{kind:'manual',ponKey:key,serialNumber:f.model.onu.serialNumber},f.options);assert.equal(prepared.value.serialNumber,f.model.onu.serialNumber);assert(!Object.hasOwn(prepared.value,'address'));assert.equal(f.model.registered,false);
});
test('multi-word models on another PON cannot block manual or automatic PON preparation',async()=>{
 for(const kind of['manual','automation']){
  const f=await seeded(),text=`OltIndex            Model                SN                 PW\n-------------------------------------------------------------------------\ngpon-olt_1/1/11     GM220-S XPON         ZICG00112233       G00112233\ngpon-olt_1/1/13     EG8021V5             ${f.model.onu.serialNumber}       N/A\ngpon-olt_1/1/13     GM220-S XPON         ZICGAABBCCDD       GAABBCCDD\nOLT#`,options={...f.options,transportOptions:{transports:{commands:async({commands})=>{const raw=response(commands,f.model);for(const row of raw.outputs)if(row.command==='show pon onu uncfg')row.stdout=text;return raw;}}}};
  await registration.refreshDiscovery(f.data,f.device,f.actor,options);const page=registration.discoveryPage(f.data,f.device,f.actor,{pon:key});assert.equal(page.total,2);assert(page.onus.every(row=>row.canAuthorize&&!row.ambiguous));assert.equal(page.onus[1].model,'GM220-S XPON');assert(page.onus.every(row=>!Object.hasOwn(row,'password')&&!Object.hasOwn(row,'pw')));
  const plan=await registration.prepare(f.data,f.device,f.actor,{kind,ponKey:key,...(kind==='manual'?{serialNumber:f.model.onu.serialNumber}:{enabled:true})},options);assert.equal(plan.kind,kind);assert.deepEqual(plan.value.vlans,[100,101,102]);assert.equal(f.model.registered,false);
 }
});
test('automation enable and stop persist independently of native PnP; stop never requires reaching OLT',async()=>{
 const f=await seeded(),before=structuredClone(f.model),prepared=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options),input={token:prepared.token,revision:f.device.updatedAt||'',confirmId:f.device.id,confirmTarget:key,confirmImpact:true};
 for(const bad of[{confirmImpact:false},{confirmTarget:'1/1/1'},{revision:'changed'}])assert.throws(()=>registration.activate(f.data,f.device,f.actor,{...input,...bad}));
 const result=registration.activate(f.data,f.device,f.actor,input);assert.equal(result.enabled,true);assert.equal(registration.settings(f.device)[key].enabled,true);assert.deepEqual(f.model,before);
 const loaded=JSON.parse(JSON.stringify(f.data)).oltDevices[0];assert.equal(registration.settings(loaded)[key].enabled,true);
 const stopped=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:false},{transportOptions:{transports:{commands:()=>{throw Error('Must not connect');}}}});registration.activate(f.data,f.device,f.actor,{...input,token:stopped.token});assert.equal(registration.settings(f.device)[key].enabled,false);
});
test('manual SN registration creates only private profiles and two VLAN batches, no authorization by user-entered address',async()=>{
 const f=await seeded(),before={customers:structuredClone(f.data.customers),settings:structuredClone(f.data.settings)},commands=[],options={...f.options,transportOptions:{transports:{commands:async request=>{commands.push(...request.commands);return response(request.commands,f.model);}}},persist:async job=>registration.record(f.device,job)};
 const prepared=await registration.prepare(f.data,f.device,f.actor,{kind:'manual',ponKey:key,serialNumber:f.model.onu.serialNumber,address:'1/1/1:99'},options),job=await registration.executeManual(f.data,f.device,f.actor,{token:prepared.token,revision:f.device.updatedAt||'',confirmId:f.device.id,confirmTarget:f.model.onu.serialNumber,confirmImpact:true},options);
 assert.equal(job.status,'verified',job.message);assert.equal(job.address,'1/1/13:1');assert.equal(f.model.onu.tcont.length,1);assert.equal(f.model.onu.gems.length,3);assert.deepEqual(f.model.onu.services.map(row=>row.vlan),[100,101,102]);assert.deepEqual(f.model.management.map(row=>row.vlan),[100,101,102]);assert.equal(commands.filter(row=>/^onu \d/.test(row)).length,1);assert(!commands.some(row=>/shutdown|^no |^write$|^reboot$|bandwidth gpon|transparent/.test(row)));assert.deepEqual(f.data.customers,before.customers);assert.deepEqual(f.data.settings,before.settings);
});
test('automatic scan processes a discovered serial once and never repeats a verified registration',async()=>{
 const f=await seeded(),prepared=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options);registration.activate(f.data,f.device,f.actor,{token:prepared.token,revision:f.device.updatedAt||'',confirmId:f.device.id,confirmTarget:key,confirmImpact:true});
 const result=await registration.tick(f.data,{...f.options,persist:async(device,job)=>registration.record(device,job)});assert.equal(result.processed,1);assert.equal(registration.jobs(f.device).at(-1).status,'verified');const count=f.model.management.length;assert.equal((await registration.tick(f.data,{...f.options,persist:async()=>{throw Error('No more jobs');}})).processed,0);assert.equal(f.model.management.length,count);
});
test('automatic scan registers a multi-word model without per-ONU acceptance and preserves another manual PON',async()=>{
 const f=await seeded(),opts={...f.options,transportOptions:{transports:{commands:async({commands})=>{const raw=response(commands,f.model);for(const row of raw.outputs)if(row.command==='show pon onu uncfg'){row.stdout=row.stdout.replace('HG-SAMPLE','GM220-S XPON');if(!f.model.registered)row.stdout=row.stdout.replace('OLT#','gpon-olt_1/1/11 EG8021V5 HWTC00112233 N/A\nOLT#');}return raw;}}}},plan=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},opts);
 registration.activate(f.data,f.device,f.actor,{token:plan.token,revision:plan.revision,confirmId:f.device.id,confirmTarget:key,confirmImpact:true});const result=await registration.tick(f.data,{...opts,persist:async(device,job)=>registration.record(device,job)});assert.equal(result.processed,1);const job=registration.jobs(f.device).at(-1);assert.equal(job.status,'verified',job.message);assert.equal(job.model,'GM220-S XPON');assert.equal(job.automatic,true);assert.equal(job.ponKey,key);assert.equal(registration.settings(f.device)['1/1/11'],undefined);assert.deepEqual(f.model.onu.services.map(row=>row.vlan),[100,101,102]);
});
test('a verified history on a former PON does not block fresh discovery after the old native registration was removed',async()=>{
 const f=await seeded();registration.record(f.device,{id:'former',ponKey:'1/1/1',serialNumber:f.model.onu.serialNumber,status:'verified'});
 const plan=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options);registration.activate(f.data,f.device,f.actor,{token:plan.token,revision:plan.revision,confirmId:f.device.id,confirmTarget:key,confirmImpact:true});
 assert.equal((await registration.tick(f.data,{...f.options,persist:async(device,job)=>registration.record(device,job)})).processed,1);assert.equal(registration.jobs(f.device).at(-1).status,'verified');assert.equal(registration.jobs(f.device)[0].id,'former');
});
test('only a proven unsent old-position conflict may retry after two minutes; uncertain submissions never replay',async()=>{
 for(const submitted of[false,true]){
  const f=await seeded(),plan=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options);registration.activate(f.data,f.device,f.actor,{token:plan.token,revision:plan.revision,confirmId:f.device.id,confirmTarget:key,confirmImpact:true});
  registration.record(f.device,{id:'old-held',ponKey:key,serialNumber:f.model.onu.serialNumber,status:'held',diagnostic:{phase:'register',submitted,error:'SN masih terdaftar di posisi 1/1/1:1. Selesaikan pemindahan registrasi lama dahulu.'}});f.device.onuRegistrationJobs[0].updatedAt=new Date(Date.now()-120001).toISOString();
  const result=await registration.tick(f.data,{...f.options,persist:async(device,job)=>registration.record(device,job)});assert.equal(result.processed,submitted?0:1);assert.equal(f.model.registered,!submitted);assert.equal(registration.jobs(f.device).at(-1).status,submitted?'held':'verified');
 }
});
test('unresolved native registrations and uncertain work on another PON retain automatic duplicate protection',async()=>{
 const f=await seeded(),plan=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options);registration.activate(f.data,f.device,f.actor,{token:plan.token,revision:plan.revision,confirmId:f.device.id,confirmTarget:key,confirmImpact:true});registration.record(f.device,{id:'other-held',ponKey:'1/1/1',serialNumber:f.model.onu.serialNumber,status:'held',diagnostic:{phase:'register',submitted:true}});
 assert.equal((await registration.tick(f.data,{...f.options,persist:async()=>{throw Error('Must not mutate');}})).processed,0);assert.equal(f.model.registered,false);
 const state=await registration.readState(f.data,f.device,key,f.options),value={...registration.selection(f.device,state,key),serialNumber:f.model.onu.serialNumber,address:key+':1'};assert.throws(()=>registration.verifyStep([...registration.baseCommands(key).map(command=>({command,stdout:reply(command,f.model)})),{command:'show gpon onu by sn '+value.serialNumber,stdout:'gpon-onu_1/1/1:1\nOLT#'}],{phase:'register',device:f.device,state,value,commands:registration.phaseCommands({phase:'register',value})},registration.baseCommands(key).length,'OLT#'),/masih terdaftar di posisi 1\/1\/1:1/);
});
test('fresh discovery on another PON is not blocked by a completed old registration held only at offline TR069',async()=>{
 const f=await seeded(),serial=f.model.onu.serialNumber,oldAddress='1/1/11:5';
 registration.record(f.device,{id:'old-management',ponKey:'1/1/11',address:oldAddress,serialNumber:serial,status:'held',message:'ONU belum online/working; perubahan TR069 ditahan',value:{ponKey:'1/1/11',address:oldAddress,serialNumber:serial}});
 f.device.onuRegistrationJobs[0].updatedAt=new Date(Date.now()-120001).toISOString();
 const plan=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options);
 registration.activate(f.data,f.device,f.actor,{token:plan.token,revision:plan.revision,confirmId:f.device.id,confirmTarget:key,confirmImpact:true});
 const result=await registration.tick(f.data,{...f.options,persist:async(device,job)=>registration.record(device,job)});
 assert.equal(result.processed,1);assert.equal(registration.jobs(f.device).at(-1).status,'verified');
 assert.equal(registration.jobs(f.device)[0].address,oldAddress);assert.equal(registration.settings(f.device)[key].enabled,true);
});
test('relocation history requires exact previous identity and never resumes an in-flight former-PON job',async()=>{
 for(const change of[job=>job.value.serialNumber='HWTC11223344',job=>job.address='1/1/12:5',job=>job.value.ponKey='1/1/12',job=>job.status='configuring',job=>job.value=undefined]){
  const f=await seeded(),serial=f.model.onu.serialNumber,oldAddress='1/1/11:5';
  registration.record(f.device,{id:'unsafe-old',ponKey:'1/1/11',address:oldAddress,serialNumber:serial,status:'held',message:'ONU belum online/working; perubahan TR069 ditahan',value:{ponKey:'1/1/11',address:oldAddress,serialNumber:serial}});
  const job=f.device.onuRegistrationJobs[0];job.updatedAt=new Date(Date.now()-120001).toISOString();change(job);
  const plan=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options);
  registration.activate(f.data,f.device,f.actor,{token:plan.token,revision:plan.revision,confirmId:f.device.id,confirmTarget:key,confirmImpact:true});
  assert.equal((await registration.tick(f.data,{...f.options,persist:async()=>{throw Error('Must not mutate');}})).processed,0);assert.equal(f.model.registered,false);
 }
});
test('an automatic read-only queue timeout resumes after backoff without becoming a permanent held registration',async t=>{
 const f=await seeded(),plan=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options);registration.activate(f.data,f.device,f.actor,{token:plan.token,revision:plan.revision,confirmId:f.device.id,confirmTarget:key,confirmImpact:true});
 const held=await registration.processJob(f.data,f.device,f.actor,key,f.model.onu.serialNumber,{...f.options,automatic:true,transportOptions:{transports:{commands:async()=>{throw Error('Batas waktu antrean OLT tercapai.');}}},persist:async job=>registration.record(f.device,job)});assert.equal(held.status,'retrying');assert.equal(held.diagnostic.phase,'preflight');assert.equal(held.diagnostic.retryableRead,true);assert.equal(f.model.registered,false);
 let now=held.recovery.nextAt+1;t.mock.method(Date,'now',()=>now);const tick=()=>registration.tick(f.data,{...f.options,persist:async(device,job)=>registration.record(device,job)});assert.equal((await tick()).processed,1);assert.equal(registration.jobs(f.device).at(-1).status,'retrying');now=registration.jobs(f.device).at(-1).recovery.nextAt+1;assert.equal((await tick()).processed,1);assert.equal(registration.jobs(f.device).at(-1).status,'verified');
});
test('manual retry of an unsent registration never queries capabilities on an ONU address that was not created',async()=>{
 const f=await seeded();let rejected=false,invalidReads=0;const options={...f.options,transportOptions:{transports:{commands:async({commands})=>{
  const write=commands.findIndex(command=>/^onu \d/.test(command)),read=commands.findIndex(command=>/^(?:show gpon onu detail-info|show gpon remote-onu capability|show running-config interface gpon-onu_|show onu running config)/.test(command));
  if(!f.model.registered&&read>=0&&(write<0||read<write)){invalidReads++;return{success:false,error:'Perintah vendor belum didukung firmware',outputs:[]};}
  if(!rejected&&commands.some(command=>/^onu \d/.test(command))){rejected=true;return{success:false,submitted:false,error:'SN telah terdaftar pada posisi lain',outputs:[]};}return response(commands,f.model);
 }}},persist:async job=>registration.record(f.device,job)};
 const held=await registration.processJob(f.data,f.device,f.actor,key,f.model.onu.serialNumber,options);assert.equal(held.status,'held');assert.equal(f.model.registered,false);
 const plan=await registration.prepare(f.data,f.device,f.actor,{kind:'manual',ponKey:key,serialNumber:f.model.onu.serialNumber},options);assert.equal(plan.value.resumeJobId,undefined);const job=await registration.executeManual(f.data,f.device,f.actor,{token:plan.token,revision:plan.revision,confirmId:f.device.id,confirmTarget:f.model.onu.serialNumber,confirmImpact:true},options);assert.equal(job.status,'verified',job.message);assert.equal(invalidReads,0);
});
test('a newly authorized ONU may finish native OMCI discovery before services without repeating its SN registration',async()=>{
 const f=await seeded();let capabilities=0,registrations=0;const options={...f.options,transportOptions:{transports:{commands:async({commands})=>{registrations+=commands.filter(command=>/^onu \d/.test(command)).length;const raw=response(commands,f.model);if(commands.includes('show gpon remote-onu capability gpon-onu_'+f.model.onu.address)&&++capabilities<=3)for(const row of raw.outputs)if(row.command.startsWith('show gpon remote-onu capability'))row.stdout=row.stdout.replace(/T-CONT number:\s*\d+/,'T-CONT number: 0');return raw;}}},persist:async job=>registration.record(f.device,job)};
 const job=await registration.processJob(f.data,f.device,f.actor,key,f.model.onu.serialNumber,options);assert.equal(job.status,'verified',job.message);assert.equal(registrations,1);assert(capabilities>=4);assert.deepEqual(f.model.onu.services.map(row=>row.vlan),[100,101,102]);
});
test('discovery yields to an active bridge editor without resetting the automatic controller or delaying the next available scan',async()=>{
 const f=await seeded(),plan=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options);registration.activate(f.data,f.device,f.actor,{token:plan.token,revision:f.device.updatedAt||'',confirmId:f.device.id,confirmTarget:key,confirmImpact:true});
 const bridge=require('../src/olt-zte-bridge'),original=bridge.isBusy;let requests=0;
 const options={...f.options,transportOptions:{transports:{commands:async({commands})=>{requests++;return response(commands,f.model);}}},persist:async(device,job)=>registration.record(device,job)};
 try{bridge.isBusy=id=>id===f.device.id;assert.deepEqual(await registration.tick(f.data,options),{processed:0});assert.equal(requests,0);assert.equal(registration.settings(f.device)[key].enabled,true);}finally{bridge.isBusy=original;}
 assert.equal((await registration.tick(f.data,options)).processed,1);assert.equal(registration.jobs(f.device).at(-1).status,'verified');
});
test('a trusted wake queues registration ahead of inventory instead of waiting another polling cycle',async()=>{
 const f=await seeded(),[,context,transport]=await vendors.loadLibrary(),seen=[];
 const prepared=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options);
 registration.activate(f.data,f.device,f.actor,{token:prepared.token,revision:prepared.revision,confirmId:f.device.id,confirmTarget:key,confirmImpact:true});
 assert(transport.claimOlt(f.device.id));
 const inventory=context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['show version-running']}),{cliQueue:true,transports:{commands:async()=>{seen.push('inventory');return{success:true,outputs:[]};}}});
 const task=registration.tick(f.data,{...f.options,wakeDeviceId:f.device.id,transportOptions:{transports:{commands:async({commands})=>{assert.equal(context.current().cliRegistrationPriority,true);seen.push('registration');return response(commands,f.model);}}},persist:async(device,job)=>registration.record(device,job)});
 await new Promise(resolve=>setTimeout(resolve,15));assert.deepEqual(seen,[]);transport.releaseOlt(f.device.id);
 const result=await task;await inventory;assert.equal(result.processed,1);assert.equal(seen[0],'registration');assert.equal(registration.jobs(f.device).at(-1).status,'verified');
});
test('ordinary polling yields to a busy transport and trusted wakes still yield to an open terminal',async t=>{
 const f=await seeded(),[,,transport]=await vendors.loadLibrary(),terminal=require('../src/olt-terminal');let requests=0;
 const plan=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options);
 registration.activate(f.data,f.device,f.actor,{token:plan.token,revision:plan.revision,confirmId:f.device.id,confirmTarget:key,confirmImpact:true});
 const options={...f.options,transportOptions:{transports:{commands:async({commands})=>{requests++;return response(commands,f.model);}}},persist:async(device,job)=>registration.record(device,job)};
 assert(transport.claimOlt(f.device.id));const terminalCheck=t.mock.method(terminal,'isOpen',id=>id===f.device.id);
 try{
  assert.deepEqual(await registration.tick(f.data,options),{processed:0});
  assert.deepEqual(await registration.tick(f.data,{...options,wakeDeviceId:f.device.id}),{processed:0,waiting:true,deviceId:f.device.id});
  assert.equal(requests,0);assert.equal(transport.parallelStatus(f.device.id).queued,0);assert(transport.isBusy(f.device.id));
 }finally{terminalCheck.mock.restore();transport.releaseOlt(f.device.id);}
 const result=await registration.tick(f.data,options);assert.equal(result.processed,1,result.message);assert.equal(registration.jobs(f.device).at(-1).status,'verified');
});
test('a trusted event can wake discovery after two seconds without repeating an existing registration or enabling a manual PON',async t=>{
 const f=await seeded(),plan=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options);registration.activate(f.data,f.device,f.actor,{token:plan.token,revision:plan.revision,confirmId:f.device.id,confirmTarget:key,confirmImpact:true});let time=Date.now(),reads=0;const nativeNow=Date.now;t.mock.method(Date,'now',()=>time);
 const options={...f.options,transportOptions:{transports:{commands:async({commands})=>{reads++;return response(commands,f.model);}}},persist:async(device,job)=>registration.record(device,job)};
 assert.equal((await registration.tick(f.data,options)).processed,1);const after=reads;time+=3000;assert.equal((await registration.tick(f.data,options)).processed,0);assert.equal(reads,after);
 assert.equal((await registration.tick(f.data,{...options,wakeDeviceId:f.device.id})).processed,0);assert.equal(reads,after+1);assert.equal(registration.settings(f.device)['1/1/8'],undefined);time=nativeNow();
});
test('native PnP races, disabled PON, malformed tables, unknown firmware and copied generic profiles hold safely',async()=>{
 const f=await seeded();for(const change of[m=>m.native=true,m=>m.interfaceEnabled=false,m=>m.catalogue.firmwares=['V9']]){const model=structuredClone(f.model);change(model);await assert.rejects(registration.readState(f.data,f.device,key,{...f.options,transportOptions:{transports:{commands:async({commands})=>response(commands,model)}}}));assert.equal(model.registered,false);}
 const state=await registration.readState(f.data,f.device,key,f.options);state.onuTypes.push({name:registration.TYPE,tcont:8,gem:32});assert.throws(()=>registration.selection(f.device,state,key),/bertabrakan/);state.onuTypes.pop();state.catalogue.vlans=[1,100];assert.throws(()=>registration.selection(f.device,state,key),/VLAN/);
});
test('128 occupied positions, duplicate serial discovery and foreign SN cannot be authorized',async()=>{
 const f=await seeded();await registration.processJob(f.data,f.device,f.actor,key,f.model.onu.serialNumber,{...f.options,persist:async job=>registration.record(f.device,job)});const state=await registration.readState(f.data,f.device,key,f.options),config=registration.selection(f.device,state,key);state.newOnus=[{ponKey:key,serialNumber:'HWTC11223344',model:'SAMPLE',ambiguous:false}];state.units=Array.from({length:128},(_,i)=>({id:key+':'+(i+1),serialNumber:'HWTC'+i.toString(16).padStart(8,'0').toUpperCase(),type:registration.TYPE}));assert.throws(()=>registration.registerPlan(state,config,'HWTC11223344'),/128 ONU/);state.units=[];state.newOnus[0].ambiguous=true;assert.throws(()=>registration.registerPlan(state,config,'HWTC11223344'),/ganda/);assert.throws(()=>registration.registerPlan(state,config,'HWTC11223344\nreboot'));
});
test('uncertain registration persists a held result, blocks automatic retries and never deletes an ONU',async()=>{
 const f=await seeded();let attempts=0;const options={...f.options,transportOptions:{transports:{commands:async({commands})=>{if(commands.some(row=>/^onu \d/.test(row))){attempts++;return{success:false,submitted:true,outputs:[]};}return response(commands,f.model);}}},persist:async job=>registration.record(f.device,job)};
 const job=await registration.processJob(f.data,f.device,f.actor,key,f.model.onu.serialNumber,options);assert.equal(job.status,'held');assert.match(job.message,/belum pasti/);assert.equal(attempts,1);await assert.rejects(registration.processJob(f.data,f.device,f.actor,key,f.model.onu.serialNumber,options));assert.equal(attempts,1);
});
test('serial lookup and a partial foreign service never fall back to another ONU',()=>{
 assert.deepEqual(registration.bySerial('%Code 62310-GPONSRV : No related information to show.','HWTCAABBCCDD'),[]);assert.throws(()=>registration.bySerial('timeout','HWTCAABBCCDD'));assert.throws(()=>registration.bySerial('gpon-onu_bad','HWTCAABBCCDD'));assert.deepEqual(registration.bySerial('gpon-onu_1/1/13:128\nOLT#','HWTCAABBCCDD'),['1/1/13:128']);
});
test('native transport enforces preflight/mode/readback and one-shot registration grants',async()=>{
 const f=await seeded(),[,context,transport]=await vendors.loadLibrary();let state=await registration.readState(f.data,f.device,key,f.options),config=registration.selection(f.device,state,key);
 for(const phase of['setup','register','services']){
  if(phase==='register'){state=await registration.readState(f.data,f.device,key,f.options);config=registration.registerPlan(state,registration.selection(f.device,state,key),f.model.onu.serialNumber);}
  const spec={phase,device:f.device,state,value:config,...(phase==='services'?{offset:0,end:2}:{})},commands=registration.phaseCommands(spec),result=await context.withContext(f.data,f.device,()=>{context.authorizeRegistrationOperation(spec);context.current().registrationGrant.used=true;return transport.shellSession({olt:vendors.legacyDevice(f.device),password:'unit',commands,timeoutMs:3000},({ready})=>{const stream=new PassThrough();stream.write=chunk=>{const text=reply(String(chunk).trim(),f.model);queueMicrotask(()=>stream.emit('data',text));return true;};ready(stream,()=>{},true);queueMicrotask(()=>stream.emit('data','OLT#'));});},{registrationActionAllowed:true});assert(result.success,result.error);assert(result.verified);assert(result.submitted);
 }
});
test('sixteen selected VLANs use bounded batches and one T-CONT without exposing unrelated VLANs',async()=>{
 const f=await seeded();f.model.catalogue.vlans=[1,...Array.from({length:16},(_,i)=>100+i)];const preset=Object.values(f.device.onuPnpPresets)[0];preset.vlans=f.model.catalogue.vlans.slice(1);const commands=[];
 const job=await registration.processJob(f.data,f.device,f.actor,key,f.model.onu.serialNumber,{...f.options,transportOptions:{transports:{commands:async request=>{commands.push(request.commands);return response(request.commands,f.model);}}},persist:async job=>registration.record(f.device,job)});assert.equal(job.status,'verified',job.message);assert.equal(f.model.onu.tcont.length,1);assert.equal(f.model.onu.gems.length,16);assert.equal(f.model.onu.services.length,16);assert.equal(f.model.management.length,16);assert(commands.filter(batch=>batch.some(command=>command.startsWith('service-port '))).every(batch=>batch.filter(command=>command.startsWith('service-port ')).length<=2));assert(!commands.flat().some(command=>command.includes('transparent')));
});
test('authorization is denied after a role/NAS change, and enabling a new preset does not silently keep older automation',async()=>{
 const f=await seeded(),plan=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options),input={token:plan.token,revision:f.device.updatedAt||'',confirmId:f.device.id,confirmTarget:key,confirmImpact:true};f.actor.role='finance';assert.throws(()=>registration.activate(f.data,f.device,f.actor,input));f.actor.role='admin';registration.activate(f.data,f.device,f.actor,input);const before=pnp.presets(f.device)[key];pnp.savePreset(f.data,f.device,f.actor,{...before,vlans:[100],presetRevision:before.revision});assert.deepEqual(registration.settings(f.device),{});assert.equal(f.model.registered,false);
});
test('wrapped type in a summary table is verified against the complete ONU identity, never a name prefix alone',async()=>{
 const f=await seeded();f.model.wrapType=true;const job=await registration.processJob(f.data,f.device,f.actor,key,f.model.onu.serialNumber,{...f.options,persist:async row=>registration.record(f.device,row)});assert.equal(job.status,'verified',job.message);assert.equal(f.model.onu.type,registration.TYPE);
});
test('manual continuation rechecks an owned held ONU and never repeats the registration command',async()=>{
 const f=await seeded(),commands=[];let interrupted=true;const options={...f.options,transportOptions:{transports:{commands:async request=>{commands.push(...request.commands);const result=response(request.commands,f.model);if(interrupted&&request.commands.some(command=>/^onu \d/.test(command))){interrupted=false;return{success:false,submitted:true,outputs:[]};}return result;}}},persist:async row=>registration.record(f.device,row)};
 const held=await registration.processJob(f.data,f.device,f.actor,key,f.model.onu.serialNumber,options);assert.equal(held.status,'held');assert.equal(f.model.registered,true);
 const plan=await registration.prepare(f.data,f.device,f.actor,{kind:'manual',ponKey:key,serialNumber:f.model.onu.serialNumber},options);assert.equal(plan.value.resumeJobId,held.id);const job=await registration.executeManual(f.data,f.device,f.actor,{token:plan.token,revision:f.device.updatedAt||'',confirmId:f.device.id,confirmTarget:f.model.onu.serialNumber,confirmImpact:true},options);assert.equal(job.status,'verified',job.message);assert.equal(commands.filter(command=>/^onu \d/.test(command)).length,1);assert.deepEqual(f.model.management.map(row=>row.vlan),[100,101,102]);
});
test('manual continuation accepts only an exact completed service batch and rejects foreign or moved identities',async()=>{
 const f=await seeded();let failed=false;const options={...f.options,transportOptions:{transports:{commands:async request=>{if(!failed&&request.commands.some(command=>command.startsWith('service-port 3 '))){failed=true;return{success:false,submitted:false,outputs:[]};}return response(request.commands,f.model);}}},persist:async row=>registration.record(f.device,row)};
 const held=await registration.processJob(f.data,f.device,f.actor,key,f.model.onu.serialNumber,options);assert.equal(held.status,'held');assert.equal(f.model.onu.services.length,2);
 const input={kind:'manual',ponKey:key,serialNumber:f.model.onu.serialNumber};f.model.management[0].vlan=199;await assert.rejects(registration.prepare(f.data,f.device,f.actor,input,options),/Pemetaan/);f.model.management[0].vlan=100;const address=f.model.onu.address;f.model.onu.address='1/1/13:2';await assert.rejects(registration.prepare(f.data,f.device,f.actor,input,options));f.model.onu.address=address;
 const plan=await registration.prepare(f.data,f.device,f.actor,input,options),job=await registration.executeManual(f.data,f.device,f.actor,{token:plan.token,revision:f.device.updatedAt||'',confirmId:f.device.id,confirmTarget:f.model.onu.serialNumber,confirmImpact:true},options);assert.equal(job.status,'verified',job.message);assert.equal(f.model.onu.services.length,3);assert.equal(f.model.onu.tcont.length,1);assert.equal(f.model.onu.gems.length,3);
});
test('identical preset saves keep automation active without changing the revision or repeating work',async()=>{
 const f=await seeded(),plan=await registration.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},f.options);registration.activate(f.data,f.device,f.actor,{token:plan.token,revision:f.device.updatedAt||'',confirmId:f.device.id,confirmTarget:key,confirmImpact:true});
 const before=pnp.presets(f.device)[key],saved=pnp.savePreset(f.data,f.device,f.actor,{...before,presetRevision:before.revision});assert.equal(saved.revision,before.revision);assert.equal(registration.settings(f.device)[key].enabled,true);
});
test('manual continuation tolerates a re-saved identical preset but rejects changed VLANs or bandwidth',async()=>{
 const f=await seeded();let failed=false;const options={...f.options,transportOptions:{transports:{commands:async request=>{if(!failed&&request.commands.some(command=>command.startsWith('service-port 1 '))){failed=true;return{success:false,submitted:false,outputs:[]};}return response(request.commands,f.model);}}},persist:async row=>registration.record(f.device,row)};
 const held=await registration.processJob(f.data,f.device,f.actor,key,f.model.onu.serialNumber,options);assert.equal(held.status,'held');const preset=f.device.onuPnpPresets[key];preset.revision=require('node:crypto').randomUUID();
 const input={kind:'manual',ponKey:key,serialNumber:f.model.onu.serialNumber};preset.vlans=[100];await assert.rejects(registration.prepare(f.data,f.device,f.actor,input,options),/Preset/);preset.vlans=[100,101,102];
 const plan=await registration.prepare(f.data,f.device,f.actor,input,options);assert.equal(plan.value.resumeJobId,held.id);
 const job=await registration.executeManual(f.data,f.device,f.actor,{token:plan.token,revision:f.device.updatedAt||'',confirmId:f.device.id,confirmTarget:f.model.onu.serialNumber,confirmImpact:true},options);assert.equal(job.status,'verified',job.message);assert.deepEqual(f.model.management.map(row=>row.vlan),[100,101,102]);
});
test('login recovery reconnects once only before the first command and revalidates permissions persistently',async()=>{
 for(const scenario of['login-only','partial-read','submitted','permission-changed']){
  const f=await seeded();let connections=0,mutationBatches=0,blocked=false;const options={...f.options,transportOptions:{transports:{commands:async request=>{
   if(request.commands.some(command=>/^service-port 1 /.test(command))){connections++;if(connections===1){blocked=true;return{success:false,submitted:scenario==='submitted',completedCommands:scenario==='partial-read'?1:0,failedCommandIndex:scenario==='partial-read'?0:-1,error:'Batas waktu login CLI vendor terlampaui',outputs:[]};}mutationBatches++;}return response(request.commands,f.model);
  }}},persist:async job=>{if(blocked&&scenario==='permission-changed'&&job.message.startsWith('Memulihkan'))throw Error('Permission revoked');registration.record(f.device,job);}};
  const job=await registration.processJob(f.data,f.device,f.actor,key,f.model.onu.serialNumber,options);
  assert.equal(connections,scenario==='login-only'?2:1);assert.equal(mutationBatches,scenario==='login-only'?1:0);assert.equal(job.status,scenario==='login-only'?'verified':'held');
 }
});
test('a second manual registration is rejected before acknowledgement rather than silently lost behind an active job',async()=>{
 const f=await seeded(),input={kind:'manual',ponKey:key,serialNumber:f.model.onu.serialNumber},first=await registration.prepare(f.data,f.device,f.actor,input,f.options),second=await registration.prepare(f.data,f.device,f.actor,input,f.options);let unblock,calls=0;
 const gate=new Promise(resolve=>{unblock=resolve;}),options={...f.options,transportOptions:{transports:{commands:async({commands})=>{calls++;await gate;return response(commands,f.model);}}},persist:async job=>registration.record(f.device,job)},confirm=plan=>({token:plan.token,revision:f.device.updatedAt||'',confirmId:f.device.id,confirmTarget:f.model.onu.serialNumber,confirmImpact:true});
 const running=registration.executeManual(f.data,f.device,f.actor,confirm(first),options);
 assert.throws(()=>registration.executeManual(f.data,f.device,f.actor,confirm(second),options),error=>error.status===429);
 unblock();assert.equal((await running).status,'verified');const before=calls;assert.throws(()=>registration.executeManual(f.data,f.device,f.actor,confirm(second),options),/berubah/);assert.equal(calls,before);
});
