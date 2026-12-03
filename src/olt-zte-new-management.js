'use strict';

const crypto=require('node:crypto'),policy=require('./olt-acs-policy');
const terminal=new Set(['done','protected','uncertain']),serial=value=>/^[A-Z]{4}[A-F0-9]{8}$/.test(value||'');
const fail=message=>{throw Error(message);};
const connection=device=>require('./olt-zte-registration').connection(device);
const current=device=>device.onuNewManagement?.connection===connection(device)?device.onuNewManagement:null;
const selected=device=>policy.settings(device).newOnuManagementVendors||[];
const enabled=device=>device.vendor==='zte'&&selected(device).length>0;
const vendor=sn=>/^HWTC[A-F0-9]{8}$/.test(sn||'')?'huawei':/^FHTT[A-F0-9]{8}$/.test(sn||'')?'fiberhome':'';
const vendorEnabled=(device,sn)=>selected(device).includes(vendor(sn));
const needsBaseline=(device,vendors)=>{
 if(!Array.isArray(vendors)||vendors.length>2||new Set(vendors).size!==vendors.length||vendors.some(value=>!['huawei','fiberhome'].includes(value)))fail('Pilihan vendor ONU baru tidak valid');
 return vendors.length>0&&(!current(device)?.active||JSON.stringify([...(current(device).vendors||[])].sort())!==JSON.stringify([...vendors].sort()));
};
function summary(device){
 const state=current(device);if(!state)return null;
 return{newOnly:true,enabled:enabled(device),vendors:[...selected(device)],excluded:state.excluded.length,activatedAt:state.activatedAt,total:state.items.length,counts:state.items.reduce((all,row)=>(all[row.status]=(all[row.status]||0)+1,all),{}),updatedAt:state.updatedAt};
}
function configure(device,snapshot,actor){
 if(!enabled(device))return summary(device);
 if(!policy.settings(device).enabled||!policy.settings(device).acsUrl)fail('Aktifkan pengiriman URL ACS dan isi URL sebelum mengaktifkan VLAN100 untuk modem baru');
 const old=current(device);if(!needsBaseline(device,selected(device)))return summary(device);
 const age=Date.now()-Date.parse(snapshot?.checkedAt||'');
 if(snapshot?.nativeComplete!==true||!Array.isArray(snapshot.onus)||snapshot.onus.length>8192||!Number.isFinite(age)||age<0||age>60000)fail('Baca inventory native lengkap sebelum mengaktifkan otomasi modem baru');
 const seen=new Set();for(const row of snapshot.onus){if(!serial(row.serialNumber)||row.identityAmbiguous||seen.has(row.serialNumber)||!require('./olt-zte-profiles').address(row.id))fail('Inventory belum tunggal; otomasi modem baru belum diaktifkan');seen.add(row.serialNumber);}
 // Never re-admit a pre-migration device after a toggle, move or process restart.
 const excluded=[...new Set([...(device.onuNewManagement?.excluded||[]),...seen,...require('./olt-zte-registration').jobs(device).map(row=>row.serialNumber)])];
 if(excluded.length>8192)fail('Batas identitas pengecualian migrasi tercapai');
 const at=new Date().toISOString();device.onuNewManagement={connection:connection(device),revision:crypto.randomUUID(),active:true,vendors:[...selected(device)],actorId:actor.id,activatedAt:at,updatedAt:at,excluded,items:old?.items||[]};
 return summary(device);
}
function cancel(device){const state=current(device);if(state){state.active=false;state.updatedAt=new Date().toISOString();}}
function enrollment(device,job){
 const state=current(device);if(!enabled(device)||!state?.active||state.excluded.includes(job.serialNumber)||!serial(job.serialNumber)||!vendorEnabled(device,job.serialNumber))return null;
 return{revision:state.revision,startedAt:new Date().toISOString()};
}
function eligible(device,job){
 const state=current(device),proof=job?.managementEnrollment;
 return Boolean(enabled(device)&&vendorEnabled(device,job.serialNumber)&&state?.active&&proof?.revision===state.revision&&Date.parse(proof.startedAt)>=Date.parse(state.activatedAt)&&!state.excluded.includes(job.serialNumber)&&!job.relocation&&job.kind!=='tr069');
}
function registered(device,job,actor){
 if(job.status!=='verified'||!eligible(device,job)||!require('./olt-zte-profiles').address(job.address))return;
 const state=current(device);if(state.items.some(row=>row.registrationId===job.id))return;
 if(state.items.length>=128){const at=state.items.findIndex(row=>terminal.has(row.status));if(at<0)return;state.items.splice(at,1);}
 state.items.push({id:crypto.randomUUID(),registrationId:job.id,actorId:actor.id,address:job.address,serialNumber:job.serialNumber,type:job.type,status:'pending',managementEnrollment:job.managementEnrollment,updatedAt:new Date().toISOString()});
 state.updatedAt=new Date().toISOString();
}
function allowed(device,item){
 const job=require('./olt-zte-registration').jobs(device).find(row=>row.id===item.registrationId);
 return Boolean(job?.status==='verified'&&job.address===item.address&&job.serialNumber===item.serialNumber&&eligible(device,job)&&item.managementEnrollment?.revision===job.managementEnrollment.revision&&require('./olt-onu-policy').get(device,item.serialNumber).acs==='inherit'&&require('./olt-onu-policy').get(device,item.serialNumber).services==='inherit');
}
function record(device,id,item){
 const state=current(device),target=state?.items.find(row=>row.id===id);
 if(!target||target.serialNumber!==item.serialNumber||target.address!==item.address)fail('Target otomasi modem baru berubah');
 Object.assign(target,item);state.updatedAt=new Date().toISOString();
 if(terminal.has(target.status)&&!state.excluded.includes(target.serialNumber)&&state.excluded.length<8192)state.excluded.push(target.serialNumber);
}
function classify(text,expected){
 const field=label=>{const rows=[...String(text).replace(/\r/g,'').matchAll(new RegExp('^[ \\t]*'+label+'[ \\t]*:[ \\t]*([^\\n]*)','gm'))];return rows.length===1?rows[0][1].trim():'';};
 const value={vendor:field('Vendor ID'),serialNumber:field('SN').toUpperCase(),equipment:field('Equipment ID'),version:field('Version'),omcc:field('OMCC version').toLowerCase()};
 if(!serial(expected)||value.serialNumber!==expected||value.vendor!==expected.slice(0,4)||!value.equipment||!value.version||!value.omcc)return{...value,decision:'unknown'};
 if(!vendor(expected))return{...value,decision:'unsupported-vendor'};
 const compatible=value.vendor==='HWTC'&&/^(?:HG|EG|HS)\d[A-Za-z0-9-]*$/i.test(value.equipment)||value.vendor==='FHTT'&&/^(?:AN|HG)\d[A-Za-z0-9-]*$/i.test(value.equipment);
 return{...value,decision:compatible?'compatible':'unknown'};
}
async function run(data,device,commands,options,spec){
 const vendors=require('./olt-vendors'),[,context,transport]=await vendors.loadLibrary();
 return context.withContext(data,device,()=>{if(spec)context.authorizeRegistrationOperation(spec);return transport.executeOltCommands({olt:vendors.legacyDevice(device),password:context.decryptSecret(device.cliPasswordEnc),commands,timeoutMs:16000});},{...(options.transportOptions||{}),registrationActionAllowed:Boolean(spec),cliQueue:true,timeoutMs:18000});
}
function authorize(spec){
 const item=current(spec.device)?.items.find(row=>row.id===spec.value.newAutomatic);
 if(!item||item.status!=='running'||!allowed(spec.device,item)||spec.value.serialNumber!==item.serialNumber||spec.value.address!==item.address||classify(spec.value.equipmentProof,item.serialNumber).decision!=='compatible')fail('Izin otomasi modem baru berubah');
 const config=policy.settings(spec.device);if(!config.enabled||config.acsUrl!==spec.native.config.acsUrl||spec.native.config.managementEnabled!==true||spec.value.operation!=='enable')fail('Pengaturan VLAN100 atau URL ACS berubah');
 const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
 if(hash(require('./olt-zte-acs').build(spec.state,{enabled:true,managementEnabled:true,acsUrl:config.acsUrl},'enable'))!==hash(spec.native)||spec.native.interfaceAdd.length||spec.native.allocation)fail('Rencana otomasi mengubah jalur layanan; ditahan');
}
function verifyEquipment(outputs,grant){
 const command='show gpon remote-onu equip gpon-onu_'+grant.value.address,rows=outputs.filter(row=>row.command===command);
 if(rows.length!==1||classify(rows[0].stdout,grant.value.serialNumber).decision!=='compatible'||JSON.stringify(classify(rows[0].stdout,grant.value.serialNumber))!==JSON.stringify(classify(grant.value.equipmentProof,grant.value.serialNumber)))fail('Identitas fisik modem berubah sebelum push manajemen');
 authorize(grant);
}
const pending=device=>device.enabled&&device.cliEnabled&&enabled(device)&&current(device)?.active&&current(device).items.some(row=>!terminal.has(row.status));
async function tick(data,options={}){
 if(process.env.MIGRATION_MODE==='1')return{processed:0};
 const ready=row=>!terminal.has(row.status)&&(!row.nextAt||Date.now()>=Date.parse(row.nextAt)),device=(data.oltDevices||[]).find(row=>pending(row)&&current(row).items.some(ready));if(!device)return{processed:0};
 const reg=require('./olt-zte-registration'),pnp=require('./olt-zte-pnp'),acs=require('./olt-zte-acs'),item=current(device).items.find(ready),actor=(data.users||[]).find(row=>row.id===item.actorId);
 if(!pnp.canManage(data,device,actor))return{processed:0};
 if(reg.isBusy(device.id)||require('./olt-terminal').isOpen(device.id)||require('./olt-zte-bridge').isBusy(device.id))return{processed:0,waiting:true,deviceId:device.id};
 if(typeof options.persist!=='function'||typeof options.validate!=='function')fail('Audit dan validasi otomasi modem baru wajib tersedia');
 const save=async patch=>{const value={...item,...patch,updatedAt:new Date().toISOString()};await options.persist(device,item.id,value);record(device,item.id,value);},done={processed:1,deviceId:device.id,more:true};
 return reg.managementOperation(data,device,actor,async()=>{
  if(!allowed(device,item)){await save({status:'protected',message:'ONU existing, pengecualian atau pengaturan berubah; tidak dipush.'});return done;}
  let loaded,identity,native,proof;
  try{
   const iface='gpon-onu_'+item.address,commands=['enable','terminal length 0','show gpon onu by sn '+item.serialNumber,'show gpon onu detail-info '+iface,'show gpon remote-onu equip '+iface],raw=await run(data,device,commands,options);
   if(!raw.success)fail('Identitas OMCI belum terbaca');
   const get=command=>{const rows=raw.outputs.filter(row=>row.command===command);if(rows.length!==1)fail('Respons identitas belum lengkap');return rows[0].stdout;};
   const positions=reg.bySerial(get(commands[2]),item.serialNumber);if(positions.length!==1||positions[0]!==item.address||!require('./onu-model').proof('zte',get(commands[3]),{id:item.address,serialNumber:item.serialNumber}))fail('SN atau posisi berubah');
   proof=get(commands[4]);identity=classify(proof,item.serialNumber);
   if(identity.decision!=='compatible'){await save({status:'protected',identity,message:'Bukan Huawei/FiberHome terverifikasi; IP Host dan URL tidak dipush.'});return done;}
   // Read ACS cache only. No summon, refresh task or CPE write is requested.
   const sources=await(options.acsSources||require('./olt-zte-view').wanSources)(data.settings||{},item.serialNumber);
   if(sources.some(row=>row.serialNumber!==item.serialNumber)||new Set(sources.map(row=>row.deviceId).filter(Boolean)).size>1)fail('Identitas ACS belum tunggal');
   loaded=await acs.load(data,device,{...item,managementEnabled:true},options);
   if(loaded.state.management.some(line=>/^tr069-mgmt\b/.test(line))||sources.some(row=>row.vlan===100))fail('Manajemen existing ditemukan; gunakan pengaturan manual agar tidak tertimpa');
   native=acs.build(loaded.state,{enabled:true,managementEnabled:true,acsUrl:policy.settings(device).acsUrl},'enable');
   if(native.interfaceAdd.length||native.allocation||native.servicePolicy?.requested!=='VoIP_TR069')fail('Jalur VLAN100 atau layanan manajemen belum sesuai');
  }catch(error){
   const reads=(item.reads||0)+1,retry=item.status!=='running'&&reads<=3&&(error.status===429||/belum online|belum terbaca|belum lengkap|timeout|waktu|antrean/i.test(error.message));
   await save({status:retry?'pending':'protected',reads,...(identity?{identity}:{}),...(retry?{nextAt:new Date(Date.now()+15000).toISOString()}:{}),message:String(error.message).slice(0,200)});return done;
  }
  if(item.status==='running'){await save({status:'uncertain',message:'Pengiriman sebelumnya belum pasti; tidak dikirim ulang otomatis.'});return done;}
  await save({status:'running',identity,message:'Mengirim IP Host VLAN100 dan URL ACS untuk registrasi baru.'});await options.validate(device,item.id,actor,item);
  const value={...loaded.value,operation:'enable',newAutomatic:item.id,equipmentProof:proof,tr069:native.config},spec={phase:'acs-onu',device,value,state:loaded.state,native};let result;
  try{
   result=await run(data,device,acs.writeCommands(spec),options,spec);if(!result.success)fail(result.error||'Hasil pengiriman belum lengkap');const verified=acs.verifyResult(result,spec);
   await save({status:'done',applied:true,result:verified,message:'IP Host dan URL tersimpan di OLT; Inform ACS belum diverifikasi.'});
  }catch(error){const unsent=result?.submitted===false,retries=(item.unsentRetries||0)+1;await save({status:unsent&&retries<=3?'pending':'uncertain',unsentRetries:retries,nextAt:new Date(Date.now()+15000).toISOString(),message:unsent?'Perintah belum dikirim; menunggu giliran CLI.':'Hasil belum pasti; periksa ONU tanpa mengirim ulang.',lastError:String(error.message).slice(0,180)});}
  return done;
 },{invalidate:true});
}
module.exports={enabled,selected,vendor,vendorEnabled,needsBaseline,current,summary,configure,cancel,enrollment,eligible,registered,allowed,record,classify,authorize,verifyEquipment,pending,tick};
