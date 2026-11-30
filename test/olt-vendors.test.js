'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vendors=require('../src/olt-vendors'),olt=require('../src/olt-monitor'),cli=require('../src/olt-cli'),secrets=require('../src/secure-secrets'),store=require('../src/store');
process.env.REDIS_CACHE='0';process.env.MIGRATION_MODE='0';
function fixture(vendor='hsgq',extra={}){const data=store.createDefaultStore(),device=olt.validateDevice(data,{name:'Test OLT',host:'192.0.2.110',vendor,community:'read-unit',cliEnabled:true,cliUsername:'unit',cliPassword:'unit-password',...extra});data.oltDevices=[device];return{data,device};}
test('all ten supplied vendors and aliases are declared without enabling unverified writes',()=>{
 assert.equal(vendors.options().length,10);assert.equal(new Set(vendors.options().map(row=>row.value)).size,10);assert.deepEqual(vendors.options().filter(row=>row.writes).map(row=>row.value),['cdata']);for(const[key,value]of[['C-Data','cdata'],['V-Sol','vsol'],['Baudcom','bdcom'],['HSGQ-E','hsgq'],['HSGQ-G','hsgq']])assert.equal(vendors.normalize(key),value);assert(!vendors.canWrite({vendor:'unknown'}));
});
for(const cfg of vendors.PROFILES)test(cfg.label+' can be added with encrypted credentials and correct capabilities',()=>{
 const{data,device}=fixture(cfg.value);assert.equal(device.vendor,cfg.value);assert.equal(secrets.decryptSecret(data,device.cliPasswordEnc),'unit-password');const pub=olt.publicDevice(device,null,{management:true});assert.equal(pub.onuDeleteAvailable,cfg.writes);assert.equal(pub.driverMode,cfg.writes?'verified':'read-only');assert(!JSON.stringify(pub).includes('unit-password'));assert(!JSON.stringify(pub).includes('communityEnc'));
});
test('existing vendor is immutable, protocol/ports validated, and CDATA write transport stays Telnet',()=>{
 const{data,device}=fixture('cdata');assert.throws(()=>olt.validateDevice(data,{vendor:'huawei'},device),/tidak dapat diganti/);assert.throws(()=>fixture('cdata',{cliProtocol:'ssh'}));assert.throws(()=>fixture('unknown'));assert.throws(()=>fixture('huawei',{cliProtocol:'http'}));assert.throws(()=>fixture('huawei',{webPort:'80;reboot'}));const ssh=fixture('huawei',{cliProtocol:'ssh'}).device;assert.equal(ssh.cliPort,22);assert.equal(ssh.webPort,80);
});
test('SN/position/state normalization preserves uncertainty and MAC identity separately',()=>{
 const input=[{sn:'48575443AABBCCDD',slot:1,pon:2,onu_id:3,status:'online',description:'Client',rx_power:'-25.5 dBm',distance:'500 m'},{sn:'aa:bb:cc:dd:ee:ff',slot:0,pon:1,onu_id:4,status:'registered',rx_power:'N/A'},{sn:'FHTTAABBCCDD',slot:1,pon:2,onu_id:5,status:'offline',down_cause:'dying-gasp'},{sn:'HWTCAABBCCDD',slot:1,pon:2,onu_id:0,status:'online'}],rows=vendors.normalizeOnus(input,{normalizeSerial:olt.normalizeSerial,classifyCause:olt.classifyCause});assert.equal(rows.length,3);assert.equal(rows[0].serialNumber,'HWTCAABBCCDD');assert.equal(rows[0].rxPower,-25.5);assert.equal(rows[0].distance,500);assert.equal(rows[1].identifierKind,'mac');assert.equal(rows[1].status,'unknown');assert.equal(rows[1].rxPower,null);assert.equal(rows[2].condition,'dying-gasp');assert.equal(rows[2].causeKnown,true);
});
test('conflicting same-position observations become unknown, duplicate serial positions remain distinct',()=>{
 const row={sn:'HWTCAABBCCDD',slot:0,pon:1,onu_id:1,status:'online'},rows=vendors.normalizeOnus([row,{...row,status:'offline'},{...row,pon:2}],{normalizeSerial:olt.normalizeSerial});assert.equal(rows.length,2);assert.equal(rows[0].status,'unknown');assert.notEqual(rows[0].id,rows[1].id);
});
for(const count of [2,4])test(`HIOSO ${count}-PON physical interfaces include empty PONs without using the OLT name`,()=>{
 const device={vendor:'hioso',name:count===2?'Name says HIOSO 4PON':'OLT HIOSO2'},interfaces=Array.from({length:count},(_,index)=>({id:String(index+1),name:`Pon-Nni${index+1}`,status:index?'offline':'online'})).reverse();
 interfaces.push({id:'9',name:'G1',status:'online'});
 const result=vendors.monitoringPorts(device,interfaces,{rows:[{ponKey:'0/1/1'}]});assert.equal(result.modelLabel,`HIOSO ${count} PON`);assert.equal(result.warning,'');assert.deepEqual(result.ports.filter(row=>row.kind==='pon').map(row=>row.ponKey),Array.from({length:count},(_,index)=>`0/1/${index+1}`));assert.equal(result.ports.find(row=>row.ponKey==='0/1/2').status,'offline');assert.equal(result.ports.filter(row=>row.kind==='uplink').length,1);
});
for(const count of [2,4])test(`HIOSO web physical list detects ${count} PON even when only PON 1 has ONUs`,async()=>{
 const[factory]=await vendors.loadLibrary(),{data,device}=fixture('hioso'),proto=Object.getPrototypeOf(factory.createOltAdapter({vendor:'hioso'})),original=proto.readInventory;let calls=0;
 proto.readInventory=async()=>({source:'web-hioso',items:[{sn:'AA:BB:CC:DD:EE:FF',slot:1,pon:1,onu_id:1,status:'online'}]});
 try{const inventory=await vendors.readInventory(data,device,{}, {transports:{commands:async()=>({success:false,outputs:[]}),fetch:async(url,options)=>{calls++;if(url.pathname==='/system_save.asp')return new Response('Not found',{status:404});assert.equal(url.pathname,'/oltPonPortStatusPonList.asp');assert.equal(options.method,'GET');return new Response('var ponListTable=new Array('+Array.from({length:count},(_,index)=>`\'0/${index+1}\',\'ONU Total=0\'`).join(',')+');');}}});assert.equal(calls,2);assert.equal(inventory.ponSource,'web-hioso');assert.deepEqual(inventory.ponNumbers,Array.from({length:count},(_,index)=>index+1));const result=vendors.monitoringPorts(device,[],inventory);assert.equal(result.modelLabel,`HIOSO ${count} PON`);assert.equal(result.ports.length,count);assert(result.ports.every(row=>row.status==='unknown'));assert.equal(inventory.rows[0].identifierKind,'mac');}
 finally{proto.readInventory=original;}
});
test('HIOSO unknown topology never invents a two-PON model or drops conflicting ONU positions',()=>{
 const device={vendor:'hioso',name:'HIOSO 2 PON'},unknown=vendors.monitoringPorts(device,[],{rows:[{ponKey:'0/1/1'},{ponKey:'0/1/2'}]});assert.equal(unknown.modelLabel,'');assert(unknown.warning);assert.equal(unknown.ports.length,2);
 const conflicting=vendors.monitoringPorts(device,[],{ponNumbers:[1,2],rows:[{ponKey:'0/1/4'}]});assert.equal(conflicting.modelLabel,'');assert(conflicting.warning.includes('berbeda'));assert.deepEqual(conflicting.ports.map(row=>row.ponKey),['0/1/1','0/1/2','0/1/4']);
 const conflictingPhysical=vendors.monitoringPorts(device,[{id:'4',name:'Pon-Nni4',status:'online'}],{ponNumbers:[1,2]});assert.equal(conflictingPhysical.modelLabel,'');assert(conflictingPhysical.warning.includes('berbeda'));
});
test('PON parsing preserves vendor positions and excludes ONU virtual interfaces and invalid names',()=>{
 for(const[name,vendor,key]of[['gpon 0/1/4','hsgq','0/1/4'],['epon 0/2','hioso','0/1/2'],['xgpon 0/0/16','btpon','0/0/16'],['Pon-Nni2','hioso','0/1/2']])assert.equal(vendors.ponPosition(name,vendor)?.ponKey,key);
 for(const name of ['gpon-onu_0/1:2','epon 0/17','gpon 0/32/1','gpon 1/1/1','G1','fake-gpon 0/1/1'])assert.equal(vendors.ponPosition(name,'hioso'),null);assert.equal(vendors.ponPosition('Pon-Nni1','hsgq'),null);
 const result=vendors.monitoringPorts({vendor:'hsgq'},[{id:'a',name:'gpon 0/1/1',status:'online'},{id:'b',name:'gpon 0/1/1',status:'offline'}]);assert.equal(result.ports.length,1);assert.equal(result.ports[0].status,'unknown');
});
test('HIOSO failed port-list read keeps real inventory and physical SNMP topology usable',async()=>{
 const[factory]=await vendors.loadLibrary(),{data,device}=fixture('hioso'),proto=Object.getPrototypeOf(factory.createOltAdapter({vendor:'hioso'})),original=proto.readInventory;
 proto.readInventory=async()=>({source:'web-hioso',items:[{sn:'AA:BB:CC:DD:EE:FF',slot:1,pon:1,onu_id:1,status:'online'}]});
 try{const inventory=await vendors.readInventory(data,device,{}, {transports:{fetch:async()=>{throw Error('read unavailable');}}});assert(inventory.available);assert.equal(inventory.rows.length,1);assert.deepEqual(inventory.ponNumbers,[]);assert.equal(vendors.monitoringPorts(device,[1,2].map(pon=>({id:String(pon),name:`Pon-Nni${pon}`,status:'unknown'})),inventory).modelLabel,'HIOSO 2 PON');}finally{proto.readInventory=original;}
});
test('HIOSO CLI-reported physical port count is used without enabling write actions',async()=>{
 const[factory]=await vendors.loadLibrary(),{data,device}=fixture('hioso'),proto=Object.getPrototypeOf(factory.createOltAdapter({vendor:'hioso'})),original=proto.readInventory;
 proto.readInventory=async()=>({source:'cli-hioso',olt_rows:[{olt_id:1,pon_count:2}],items:[{sn:'AA:BB:CC:DD:EE:FF',slot:1,pon:1,onu_id:1,status:'online'}]});
 try{const result=await vendors.readInventory(data,device,{}, {transports:{commands:async()=>({success:false,outputs:[]}),fetch:async()=>new Response('',{status:404})}});assert.deepEqual(result.ponNumbers,[1,2]);assert.equal(result.ponSource,'cli-hioso');assert.equal(vendors.canWrite(device),false);}finally{proto.readInventory=original;}
});
test('all imported adapter modules load without original service/database/configuration',async()=>{
 const[factory]=await vendors.loadLibrary();for(const cfg of vendors.PROFILES){const adapter=factory.createOltAdapter({vendor:cfg.value==='cdata'?'c-data':cfg.value});assert.equal(typeof adapter.getCommandNotes,'function');assert.equal(typeof adapter.getRegisteredOnus,'function');assert(Array.isArray(adapter.getCommandNotes()));}
});
test('transport blocks every mutating command, including writes requested by imported adapters',async()=>{
 const[factory,context,transport]=await vendors.loadLibrary(),{data,device}=fixture();let calls=0;
 await context.withContext(data,device,async()=>{
  for(const command of ['save','write','write memory','system-view','ont delete 1 1','no onu 1','reboot','show version;reboot','show version\nont delete 1 1','interface gpon 0/1'])await assert.rejects(transport.executeOltCommands({olt:vendors.legacyDevice(device),commands:[command],allowWrite:true}),/locked/);
 },{transports:{commands:async()=>{calls++;return{success:true,outputs:[]};}}});assert.equal(calls,0);
 for(const cfg of vendors.PROFILES){const f=fixture(cfg.value);await assert.rejects(context.withContext(f.data,f.device,()=>factory.createOltAdapter(vendors.legacyDevice(f.device)).saveConfig(),{transports:{commands:async()=>{calls++;return{success:true,outputs:[]};}}}));}assert.equal(calls,0);
});
test('safe CLI reads use existing billing secrets and controlled transport',async()=>{
 const[,context,transport]=await vendors.loadLibrary(),{data,device}=fixture('huawei',{cliProtocol:'ssh'});let seen;
 await context.withContext(data,device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(device),password:context.decryptSecret(device.cliPasswordEnc),commands:['enable','display version']}),{transports:{commands:async input=>{seen=input;return{success:true,outputs:[]};}}});assert.equal(seen.password,'unit-password');assert.equal(seen.olt.protocol,'ssh');assert.equal(seen.olt.port,22);
});
test('authorized native operations honor their explicit budget without extending ordinary read budgets',async()=>{
 const[,context]=await vendors.loadLibrary(),{data,device}=fixture('zte');await context.withContext(data,device,()=>{assert(context.remaining()>23000);assert(context.remaining()<=24000);},{timeoutMs:24000,registrationActionAllowed:true});await context.withContext(data,device,()=>{assert(context.remaining()<=18000);},{timeoutMs:24000});await context.withContext(data,device,()=>{assert(context.remaining()<=30000);},{timeoutMs:90000,bridgeActionAllowed:true});
});
test('duplicate CLI endpoints are rejected even if their SNMP ports differ',async()=>{
 const f=fixture('zte');assert.throws(()=>olt.validateDevice(f.data,{name:'Duplicate',host:f.device.host,vendor:'zte',community:'unit',port:162,cliEnabled:true,cliUsername:'unit',cliPassword:'unit',cliPort:f.device.cliPort}),/Koneksi CLI/);
 f.data.oltDevices.push({...f.device,id:'legacy-duplicate',port:162});const[,context,transport]=await vendors.loadLibrary();let calls=0;await assert.rejects(context.withContext(f.data,f.device,()=>transport.executeOltCommands({olt:vendors.legacyDevice(f.device),commands:['show version-running']}),{transports:{commands:async()=>{calls++;}}}),{status:409});assert.equal(calls,0);
});
test('CLI session closes its resource once on pre-login failure, success, and confirmation rejection',async()=>{
 const[,context,transport]=await vendors.loadLibrary(),{PassThrough}=require('node:stream'),{data,device}=fixture();
 for(const mode of ['error','success','confirm']){let closed=0,writes=[];
  const result=await context.withContext(data,device,()=>transport.shellSession({olt:vendors.legacyDevice(device),password:'unit',commands:['enable','show version'],timeoutMs:1000},({finish,ready,dispose})=>{dispose(()=>closed++);if(mode==='error')return finish('connection failed');const stream=new PassThrough();stream.write=value=>{writes.push(value);queueMicrotask(()=>stream.emit('data',mode==='confirm'?'Confirm [y/n]': 'OLT#'));return true;};ready(stream,()=>closed++,true);queueMicrotask(()=>stream.emit('data','OLT#'));}));
  assert.equal(closed,1);assert.equal(result.success,mode==='success');assert(!writes.some(value=>value.trim()==='y'));
 }
});
test('web target, paths, methods, redirects and responses are constrained',async()=>{
 const[,context]=await vendors.loadLibrary(),{data,device}=fixture('tarmoc');let calls=0;
 await context.withContext(data,device,async()=>{
  for(const url of ['http://127.0.0.1/','http://192.0.2.111/','http://192.0.2.110:8080/','http://192.0.2.110/goform/deleteOnu','http://192.0.2.110/reboot'])await assert.rejects(context.readOnlyFetch(url));
  await assert.rejects(context.readOnlyFetch('http://192.0.2.110/',{method:'DELETE'}));await assert.rejects(context.readOnlyFetch('http://192.0.2.110/api/set',{method:'POST'}));
  const response=await context.readOnlyFetch('http://192.0.2.110/status.asp');assert.equal(await response.text(),'read-only');
 },{transports:{fetch:async(url,options)=>{calls++;assert.equal(options.redirect,'manual');return new Response('read-only');}}});assert.equal(calls,1);
});
test('request budget and demo isolation prevent scans, not just UI controls',async()=>{
 const[,context]=await vendors.loadLibrary(),{data,device}=fixture();await context.withContext(data,device,async()=>{for(let i=0;i<24;i++)context.request();assert.throws(()=>context.request(),/limit/);});process.env.MIGRATION_MODE='1';try{await assert.rejects(context.withContext(data,device,()=>{}),/terisolasi/);}finally{process.env.MIGRATION_MODE='0';}
});
test('basic vendor monitoring never fabricates zero ONU inventory',async()=>{
 const{data,device}=fixture('zte',{cliEnabled:false}),calls=[];const snapshot=await olt.collect(data,device,async(_,name)=>{calls.push(name);return name==='system'?[{oid:olt.OIDS.system+'.2.0',value:'.1.3.6.1.4.1.3902',type:'OID'},{oid:olt.OIDS.system+'.5.0',value:'"Unit"',type:'STRING'}]:[];});assert.deepEqual(calls,['system','interfaces','interfaceStatus']);assert.equal(snapshot.status,'online');assert.equal(snapshot.inventoryAvailable,false);assert.equal(snapshot.summary,null);assert(snapshot.warnings.some(message=>message.includes('belum terverifikasi')));
});
test('imported background inventory skips per-ONU enrichment',async()=>{
 const[factory]=await vendors.loadLibrary(),{data,device}=fixture('hioso'),proto=Object.getPrototypeOf(factory.createOltAdapter({vendor:'hioso'})),original=proto.readInventory;proto.readInventory=async()=>({items:[{sn:'AA:BB:CC:DD:EE:FF',slot:0,pon:1,onu_id:2,status:'online'}]});try{const result=await vendors.readInventory(data,device,{normalizeSerial:olt.normalizeSerial});assert(result.available);assert.equal(result.rows.length,1);assert.equal(result.rows[0].identifierKind,'mac');}finally{proto.readInventory=original;}
});
test('BTPON status is two bounded bulk walks, with no invented LOS or offline fallback',async()=>{
 const[factory]=await vendors.loadLibrary(),{data,device}=fixture('btpon'),proto=Object.getPrototypeOf(factory.createOltAdapter({vendor:'btpon'})),original=proto.readRunningConfigInventory;let walks=0;
 proto.readRunningConfigInventory=async function(){return this.enrichOnuStatuses([{sn:'HWTCAABBCCDD',slot:0,pon:1,onu_id:1,status:'offline'},{sn:'HWTCAABBCCDE',slot:0,pon:1,onu_id:2,status:'offline'}]);};
 try{const result=await vendors.readInventory(data,device,{normalizeSerial:olt.normalizeSerial,classifyCause:olt.classifyCause},{transports:{exec:async(command,args)=>{walks++;assert.equal(command,'snmpbulkwalk');const oid=args.at(-1);return{stdout:oid.endsWith('.2')?'.1.3.6.1.2.1.2.2.1.2.100 = STRING: "gpon-onu_0/1:1"':'.1.3.6.1.2.1.2.2.1.8.100 = INTEGER: 1'};}}});assert.equal(walks,2);assert(result.available);assert.equal(result.rows[1].status,'unknown');assert(result.rows.every(row=>!row.downCause&&!row.causeKnown));}finally{proto.readRunningConfigInventory=original;}
});
test('unverified vendor writes stay locked independently of read-only LOS observation',async()=>{
 const{data,device}=fixture('hsgq'),target={id:'123',serialNumber:'HWTCAABBCCDD',ponKey:'0/1/1',slot:1,pon:1,onuId:1},payload={serialNumber:target.serialNumber,onuIndex:target.id,confirmDelete:true,confirmReboot:true};
 await assert.rejects(olt.removeOnu(data,device,target.serialNumber,payload),/terkunci/);await assert.rejects(olt.rebootOnu(data,device,target.serialNumber,payload),/terkunci/);await assert.rejects(olt.saveConfig(data,device,{}),/terkunci/);await assert.rejects(cli.run(data,device,target),/terkunci/);
 const plan=olt.losTicketPlan(data,[{deviceId:device.id,deviceUpdatedAt:device.updatedAt,snapshot:{status:'online',checkedAt:new Date().toISOString(),onus:[{...target,status:'offline',condition:'los',causeKnown:true,downCause:'LOS'}]}}]);assert.equal(plan.creates,0);assert.equal(plan.confirmationRows.length,1);assert.equal(plan.confirmationRows[0].count,1);
});
test('installer/updater require every vendor runtime file and SSH dependency, release versions consistent',()=>{
 const root=path.join(__dirname,'..'),walk=dir=>fs.readdirSync(path.join(root,dir),{withFileTypes:true}).flatMap(row=>row.isDirectory()?walk(dir+'/'+row.name):[dir+'/'+row.name]),files=['src/olt-vendors.js','src/olt-hioso.js','src/olt-telemetry.js',...walk('src/olt-vendor-library')];for(const script of ['install.sh','deploy/bin/fakenet-billing-update']){const content=require('./helpers/install-payload').payloadSource(script);for(const file of files)assert(content.includes('    '+file+'\n'),script+' '+file);assert(require('../package.json').dependencies.ssh2);assert(content.includes('.loadLibrary()'));}assert.equal(require('../package.json').version,require('../package-lock.json').version);
});
