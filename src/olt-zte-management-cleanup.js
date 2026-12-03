'use strict';

const crypto=require('node:crypto'),pnp=require('./olt-zte-pnp'),tr=require('./olt-zte-tr069'),acs=require('./olt-zte-acs'),registration=require('./olt-zte-registration');
const fail=(message,status=409)=>{throw Object.assign(Error(message),{status});};
const terminalStates=new Set(['done','protected','uncertain']);
const connection=device=>pnp.signature({...device,updatedAt:''});
function summary(device){
 const job=device.onuManagementCleanup;if(!job)return null;
 const counts={};for(const row of job.items||[])counts[row.status]=(counts[row.status]||0)+1;
 return{id:job.id,total:job.items.length,counts,active:job.status==='pending',updatedAt:job.updatedAt};
}
function enqueue(device,snapshot,actor){
 if(require('./olt-acs-policy').newOnly(device))throw Error('Pencabutan massal dinonaktifkan selama migrasi modem baru');
 if(tr.managementEnabled(require('./olt-acs-policy').settings(device)))fail('Nonaktifkan IP Host otomatis dahulu');
 if(device.onuManagementCleanup?.status==='pending'&&device.onuManagementCleanup.connection===connection(device))return summary(device);
 const age=Date.now()-Date.parse(snapshot?.checkedAt||'');
 if(!snapshot?.inventoryAvailable||!Array.isArray(snapshot.onus)||!Number.isFinite(age)||age< -30000||age>30*60000)fail('Inventory OLT belum tersedia atau terlalu lama. Refresh OLT sebelum menonaktifkan IP Host.');
 const items=[],seen=new Set();
 for(const row of snapshot.onus){
  if(row.identityAmbiguous||!require('./olt-zte-profiles').address(row.id)||!/^[A-Z0-9]{12}$/.test(row.serialNumber||'')||seen.has(row.serialNumber))fail('Identitas ONU dalam inventory belum tunggal. Refresh OLT dahulu.');
  seen.add(row.serialNumber);if(require('./olt-zte-huawei-iphost').enabled(device,row.serialNumber))continue;items.push({address:row.id,serialNumber:row.serialNumber,...(row.modelSource==='zte-configured-type'?{type:row.model}:{}),status:'pending'});
 }
 if(items.length>8192)fail('Inventory melebihi batas aman pencabutan');
 const at=new Date().toISOString();device.onuManagementCleanup={id:crypto.randomUUID(),actorId:actor.id,connection:connection(device),status:items.length?'pending':'complete',items,createdAt:at,updatedAt:at};return summary(device);
}
function cancel(device){if(device.onuManagementCleanup?.status==='pending'){device.onuManagementCleanup.status='cancelled';device.onuManagementCleanup.updatedAt=new Date().toISOString();}}
function pending(device){const job=device.onuManagementCleanup;return !require('./olt-acs-policy').newOnly(device)&&device.vendor==='zte'&&device.enabled&&device.cliEnabled&&job?.status==='pending'&&job.connection===connection(device)&&!tr.managementEnabled(require('./olt-acs-policy').settings(device));}
function record(device,id,item){
 const job=device.onuManagementCleanup;if(!pending(device)||job.id!==id)fail('Pekerjaan pencabutan berubah atau dibatalkan');
 const row=job.items.find(row=>row.serialNumber===item.serialNumber&&row.address===item.address);if(!row)fail('Target pencabutan sudah berubah');
 Object.assign(row,item);job.updatedAt=new Date().toISOString();if(job.items.every(row=>terminalStates.has(row.status)))job.status='complete';
}
async function tick(data,options={}){
 if(process.env.MIGRATION_MODE==='1')return{processed:0};
 const ready=row=>!terminalStates.has(row.status)&&(!row.nextAt||Date.now()>=Date.parse(row.nextAt));
 const device=(data.oltDevices||[]).find(row=>pending(row)&&row.onuManagementCleanup.items.some(ready));if(!device)return{processed:0};
 const actor=(data.users||[]).find(row=>row.id===device.onuManagementCleanup.actorId);
 if(!pnp.canManage(data,device,actor))return{processed:0};
 if(registration.isBusy(device.id)||require('./olt-terminal').isOpen(device.id)||require('./olt-zte-bridge').isBusy(device.id))return{processed:0,waiting:true,deviceId:device.id};
 const job=device.onuManagementCleanup,item=job.items.find(ready);if(!item)return{processed:0};
 if(typeof options.persist!=='function')fail('Audit pencabutan wajib tersedia');
 const save=patch=>options.persist(device,job.id,{...item,...patch,updatedAt:new Date().toISOString()});
 try{return await registration.managementOperation(data,device,actor,async()=>{
  if(require('./olt-zte-huawei-iphost').enabled(device,item.serialNumber)){await save({status:'protected',message:'IP Host dipertahankan oleh pengaturan khusus Huawei.'});return{processed:1,deviceId:device.id,more:true};}
  const snapshot=await(options.snapshot||require('./olt-monitor').snapshotFor)(device),cached=snapshot?.onus?.filter(row=>row.serialNumber===item.serialNumber);
  if(cached?.length===1&&cached[0].id===item.address&&cached[0].status==='offline'){await save({status:item.status==='running'?'running':'offline',nextAt:new Date(Date.now()+300000).toISOString(),message:'Menunggu ONU online; belum ada perintah tambahan dikirim.'});return{processed:1,deviceId:device.id};}
  let loaded,native;
  try{loaded=await acs.load(data,device,item,options);native=acs.build(loaded.state,require('./olt-acs-policy').settings(device),'management-disable');}
  catch(error){await save({status:'protected',message:String(error.message).slice(0,200)});return{processed:1,deviceId:device.id,more:true};}
  if(!native.managementWrites.length){
   const incomplete=item.status==='running'&&item.hostId&&loaded.state.management.some(line=>new RegExp('^ip-host '+item.hostId+'(?: |$)|^vlan-filter(?:-mode)? iphost '+item.hostId+'(?: |$)').test(line));
   const host=item.status==='running'&&loaded.state.hosts.find(row=>row.id===item.hostId),waiting=host&&(host.dhcp!=='disable'||host.configuredIp!=='0.0.0.0');
   await save(incomplete?{status:'uncertain',message:'Pencabutan sebelumnya belum lengkap. Periksa manual; tidak dikirim ulang.'}:waiting?{status:(item.checks||0)<4?'running':'uncertain',checks:(item.checks||0)+1,nextAt:new Date(Date.now()+30000).toISOString(),message:'Konfigurasi IP Host sudah dicabut; menunggu verifikasi OMCI tanpa mengirim ulang.'}:{status:'done',...(item.status==='running'?{removed:true}:{}),message:'Tidak ada konfigurasi IP Host VLAN100 billing yang perlu dicabut.'});return{processed:1,deviceId:device.id,more:true};
  }
  if(item.status==='running'){await save({status:'uncertain',message:'Proses sebelumnya terputus; konfigurasi masih ada. Periksa manual, tidak dikirim ulang.'});return{processed:1,deviceId:device.id,more:true};}
  // Persist intent before the first native command. A restarted worker only reconciles.
  await save({status:'running',hostId:native.hostId,message:'Mencabut DHCP IP Host billing; URL TR069 dan layanan dipertahankan.'});
  await options.validate?.(device,job.id,actor);
  const value={...loaded.value,operation:'management-disable',tr069:native.config},spec={phase:'acs-onu',device,value,state:loaded.state,native},vendors=require('./olt-vendors'),[,context,transport]=await vendors.loadLibrary();let result;
  try{result=await context.withContext(data,device,()=>{context.authorizeRegistrationOperation(spec);return transport.executeOltCommands({olt:vendors.legacyDevice(device),password:context.decryptSecret(device.cliPasswordEnc),commands:acs.writeCommands(spec),timeoutMs:16000});},{...(options.transportOptions||{}),registrationActionAllowed:true,cliQueue:true,timeoutMs:18000});}catch{}
  try{if(!result?.success)throw Error('Respons OLT belum lengkap');acs.verifyResult(result,spec);await save({status:'done',removed:true,message:'IP Host VLAN100 billing dicabut. URL TR069 dan layanan internet tetap.'});}
  catch{await save({status:'running',hostId:native.hostId,checks:0,nextAt:new Date(Date.now()+30000).toISOString(),message:'Menunggu pembacaan ulang hasil. Perintah pencabutan tidak dikirim ulang.'});}
  return{processed:1,deviceId:device.id,more:true};
 });}catch(error){if(error.status===429)return{processed:0,waiting:true,deviceId:device.id};throw error;}
}
module.exports={summary,enqueue,cancel,pending,record,tick,connection};
