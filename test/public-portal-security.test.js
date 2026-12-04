'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const policy=require('../src/public-portal-policy');
const read=file=>fs.readFileSync(require.resolve('../'+file),'utf8');

test('each customer portal exposes only its own public API and shared payment callbacks',()=>{
 for(const kind of['wifiku','isolir','voucher']){
  for(const path of['/api/settings','/api/customers','/api/auth/login','/api/auth/csrf','/api/license/status','/api/monitoring/olt','/api/genieacs','/webhook/unknown'])for(const method of['GET','POST','DELETE'])assert.equal(policy.proxyAllowed(kind,method,path),false,kind+' '+path);
  assert(policy.proxyAllowed(kind,'GET','/api/branding'));
  assert(policy.proxyAllowed(kind,'POST','/api/public/payment-gateway/tripay/callback'));
  assert.equal(policy.proxyAllowed(kind,'GET','/api/public/payment-gateway/tripay/callback'),false);
 }
 assert(policy.proxyAllowed('wifiku','POST','/api/public/wifiku/logout'));
 assert(policy.proxyAllowed('wifiku','GET','/api/public/wifiku/house-photo'));
 assert.equal(policy.proxyAllowed('voucher','GET','/api/public/wifiku/me'),false);
 assert.equal(policy.proxyAllowed('isolir','GET','/api/public/wifiku/me'),false);
 assert(policy.proxyAllowed('voucher','POST','/api/public/hotspot-voucher-orders/fixture/checkout'));
 assert(policy.proxyAllowed('isolir','POST','/api/public/payment-gateway/invoices/fixture/checkout'));
});
test('only the currently configured company logo is an anonymous upload',()=>{
 const settings={logoUrl:'/uploads/profile/current.webp'};
 assert(policy.publicLogoUpload(settings,settings.logoUrl));
 for(const url of['/uploads/profile/old.webp','/uploads/member-house/current.webp','/uploads/audit-private/current.png','/uploads/profile/../member-house/current.webp'])assert.equal(policy.publicLogoUpload(settings,url),false);
});
test('house images require staff permission and customer scope; unknown uploads stay private',()=>{
 const data={customers:[{id:'one',housePhotoUrl:'/uploads/member-house/one.webp'}]},auth={hasPermission:(user,value)=>user.permissions.includes(value)},staff={permissions:['members:read']};
 assert.equal(policy.privateUploadAuthorized(data,null,'/uploads/member-house/one.webp',auth),false);
 assert(policy.privateUploadAuthorized(data,staff,'/uploads/member-house/one.webp',auth));
 assert.equal(policy.privateUploadAuthorized(data,staff,'/uploads/member-house/one.webp',auth,()=>false),false);
 assert.equal(policy.privateUploadAuthorized(data,{permissions:[]},'/uploads/member-house/one.webp',auth),false);
 assert.equal(policy.privateUploadAuthorized(data,staff,'/uploads/unknown/one.webp',auth),false);
});
test('sessions cannot survive expiry, reassignment, phone changes or enabling OTP',()=>{
 const customer={id:'one'},session={customerId:'one',phone:'628111111111',expiresAt:200,otpVerified:false},settings={requireOtp:false};
 assert(policy.sessionValid(session,customer,settings,'628111111111',100));
 assert.equal(policy.sessionValid(session,customer,settings,'628111111111',201),false);
 assert.equal(policy.sessionValid(session,{id:'two'},settings,'628111111111',100),false);
 assert.equal(policy.sessionValid(session,customer,settings,'628222222222',100),false);
 assert.equal(policy.sessionValid(session,customer,{requireOtp:true},'628111111111',100),false);
 assert(policy.sessionValid({...session,otpVerified:true},customer,{requireOtp:true},'628111111111',100));
});
test('cross-site and null-origin state changes are denied without breaking same-origin or server callbacks',()=>{
 const origin='https://portal.example.test';
 assert(policy.sameOriginWrite({headers:{origin}},origin));
 assert(policy.sameOriginWrite({headers:{}},origin));
 for(const headers of[{origin:'https://attacker.example'},{origin:'null'},{'sec-fetch-site':'cross-site'},{referer:'https://attacker.example/path'}])assert.equal(policy.sameOriginWrite({headers},origin),false);
});
test('logout revokes a real in-memory portal session, without reading customer data',async()=>{
 const core=require('../src/server').__test,token=core.createWifiKuSession({settings:{wifiKu:{requireOtp:false}}},{id:'synthetic-security-customer',phone:'08111111111'});
 assert.equal(core.revokeWifiKuSession(token),true);assert.equal(core.revokeWifiKuSession(token),false);
 let status;const res={writeHead(value){status=value;},end(){}};
 assert.equal(await core.requireWifiKuSession({headers:{authorization:'Bearer '+token}},res),null);assert.equal(status,401);
 const source=read('src/server.js'),code=source.slice(source.indexOf('async function requireWifiKuSession('),source.indexOf('function radiusUserForCustomer(')),session={customerId:'one',phone:'628111111111',expiresAt:Date.now()+10000},sessions=new Map([['synthetic',session]]);let statusAfterRace;
 const sandbox={wifiKuSessions:sessions,cleanupWifiKuAuth(){},wifiKuTokenFromRequest:()=> 'synthetic',loadStore:async()=>{sessions.delete('synthetic');return{customers:[{id:'one',phone:'628111111111'}]};},wifiKuSettings:()=>({enabled:true,requireOtp:false}),portalPolicy:policy,normalizeIndonesianPhone:v=>v,sendJson:(res,status)=>{statusAfterRace=status;},Date};
 vm.runInNewContext(code+'\nglobalThis.check=requireWifiKuSession;',sandbox);assert.equal(await sandbox.check({headers:{}},{}),null);assert.equal(statusAfterRace,401);
});
test('late portal responses cannot reopen customer data after logout and transient failures retain login',async()=>{
 const source=read('public/wifiku.js'),code=source.slice(source.indexOf('async function loadMe()'),source.indexOf('async function refreshPortalRealtime()'));
 for(const mode of['late','network','unauthorized']){
  let resolve,rendered=0,cleared=0;const pending=new Promise(ok=>{resolve=ok;}),state={token:'synthetic'},sandbox={state,TOKEN_KEY:'fixture',byId:()=>({value:'2026-01'}),todayPeriod:()=> '2026-01',api:async()=>{if(mode==='late')return pending;throw Object.assign(Error('fixture'),{status:mode==='network'?503:401});},renderPortal(){rendered++;},clearHousePhoto(){},localStorage:{removeItem(){cleared++;}},showLogin(){}};
  vm.runInNewContext(code+'\nglobalThis.load=loadMe;',sandbox);const result=sandbox.load();
  if(mode==='late'){state.token='';resolve({customer:{name:'private'}});}await result;
  assert.equal(rendered,0);assert.equal(cleared,mode==='unauthorized'?1:0);if(mode==='network')assert.equal(state.token,'synthetic');
 }
});
test('scanner credentials never target an arbitrary opener and public pages have no inline event script',()=>{
 assert(!read('public/scan-voucher.js').includes("}, '*')"));assert(read('public/scan-voucher.js').includes('}, window.location.origin)'));
 assert(!read('public/status-order.html').includes('onclick='));assert(read('src/subweb-server.js').includes("script-src 'self'"));
 assert(read('src/server.js').includes("'Cache-Control': publicLogo ? 'public, max-age=86400' : 'private, no-store'"));
});
test('modem operations have time to confirm while ordinary API calls remain bounded', async()=>{
 const source=read('public/wifiku.js'),code=source.slice(source.indexOf('async function api('),source.indexOf('function setLoading('));
 for(const [url,expected]of[['/api/public/wifiku/me',15000],['/api/public/wifiku/wifi-options?refresh=1',60000],['/api/public/wifiku/wifi',60000],['/api/public/wifiku/reboot',60000]]){
  let timeout;const sandbox={AbortController,state:{token:'synthetic'},setTimeout(fn,ms){timeout=ms;return 1;},clearTimeout(){},fetch:async()=>({ok:true,json:async()=>({ok:true})})};
  vm.runInNewContext(code+'\nglobalThis.api=api;',sandbox);await sandbox.api(url);assert.equal(timeout,expected);
 }
});
test('subweb policy rejects private routes before contacting the billing service',async t=>{
 const http=require('node:http');let calls=0;const backend=http.createServer((req,res)=>{calls++;res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true}));});
 await new Promise(resolve=>backend.listen(0,'127.0.0.1',resolve));const previous=process.env.BILLING_BASE_URL,previousPublic=process.env.ISOLIR_PUBLIC_URL;process.env.BILLING_BASE_URL='http://127.0.0.1:'+backend.address().port;process.env.ISOLIR_PUBLIC_URL='https://isolir.example.test';
 const subweb=require('../src/subweb-server').__test,server=subweb.server;await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{if(previous===undefined)delete process.env.BILLING_BASE_URL;else process.env.BILLING_BASE_URL=previous;if(previousPublic===undefined)delete process.env.ISOLIR_PUBLIC_URL;else process.env.ISOLIR_PUBLIC_URL=previousPublic;server.closeAllConnections();backend.closeAllConnections();await new Promise(resolve=>server.close(resolve));await new Promise(resolve=>backend.close(resolve));});
 assert.equal(subweb.subwebUrls({headers:{host:'portal.example.test'},socket:{remoteAddress:'127.0.0.1'}}).isolir,'https://isolir.example.test/isolir');
 assert.equal(subweb.subwebUrls({headers:{host:'192.0.2.1:8892'},socket:{remoteAddress:'127.0.0.1'}}).isolir,'http://192.0.2.1:8892/isolir');
 const base='http://127.0.0.1:'+server.address().port;for(const path of['/api/settings','/api/license/status','/.env','/%zz','/api/auth/login']){const res=await fetch(base+path);assert([400,404].includes(res.status),path+' '+res.status);await res.arrayBuffer();}assert.equal(calls,0);
 const res=await fetch(base+'/api/branding');assert.equal(res.status,200);await res.arrayBuffer();assert.equal(calls,1);
});
