'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),read=file=>fs.readFileSync(path.join(root,file),'utf8'),speed=require('../public/wifiku-speedtest'),policy=require('../src/public-portal-policy');
test('speedtest is off by default and a partial settings update preserves an explicit choice',()=>{
 const store=require('../src/store'),server=require('../src/server').__test;
 assert.equal(store.createDefaultStore().settings.wifiKu.speedtestEnabled,false);assert.equal(store.ensureShape({settings:{wifiKu:{}}}).settings.wifiKu.speedtestEnabled,false);
 const current={speedtestEnabled:true,requireOtp:false};assert.equal(store.ensureShape({settings:{wifiKu:current}}).settings.wifiKu.speedtestEnabled,true);
 assert.equal(server.sanitizeWifiKuSettings({publicPath:'/portal'},current).speedtestEnabled,true);assert.equal(server.sanitizeWifiKuSettings({speedtestEnabled:false},current).speedtestEnabled,false);
 assert.equal(server.wifiKuSettings({settings:{wifiKu:{}}}).speedtestEnabled,false);assert.equal(server.wifiKuSettings({settings:{wifiKu:{speedtestEnabled:true}}}).speedtestEnabled,true);
});
test('admin checkbox and customer tab use the explicit feature flag',()=>{
 const html=read('public/wifiku.html'),app=read('public/app.js'),portal=read('public/wifiku.js');
 assert.match(html,/id="wifiSpeedTab"[^>]*\bhidden/);assert(app.includes('name="wifiKuSpeedtestEnabled"'));assert(app.includes('speedtestEnabled: formPayload.wifiKuSpeedtestEnabled === true'));
 assert(portal.includes("byId('wifiSpeedTab').hidden = state.settings.speedtestEnabled !== true"));
 const backend=read('src/server.js');assert(backend.includes('wifiKuSpeedtest.setEnabled(portalSettings.enabled && portalSettings.speedtestEnabled)'));assert(backend.includes('SPEEDTEST_DISABLED'));
});
test('the default destination follows each billing installation, with Cloudflare optional',()=>{
 for(const origin of['https://portal.example.test','http://192.0.2.2:8894']) {
  const config=speed.config('billing',origin);assert.deepEqual(config.measurementTargets,[origin]);assert.equal(config.measurementDownloadPath,'/speedtest/download');assert.equal(config.measurementUploadPath,'/speedtest/upload');
 }
 const alternate=speed.config('cloudflare');assert.deepEqual(alternate.measurementTargets,['https://speed.cloudflare.com']);assert.equal(alternate.measurementDownloadPath,'/__down');assert.equal(alternate.measurementUploadPath,'/__up');
});
test('tests are manual, without third-party credentials, loaded latency or result logging',()=>{
 const config=speed.config();assert.equal(config.autoStart,false);
 for(const flag of['measureDownloadLoadedLatency','measureUploadLoadedLatency','includeCredentials','authorizationEnabled'])assert.equal(config[flag],false);
 for(const field of['authorizationToken','logAimApiUrl','logMeasurementApiUrl'])assert.equal(config[field],null);
 assert(config.measurements.every(row=>['latency','download','upload'].includes(row.type)));
});
test('measurement traffic, duration and repeat cadence are bounded without ACS polling',()=>{
 const config=speed.config(),bytes=config.measurements.reduce((total,row)=>total+(row.bytes||0)*(row.count||0),0);
 assert.equal(bytes,84400000);assert.equal(config.abortTestDuration,45000);assert.equal(config.abortRequestDuration,12000);assert.equal(speed.COOLDOWN_MS,60000);
 assert.doesNotMatch(read('public/wifiku-speedtest.js'),/setInterval\(|\/api\/genieacs|\/api\/monitoring/);
});
test('needle easing stays between its endpoints without changing measurements',()=>{
 assert.equal(speed.gaugeValue(0,100,0),0);assert.equal(speed.gaugeValue(0,100,1),100);assert.equal(speed.gaugeValue(100,0,1),0);
 for(const p of[-1,0,.1,.5,.9,1,2]){const a=speed.gaugeValue(0,100,p),b=speed.gaugeValue(100,0,p);assert(a>=0&&a<=100);assert(b>=0&&b<=100);}
 assert.equal(speed.gaugeValue(NaN,Infinity,.5),0);
});
test('one successful result is retained and cannot be shown to another account',()=>{
 const record={customerId:'one',testedAt:new Date().toISOString(),download:25,upload:12,latency:8,server:'billing',ip:'203.0.113.10'},raw=JSON.stringify(record);
 assert.deepEqual(speed.resultRecord(raw,'one'),record);assert.equal(speed.resultRecord(raw,'two'),null);assert.equal(speed.resultRecord(raw,''),null);
 for(const bad of['bad','x'.repeat(2049),JSON.stringify({...record,testedAt:'invalid'}),JSON.stringify({...record,testedAt:'2099-01-01'}),JSON.stringify({...record,upload:-1}),JSON.stringify({...record,download:null})])assert.equal(speed.resultRecord(bad,'one'),null);
 assert.equal(speed.resultRecord(JSON.stringify({...record,ip:'<script>'}),'one').ip,'');
 const source=read('public/wifiku-speedtest.js');assert.equal((source.match(/localStorage\.setItem\(resultKey/g)||[]).length,1);assert(source.includes('if (complete)'));assert(source.includes('cacheOwner === owner'));
});
test('permission requires a portal session and does not mutate billing data',()=>{
 assert(policy.proxyAllowed('wifiku','GET','/api/public/wifiku/speedtest'));assert.equal(policy.proxyAllowed('wifiku','POST','/api/public/wifiku/speedtest'),false);
 for(const kind of['voucher','isolir'])assert.equal(policy.proxyAllowed(kind,'GET','/api/public/wifiku/speedtest'),false);
 const code=read('src/server.js'),section=code.slice(code.indexOf("if (method === 'GET' && pathname === '/api/public/wifiku/speedtest')"),code.indexOf("if (method === 'GET' && pathname === '/api/public/wifiku/house-photo')"));
 for(const text of['requireWifiKuSession(req, res)','wifiKuSpeedtest.issue','Set-Cookie'])assert(section.includes(text));assert(!section.includes('mutate('));assert(!section.includes('genieAcs'));
});
test('WiFi controls are preserved; GO, results, company and destination replace the lower chart',()=>{
 const html=read('public/wifiku.html'),app=read('public/wifiku.js');
 for(const value of['wifiSettingsTab','wifiSpeedTab','wifiSettingsPanel','wifiSpeedPanel','wifiSpeedGauge','wifiSpeedGoSlot','wifiSpeedBusiness','wifiSpeedServerDialog','wifiSpeedPublicIp','wifikuThemeButton'])assert(html.includes(`id="${value}"`));
 assert(!html.includes('wifiSpeedChart'));assert(!html.includes('Kecepatan Koneksi'));assert.match(html,/id="wifiSpeedPanel"[^>]*hidden/);
 assert(app.includes("if (nextPanel !== 'wifi') stopSpeedtest()"));assert(app.includes('stopSpeedtest(); speedtestController?.reset()'));
 const source=read('public/wifiku-speedtest.js');for(const value of["if (document.hidden && !launchWindow) stop()",'engine.pause()','own !== revision','preparation?.abort()','serverDialog.close()'])assert(source.includes(value));
 assert(html.includes('Cloudflare Edge'));assert(html.includes('id="wifiSpeedBillingRoute"'));assert(html.includes('<small>Luar</small>'));assert(!html.includes('VM billing ini'));
});
test('local launch has its own destination and never loads or measures through the domain',()=>{
 const code=read('public/wifiku-speedtest.js'),portal=read('public/wifiku.js');assert(code.includes("business() || 'Internet'"));assert(!code.includes('Via domain'));assert(!code.includes('Via Lokal'));
 assert(code.indexOf('if (localUrl()) {',code.indexOf('async function start'))<code.indexOf('const loading = abortable'));
 assert(code.includes("launchWindow.opener = null"));assert(code.includes("'#ticket='"));assert(!code.includes("'?ticket='"));
 assert(portal.includes("fetch('/speedtest/access'"));assert(portal.includes('if (payload.speedtestAccess) applySpeedtestAccess'));
 assert(portal.includes('speedtestAccessAbort?.abort()'));assert(portal.includes('speedtestNetworkChanged'));
});
test('invalid browser timestamps do not lock the start button indefinitely',()=>{
 const now=100000;assert.equal(speed.cooldownRemaining(now,now),60000);assert.equal(speed.cooldownRemaining(now-30000,now),30000);
 for(const invalid of[NaN,Infinity,-1,0,now+60001,now-60001])assert.equal(speed.cooldownRemaining(invalid,now),0);
});
test('preparation can be cancelled even if the module or authorization never resolves',async()=>{
 const controller=new AbortController(),promise=speed.abortable(new Promise(()=>{}),controller.signal);controller.abort();await assert.rejects(promise,{name:'AbortError'});
 assert.equal(await speed.abortable(Promise.resolve(7),new AbortController().signal),7);
 await assert.rejects(speed.abortable(Promise.reject(Error('late reject')),controller.signal),{name:'AbortError'});
});
test('zero-bandwidth cached records are not presented as successful results',()=>{
 for(const key of['download','upload'])assert.equal(speed.resultRecord(JSON.stringify({customerId:'one',testedAt:new Date().toISOString(),download:10,upload:10,latency:0,[key]:0}),'one'),null);
});
test('theme initializes before stylesheet and persists independently of billing data',()=>{
 const html=read('public/wifiku.html'),source=read('public/wifiku-theme.js');assert(html.indexOf('/wifiku-theme.js')<html.indexOf('/wifiku.css'));assert(source.includes("const key = 'wifikuTheme'"));assert(source.includes('prefers-color-scheme: dark'));assert(!source.includes('fetch('));
});
test('all speedtest runtime, license and tests are complete in the release manifest',()=>{
 const manifest=new Set(read('deploy/release-files.list').split(/\r?\n/));
 for(const file of['src/wifiku-speedtest.js','public/wifiku-theme.js','public/wifiku-speedtest.js','public/vendor/cloudflare-speedtest-1.17.0.js','public/vendor/cloudflare-speedtest-LICENSE.txt','test/wifiku-speedtest.test.js','test/wifiku-speedtest-server.test.js']){assert(manifest.has(file));assert(read(file).length>0);}
 assert(read('public/vendor/cloudflare-speedtest-LICENSE.txt').includes('MIT License'));assert(read('public/vendor/cloudflare-speedtest-1.17.0.js').includes('export { SpeedTestEngine as default }'));
});
