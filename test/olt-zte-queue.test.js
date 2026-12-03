'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vendors=require('../src/olt-vendors');
const {fixture}=require('./helpers/olt-bridge-fixture');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('only explicit interactive ZTE/HSGQ operations receive priority and a longer budget',async()=>{
 const f=fixture(),[,context]=await vendors.loadLibrary();
 for(const vendor of['zte','hsgq','cdata'])for(const interactive of[false,true])await context.withContext(f.data,{...f.device,vendor},()=>{const value=context.current(),long=interactive&&vendor!=='cdata';assert.equal(value.cliPriority,long);assert(value.deadline-Date.now()<=(long?32000:18000));assert(value.deadline-Date.now()>=(long?31000:17000));},{cliInteractive:interactive,timeoutMs:32000});
});
test('interactive CLI has bounded priority but never overlaps or preempts the current operation',async()=>{
 const f=fixture(),[,context,transport]=await vendors.loadLibrary(),seen=[];assert(transport.claimOlt(f.device.id));
 const background=context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['show version-running']}),{cliQueue:true,transports:{commands:async()=>{seen.push('background');return{success:true,outputs:[]};}}});
 const interactive=transport.waitForOlt(f.device.id,{priority:true,timeoutMs:1000}).then(()=>{seen.push('terminal');transport.releaseOlt(f.device.id);});
 await sleep(10);assert.deepEqual(seen,[]);transport.releaseOlt(f.device.id);await Promise.all([background,interactive]);assert.deepEqual(seen,['terminal','background']);assert(!transport.isBusy(f.device.id));
 const controller=new AbortController();controller.abort();await assert.rejects(transport.waitForOlt(f.device.id,{signal:controller.signal}),/dibatalkan/);assert(!transport.isBusy(f.device.id));
});
test('registration has FIFO priority over inventory, below interactive CLI, without preempting or enlarging the queue',async()=>{
 const f=fixture(),[,context,transport]=await vendors.loadLibrary(),seen=[];let active=0,peak=0;
 const run=(label,options={})=>context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['show version-running']}),{cliQueue:true,...options,transports:{commands:async()=>{active++;peak=Math.max(peak,active);seen.push(label);await sleep(3);active--;return{success:true,outputs:[]};}}});
 assert(transport.claimOlt(f.device.id));
 const requests=[run('inventory'),run('registration-1',{cliRegistrationPriority:true}),run('registration-2',{cliRegistrationPriority:true}),run('terminal',{cliInteractive:true})];
 await sleep(10);assert.deepEqual(seen,[]);assert.equal(transport.parallelStatus(f.device.id).queued,4);
 await assert.rejects(run('overflow',{cliRegistrationPriority:true}),/penuh/);
 transport.releaseOlt(f.device.id);await Promise.all(requests);
 assert.deepEqual(seen,['terminal','registration-1','registration-2','inventory']);assert.equal(peak,1);assert(!transport.isBusy(f.device.id));
});
test('registration priority does not grant write access, extend the operation budget, or apply to other vendors',async()=>{
 const f=fixture(),[,context,transport]=await vendors.loadLibrary();let calls=0;
 for(const vendor of['zte','hsgq','cdata'])await context.withContext(f.data,{...f.device,vendor},()=>{
  assert.equal(context.current().cliRegistrationPriority,vendor==='zte');assert.equal(context.current().cliPriority,false);assert(context.remaining()<=18000);
 },{cliRegistrationPriority:true,timeoutMs:32000});
 await assert.rejects(context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['no onu 1']}),{cliQueue:true,cliRegistrationPriority:true,transports:{commands:async()=>{calls++;return{success:true};}}}),/locked/);assert.equal(calls,0);
});
test('expired priority registration never opens a delayed session or releases the operation ahead of it',async()=>{
 const f=fixture(),[,context,transport]=await vendors.loadLibrary();let calls=0;assert(transport.claimOlt(f.device.id));
 await assert.rejects(context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['show version-running']}),{cliQueue:true,cliRegistrationPriority:true,timeoutMs:25,transports:{commands:async()=>{calls++;return{success:true};}}}),/antrean/);
 assert(transport.isBusy(f.device.id));assert.equal(transport.parallelStatus(f.device.id).queued,0);transport.releaseOlt(f.device.id);await sleep(5);assert.equal(calls,0);
});
test('ZTE web CLI requests queue FIFO without duplicate execution or overlapping sessions',async()=>{
 const f=fixture(),[,context,transport]=await vendors.loadLibrary(),seen=[];let concurrent=0,peak=0;
 const run=n=>context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['show version-running']}),{cliQueue:true,transports:{commands:async()=>{concurrent++;peak=Math.max(peak,concurrent);seen.push(n);await sleep(10);concurrent--;return{success:true,outputs:[]};}}});
 assert(transport.claimOlt(f.device.id));const requests=[run(1),run(2),run(3)];await sleep(10);assert.deepEqual(seen,[]);transport.releaseOlt(f.device.id);await Promise.all(requests);assert.deepEqual(seen,[1,2,3]);assert.equal(peak,1);assert(!transport.isBusy(f.device.id));
});
test('queue expiry never opens a connection later and does not release another session lock',async()=>{
 const f=fixture(),[,context,transport]=await vendors.loadLibrary();let calls=0;assert(transport.claimOlt(f.device.id));
 const request=context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['show version-running']}),{cliQueue:true,timeoutMs:40,transports:{commands:async()=>{calls++;return{success:true};}}});
 await assert.rejects(request,/antrean/);assert(transport.isBusy(f.device.id));transport.releaseOlt(f.device.id);await sleep(10);assert.equal(calls,0);assert(!transport.isBusy(f.device.id));
});
test('queue is bounded, other OLTs remain independent and release after transport failure',async()=>{
 const f=fixture(),other=fixture(),[,context,transport]=await vendors.loadLibrary();other.device.host='192.0.2.211';let calls=0;
 const run=(device=f.device)=>context.withContext(f.data,device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(device),commands:['show version-running']}),{cliQueue:true,transports:{commands:async()=>{calls++;return{success:true};}}});
 assert(transport.claimOlt(f.device.id));const requests=Array.from({length:4},()=>run());await sleep(10);await assert.rejects(run(),/penuh/);await run(other.device);assert.equal(calls,1);transport.releaseOlt(f.device.id);await Promise.all(requests);assert.equal(calls,5);
 await assert.rejects(context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['show version-running']}),{cliQueue:true,transports:{commands:async()=>{throw Error('fixture failure');}}}),/fixture failure/);assert(!transport.isBusy(f.device.id));await run();assert.equal(calls,6);
});
test('even read-only queue requests must match the authorized OLT identity before acquiring a session',async()=>{
 const f=fixture(),[,context,transport]=await vendors.loadLibrary();let calls=0;
 await assert.rejects(context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:{...vendors.legacyDevice(f.device),id:'different-olt'},commands:['show version-running']}),{cliQueue:true,transports:{commands:async()=>{calls++;return{success:true};}}}),/target rejected/);
 assert.equal(calls,0);assert(!transport.isBusy(f.device.id));assert(!transport.isBusy('different-olt'));
});
test('explicit local ZTE read sessions are capped at two while ordinary access remains serial',async()=>{
 for(const local of[false,true]){const f=fixture(),[,context,transport]=await vendors.loadLibrary();let active=0,peak=0,calls=0;
  const run=()=>context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['enable','show version-running']}),{cliQueue:true,localZteReads:local,transports:{commands:async()=>{calls++;active++;peak=Math.max(peak,active);await sleep(12);active--;return{success:true,outputs:[]};}}});
  await Promise.all(Array.from({length:5},run));assert.equal(peak,local?2:1);assert.equal(calls,5);assert(!transport.isBusy(f.device.id));assert.equal(transport.parallelStatus(f.device.id).readers,0);
 }
});
test('a pending exclusive session waits for both readers and cannot be overtaken by a later reader',async()=>{
 const f=fixture(),[,context,transport]=await vendors.loadLibrary(),seen=[];let releaseFirst,releaseSecond,enterWriter,releaseWriter;
 const firstHeld=new Promise(resolve=>releaseFirst=resolve),secondHeld=new Promise(resolve=>releaseSecond=resolve),writerEntered=new Promise(resolve=>enterWriter=resolve),writerHeld=new Promise(resolve=>releaseWriter=resolve);
 const run=n=>context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['show version-running']}),{cliQueue:true,localZteReads:true,transports:{commands:async()=>{seen.push('read'+n);if(n===1)await firstHeld;if(n===2)await secondHeld;return{success:true,outputs:[]};}}});
 const first=run(1),second=run(2);await sleep(5);assert.equal(transport.parallelStatus(f.device.id).readers,2);
 const writer=transport.waitForOlt(f.device.id).then(async()=>{seen.push('exclusive');enterWriter();await writerHeld;transport.releaseOlt(f.device.id);}),third=run(3);releaseFirst();await first;await sleep(5);assert.deepEqual(seen,['read1','read2']);releaseSecond();await second;await writerEntered;assert.deepEqual(seen,['read1','read2','exclusive']);releaseWriter();await Promise.all([writer,third]);assert.deepEqual(seen,['read1','read2','exclusive','read3']);assert(!transport.isBusy(f.device.id));
});
test('configuration contexts and other vendors never receive shared read admission',async()=>{
 const[,context,transport]=await vendors.loadLibrary();
 for(const vendor of['zte','hsgq','cdata']){const f=fixture();f.device.vendor=vendor;let active=0,peak=0;const run=()=>context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:vendor==='zte'?['enable','configure terminal','show version-running']:['show version-running']}),{cliQueue:true,localZteReads:true,transports:{commands:async()=>{active++;peak=Math.max(peak,active);assert(transport.parallelStatus(f.device.id).exclusive);await sleep(5);active--;return{success:true,outputs:[]};}}});const results=await Promise.allSettled([run(),run()]);assert.equal(results.filter(row=>row.status==='fulfilled').length,vendor==='cdata'?1:2);assert.equal(peak,1);}
});
test('a failed shared read reduces new reads to exclusive admission for a bounded cooldown',async()=>{
 const f=fixture(),[,context,transport]=await vendors.loadLibrary();let fail=true,active=0,peak=0;const run=()=>context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['show version-running']}),{cliQueue:true,localZteReads:true,transports:{commands:async()=>{active++;peak=Math.max(peak,active);await sleep(5);active--;return{success:!fail,error:fail?'timeout':null,outputs:[]};}}});assert.equal((await run()).success,false);assert(transport.parallelStatus(f.device.id).pausedUntil>Date.now());fail=false;peak=0;await Promise.all([run(),run()]);assert.equal(peak,1);assert(!transport.isBusy(f.device.id));
});
test('expired shared-read waiters never connect or release the exclusive operation they were waiting for',async()=>{
 const f=fixture(),[,context,transport]=await vendors.loadLibrary();let calls=0;assert(transport.claimOlt(f.device.id));
 const run=()=>context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['show version-running']}),{cliQueue:true,localZteReads:true,timeoutMs:25,transports:{commands:async()=>{calls++;return{success:true};}}});
 await Promise.all([assert.rejects(run(),/antrean/),assert.rejects(run(),/antrean/)]);assert(transport.parallelStatus(f.device.id).exclusive);transport.releaseOlt(f.device.id);await sleep(5);assert.equal(calls,0);assert.equal(transport.parallelStatus(f.device.id).readers,0);assert(!transport.isBusy(f.device.id));
});
test('readers already queued before a failure also fall back to serial admission',async()=>{
 const f=fixture(),[,context,transport]=await vendors.loadLibrary();let active=0,postFailurePeak=0,calls=0;
 const run=n=>context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['show version-running']}),{cliQueue:true,localZteReads:true,transports:{commands:async()=>{active++;calls++;if(n>=3)postFailurePeak=Math.max(postFailurePeak,active);await sleep(n===2?35:10);active--;return{success:n!==1,error:n===1?'timeout':null,outputs:[]};}}});
 const results=await Promise.all([1,2,3,4,5].map(run));assert.equal(calls,5);assert.equal(results.filter(row=>row.success).length,4);assert.equal(postFailurePeak,1);assert(!transport.isBusy(f.device.id));assert.equal(transport.parallelStatus(f.device.id).queued,0);
});
