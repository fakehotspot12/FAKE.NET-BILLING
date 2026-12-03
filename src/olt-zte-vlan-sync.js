'use strict';
const crypto=require('node:crypto'),pnp=require('./olt-zte-pnp'),reg=require('./olt-zte-registration'),acs=require('./olt-zte-acs'),connection=require('./olt-zte-management-cleanup').connection;
const terminal=new Set(['done','protected','uncertain']);
const ready=item=>!terminal.has(item.status)&&(!item.nextAt||Date.now()>=Date.parse(item.nextAt));
function jobs(device){return(device.onuVlanSyncJobs||[]).filter(job=>job.connection===connection(device));}
function pending(device,job){return !require('./olt-acs-policy').newOnly(device)&&device.vendor==='zte'&&device.enabled&&device.cliEnabled&&job?.status==='pending'&&job.connection===connection(device)&&pnp.presets(device)[job.ponKey]?.revision===job.presetRevision&&reg.settings(device)[job.ponKey]?.enabled===true;}
function summary(device){return jobs(device).map(job=>({id:job.id,ponKey:job.ponKey,vlans:job.vlans,status:job.status,total:job.items.length,counts:job.items.reduce((all,item)=>(all[item.status]=(all[item.status]||0)+1,all),{})}));}
function report(device,input={}){const search=String(input.search||'').trim().toLowerCase().slice(0,100),status=String(input.status||''),items=jobs(device).flatMap(job=>job.items.map(item=>({name:item.name||'',address:item.address,serialNumber:item.serialNumber,ponKey:job.ponKey,vlans:job.vlans,status:item.status,message:item.message||'',updatedAt:item.updatedAt||''}))).filter(row=>(!status||row.status===status)&&(!search||[row.name,row.serialNumber,row.address,row.message].some(value=>value.toLowerCase().includes(search)))),pages=Math.max(1,Math.ceil(items.length/25)),page=Math.max(1,Math.min(pages,parseInt(input.page,10)||1));return{summary:summary(device),items:items.slice((page-1)*25,page*25),total:items.length,page,pages,limit:25};}
function enqueue(device,snapshot,actor,ponKey,vlans,options={}){
 if(require('./olt-acs-policy').newOnly(device))return null;
 const preset=pnp.presets(device)[ponKey],values=[...new Set(vlans)];if(!preset||values.some(vlan=>!preset.vlans.includes(vlan)))throw Error('VLAN tidak sesuai preset PON');if(!values.length)return;
 const age=Date.now()-Date.parse(snapshot?.checkedAt||'');if(!snapshot?.inventoryAvailable||!Array.isArray(snapshot.onus)||!Number.isFinite(age)||age< -30000||age>1800000)throw Error('Refresh inventory OLT dahulu sebelum sinkronisasi VLAN ONU existing');
 if(!reg.settings(device)[ponKey]?.enabled||preset.requestedEnabled===false)throw Error('Registrasi otomatis PON belum diaktifkan');
 const selected=snapshot.onus.filter(row=>row.ponKey===ponKey&&(!options.serialNumber||row.serialNumber===options.serialNumber));if(selected.length>128||options.serialNumber&&selected.length!==1)throw Error('Target ONU PON belum tunggal atau melebihi kapasitas aman');
 const allSerials=new Map();for(const row of snapshot.onus)allSerials.set(row.serialNumber,(allSerials.get(row.serialNumber)||0)+1);
 if(options.serialNumber){
  const row=selected[0],oldJob=jobs(device).find(job=>job.ponKey===ponKey&&job.presetRevision===preset.revision),old=oldJob?.items.find(item=>item.serialNumber===row.serialNumber&&item.address===row.id);
  if(old?.status==='protected'&&old.message==='T-CONT ONU tidak tunggal; VLAN existing dipertahankan'&&!old.sentVlans?.length){
   if(row.identityAmbiguous||allSerials.get(row.serialNumber)!==1||require('./olt-onu-policy').get(device,row.serialNumber).services!=='inherit'||oldJob.items.some(item=>item.status==='running'))throw Error('Target atau sinkronisasi berubah; tunggu verifikasi sebelum mencoba ulang');
   old.status='pending';old.message='Membaca ulang jalur T-CONT layanan data tanpa mengubah profil existing.';delete old.nextAt;oldJob.status='pending';oldJob.updatedAt=new Date().toISOString();return summary(device).find(job=>job.id===oldJob.id);
  }
 }
 const previous=jobs(device).find(job=>job.ponKey===ponKey&&job.status==='pending'),desired=[...new Set([...values,...(previous?.vlans||[])])].filter(vlan=>preset.vlans.includes(vlan));
 if(previous){if(previous.presetRevision!==preset.revision||previous.items.some(row=>row.status==='running'))throw Error('Sinkronisasi VLAN sebelumnya belum selesai; tunggu verifikasi hasil');if(desired.every(vlan=>previous.vlans.includes(vlan))&&selected.every(row=>previous.items.some(item=>item.address===row.id&&item.serialNumber===row.serialNumber)))return summary(device).find(row=>row.id===previous.id);}
 const items=selected.map(row=>{if(row.identityAmbiguous||allSerials.get(row.serialNumber)!==1||!require('./olt-zte-profiles').address(row.id)||!row.id.startsWith(ponKey+':')||!/^[A-Z0-9]{12}$/.test(row.serialNumber||''))throw Error('SN atau posisi ONU PON belum tunggal');const manual=require('./olt-onu-policy').get(device,row.serialNumber).services!=='inherit',old=previous?.items.find(item=>item.address===row.id&&item.serialNumber===row.serialNumber);return old&&desired.every(vlan=>previous.vlans.includes(vlan))?old:{address:row.id,serialNumber:row.serialNumber,name:String(row.customerName||row.name||'').slice(0,160),...(row.modelSource==='zte-configured-type'?{type:row.model}:{}),status:manual?'protected':'pending',...(manual?{message:'Layanan ONU diatur manual; VLAN tidak ditimpa.'}:{})};});
 const at=new Date().toISOString(),job={id:crypto.randomUUID(),actorId:actor.id,connection:connection(device),ponKey,vlans:desired,presetRevision:preset.revision,status:items.every(row=>terminal.has(row.status))?'complete':'pending',items,updatedAt:at};
 device.onuVlanSyncJobs=[...jobs(device).filter(row=>row.ponKey!==ponKey).slice(-127),job];return summary(device).find(row=>row.id===job.id);
}
function record(device,id,item){const job=jobs(device).find(row=>row.id===id);if(!pending(device,job))throw Error('Preset atau registrasi otomatis berubah; sinkronisasi VLAN ditahan');const row=job.items.find(row=>row.serialNumber===item.serialNumber&&row.address===item.address);if(!row)throw Error('Target VLAN berubah');Object.assign(row,item);job.updatedAt=new Date().toISOString();if(job.items.every(row=>terminal.has(row.status)))job.status='complete';}
function presetSaved(device,snapshot,actor,before,automatic,preset){
 const keys=['vlanMode','bandwidth','bandwidthMode','bandwidthPresetId','onuType','tr069'],vlanOnly=before&&keys.every(key=>JSON.stringify(before[key])===JSON.stringify(preset[key]));
 if(!automatic?.enabled||preset.requestedEnabled===false||!vlanOnly)return null;
 device.onuRegistration[preset.ponKey]={...device.onuRegistration[preset.ponKey],presetRevision:preset.revision};
 return process.env.MIGRATION_MODE!=='1'?enqueue(device,snapshot,actor,preset.ponKey,preset.vlans):null;
}
async function tick(data,options={}){
 if(process.env.MIGRATION_MODE==='1')return{processed:0};
 let device,job;for(const row of data.oltDevices||[]){const found=jobs(row).find(job=>pending(row,job)&&job.items.some(ready));if(found){device=row;job=found;break;}}
 if(!device)return{processed:0};const actor=(data.users||[]).find(row=>row.id===job.actorId);if(!pnp.canManage(data,device,actor))return{processed:0};
 if(reg.isBusy(device.id)||require('./olt-terminal').isOpen(device.id)||require('./olt-zte-bridge').isBusy(device.id))return{processed:0,waiting:true,deviceId:device.id};
 const item=job.items.find(ready),save=patch=>options.persist(device,job.id,{...item,...patch,updatedAt:new Date().toISOString()});
 if(typeof options.persist!=='function')throw Error('Audit sinkronisasi VLAN wajib tersedia');
 try{return await reg.managementOperation(data,device,actor,async()=>{
  if(require('./olt-onu-policy').get(device,item.serialNumber).services!=='inherit'){await save({status:'protected',message:'Layanan ONU diatur manual; VLAN tidak ditimpa.'});return{processed:1,deviceId:device.id,more:true};}
  const snapshot=await(options.snapshot||require('./olt-monitor').snapshotFor)(device),cached=snapshot?.onus?.find(row=>row.id===item.address&&row.serialNumber===item.serialNumber);
  if(cached?.status==='offline'){await save({status:item.status==='running'?'running':'offline',nextAt:new Date(Date.now()+300000).toISOString(),message:'VLAN menunggu ONU online.'});return{processed:1,deviceId:device.id,more:true};}
  let loaded,native;
  try{loaded=await acs.load(data,device,item,options);native=acs.buildVlans(loaded.state,job.vlans);if(item.status==='running'&&acs.buildVlans(loaded.state,item.sentVlans).managementWrites.length)throw Error('Perubahan sebelumnya belum lengkap; periksa manual tanpa mengirim ulang.');}
  catch(error){await save(error.status===429?{status:item.status==='running'?'running':'pending',nextAt:new Date(Date.now()+11000).toISOString(),message:'Menunggu jeda pembacaan OLT; sinkronisasi akan dilanjutkan.'}:{status:'protected',message:String(error.message).slice(0,200)});return{processed:1,deviceId:device.id,more:true};}
  if(!native.managementWrites.length){await save({status:'done',message:'VLAN preset sudah tersedia; VLAN lama dan IP Host tetap.'});return{processed:1,deviceId:device.id,more:true};}
  const sentVlans=native.interfaceAdd.filter(line=>line.startsWith('service-port ')).map(line=>Number(line.match(/ vlan (\d+)$/)[1]));await save({status:'running',sentVlans,message:'Menambahkan VLAN '+sentVlans.join(', ')+' tanpa mengubah layanan existing.'});await options.validate?.(device,job.id,actor);
  const value={...loaded.value,operation:'vlan-sync',presetRevision:job.presetRevision,tr069:native.config},spec={phase:'acs-onu',device,value,state:loaded.state,native},vendors=require('./olt-vendors'),[,context,transport]=await vendors.loadLibrary();let result;
  try{result=await context.withContext(data,device,()=>{context.authorizeRegistrationOperation(spec);return transport.executeOltCommands({olt:vendors.legacyDevice(device),password:context.decryptSecret(device.cliPasswordEnc),commands:acs.writeCommands(spec),timeoutMs:16000});},{...(options.transportOptions||{}),registrationActionAllowed:true,cliQueue:true,timeoutMs:18000});if(!result?.success)throw Error(result?.error||'Pembacaan hasil belum lengkap');const verified=acs.verifyResult(result,spec);await save({status:verified.remaining?'pending':'done',addedVlans:[...new Set([...(item.addedVlans||[]),...verified.addedVlans])],message:'VLAN '+sentVlans.join(', ')+' tersimpan; layanan existing dipertahankan.'});}
  catch(error){const notSent=result?.submitted===false,retries=(item.unsentRetries||0)+1;await save({status:notSent?(retries<=3?'pending':'protected'):'running',sentVlans,...(notSent?{unsentRetries:retries}:{}),lastError:String(error.message).slice(0,180),nextAt:new Date(Date.now()+(notSent?15000:30000)).toISOString(),message:notSent?'Perintah VLAN belum dikirim; menunggu jeda koneksi CLI.':'Menunggu pembacaan ulang VLAN tanpa mengirim ulang perintah.'});}
  return{processed:1,deviceId:device.id,more:true};
 });}catch(error){if(error.status===429)return{processed:0,waiting:true,deviceId:device.id};throw error;}
}
module.exports={jobs,pending,summary,report,enqueue,presetSaved,record,tick};
