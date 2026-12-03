'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),acs=require('../src/genieacs');
function requestCacheFixture(){
 const fs=require('node:fs'),vm=require('node:vm'),source=fs.readFileSync('src/server.js','utf8'),start=source.indexOf('const runtimeSearchInflight ='),end=source.indexOf('\nfunction monthlyTransactionsBaseSignature',start),cache=new Map();assert(start>0&&end>start);
 const scope={Map,runtimeSearchRequestEnabled:(url)=>!url.searchParams.has('refresh'),runtimeSearchDataSignature:data=>data.revision||'',runtimeUserCacheScope:(data,user)=>JSON.stringify(user),runtimeSortedQueryString:url=>url.searchParams.toString(),runtimeCacheKey:(name,key)=>name+':'+key,runtimeJsonCacheGet:async key=>cache.get(key),runtimeJsonCacheSet:async(key,value)=>{cache.set(key,value);},runtimeSearchCacheTtlSeconds:()=>30};
 return vm.runInNewContext(source.slice(start,end)+'\n({run:runtimeSearchCachedPayload,size:()=>runtimeSearchInflight.size})',scope);
}
test('identical GenieACS page requests share one producer while user/NAS scopes stay separate',async()=>{
 const api=requestCacheFixture(),url=new URL('http://unit.test/?page=1'),context={data:{revision:'one'},user:{id:'tech',nas:['a']}},options={force:true,coalesce:true};let builds=0;
 const produce=async()=>{builds++;await new Promise(resolve=>setTimeout(resolve,2));return{rows:[{id:'device'}]};};
 const values=await Promise.all(Array.from({length:12},()=>api.run(context,'genieacs',url,[],produce,options)));assert.equal(builds,1);assert(values.every(value=>value.rows[0].id==='device'));assert.equal(api.size(),0);
 await api.run({...context,user:{id:'other',nas:['b']}},'genieacs',url,[],produce,options);assert.equal(builds,2);
 await Promise.all(Array.from({length:4},()=>api.run(context,'genieacs',new URL('http://unit.test/?refresh=1'),[],produce,options)));assert.equal(builds,6);assert.equal(api.size(),0);
});
test('failed coalesced requests are removed and pending-request retention is capped',async()=>{
 const api=requestCacheFixture(),url=new URL('http://unit.test/'),context={data:{},user:{id:'one'}},options={coalesce:true};let failures=0;
 const fail=async()=>{failures++;throw Error('Offline');};for(let i=0;i<2;i++)await assert.rejects(api.run(context,'genieacs',url,[],fail,options),/Offline/);assert.equal(failures,2);assert.equal(api.size(),0);
 let release;const gate=new Promise(resolve=>{release=resolve;});const tasks=Array.from({length:65},(_,i)=>api.run(context,'genieacs',new URL('http://unit.test/?page='+i),[],async()=>{await gate;return{};},options));await new Promise(resolve=>setTimeout(resolve,2));assert.equal(api.size(),64);release();await Promise.all(tasks);assert.equal(api.size(),0);
});
test('concurrent identity readers share one lookup and cannot queue CWMP refresh or expose a mutable cache object',async t=>{
 acs._internal.clearDeviceListCache();let calls=0;
 const raw={_id:'net-cache-device',_lastInform:'2020-01-01T00:00:00Z',_deviceId:{_SerialNumber:'HWTCAABBCCDD'},VirtualParameters:{pppoeUsername:{_value:'alpha@isp'}}};
 t.mock.method(global,'fetch',async(url,options)=>{calls++;assert.equal(options.method,'GET');await new Promise(resolve=>setTimeout(resolve,2));return new Response(JSON.stringify([raw]),{status:200});});
 const settings={genieAcs:{enabled:true,baseUrl:'http://192.0.2.20:7557'}},options={username:'alpha@isp',strictIdentity:true,compact:true};
 const results=await Promise.all(Array.from({length:20},()=>acs.findBestDevice(settings,['alpha@isp'],options)));assert(results.every(row=>row.id===raw._id));const count=calls;results[0].username='changed';assert.equal(results[1].username,'alpha@isp');assert.equal((await acs.findBestDevice(settings,['alpha@isp'],options)).username,'alpha@isp');assert.equal(calls,count);
 await acs.findBestDevice(settings,['alpha@isp'],{...options,refresh:true});assert(calls>count);assert.equal(acs._internal.needsVirtualParameterRefresh(results[1]),true);
});
