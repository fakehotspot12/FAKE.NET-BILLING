'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const batch=require('../public/olt-batch');
const device={id:'olt-a',enabled:true,onuDeleteAvailable:true,onuRebootAvailable:true};
const onu=(n=1,status='offline')=>({id:'1/1/1:'+n,oltId:device.id,serialNumber:'HWTC'+String(n).padStart(8,'0'),status,name:'Subscriber '+n});
const can=()=>true,options=extra=>({device:()=>device,can,active:()=>true,...extra});

test('batch selection is scoped by OLT, address and SN, bounded and cleared on account change',()=>{
 const selection=new batch.Selection();selection.user('one');const a=onu();assert(selection.set(a,true,device,can));assert(selection.has(a));assert(!selection.has({...a,serialNumber:'HWTC00000099'}));assert(!selection.has({...a,oltId:'olt-b'}));
 for(let i=2;i<=batch.MAX;i++)selection.set(onu(i),true,device,can);
 assert.throws(()=>selection.set(onu(33),true,device,can),/Maksimal 32/);assert.equal(selection.size,32);selection.set(a,true,device,can);assert.equal(selection.size,32);
 selection.values()[0].id='changed';assert(selection.has(a));selection.user('one');assert.equal(selection.size,32);selection.user('two');assert.equal(selection.size,0);selection.set(a,true,device,can);selection.user('');assert.equal(selection.size,0);
});
test('capability and status checks hide unsupported or unsafe batch actions without granting permissions',()=>{
 for(const action of['delete','reboot']){const row=onu(1,action==='delete'?'offline':'online');assert(batch.supported(row,device,can,action));assert(!batch.supported(row,device,()=>false,action));for(const override of[{enabled:false},{simulated:true},{id:'other'},{onuDeleteAvailable:false,onuRebootAvailable:false}])assert(!batch.supported(row,{...device,...override},can,action));for(const override of[{identityAmbiguous:true},{serialNumber:'wrong'},{oltId:'other'},{status:'unknown'},{status:action==='delete'?'online':'offline'}])assert(!batch.supported({...row,...override},device,can,action));}
 const selection=new batch.Selection();assert(!selection.set(onu(1,'unknown'),true,device,can));assert.equal(selection.size,0);
});
test('reboots use existing singular endpoints in sequence, never concurrent or retried',async()=>{
 const calls=[];let active=0,max=0;const rows=[onu(1,'online'),onu(2,'online')];
 const results=await batch.execute(rows,'reboot',options({api:async(path,request)=>{active++;max=Math.max(max,active);await new Promise(resolve=>setTimeout(resolve,2));calls.push({path,request});active--;return{message:'Accepted'};}}));
 assert.equal(max,1);assert.equal(calls.length,2);assert.equal(results.length,2);assert(results.every(row=>row.state==='done'));for(let i=0;i<2;i++){assert(calls[i].path.endsWith('/'+rows[i].serialNumber+'/reboot'));assert.deepEqual(JSON.parse(calls[i].request.body),{serialNumber:rows[i].serialNumber,onuIndex:rows[i].id,confirmReboot:true});}
});
test('deletes obtain fresh preview tokens and retain individual OLT to ACS cascade safeguards',async()=>{
 const calls=[],row=onu();const results=await batch.execute([row],'delete',options({api:async(path,request)=>{calls.push({path,request});return request?.method==='DELETE'?{complete:true,canRetry:false}:{canSubmit:true,token:'fresh-only',cascade:true};}}));
 assert.equal(results[0].state,'done');assert.equal(calls.length,2);assert(calls[0].path.endsWith('/deletion?onuIndex='+encodeURIComponent(row.id)));assert.equal(calls[1].request.method,'DELETE');assert.deepEqual(JSON.parse(calls[1].request.body),{serialNumber:row.serialNumber,onuIndex:row.id,confirmDelete:true,token:'fresh-only'});
});
test('online, changed, or simulated delete previews are skipped without a destructive request',async()=>{
 for(const preview of[{canSubmit:false,token:'x'},{canSubmit:true},{canSubmit:true,token:'x',simulated:true}]){let calls=0;const results=await batch.execute([onu()],'delete',options({api:async()=>{calls++;return preview;}}));assert.equal(calls,1);assert.equal(results[0].state,'skipped');}
});
test('uncertain cascades and HTTP failures stop the batch without replaying hardware writes',async()=>{
 let calls=0;const pending=await batch.execute([onu(),onu(2)],'delete',options({api:async(path,request)=>{calls++;return request?.method==='DELETE'?{complete:false,canRetry:true}:{canSubmit:true,token:'x'};}}));assert.equal(calls,2);assert.equal(pending.length,1);assert.equal(pending[0].state,'uncertain');
 for(const status of[401,403,409,429,502,504]){calls=0;const results=await batch.execute([onu(1,'online'),onu(2,'online')],'reboot',options({api:async()=>{calls++;throw Object.assign(Error('Interrupted'),{status});}}));assert.equal(calls,1);assert.equal(results.length,1);assert.equal(results[0].state,'failed');}
});
test('stop or logout after preview prevents a write and remaining actions',async()=>{
 for(const flag of['active','stopped']){let changed=false,calls=0;const results=await batch.execute([onu(),onu(2)],'delete',options({active:()=>flag==='active'?!changed:true,stopped:()=>flag==='stopped'&&changed,api:async()=>{calls++;changed=true;return{canSubmit:true,token:'x'};}}));assert.equal(calls,1);assert.equal(results.length,0);}
 let stopped=false,calls=0;const results=await batch.execute([onu(1,'online'),onu(2,'online')],'reboot',options({stopped:()=>stopped,api:async()=>{calls++;stopped=true;return{};}}));assert.equal(calls,1);assert.equal(results.length,1);
});
test('invalid batches never send requests and unsupported rows are skipped',async()=>{
 let calls=0;const ctx=options({api:async()=>{calls++;return{};}});for(const rows of[[],[onu(),onu()],Array.from({length:33},(_,i)=>onu(i+1))])await assert.rejects(batch.execute(rows,'delete',ctx),/tidak valid/);await assert.rejects(batch.execute([onu()],'rename',ctx),/tidak valid/);assert.equal(calls,0);
 const results=await batch.execute([onu(1,'online')],'delete',ctx);assert.equal(calls,0);assert.equal(results[0].state,'skipped');
});
test('batch asset and tests are included in installation, with cached global search rather than inventory scans',()=>{
 const manifest=fs.readFileSync(require.resolve('../deploy/release-files.list'),'utf8'),ui=fs.readFileSync(require.resolve('../public/olt.js'),'utf8'),app=fs.readFileSync(require.resolve('../public/app.js'),'utf8');
 for(const file of['public/olt-batch.js','test/olt-batch.test.js'])assert(manifest.split('\n').includes(file));assert(app.indexOf("['/olt-batch.js'")<app.indexOf("['/olt.js'"));assert(ui.includes("globalSearch?'/api/monitoring/olt/search?'"));assert(ui.includes('batchRows(result.onus);batchBar(result.onus)'));assert(ui.includes('Semua OLT'));assert(ui.includes("context.can('olt:onu:configure')?button('rename-onu'"));
});
