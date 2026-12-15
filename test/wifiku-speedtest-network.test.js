'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),vm=require('node:vm'),crypto=require('node:crypto');
const {createPolicy}=require('../src/wifiku-speedtest-network');
const environment={WIFIKU_SPEEDTEST_LOCAL_URL:'http://172.16.125.253:8894/speedtest/local',WIFIKU_SPEEDTEST_LOCAL_CIDRS:'172.16.125.0/24,172.16.136.0/21',WIFIKU_SPEEDTEST_PUBLIC_CIDRS:'203.0.113.7/32',WIFIKU_SPEEDTEST_DENIED_IPS:'172.16.125.200,172.16.125.254',WIFIKU_SPEEDTEST_TRUSTED_PROXY_IPS:'172.16.125.200'};
const req=(peer,headers={})=>({socket:{remoteAddress:peer,localAddress:'172.16.125.253',localPort:8894},headers});
test('network scope fails closed, without assuming all private networks are trusted',()=>{
 const policy=createPolicy(environment);assert(policy.allowed('172.16.140.10'));assert(policy.allowed('::ffff:172.16.125.10'));assert(policy.allowed('203.0.113.7'));
 for(const ip of['198.51.100.1','203.0.113.8','172.16.176.4','10.0.0.1','10.1.13.6','172.16.125.200','172.16.125.254','bad',''])assert.equal(policy.allowed(ip),false,ip);
 for(const patch of[{WIFIKU_SPEEDTEST_LOCAL_URL:''},{WIFIKU_SPEEDTEST_LOCAL_CIDRS:''},{WIFIKU_SPEEDTEST_LOCAL_CIDRS:'0.0.0.0/0'},{WIFIKU_SPEEDTEST_LOCAL_URL:'https://external.example/speedtest/local'}])assert.equal(createPolicy({...environment,...patch}).allowed('203.0.113.7'),false);
 assert.equal(createPolicy({}).restricted,false);
});
test('network identification only honors known proxies, and no proxy can carry local measurements',()=>{
 const p=createPolicy(environment),headers={'cf-ray':'audit','cf-connecting-ip':'203.0.113.7','x-forwarded-for':'203.0.113.7','x-forwarded-by':'fakenet-billing-wifiku'};
 assert.equal(p.clientAddress(req('172.16.176.4',headers)),'172.16.176.4');assert.equal(p.clientAddress(req('198.51.100.2',headers)),'198.51.100.2');
 assert.equal(p.clientAddress(req('172.16.125.200',headers)),'203.0.113.7');assert.equal(p.clientAddress(req('127.0.0.1',headers)),'203.0.113.7');
 assert(p.localRequest(req('172.16.125.10'),'172.16.125.10','http://172.16.125.253:8894'));
 const wrongPort=req('172.16.125.10');wrongPort.socket.localPort=8891;assert.equal(p.localRequest(wrongPort,'172.16.125.10','http://172.16.125.253:8894'),false);
 for(const [r,ip,origin]of[[req('172.16.125.200',headers),'203.0.113.7','http://172.16.125.253:8894'],[req('172.16.125.10'),'172.16.125.10','https://wifiku.example.test'],[req('172.16.125.10',{'cf-ray':'spoof'}),'172.16.125.10','http://172.16.125.253:8894']])assert.equal(p.localRequest(r,ip,origin),false);
});
test('owned DDNS resolves outside request timing, deduplicates queries and replaces expired addresses',async()=>{
 let clock=1000,calls=0,records=['198.51.100.20'],fail=false;
 const policy=createPolicy({...environment,WIFIKU_SPEEDTEST_PUBLIC_HOSTS:'wan.example.test'},{now:()=>clock,resolve:async()=>{calls++;if(fail)throw Error('DNS unavailable');return records;}});
 await policy.refresh();assert(policy.allowed('198.51.100.20'));assert.equal(calls,1);
 for(let i=0;i<1000;i++)policy.allowed('198.51.100.20');assert.equal(calls,1);
 clock+=300001;records=['198.51.100.21'];await policy.refresh();assert(policy.allowed('198.51.100.21'));assert.equal(policy.allowed('198.51.100.20'),false);assert.equal(calls,2);
 clock+=300001;fail=true;await policy.refresh();assert(policy.allowed('198.51.100.21'));
 clock+=300001;await policy.refresh();assert.equal(policy.allowed('198.51.100.21'),false);assert(policy.allowed('203.0.113.7'));
});
test('local capabilities are one-use, speed-only, short-lived, origin checked and transfer bounded',async()=>{
 const signingKey=crypto.randomBytes(32);let enabled=true,speed;
 const server=http.createServer((request,response)=>{const origin='http://'+request.headers.host;if(!speed.serve(request,response,new URL(request.url,origin),{origin,featureEnabled:enabled})){response.writeHead(404);response.end();}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port,env={...environment,WIFIKU_SPEEDTEST_LOCAL_URL:origin+'/speedtest/local',WIFIKU_SPEEDTEST_LOCAL_CIDRS:'127.0.0.1/32',WIFIKU_SPEEDTEST_TRUSTED_PROXY_IPS:'127.0.0.2'};
 const source=fs.readFileSync(require.resolve('../src/wifiku-speedtest'),'utf8'),mod={exports:{}},fakeFs={...fs,readFileSync:(file,...args)=>file.endsWith('.enabled')?(enabled?'1':'0'):file.endsWith('.key')?signingKey:fs.readFileSync(file,...args)};
 vm.runInNewContext(source,{require:name=>name==='node:fs'?fakeFs:name==='./wifiku-speedtest-network'?{createPolicy:()=>createPolicy(env)}:require(name),module:mod,__dirname:path.resolve(__dirname,'../src'),Buffer,Map,setTimeout,clearTimeout});speed=mod.exports;
 const request=(url,options={})=>fetch(origin+url,{...options,signal:AbortSignal.timeout(5000)});
 const otherSource=(url,sourceAddress='127.0.0.3',headers={})=>new Promise((resolve,reject)=>{const r=http.get(origin+url,{localAddress:sourceAddress,headers},res=>{let body='';res.on('data',part=>body+=part);res.on('end',()=>resolve({status:res.statusCode,body,headers:res.headers}));});r.on('error',reject);});
 try{
  assert.equal((await request('/speedtest/session')).status,401);
  const outside=await otherSource('/speedtest/access');assert.deepEqual(JSON.parse(outside.body),{enabled:false,restricted:true});
  const proxy=await otherSource('/speedtest/access','127.0.0.2',{'cf-ray':'test','cf-connecting-ip':'203.0.113.7'});assert.equal(JSON.parse(proxy.body).enabled,true);
  assert.equal((await otherSource('/speedtest/local','127.0.0.2',{'cf-ray':'test','cf-connecting-ip':'203.0.113.7'})).status,403);
  for(const p of['/speedtest/local','/wifiku-local-speedtest.html','/speedtest/download?bytes=0','/speedtest/session'])assert.equal((await otherSource(p)).status,403,p);
  const html=await request('/speedtest/local');assert.equal(html.status,200);assert.equal(html.headers.get('cache-control'),'private, no-store');assert((await html.text()).includes('wifiku-local-speedtest.js'));
  const ticket=speed.launch('synthetic-customer',Date.now(),'203.0.113.7');const decoded=JSON.parse(Buffer.from(ticket.split('.')[0],'base64url'));assert.equal(decoded.scope,'speedtest-local-launch');assert(!JSON.stringify(decoded).includes('synthetic-customer'));assert(decoded.exp<=Date.now()+30000);assert.equal(decoded.clientIp,'203.0.113.7');
  const post=(value,headers={})=>request('/speedtest/session',{method:'POST',headers:{'content-type':'application/json',origin,...headers},body:JSON.stringify({ticket:value})});
  assert.equal((await post(ticket,{'sec-fetch-site':'cross-site'})).status,403);assert.equal((await post('invalid')).status,401);
  const redeem=await post(ticket);assert.equal(redeem.status,200);assert.equal((await redeem.json()).endpoints.clientIp,'203.0.113.7');const localCookie=redeem.headers.get('set-cookie');for(const v of['HttpOnly','SameSite=Strict','Max-Age=300','Path=/speedtest'])assert(localCookie.includes(v));
  assert.equal((await post(ticket)).status,401);
  const session=await request('/speedtest/session',{headers:{cookie:localCookie.split(';')[0],origin}});assert.equal(session.status,200);const sessionData=await session.json(),owner=sessionData.owner;assert.equal(sessionData.endpoints.clientIp,'203.0.113.7');assert(/^[a-f0-9]{64}$/.test(owner));const permit=session.headers.get('set-cookie').split(';')[0];
  const response=await request('/speedtest/download?bytes=100000',{headers:{cookie:permit,origin}});assert.equal(response.status,200);assert.equal((await response.arrayBuffer()).byteLength,100000);
  assert.equal((await otherSource('/speedtest/download?bytes=0','127.0.0.3',{cookie:permit})).status,403);
  assert.equal((await request('/speedtest/download?bytes=0',{headers:{cookie:permit,'cf-ray':'spoof'}})).status,403);
  assert.equal((await request('/speedtest/download?bytes=0',{headers:{cookie:permit,origin:'https://evil.example'}})).status,403);
  assert.equal((await request('/speedtest/session',{headers:{cookie:localCookie.split(';')[0]}})).status,429);
  enabled=false;assert.equal((await request('/speedtest/download?bytes=0',{headers:{cookie:permit}})).status,403);assert.equal((await request('/speedtest/local')).status,403);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
test('the local page never stores a portal token or puts a launch ticket into a request URL',()=>{
 const code=fs.readFileSync(path.join(__dirname,'../public/wifiku-local-speedtest.js'),'utf8');assert(code.includes("history.replaceState(null, '', location.pathname)"));assert(code.includes("request('POST', { ticket })"));
 for(const value of['wifikuToken','Authorization:','localStorage.setItem','setInterval('])assert(!code.includes(value));
});
test('access never exposes endpoint metadata after the feature is disabled during discovery',async()=>{
 let enabled=true,calls=0,release,speed;const gate=new Promise(resolve=>{release=resolve;}),key=crypto.randomBytes(32);
 const server=http.createServer((req,res)=>speed.serve(req,res,new URL(req.url,'http://'+req.headers.host),{origin:'http://'+req.headers.host}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 const mod={exports:{}},fakeFs={...fs,readFileSync:(file,...args)=>file.endsWith('.enabled')?(enabled?'1':'0'):file.endsWith('.key')?key:fs.readFileSync(file,...args)};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/wifiku-speedtest'),'utf8'),{require:name=>name==='node:fs'?fakeFs:name==='./wifiku-speedtest-network'?{createPolicy:()=>createPolicy({WIFIKU_SPEEDTEST_LOCAL_URL:origin+'/speedtest/local',WIFIKU_SPEEDTEST_LOCAL_CIDRS:'127.0.0.1/32'})}:require(name),module:mod,__dirname:path.resolve(__dirname,'../src'),Buffer,Map,setTimeout,clearTimeout,AbortSignal,fetch:async()=>{calls++;await gate;return new Response('{"ip":"203.0.113.27"}');}});speed=mod.exports;
 try{
  const pending=fetch(origin+'/speedtest/access');for(let i=0;i<100&&!calls;i++)await new Promise(resolve=>setTimeout(resolve,2));assert.equal(calls,1);
  enabled=false;release();const response=await pending;assert.deepEqual(await response.json(),{enabled:false,restricted:true});
 }finally{release();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

async function inlineFixture(run){
 const key=crypto.randomBytes(32),portal='https://portal.example.test';let speed,owner=0;
 const server=http.createServer((req,res)=>{const origin='http://'+req.headers.host;if(!speed.serve(req,res,new URL(req.url,origin),{origin})){res.writeHead(404);res.end();}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 const mod={exports:{}},fakeFs={...fs,readFileSync:(file,...args)=>file.endsWith('.enabled')?'1':file.endsWith('.key')?key:fs.readFileSync(file,...args)},env={WIFIKU_SPEEDTEST_LOCAL_URL:origin+'/speedtest/local',WIFIKU_SPEEDTEST_LOCAL_CIDRS:'127.0.0.1/32',WIFIKU_SPEEDTEST_INLINE_ORIGINS:portal};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/wifiku-speedtest'),'utf8'),{require:name=>name==='node:fs'?fakeFs:name==='./wifiku-speedtest-network'?{createPolicy:()=>createPolicy(env)}:require(name),module:mod,__dirname:path.resolve(__dirname,'../src'),process:{env},URL,Buffer,Map,setTimeout,clearTimeout});speed=mod.exports;
 const request=(path,options={})=>fetch(origin+path,{...options,signal:AbortSignal.timeout(5000),headers:{origin:portal,...options.headers}});
 const ticket=()=>speed.launch('inline-'+(++owner),Date.now(),'203.0.113.7',portal);
 const redeem=(value=ticket())=>request('/speedtest/inline',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ticket:value})});
 try{await run({speed,key,portal,origin,request,ticket,redeem});}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
test('inline probe and CORS preflight are restricted to the configured HTTPS origin and speed paths',()=>inlineFixture(async({speed,origin,request,portal})=>{
 assert.equal(speed.inlineTarget(),origin);assert.equal(speed.access('127.0.0.1').inline,true);
 const probe=await request('/speedtest/inline');assert.equal(probe.status,204);assert.equal(probe.headers.get('access-control-allow-origin'),portal);assert.equal(probe.headers.get('access-control-allow-credentials'),null);assert.equal(probe.headers.get('timing-allow-origin'),portal);
 const preflight=await request('/speedtest/inline',{method:'OPTIONS',headers:{'access-control-request-method':'POST','access-control-request-headers':'content-type'}});assert.equal(preflight.status,204);assert.equal(preflight.headers.get('access-control-allow-origin'),portal);
 for(const[url,headers]of[['/speedtest/inline',{'access-control-request-method':'DELETE'}],['/speedtest/download',{'access-control-request-method':'POST'}],['/speedtest/upload',{'access-control-request-method':'POST','access-control-request-headers':'x-admin-token'}]])assert.equal((await request(url,{method:'OPTIONS',headers})).status,403);
 for(const foreign of ['https://evil.example','http://portal.example.test','null','https://portal.example.test.evil.example']){const r=await request('/speedtest/inline',{headers:{origin:foreign}});assert.equal(r.status,403);assert.equal(r.headers.get('access-control-allow-origin'),null);}
 for(const url of ['/speedtest/local','/speedtest/session'])assert.equal((await request(url)).status,403);
}));
test('inline capability is speed-only, short-lived, origin/IP bound, single-redemption and cookie-free',()=>inlineFixture(async({request,ticket,redeem,portal})=>{
 const launch=ticket(),r=await redeem(launch);assert.equal(r.status,200);assert.equal(r.headers.get('set-cookie'),null);const {permit}=await r.json(),claims=JSON.parse(Buffer.from(permit.split('.')[0],'base64url'));assert.equal(claims.scope,'speedtest-inline');assert.equal(claims.origin,portal);assert.equal(claims.clientIp,'127.0.0.1');assert(claims.exp<=Date.now()+90000);
 assert.equal((await redeem(launch)).status,401);assert.equal((await redeem(launch+'x')).status,401);
 const down=await request('/speedtest/download?bytes=1024',{headers:{authorization:'Bearer '+permit,'sec-fetch-site':'cross-site'}});assert.equal(down.status,200);assert.equal((await down.arrayBuffer()).byteLength,1024);
 assert.equal((await request('/speedtest/upload',{method:'POST',headers:{authorization:'Bearer '+permit},body:Buffer.alloc(1024)})).status,200);
 assert.equal((await request('/speedtest/download?bytes=0',{headers:{authorization:'Bearer portal-account-secret'}})).status,401);
 assert.equal((await request('/speedtest/download?bytes=0',{headers:{cookie:'wifikuSpeedtest='+permit}})).status,401);
 assert.equal((await request('/speedtest/download?bytes=0',{headers:{authorization:'Bearer '+permit,origin:'https://evil.example'}})).status,403);
}));
test('inline cannot exchange popup launches, wrong-origin launches or use forged, expired or foreign-IP permits',()=>inlineFixture(async({speed,key,portal,request,redeem})=>{
 assert.equal((await redeem(speed.launch('popup-fixture'))).status,401);
 assert.throws(()=>speed.launch('foreign',Date.now(),'203.0.113.7','https://evil.example'),error=>error.status===403);
 const sign=claims=>speed.__test.sign({scope:'speedtest-inline',owner:'a'.repeat(64),nonce:crypto.randomBytes(12).toString('hex'),exp:Date.now()+80000,origin:portal,clientIp:'127.0.0.1',...claims},key);
 for(const permit of [sign({scope:'portal'}),sign({exp:Date.now()-1}),sign({clientIp:'127.0.0.2'}),sign({origin:'https://evil.example'}),sign({})+'x'])assert.equal((await request('/speedtest/download?bytes=0',{headers:{authorization:'Bearer '+permit}})).status,401);
}));
