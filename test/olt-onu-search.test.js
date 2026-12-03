'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
process.env.REDIS_CACHE='0';
const olt=require('../src/olt-monitor'),auth=require('../src/auth');
function fixture(){
 const data={settings:{},oltDevices:[{id:'a',vendor:'zte',name:'OLT Utara',host:'192.0.2.1',nasId:'n1',enabled:true,links:{}},{id:'b',vendor:'hioso',name:'OLT Selatan',host:'192.0.2.2',nasId:'n2',enabled:true,links:{}}],customers:[],users:[],radiusUsers:[],radiusNas:[{id:'n1',name:'NAS Satu'},{id:'n2',name:'NAS Dua'}],fiberPoints:[]};
 const snapshots={a:{inventoryAvailable:true,status:'online',checkedAt:new Date().toISOString(),onus:[{id:'1/1/13:4',serialNumber:'HWTCAABBCCDD',name:'Budi Santoso',status:'online',condition:'online'},{id:'1/1/8:3',serialNumber:'ZTEG11223344',name:'Siti Aminah',status:'offline',condition:'los'}]},b:{inventoryAvailable:true,status:'online',checkedAt:new Date().toISOString(),onus:[{id:'0/2:7:AABBCCDDEEFF',serialNumber:'AABBCCDDEEFF',identifierKind:'mac',name:'Budi Gunawan',status:'offline',condition:'dying-gasp'}]}};
 let reads=0;const helpers={snapshotFor:async device=>{reads++;return snapshots[device.id];}};return{data,snapshots,helpers,reads:()=>reads,user:auth.publicUser({id:'admin',role:'admin'})};
}
test('name and partial serial search crosses OLTs/PONs without requiring their positions',async()=>{
 const f=fixture(),result=await olt.searchOnus(f.data,f.user,{search:'budi'},f.helpers);assert.equal(result.total,2);assert.deepEqual(new Set(result.onus.map(row=>row.oltId)),new Set(['a','b']));assert(result.onus.every(row=>row.ponKey&&row.onuId));assert.equal(result.limit,8);assert.equal(f.reads(),2);
 const serial=await olt.searchOnus(f.data,f.user,{search:'112233'},f.helpers);assert.equal(serial.total,1);assert.equal(serial.onus[0].ponKey,'1/1/8');assert.equal(serial.onus[0].onuId,3);
});
test('full hexadecimal GPON serials and formatted MACs match canonical inventory identities',async()=>{
 const f=fixture();for(const[search,expected]of[['48575443aabbccdd','HWTCAABBCCDD'],['aa:bb:cc:dd:ee:ff','AABBCCDDEEFF'],['aabb.ccdd.eeff','AABBCCDDEEFF']]){const result=await olt.searchOnus(f.data,f.user,{search},f.helpers);assert.equal(result.total,1);assert.equal(result.onus[0].serialNumber,expected);}
});
test('global status filters match cached condition and optical data without live device queries',async()=>{
 const f=fixture();f.snapshots.a.onus[0].rxPower=-29;f.snapshots.a.onus[0].distance=1234;
 const online=await olt.searchOnus(f.data,f.user,{search:'budi',status:'online'},f.helpers);assert.equal(online.total,1);assert.equal(online.onus[0].rxPower,-29);assert.equal(online.onus[0].distance,1234);
 assert.equal((await olt.searchOnus(f.data,f.user,{search:'budi',status:'high-rx'},f.helpers)).total,1);assert.equal((await olt.searchOnus(f.data,f.user,{search:'budi',status:'dying-gasp'},f.helpers)).total,1);assert.equal((await olt.searchOnus(f.data,f.user,{search:'budi',status:'los'},f.helpers)).total,0);
});
test('NAS locks are applied before any inventory read and never leak counts or rows from other NAS',async()=>{
 const f=fixture(),user=auth.publicUser({id:'tech',role:'technician',lockedNasIds:['n1']}),allowed=await olt.searchOnus(f.data,user,{search:'budi'},f.helpers);assert.equal(allowed.total,1);assert.equal(allowed.searchedDevices,1);assert.equal(f.reads(),1);assert.equal(allowed.onus[0].oltId,'a');
 const denied=await olt.searchOnus(f.data,user,{search:'budi',nasId:'n2'},f.helpers);assert.equal(denied.total,0);assert.equal(denied.searchedDevices,0);assert.equal(f.reads(),1);
 const admin=await olt.searchOnus(f.data,f.user,{search:'budi',nasId:'n2'},f.helpers);assert.equal(admin.total,1);assert.equal(admin.onus[0].oltId,'b');
});
test('unauthorized roles and one-character probes do not read any inventory',async()=>{
 const f=fixture();for(const role of['reseller_voucher','finance','partner'])await assert.rejects(olt.searchOnus(f.data,auth.publicUser({id:role,role}),{search:'budi'},f.helpers),{status:403});
 assert.equal((await olt.searchOnus(f.data,f.user,{search:'b'},f.helpers)).total,0);assert.equal(f.reads(),0);await assert.rejects(olt.searchOnus(f.data,f.user,{search:'bu\u0000di'},f.helpers),{status:400});
});
test('only safe public search fields are returned, duplicates retain both exact positions, and no device credentials leak',async()=>{
 const f=fixture();f.data.oltDevices[0].communityEnc='private-community';f.data.oltDevices[0].cliPasswordEnc='private-password';f.snapshots.a.onus.push({...f.snapshots.a.onus[0],id:'1/1/3:8',identityAmbiguous:true,rawSecret:'private-onu'});
 const result=await olt.searchOnus(f.data,f.user,{search:'HWTCAABBCCDD'},f.helpers);assert.equal(result.total,2);assert.equal(new Set(result.onus.map(row=>row.ponKey)).size,2);assert(!JSON.stringify(result).includes('private-'));assert(result.onus.some(row=>row.identityAmbiguous));
});
test('stale inventory remains searchable with a last-data marker and malformed timestamps cannot crash the UI',async()=>{
 const f=fixture();f.snapshots.a.stale=true;f.snapshots.a.status='unreachable';f.snapshots.a.checkedAt='invalid';f.snapshots.b=null;
 const result=await olt.searchOnus(f.data,f.user,{search:'budi'},f.helpers);assert.equal(result.total,1);assert.equal(result.onus[0].stale,true);assert.equal(result.onus[0].checkedAt,'');assert.equal(result.unavailableDevices,1);assert.equal(result.searchedDevices,1);
});
test('results stay paginated at eight rows with deterministic exact-name precedence',async()=>{
 const f=fixture();f.snapshots.a.onus=Array.from({length:25},(_,i)=>({id:'1/1/13:'+(i+1),serialNumber:'HWTC'+i.toString(16).padStart(8,'0').toUpperCase(),name:i===12?'Budi':'Budi '+String(i).padStart(2,'0'),status:'online'}));f.snapshots.b=null;
 const first=await olt.searchOnus(f.data,f.user,{search:'budi',limit:1000},f.helpers);assert.equal(first.onus.length,8);assert.equal(first.onus[0].name,'Budi');assert.equal(first.pages,4);const last=await olt.searchOnus(f.data,f.user,{search:'budi',page:'999'},f.helpers);assert.equal(last.page,4);assert.equal(last.onus.length,1);
});
test('name resolution follows the existing member link while preserving original ONU description',async()=>{
 const f=fixture();f.data.customers=[{id:'customer',name:'Nama Pelanggan',nasId:'n1'}];f.data.oltDevices[0].links.HWTCAABBCCDD={customerId:'customer'};
 const result=await olt.searchOnus(f.data,f.user,{search:'nama pelanggan'},f.helpers);assert.equal(result.total,1);assert.equal(result.onus[0].name,'Nama Pelanggan');assert.equal(result.onus[0].description,'Budi Santoso');
});
test('search stays inside the selected OLT and reuses the paged ONU list across PONs',()=>{
 const source=fs.readFileSync('src/olt-monitor.js','utf8'),start=source.indexOf('async function searchOnus('),end=source.indexOf('\nasync function liveSerial',start),body=source.slice(start,end),ui=fs.readFileSync('public/olt.js','utf8'),server=fs.readFileSync('src/server.js','utf8');
 assert(!/executeTable\(|requestRefresh\(|readStatus\(|\.collect\(|\.poll\(|enrichPage\(/.test(body));assert.doesNotMatch(ui,/oltGlobalSearch|setupGlobalSearch|loadGlobalSearch/);assert.match(ui,/enterkeyhint="search" aria-controls="oltOnuResults"/);assert.match(ui,/oltId:view.deviceId[^\n]*pon:searching\?'':view.pon/);assert.match(ui,/Hasil Pencarian/);assert.match(ui,/clear.addEventListener\('click',[^\n]*input.focus\(\)/);assert.match(server,/pathname==='\/api\/monitoring\/olt\/search'&&method==='GET'/);assert.match(server,/oltMonitor.searchOnus\(context.data,context.user/);
});
