'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{create}=require('../src/olt-zte-requests');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const owner={actorId:'technician',session:'binding',oltId:'olt'},request=(extra={})=>({...owner,resource:'onu-settings',input:{queued:true,requestId:crypto.randomUUID(),action:'prepare'},validate:async()=>{},perform:async()=>({ok:true}),...extra});
async function completed(q,id,who=owner){for(let i=0;i<300;i++){const job=q.get(id,who);if(['complete','failed'].includes(job.state))return job;await sleep(2);}throw Error('Test job did not finish');}
test('simultaneous submissions receive receipts immediately and execute FIFO without overlapping native writes',async()=>{
 const q=create();let active=0,peak=0,value=0;const jobs=Array.from({length:12},(_,i)=>q.submit(request({perform:async()=>{active++;peak=Math.max(peak,active);await sleep(2);value=i;active--;return{verified:true,value};}})));assert(jobs.every(row=>row.state==='queued'));for(const job of jobs)assert.equal((await completed(q,job.id)).state,'complete');assert.equal(value,11);assert.equal(peak,1);assert.equal(q.status().pending,0);
});
test('ordinary reads cannot expose results across users, login sessions, or NAS/OLT ownership',async()=>{
 const q=create(),job=q.submit(request());await completed(q,job.id);for(const change of[{actorId:'other'},{session:'other'},{oltId:'other'}])assert.throws(()=>q.get(job.id,{...owner,...change}),error=>error.status===410);const value=q.get(job.id,owner);value.result.ok=false;assert.equal(q.get(job.id,owner).result.ok,true);
});
test('an HTTP retry or double click of the same apply token never writes twice',async()=>{
 const q=create();let writes=0;const input={queued:true,requestId:crypto.randomUUID(),action:'apply',token:'confirmed-onu-token'},r=request({input,perform:async()=>{writes++;return{verified:true};}}),job=q.submit(r);for(let i=0;i<20;i++)assert.equal(q.submit({...r,input:{...input,requestId:crypto.randomUUID()}}).id,job.id);await completed(q,job.id);assert.equal(writes,1);assert.throws(()=>q.submit({...r,input:{...input,confirmTarget:'different'}}),/isi berbeda/);
});
test('revoked permissions/logout fail before native work and do not block later valid work',async()=>{
 const q=create();let writes=0;const first=q.submit(request({validate:async()=>{throw Object.assign(Error('Sesi berakhir'),{status:401});},perform:async()=>{writes++;}})),second=q.submit(request({perform:async()=>{writes++;return{verified:true};}}));assert.equal((await completed(q,first.id)).status,401);assert.equal((await completed(q,second.id)).state,'complete');assert.equal(writes,1);
});
test('closed terminal/background admission waits without holding an HTTP request and the pending queue stays bounded',async()=>{
 const q=create({maxPerOlt:2});let ready=false,writes=0;const a=q.submit(request({ready:async()=>ready,perform:async()=>{writes++;return{};}})),b=q.submit(request());assert.throws(()=>q.submit(request()),error=>error.status===429);await sleep(10);assert.equal(writes,0);ready=true;assert.equal((await completed(q,a.id)).state,'complete');await completed(q,b.id);assert.equal(writes,1);
});
test('different OLT queues are independent and failures never cause an automatic write replay',async()=>{
 const q=create();let release,writes=0;const gate=new Promise(resolve=>release=resolve),a=q.submit(request({perform:async()=>{writes++;await gate;return{uncertain:true};}})),other={...owner,oltId:'other'},b=q.submit(request({...other}));assert.equal((await completed(q,b.id,other)).state,'complete');release();assert.equal((await completed(q,a.id)).result.uncertain,true);await sleep(5);assert.equal(writes,1);
});
test('expired waiting work never executes and results expire without replay after a process restart',async()=>{
 let now=1000;const q=create({now:()=>now,waitMs:20,resultMs:20}),r=request(),job=q.submit(r);now+=30;assert.equal((await completed(q,job.id)).state,'failed');now+=30;assert.throws(()=>q.get(job.id,owner),error=>error.status===410);assert.throws(()=>create().get(job.id,owner),error=>error.status===410);
});
test('a rejected callback releases its OLT and bounded receipts contain no function or request payload',async()=>{
 const q=create(),job=q.submit(request({input:{requestId:crypto.randomUUID(),action:'prepare',private:'never-expose'},perform:async()=>{throw Error('Native read unavailable');}}));const value=await completed(q,job.id);assert.equal(value.state,'failed');assert(!JSON.stringify(value).includes('never-expose'));assert.equal(q.status().activeOlts,0);
});
test('uncertain writes block only their ONU until an explicit fresh native read confirms its identity',async()=>{
 const q=create();let writes=0;const sn='HWTCAABBCCDD',apply=()=>request({input:{requestId:crypto.randomUUID(),action:'apply',token:crypto.randomUUID(),confirmTarget:sn},perform:async()=>{writes++;return{uncertain:true};}});
 await completed(q,q.submit(apply()).id);const blocked=await completed(q,q.submit(apply()).id);assert.equal(blocked.state,'failed');assert.match(blocked.error,/belum pasti/);assert.equal(writes,1);
 const read=extra=>request({input:{requestId:crypto.randomUUID(),action:'read',serialNumber:sn,force:true},perform:async()=>({target:{serialNumber:sn},readOnly:false,...extra})});
 const cached=read({});cached.input.force=false;await completed(q,q.submit(cached).id);assert.equal((await completed(q,q.submit(apply()).id)).state,'failed');
 await completed(q,q.submit(read({stale:true})).id);assert.equal((await completed(q,q.submit(apply()).id)).state,'failed');
 await completed(q,q.submit(read({})).id);await completed(q,q.submit(apply()).id);assert.equal(writes,2);
});
test('native workers are bounded across OLTs and oversized results cannot fill retained memory',async()=>{
 const q=create();let active=0,peak=0;const jobs=Array.from({length:6},(_,i)=>{const who={...owner,oltId:'olt-'+i};return{who,job:q.submit(request({...who,perform:async()=>{active++;peak=Math.max(peak,active);await sleep(5);active--;return{};}}))};});
 for(const {who,job}of jobs)assert.equal((await completed(q,job.id,who)).state,'complete');assert.equal(peak,2);
 const small=create({maxBytes:20}),job=small.submit(request({perform:async()=>({large:'x'.repeat(100)})}));assert.equal((await completed(small,job.id)).state,'failed');assert.equal(small.status().bytes,0);
});
function uiApi(api){
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),source=fs.readFileSync(path.join(__dirname,'../public/olt.js'),'utf8');
 const sandbox={window:{},document:{getElementById:()=>null},Intl,URLSearchParams,crypto:{getRandomValues:array=>crypto.webcrypto.getRandomValues(array)},Uint8Array,setTimeout:fn=>setTimeout(fn,0),clearTimeout};
 vm.runInNewContext(source.replace('window.FakenetOltUI={render};','window.FakenetOltUI={queuedApi};'),sandbox);return sandbox.window.FakenetOltUI.queuedApi(api);
}
test('browser polling works over local HTTP without randomUUID and never repeats the native POST',async()=>{
 let posts=0,gets=0;const api=uiApi(async(path,options={})=>{if(options.method==='POST'){posts++;const input=JSON.parse(options.body);assert.match(input.requestId,/^[a-f0-9-]{36}$/);assert.equal(input.queued,true);return{queuedRequest:{id:'receipt',state:'queued'}};}gets++;assert.equal(path,'/api/monitoring/olt/unit/requests/receipt');if(gets===1)throw Object.assign(Error('Connection unavailable'),{status:502});return{queuedRequest:{id:'receipt',state:'complete',result:{status:200,body:{verified:true}}}};});
 assert.equal((await api('/api/monitoring/olt/unit/bridge',{method:'POST',body:JSON.stringify({action:'apply',token:'plan'})})).verified,true);assert.equal(posts,1);assert.equal(gets,2);
});
test('browser polling stops immediately on logout and leaves unrelated API calls unchanged',async()=>{
 let calls=0;const api=uiApi(async(path,options={})=>{calls++;if(!path.includes('/bridge'))throw Object.assign(Error('Sesi berakhir'),{status:401});return{queuedRequest:{id:'receipt',state:'running'}};});
 await assert.rejects(api('/api/monitoring/olt/unit/bridge',{method:'POST',body:'{"action":"read"}'}),error=>error.status===401);assert.equal(calls,2);
 let untouched;const passthrough=uiApi(async(path,options)=>{untouched=options;return{ok:true};}),options={method:'POST',body:'{"action":"save"}'};await passthrough('/api/monitoring/olt/unit/catalogue',options);assert.equal(untouched,options);
});
