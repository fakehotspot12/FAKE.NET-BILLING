'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'..'),source=fs.readFileSync(path.join(root,'public/olt.js'),'utf8');
test('OLT formatters are reused and timezone changes never reuse another zones dates',()=>{
 let dates=0,numbers=0;const sandbox={window:{},document:{},setTimeout,clearTimeout,URLSearchParams,Date,Intl:{DateTimeFormat:class{constructor(...args){dates++;return new Intl.DateTimeFormat(...args);}},NumberFormat:class{constructor(...args){numbers++;return new Intl.NumberFormat(...args);}}}};
 vm.runInNewContext(source.replace('window.FakenetOltUI={render};','window.FakenetOltUI={time,count,resourceSummary,zone:value=>{context={timeZone:value,escapeHtml:value=>String(value??"")};}};'),sandbox);
 const ui=sandbox.window.FakenetOltUI,stamp='2026-12-01T01:00:00Z';ui.zone('Asia/Makassar');
 for(let i=0;i<100;i++){assert.equal(ui.count(12000),'12.000');ui.time(stamp);ui.resourceSummary({id:'o1',resources:{cpuPercent:25,ramPercent:40}});}
 assert.equal(dates,1);assert.equal(numbers,3);const first=ui.time(stamp);ui.zone('Asia/Jakarta');assert.notEqual(ui.time(stamp),first);assert.equal(dates,2);ui.zone('Asia/Makassar');assert.equal(ui.time(stamp),first);assert.equal(dates,2);ui.time(stamp,true);assert.equal(dates,3);
});
test('native event dates are distinguished from observed polling and expired reboot notices disappear without polling',()=>{
 const elements=[],sandbox={window:{},document:{getElementById:()=>({querySelectorAll:()=>elements})},setTimeout,clearTimeout,URLSearchParams,Date,Intl};
 vm.runInNewContext(source.replace('window.FakenetOltUI={render};','window.FakenetOltUI={lastActive,rebootNotice,expireRebootNotices,setup:()=>{context={timeZone:"Asia/Makassar",escapeHtml:String,isCurrent:()=>true};}};'),sandbox);const ui=sandbox.window.FakenetOltUI;ui.setup();
 const row={status:'online',lastOnlineAt:'2026-12-02T15:46:00Z'};assert(ui.lastActive(row).includes('Terpantau online'));assert(ui.lastActive({...row,activity:{lastUpAt:'2026-12-02T15:41:32Z'}}).includes('Aktif sejak'));assert(!ui.lastActive({...row,activity:{lastUpAt:'2026-12-02T15:41:32Z'}}).includes('23.46'));
 assert.equal(ui.rebootNotice({plannedRebootUntil:new Date(Date.now()-1).toISOString()}),'');let removed=false;elements.push({dataset:{rebootUntil:new Date(Date.now()-1).toISOString()},remove:()=>{removed=true;}});ui.expireRebootNotices();assert(removed);
});
test('OLT labels distinguish management setup from a real TR069 or WAN deletion result',()=>{
 const acs=fs.readFileSync(path.join(root,'public/olt-acs.js'),'utf8'),wan=fs.readFileSync(path.join(root,'public/olt-onu-settings.js'),'utf8');
 assert(acs.includes("operation==='management'?'Memeriksa VLAN 100 dan IP Host..."));
 assert(acs.includes('Aktifkan TR069'));assert(acs.includes('URL TR069 dan layanan internet tidak diubah.'));
 assert(wan.includes('Hasil penghapusan belum dapat dipastikan.'));
 assert(!source.includes('const profileButton='));assert(source.includes('Tiket LOS otomatis + WhatsApp petugas'));
});
function fixture(api=async()=>{throw Error('Connection unavailable');}){
 const notice={textContent:'',hidden:true},button={dataset:{oltAction:'reload'},disabled:false,isConnected:true},elements={oltRoot:{},oltNotice:notice},context={mode:'olt',isCurrent:()=>true,api,can:()=>true,escapeHtml:value=>String(value??''),user:{id:'admin',role:'admin'},app:{}},sandbox={window:{FakenetOltBatch:require('../public/olt-batch')},document:{getElementById:id=>elements[id]},setTimeout,clearTimeout,URLSearchParams,Intl,Date};
 vm.runInNewContext(source.replace('window.FakenetOltUI={render};','window.FakenetOltUI={render,onClick,glyph,button,setup:ctx=>{context=ctx;payload={devices:[{id:"o1"}],tickets:[{id:"t1",status:"new"}]};latestDetails={onus:[{id:"t1",oltId:"o1",serialNumber:"HWTCAABBCCDD"}]};},switchContext:ctx=>{context=ctx;}};'),sandbox);
 const ui=sandbox.window.FakenetOltUI;ui.setup(context);const event={target:{closest:selector=>selector==='[data-olt-action]'?button:null}};return {ui,context,button,event,notice,elements};
}
test('OLT and ticket action icons distinguish refresh, navigation, details and linking',()=>{
 const f=fixture();assert(f.ui.glyph('refresh').includes('/olt-refresh.svg'));assert(f.ui.glyph('back').includes('/olt-back.svg'));assert(f.ui.glyph('link').includes('/olt-link.svg'));assert(f.ui.glyph('eye').includes('--icon-eye'));
 assert.doesNotMatch(source,/Segarkan tampilan dari cache/);assert.match(source,/button\('reload','','Segarkan tiket','refresh'\)/);assert.match(source,/button\('refresh-all','','Perbarui data OLT','refresh'\)/);assert.match(source,/button\('refresh',row.id,'Baca ulang OLT','refresh'\)/);assert.match(source,/button\('summary','','Kembali ke Ringkasan','back'\)/);assert.doesNotMatch(source,/button\([^\n]*'rollback'\)/);
 for(const file of ['olt-refresh.svg','olt-back.svg','olt-link.svg'])assert.match(fs.readFileSync(path.join(root,'public',file),'utf8'),/<svg/);
});
test('failed refresh is caught, shown and leaves the button usable',async()=>{
 const f=fixture();await f.ui.onClick(f.event);assert.equal(f.notice.textContent,'Connection unavailable');assert.equal(f.notice.hidden,false);assert.equal(f.button.disabled,false);
});
test('disabled and in-flight action buttons do not issue duplicate requests',async()=>{
 let calls=0,finish;const f=fixture(()=>{calls++;return new Promise((resolve,reject)=>{finish=reject;});});f.button.disabled=true;await f.ui.onClick(f.event);assert.equal(calls,0);f.button.disabled=false;const pending=f.ui.onClick(f.event);assert.equal(f.button.disabled,true);await f.ui.onClick(f.event);assert.equal(calls,1);finish(Error('Temporary failure'));await pending;assert.equal(f.button.disabled,false);
});
test('refresh errors from a departed page do not overwrite the new page',async()=>{
 let reject;const f=fixture(()=>new Promise((resolve,fail)=>{reject=fail;}));const pending=f.ui.onClick(f.event);f.ui.switchContext({...f.context});reject(Error('Old page failed'));await pending;assert.equal(f.notice.textContent,'');assert.equal(f.button.disabled,false);
});
test('async WhatsApp preview and linking failures are handled without opening stale modals',async()=>{
 for(const action of ['message-ticket','link','edit']){
  const f=fixture();f.button.dataset.oltAction=action;f.button.dataset.id=action==='edit'?'o1':'t1';f.button.dataset.olt='o1';await f.ui.onClick(f.event);assert.equal(f.notice.textContent,'Connection unavailable');assert.equal(f.button.disabled,false);
 }
});
test('slow preview and link reads cannot open a popup after navigating away',async()=>{
 for(const action of ['message-ticket','link','edit']){let resolve,opened=0;const f=fixture(()=>new Promise(done=>{resolve=done;}));f.context.openModal=()=>{opened++;};Object.assign(f.button.dataset,{oltAction:action,id:action==='edit'?'o1':'t1',olt:'o1'});const pending=f.ui.onClick(f.event);f.ui.switchContext({...f.context});resolve({});await pending;assert.equal(opened,0);assert.equal(f.notice.textContent,'');}
});
test('disabled action tooltip still names its function',()=>{
 const f=fixture(),html=f.ui.button('delete-onu','x','Hapus ONU dari OLT','delete','o1',true);assert.match(html,/title="Hapus ONU dari OLT - Belum tersedia/);assert.match(html,/disabled/);
});
test('batch action icons only appear for a selection and retain capability checks',()=>{
 const Batch=require('../public/olt-batch'),selection=new Batch.Selection(),bar={hidden:false,innerHTML:'',querySelectorAll:()=>[]},control={addEventListener(){}},elements={oltBatchBar:bar,oltBatchPage:control,oltBatchClear:control};
 const device={id:'unit',enabled:true,onuRebootAvailable:true,onuDeleteAvailable:true},row={id:'1/1/1:1',oltId:'unit',serialNumber:'HWTCAABBCCDD',status:'online'};
 const sandbox={window:{FakenetOltBatch:Batch},document:{getElementById:id=>elements[id]},setTimeout,clearTimeout,URLSearchParams,Date,Intl};
 vm.runInNewContext(source.replace('window.FakenetOltUI={render};','window.FakenetOltUI={batchBar,setup:(devices,selection,can)=>{context={can,escapeHtml:String};payload={devices};batchSelection=selection;}};'),sandbox);
 const ui=sandbox.window.FakenetOltUI;ui.setup([device],selection,()=>true);ui.batchBar([row]);
 assert.equal(bar.hidden,false);assert.match(bar.innerHTML,/aria-label="Aksi ONU terpilih" hidden/);
 selection.set(row,true,device,()=>true);ui.batchBar([row]);assert.doesNotMatch(bar.innerHTML,/aria-label="Aksi ONU terpilih" hidden/);
 assert.match(bar.innerHTML,/>1 dipilih</);assert.match(bar.innerHTML,/data-batch-action="reboot"[^>]*aria-label="Reboot ONU terpilih" >/);
 assert.match(bar.innerHTML,/data-batch-action="delete"[^>]*disabled/);assert.doesNotMatch(bar.innerHTML,/>Reboot<|>Hapus</);
 selection.clear();ui.batchBar([row]);assert.match(bar.innerHTML,/aria-label="Aksi ONU terpilih" hidden/);
 ui.batchBar([]);assert.equal(bar.hidden,true);
 ui.setup([device],selection,()=>false);ui.batchBar([row]);assert.equal(bar.hidden,true);
});
