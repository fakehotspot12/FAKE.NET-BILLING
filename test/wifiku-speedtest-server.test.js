'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),crypto=require('node:crypto');
const speed=require('../src/wifiku-speedtest'),key=crypto.randomBytes(32);
const token=(data={})=>speed.__test.sign({scope:'speedtest',nonce:crypto.randomBytes(12).toString('hex'),exp:Date.now()+80000,...data},key);
function isolatedAuthority(bytes) {
 const fs=require('node:fs'),vm=require('node:vm'),mod={exports:{}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/wifiku-speedtest'),'utf8'),{require:name=>name==='node:fs'?{readFileSync:file=>file.endsWith('.enabled')?'1':bytes}:name==='./wifiku-speedtest-network'?require('../src/wifiku-speedtest-network'):require(name),module:mod,__dirname:__dirname,Buffer,Map,setTimeout,clearTimeout},{filename:'speedtest-authority-test.js'});
 return mod.exports;
}
test('the shared runtime switch is disabled on missing/corrupt state and updates other workers atomically',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),files=new Map(),source=fs.readFileSync(require.resolve('../src/wifiku-speedtest'),'utf8'),mock={
  readFileSync(file){if(!files.has(file))throw Object.assign(Error('missing'),{code:'ENOENT'});return files.get(file);},mkdirSync(){},
  writeFileSync(file,value,options){assert.equal(options.mode,0o600);files.set(file,String(value));},renameSync(from,to){files.set(to,files.get(from));files.delete(from);},unlinkSync(file){files.delete(file);}
 };
 const load=()=>{const mod={exports:{}};vm.runInNewContext(source,{require:name=>name==='node:fs'?mock:name==='./wifiku-speedtest-network'?require('../src/wifiku-speedtest-network'):require(name),module:mod,__dirname:__dirname,process:{pid:7},Buffer,Map,setTimeout,clearTimeout});return mod.exports;};
 const main=load(),worker=load();assert.equal(main.enabled(),false);main.setEnabled(true);assert.equal(worker.enabled(),true);main.setEnabled(false);assert.equal(worker.enabled(),false);
 const file=[...files.keys()][0];files.set(file,'true');assert.equal(worker.enabled(),false);assert.throws(()=>worker.issue('customer'),error=>error.status===403&&error.code==='SPEEDTEST_DISABLED');
});
test('disabling the feature rejects an otherwise valid measurement permit',async()=>{
 const server=http.createServer((req,res)=>speed.serve(req,res,new URL(req.url,'http://localhost'),{featureEnabled:false,signingKey:key}));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{for(const[route,method]of[['download?bytes=1000000','GET'],['upload','POST']]){const response=await fetch('http://127.0.0.1:'+server.address().port+'/speedtest/'+route,{method,headers:{Cookie:'wifikuSpeedtest='+token()}});assert.equal(response.status,403);assert((await response.text()).includes('belum diaktifkan'));}}
 finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
test('an invalid private key always fails closed, including repeated calls',()=>{
 for(const length of[0,1,31,33]){const authority=isolatedAuthority(Buffer.alloc(length));assert.throws(()=>authority.issue('test'),/Kunci/);assert.throws(()=>authority.issue('test'),/Kunci/);}
});
test('endpoint IP discovery deduplicates clients, caches five minutes and refreshes changed WAN IP',async()=>{
 let clock=1000,calls=0,ip='203.0.113.27',release;
 const gate=new Promise(resolve=>{release=resolve;}),resolve=speed.__test.createEndpointResolver({now:()=>clock,request:async(url,options)=>{calls++;assert.equal(options.redirect,'error');assert.equal(new URL(url).hostname,'api.ipify.org');await gate;return new Response(JSON.stringify({ip}));}});
 const pending=Array.from({length:50},()=>resolve());assert.equal(calls,1);release();assert.deepEqual(await Promise.all(pending),Array(50).fill(ip));
 for(let i=0;i<100;i++)assert.equal(await resolve(),ip);assert.equal(calls,1);
 clock+=300001;ip='203.0.113.28';assert.equal(await resolve(),ip);assert.equal(calls,2);
});
test('endpoint discovery falls back safely and never returns a stale or private server IP',async()=>{
 let clock=1000,calls=0,mode='fallback';
 const resolve=speed.__test.createEndpointResolver({now:()=>clock,request:async(url)=>{calls++;if(mode==='offline')throw Error('offline');if(url.includes('ipify'))return new Response('{"ip":"192.168.1.1"}');return new Response('ip=203.0.113.55\n');}});
 assert.equal(await resolve(),'203.0.113.55');assert.equal(calls,2);
 clock+=300001;mode='offline';assert.equal(await resolve(),'');assert.equal(calls,4);
 assert.equal(await resolve(),'');assert.equal(calls,4);clock+=60001;await resolve();assert.equal(calls,6);
});
test('endpoint discovery rejects HTML, oversized data, injected values, loopback and CGNAT addresses',async()=>{
 for(const body of ['<html>error</html>','x'.repeat(2049),'{"ip":"127.0.0.1"}','{"ip":"100.64.1.1"}','{"ip":"203.0.113.1<script>"}']){
  let calls=0;const resolve=speed.__test.createEndpointResolver({request:async()=>{calls++;return new Response(body);}});assert.equal(await resolve(),'');assert.equal(calls,2);
 }
});
test('server cooldown is customer scoped and reports the remaining retry interval',()=>{
 const authority=isolatedAuthority(crypto.randomBytes(32)),now=Date.now();assert(authority.issue('one',now));assert(authority.issue('two',now));
 assert.throws(()=>authority.issue('one',now+10000),error=>error.status===429&&error.retryAfter===50);assert(authority.issue('one',now+60000));
});
async function fixture(run) {
 const server=http.createServer((req,res)=>{const origin='http://'+req.headers.host;if(!speed.serve(req,res,new URL(req.url,origin),{signingKey:key,clientIp:'203.0.113.15',origin,featureEnabled:true})){res.writeHead(404);res.end();}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 const request=(url,options={})=>fetch(origin+url,{...options,signal:AbortSignal.timeout(10000),headers:{cookie:'wifikuSpeedtest='+token(),...options.headers}});
 try{await run(request,origin);}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
test('signed permission is short lived, tamper resistant and separate from the portal session',()=>{
 const now=Date.now(),value=token();assert(speed.__test.verify(value,key,now));
 for(const invalid of[value+'x','x'.repeat(513),token({scope:'portal'}),token({exp:now-1}),token({exp:now+100000}),token({nonce:'bad'}),'abc.def'])assert.equal(speed.__test.verify(invalid,key,now),null);
 assert.equal(speed.__test.verify(value,crypto.randomBytes(32),now),null);
 const cookie=speed.cookie(value,true);for(const flag of['HttpOnly','SameSite=Strict','Secure','Max-Age=90','Path=/speedtest'])assert(cookie.includes(flag));assert(!speed.cookie(value,false).includes('Secure'));
});
test('anonymous requests, unsupported methods and cross-origin attempts are rejected',()=>fixture(async(request,origin)=>{
 for(const[url,options,status]of[
  ['/speedtest/download',{headers:{cookie:''}},401],['/speedtest/download',{method:'POST'},405],['/speedtest/upload',{},405],
  ['/speedtest/download',{headers:{origin:'https://evil.example'}},403],['/speedtest/download',{headers:{'sec-fetch-site':'same-site'}},403],
  ['/speedtest/download',{headers:{'sec-fetch-site':'cross-site'}},403],['/other',{},404]
 ]){const response=await request(url,options);await response.arrayBuffer();assert.equal(response.status,status,url);}
 const own=await request('/speedtest/download?bytes=0',{headers:{origin,'sec-fetch-site':'same-origin'}});assert.equal(own.status,200);await own.arrayBuffer();
}));
test('download streams the exact payload without caching or compression',()=>fixture(async request=>{
 for(const size of[0,1,100000,1000000]){const response=await request('/speedtest/download?bytes='+size);assert.equal(response.status,200);assert.equal((await response.arrayBuffer()).byteLength,size);assert.equal(response.headers.get('content-length'),String(size));assert.equal(response.headers.get('cache-control'),'no-store, no-transform');assert.equal(response.headers.get('x-speedtest-client-ip'),'203.0.113.15');assert.equal(response.headers.get('content-encoding'),null);}
 for(const value of['-1','NaN','1e7','1.1',String(speed.__test.MAX_REQUEST+1)]){const response=await request('/speedtest/download?bytes='+value);await response.arrayBuffer();assert.equal(response.status,400);}
}));
test('upload consumes the body before responding; oversized bodies are refused',()=>fixture(async request=>{
 const response=await request('/speedtest/upload',{method:'POST',body:Buffer.alloc(500000)});assert.equal(response.status,200);assert.equal((await response.arrayBuffer()).byteLength,0);
 const large=await request('/speedtest/upload',{method:'POST',body:Buffer.alloc(speed.__test.MAX_REQUEST+1)});assert.equal(large.status,413);await large.arrayBuffer();
 const stream=new ReadableStream({start(c){for(let i=0;i<18;i++)c.enqueue(new Uint8Array(1000000));c.close();}});
 try{const chunked=await request('/speedtest/upload',{method:'POST',body:stream,duplex:'half'});assert.equal(chunked.status,413);await chunked.arrayBuffer();}catch(error){assert(/fetch failed|other side closed|aborted/i.test(error.message),error.message);}
}));
test('the same permission cannot create unlimited requests or parallel transfers',()=>fixture(async(request,origin)=>{
 const cookie='wifikuSpeedtest='+token();
 for(let i=0;i<64;i++){const response=await request('/speedtest/download?bytes=0',{headers:{cookie}});assert.equal(response.status,200);await response.arrayBuffer();}
 const excess=await request('/speedtest/download?bytes=0',{headers:{cookie}});assert.equal(excess.status,429);assert.equal(excess.headers.get('retry-after'),'5');await excess.arrayBuffer();
 const activeCookie='wifikuSpeedtest='+token(),pending=http.request(origin+'/speedtest/upload',{method:'POST',headers:{cookie:activeCookie,'content-length':100}},res=>res.resume());pending.on('error',()=>{});pending.write('x');
 await new Promise(resolve=>setTimeout(resolve,30));const second=await request('/speedtest/download?bytes=0',{headers:{cookie:activeCookie}});assert.equal(second.status,429);await second.arrayBuffer();pending.destroy();
 await new Promise(resolve=>setTimeout(resolve,20));const next=await request('/speedtest/download?bytes=0');assert.equal(next.status,200);await next.arrayBuffer();
}));
test('transfer byte budget remains enforced across separate successful requests',()=>fixture(async request=>{
 const cookie='wifikuSpeedtest='+token();
 for(let i=0;i<8;i++){const response=await request('/speedtest/download?bytes='+speed.__test.MAX_REQUEST,{headers:{cookie}});assert.equal(response.status,200);let bytes=0;for await(const part of response.body)bytes+=part.length;assert.equal(bytes,speed.__test.MAX_REQUEST);}
 const limit=await request('/speedtest/download?bytes=1',{headers:{cookie}});assert.equal(limit.status,429);await limit.arrayBuffer();
}));
