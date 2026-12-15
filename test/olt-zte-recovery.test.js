'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const reg=require('../src/olt-zte-registration'),pnp=require('../src/olt-zte-pnp'),driver=require('../src/olt-zte-onu'),vendors=require('../src/olt-vendors'),recovery=require('../src/olt-zte-recovery'),base=require('./helpers/olt-registration-fixture'),key=base.key,old='1/1/8:7';
async function fixture(t,{relocation=false,oldPhase='OffLine',oldListed=oldPhase}={}){
 const f=base.fixture(),directory=await fs.mkdtemp(path.join(os.tmpdir(),'zte-reconcile-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));let now=Date.now();t.mock.method(Date,'now',()=>now);
 const m=f.model,serial=m.onu.serialNumber,oldState={present:relocation,phase:oldPhase,listed:oldListed},control={cut:null,networkDown:false},executed=[],nativeCalls=[],persisted=[];
 const oldReply=command=>{
  if(command==='show gpon onu by sn '+serial&&oldState.present)return'gpon-onu_'+old+'\nOLT#';
  if(command==='show gpon onu detail-info gpon-onu_'+old)return`ONU interface: gpon-onu_${old}\nSerial number: ${serial}\nPhase state: ${oldState.phase}\nConfig state: fail\nOLT#`;
  if(command==='show gpon onu baseinfo gpon-olt_1/1/8')return`OnuIndex Type Mode AuthInfo State\n${oldState.present?`gpon-onu_${old} OLD sn SN:${serial} ready\n`:''}gpon-onu_1/1/8:9 OLD sn SN:HWTC11223344 ready\nOLT#`;
  if(command==='show gpon onu state gpon-olt_1/1/8')return`OnuIndex Admin State OMCC State Phase State Channel\n${oldState.present?`${old} enable ${oldState.listed==='working'?'enable':'disable'} ${oldState.listed} 1(GPON)\n`:''}1/1/8:9 enable enable working 1(GPON)\nONU Number: ${oldState.present&&oldState.listed==='working'?2:1}/${oldState.present?2:1}\nOLT#`;
  if(command==='show running-config interface gpon-onu_'+old)return`interface gpon-onu_${old}\n tcont 1 profile OLD\n!\nend\nOLT#`;
  if(command==='show onu running config gpon-onu_'+old)return`pon-onu-mng gpon-onu_${old}\n service OLD gemport 1 vlan 101\n!\nOLT#`;
  if(command==='interface gpon-olt_1/1/8')return'OLT(config-if)#';
  if(command==='no onu 7'){oldState.present=false;return'OLT(config-if)#';}
  return null;
 };
 const options={explicitDevAccess:true,relocationBackupDir:directory,transportOptions:{transports:{commands:async({commands})=>{
  const context=(await vendors.loadLibrary())[1].current(),grant=context.registrationGrant||context.zteOnuGrant,outputs=[];nativeCalls.push(commands);
  if(control.nativeShell&&grant?.phase==='recover-services'){
   const{PassThrough}=require('node:stream'),[,,transport]=await vendors.loadLibrary();return transport.shellSession({olt:vendors.legacyDevice(f.device),password:'unit',commands,timeoutMs:2000},({ready})=>{const stream=new PassThrough();stream.write=chunk=>{const command=String(chunk).trim();executed.push(command);const text=base.reply(command,m);queueMicrotask(()=>stream.emit('data',text));return true;};ready(stream,()=>{},true);queueMicrotask(()=>stream.emit('data','OLT#'));});
  }
  if(control.networkDown)return{success:false,submitted:false,outputs,error:'ETIMEDOUT'};
  for(let index=0;index<commands.length;index++){
   const command=commands[index],cut=control.cut,hit=cut&&(!cut.phase||cut.phase===grant?.phase)&&cut.command===command;
   if(grant&&(context.registrationGrant?index>=grant.mutationStart&&index<grant.mutationEnd:index===grant.mutationIndex))grant.submitted=true;
   const lost=()=>{control.cut=null;return{success:false,submitted:grant?.submitted===true,error:'Batas waktu perintah CLI terlampaui',outputs,completedCommands:outputs.length,failedCommandIndex:index};};
   if(hit&&!cut.after)return lost();
   let stdout=oldReply(command);if(stdout===null)stdout=base.reply(command,m);executed.push(command);
   if(hit&&cut.after)return lost();outputs.push({command,stdout});
   try{if(context.registrationGrant)reg.verifyStep(outputs,grant,index,stdout);else if(context.zteOnuGrant)driver.verifyStep(outputs,grant,index,stdout);}catch(error){return{success:false,submitted:grant.submitted===true,outputs,error:error.message,completedCommands:outputs.length,failedCommandIndex:index};}
  }
  return{success:true,submitted:grant?.submitted===true,verified:grant?.verified===true,outputs};
 }}}};
 options.persist=async job=>{reg.record(f.device,job);persisted.push(structuredClone(job));};
 await pnp.read(f.data,f.device,f.actor,key,options);pnp.savePreset(f.data,f.device,f.actor,{ponKey:key,vlanMode:'selected',vlans:[100,101,102],bandwidthMode:'auto60',onuType:'',requestedEnabled:true,presetRevision:''});
 const plan=await reg.prepare(f.data,f.device,f.actor,{kind:'automation',ponKey:key,enabled:true},options);reg.activate(f.data,f.device,f.actor,{token:plan.token,revision:plan.revision,confirmId:f.device.id,confirmTarget:key,confirmImpact:true});
 const latest=()=>reg.jobs(f.device).at(-1),run=()=>reg.processJob(f.data,f.device,f.actor,key,serial,{...options,automatic:true}),tick=()=>reg.tick(f.data,{...options,persist:async(device,job)=>options.persist(job)}),retry=async(oneStep=false)=>{for(let i=0;i<10;i++){now=Math.max(now,latest().recovery.nextAt);await tick();if(oneStep||latest().status!=='retrying'||latest().recovery.phase!=='services-progress')return latest();}throw Error('Too many progress steps');};
 return{...f,serial,control,executed,nativeCalls,persisted,oldState,options,latest,run,tick,retry,setNow:value=>{now=value;}};
}
test('transport recovery is bounded and rejects ambiguous, permission, firmware and native command failures',()=>{
 const job={automatic:true};let now=1000;for(const delay of recovery.DELAYS){const plan=recovery.schedule(job,Error('ECONNRESET'),now);assert(plan);assert.equal(plan.nextAt-now,delay);job.recovery=plan;now=plan.nextAt;}assert.equal(recovery.schedule(job,Error('ECONNRESET'),now),null);
 for(const message of['OLT menolak tahap registrasi','SN ambigu','%Code 123 invalid','Izin berubah','Cadangan gagal','ONU tidak lagi cocok'])assert.equal(recovery.schedule({automatic:true},Error(message)),null);
 assert.equal(recovery.schedule({automatic:false},Error('ETIMEDOUT')),null);assert.equal(recovery.schedule({automatic:true,recovery:{firstAt:1,attempt:1}},Error('ETIMEDOUT'),recovery.MAX_AGE+1),null);
});
for(const phase of['unknown','fail','syncmib','OffLine','dying-gasp'])test('relocation accepts complete non-online '+phase+' with unique destination discovery, including old OMCI fail',async t=>{
 const f=await fixture(t,{relocation:true,oldPhase:phase});const job=await f.run();assert.equal(job.status,'verified',job.message);assert.equal(f.executed.filter(command=>command==='no onu 7').length,1);assert.equal(f.executed.filter(command=>/^onu \d/.test(command)).length,1);assert.deepEqual(f.model.onu.services.map(row=>row.vlan),[100,101,102]);
});
for(const fields of[{oldPhase:'working',oldListed:'OffLine'},{oldPhase:'unknown',oldListed:'working'}])test('any online evidence prevents relocation even if the other status reports Other '+JSON.stringify(fields),async t=>{
 const f=await fixture(t,{relocation:true,...fields}),job=await f.run();assert.equal(job.status,'held');assert(f.oldState.present);assert(!f.executed.some(command=>command==='no onu 7'||/^onu \d/.test(command)));
});
for(const after of[false,true])test('lost delete acknowledgement resumes from live SN state without duplicate old deletion '+after,async t=>{
 const f=await fixture(t,{relocation:true});f.control.cut={command:'no onu 7',after};const first=await f.run();assert.equal(first.status,'retrying',first.message);assert.equal(reg.isBusy(f.device.id),false);const result=await f.retry();assert.equal(result.status,'verified',result.message);assert.equal(f.executed.filter(command=>command==='no onu 7').length,1);assert.equal(f.executed.filter(command=>/^onu \d/.test(command)).length,1);assert.equal(result.id,first.id);
});
for(const after of[false,true])test('manual SmartOLT relocation recovers a lost delete acknowledgement without clearing ACS or duplicating delete '+after,async t=>{
 const f=await fixture(t,{relocation:true}),policy=require('../src/olt-onu-policy');policy.save(f.device,f.serial,{services:'manual',acs:'disabled'});
 let releases=0;f.options.releaseManualServices=async()=>{releases++;assert.equal(f.oldState.present,false);};
 f.control.cut={command:'no onu 7',after};const first=await f.run();
 assert.equal(first.status,'retrying',first.message);assert.equal(policy.get(f.device,f.serial).services,'manual');assert.equal(releases,0);
 const result=await f.retry();assert.equal(result.status,'verified',result.message);assert.equal(releases,1);
 assert.equal(f.executed.filter(command=>command==='no onu 7').length,1);assert.equal(f.executed.filter(command=>/^onu \d/.test(command)).length,1);
 assert.equal(policy.get(f.device,f.serial).acs,'disabled');assert.equal(result.id,first.id);
});
test('a changed manual override during relocation retry wins before another CLI read',async t=>{
 const f=await fixture(t,{relocation:true}),policy=require('../src/olt-onu-policy');policy.save(f.device,f.serial,{services:'manual'});
 f.options.releaseManualServices=async()=>{};f.control.cut={command:'no onu 7',after:false};await f.run();
 assert.equal(f.latest().status,'retrying');policy.save(f.device,f.serial,{acs:'disabled'});const before=f.nativeCalls.length;
 const result=await f.retry();assert.equal(result.status,'held');assert.equal(f.nativeCalls.length,before);assert(f.oldState.present);
});
for(const after of[false,true])test('lost registration acknowledgement adopts only its original exact SN/address '+after,async t=>{
 const f=await fixture(t);f.control.cut={phase:'register',command:'onu 1 type FB-GPON-AUTO sn '+f.serial,after};const first=await f.run();assert.equal(first.status,'retrying',first.message);const result=await f.retry();assert.equal(result.status,'verified',result.message);assert.equal(f.executed.filter(command=>/^onu \d/.test(command)).length,1);assert.equal(new Set(f.model.onu.services.map(row=>row.vlan)).size,3);
});
for(const command of['tcont 1 profile FB-BE60-UP','gemport 1 tcont 1','gemport 1 traffic-limit downstream FB-BE60-DOWN','service-port 1 vport 1 user-vlan 100 vlan 100','service FBV100 gemport 1 vlan 100','service FBV101 gemport 2 vlan 101','service FBV102 gemport 3 vlan 102'])test('partial services recover only missing commands after timeout at '+command,async t=>{
 const f=await fixture(t);f.control.cut={phase:'services',command,after:true};const first=await f.run();assert.equal(first.status,'retrying',first.message);const result=await f.retry();assert.equal(result.status,'verified',result.message);assert.equal(f.executed.filter(row=>row===command).length,1);assert.equal(f.executed.filter(row=>/^onu \d/.test(row)).length,1);assert.equal(f.model.onu.tcont.length,1);assert.equal(f.model.onu.gems.length,3);assert.equal(f.model.management.length,3);
});
test('a user manual override wins over automatic recovery and releases the multiuser queue during retry delay',async t=>{
 const f=await fixture(t);f.control.cut={phase:'services',command:'gemport 1 tcont 1',after:true};await f.run();assert.equal(f.latest().status,'retrying');assert.equal(reg.isBusy(f.device.id),false);
 const queue=require('../src/olt-zte-requests').create();let manual=false;const owner={actorId:f.actor.id,session:'fixture',oltId:f.device.id},receipt=queue.submit({...owner,resource:'onu-settings',input:{action:'prepare',requestId:require('node:crypto').randomUUID()},validate:async()=>{},perform:async()=>{require('../src/olt-onu-policy').save(f.device,f.serial,{services:'manual'});manual=true;return{ok:true};}});
 for(let i=0;i<100&&!manual;i++)await new Promise(resolve=>setTimeout(resolve,2));assert(manual);assert.equal(queue.get(receipt.id,owner).state,'complete');const before=f.executed.length,result=await f.retry();assert.equal(result.status,'held');assert.equal(f.executed.length,before);assert.equal(require('../src/olt-onu-policy').get(f.device,f.serial).services,'manual');
});
test('foreign services, changed model/address and ambiguous registration never get overwritten by recovery',async t=>{
 const f=await fixture(t);f.control.cut={phase:'register',command:'onu 1 type FB-GPON-AUTO sn '+f.serial,after:true};await f.run();f.model.onu.tcont=[{id:1,profile:'foreign-user-profile'}];const before=f.executed.filter(row=>/^tcont |^gemport |^service-port |^service |^onu \d/.test(row)).length;const result=await f.retry();assert.equal(result.status,'held');assert.match(result.message,/berubah/);assert.equal(f.executed.filter(row=>/^tcont |^gemport |^service-port |^service |^onu \d/.test(row)).length,before);
});
test('persistent outages back off, release native locks and stop at the bounded retry limit',async t=>{
 const f=await fixture(t);f.control.networkDown=true;const first=await f.run();assert.equal(first.status,'retrying');for(let i=0;i<recovery.DELAYS.length;i++){assert.equal(reg.isBusy(f.device.id),false);await f.retry();}assert.equal(f.latest().status,'held');assert.equal(f.latest().recovery.pending,false);assert(!f.executed.some(command=>/^onu \d|^no onu /.test(command)));assert.equal(reg.jobs(f.device).length,1);
});
test('the native interactive shell enforces the recovery one-shot grant, prompts and physical readback',async t=>{
 const f=await fixture(t);f.control.cut={phase:'services',command:'gemport 1 tcont 1',after:true};await f.run();f.control.nativeShell=true;const result=await f.retry();assert.equal(result.status,'verified',result.message);assert.equal(f.model.management.length,3);assert.equal(f.executed.filter(row=>row==='gemport 1 tcont 1').length,1);
});
test('a second VPN timeout during recovery resumes from the newer partial result instead of restarting services',async t=>{
 const f=await fixture(t);f.control.cut={phase:'services',command:'gemport 1 tcont 1',after:true};await f.run();const id=f.latest().id;
 f.control.cut={phase:'recover-services',command:'service FBV100 gemport 1 vlan 100',after:true};const interrupted=await f.retry();assert.equal(interrupted.status,'retrying');assert.equal(interrupted.recovery.attempt,2);assert.equal(reg.isBusy(f.device.id),false);
 const result=await f.retry();assert.equal(result.status,'verified',result.message);assert.equal(result.id,id);for(const command of['gemport 1 tcont 1','service FBV100 gemport 1 vlan 100'])assert.equal(f.executed.filter(row=>row===command).length,1);
});
test('a recovery turn handles at most two VLANs and releases the OLT before remaining work',async t=>{
 const f=await fixture(t);f.control.cut={phase:'services',command:'gemport 1 tcont 1',after:true};await f.run();const job=await f.retry(true);assert.equal(job.status,'retrying');assert.equal(job.recovery.phase,'services-progress');assert.equal(job.recovery.attempt,1);assert.equal(f.model.onu.services.length,2);assert.equal(reg.isBusy(f.device.id),false);
 require('../src/olt-onu-policy').save(f.device,f.serial,{services:'manual'});const result=await f.retry();assert.equal(result.status,'held');assert.equal(f.model.onu.services.length,2);
});
test('native rejections never become network retry loops',async t=>{
 const f=await fixture(t);f.control.cut={phase:'register',command:'onu 1 type FB-GPON-AUTO sn '+f.serial,after:true};await f.run();const original=f.options.transportOptions.transports.commands;f.options.transportOptions.transports.commands=async request=>request.commands.includes('configure terminal')?{success:false,submitted:true,outputs:[],error:'%Code 123: OLT menolak perintah'}:original(request);
 const result=await f.retry();assert.equal(result.status,'held');assert.equal(result.recovery.pending,false);assert.equal(f.model.onu.services.length,0);
});
for(const update of['preset','catalogue','role','new-address','new-serial'])test('automatic retry cannot bypass changed '+update,async t=>{
 const f=await fixture(t);f.control.cut={phase:'register',command:'onu 1 type FB-GPON-AUTO sn '+f.serial,after:true};await f.run();const writes=()=>f.executed.filter(row=>/^onu \d|^no onu |^tcont |^gemport |^service-port |^service /.test(row)).length,before=writes();
 if(update==='preset')f.device.onuPnpPresets[key].revision=require('node:crypto').randomUUID();
 if(update==='catalogue')f.device.provisioningCatalogue={connection:require('../src/olt-zte-catalogue').connection(f.device),revision:require('node:crypto').randomUUID(),vlans:[],profiles:[{id:require('node:crypto').randomUUID(),uploadKbps:120000,downloadKbps:120000,enabled:true}],models:[]};
 if(update==='role')f.actor.role='finance';if(update==='new-address')f.model.onu.address=key+':9';if(update==='new-serial')f.model.onu.serialNumber='HWTC11223344';
 await f.retry();assert.equal(writes(),before);assert.notEqual(f.latest().status,'verified');
});
test('service recovery refuses duplicate SN lookup, truncated replies and foreign extra management mappings',async t=>{
 const f=await fixture(t);f.control.cut={phase:'register',command:'onu 1 type FB-GPON-AUTO sn '+f.serial,after:true};await f.run();const value=f.latest().value,raw=base.response(recovery.reads(value),f.model);assert.equal(recovery.servicePlan(raw,value).complete,false);
 for(const change of[copy=>copy.outputs.find(row=>row.command.startsWith('show gpon onu by sn ')).stdout+='\ngpon-onu_1/1/8:3\n',copy=>copy.outputs.pop(),copy=>copy.outputs.find(row=>row.command.startsWith('show onu running')).stdout='pon-onu-mng gpon-onu_'+value.address+'\ntruncated',copy=>copy.outputs.find(row=>row.command.startsWith('show onu running')).stdout='pon-onu-mng gpon-onu_'+value.address+'\n service FOREIGN gemport 1 vlan 101\n!\nend\nOLT#']){const copy=structuredClone(raw);change(copy);assert.throws(()=>recovery.servicePlan(copy,value));}
});
