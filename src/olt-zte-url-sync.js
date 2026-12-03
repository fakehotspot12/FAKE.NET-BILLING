'use strict';
const crypto=require('node:crypto'),pnp=require('./olt-zte-pnp'),reg=require('./olt-zte-registration'),acs=require('./olt-zte-acs'),tr=require('./olt-zte-tr069'),policy=require('./olt-acs-policy'),overrides=require('./olt-onu-policy'),vendors=require('./olt-vendors'),vlans=require('./olt-zte-vlan-sync');
const connection=device=>pnp.signature({...device,updatedAt:''}),terminal=new Set(['applied','already','protected','uncertain']);
const ready=item=>!terminal.has(item.status)&&(!item.nextAt||Date.now()>=Date.parse(item.nextAt));
function current(device){const job=device.onuUrlSync;return job?.connection===connection(device)?job:null;}
function pending(device){const job=current(device),config=policy.settings(device);return !policy.newOnly(device)&&device.vendor==='zte'&&device.enabled&&device.cliEnabled&&config.enabled&&job?.status==='pending'&&job.url===config.acsUrl;}
function summary(device){const job=current(device);if(!job)return null;const counts={};for(const row of job.items)counts[row.status]=(counts[row.status]||0)+1;return{id:job.id,total:job.items.length,url:job.url,status:job.status,counts,updatedAt:job.updatedAt,urlOnly:job.urlOnly===true,vlanSync:vlans.summary(device)};}
function report(data,device,input={}){
 const job=current(device);if(!job)return{summary:null,items:[],total:0,page:1,pages:1,limit:25};
 const query=String(input.search||'').trim().toLowerCase().slice(0,100),status=String(input.status||'');
 const matches=job.items.filter(row=>(!status||row.status===status)&&(!query||[row.name,row.serialNumber,row.address,row.message].some(value=>String(value||'').toLowerCase().includes(query)))),limit=25,pages=Math.max(1,Math.ceil(matches.length/limit)),page=Math.max(1,Math.min(pages,parseInt(input.page,10)||1));
 return{summary:summary(device),items:matches.slice((page-1)*limit,page*limit).map(row=>({name:row.name||'',serialNumber:row.serialNumber,address:row.address,status:row.status,message:row.message||'',updatedAt:row.updatedAt||''})),total:matches.length,page,pages,limit};
}
function enqueue(data,device,snapshot,actor,previous,options={}){
 if(policy.newOnly(device))throw Error('Mode migrasi hanya memproses registrasi baru; URL ONU existing tidak diantrekan');
 if(!pnp.canManage(data,device,actor))throw Error('Tidak memiliki izin sinkronisasi URL OLT');
 const config=policy.settings(device);if(!config.enabled){cancel(device);return null;}
 const job=current(device);
 const age=Date.now()-Date.parse(snapshot?.checkedAt||'');if(!snapshot?.inventoryAvailable||!Array.isArray(snapshot.onus)||snapshot.onus.length>8192||!Number.isFinite(age)||age< -30000||age>1800000)throw Error('Refresh inventory OLT dahulu sebelum sinkronisasi URL ONU existing');
 const seen=new Map();for(const onu of snapshot.onus)seen.set(onu.serialNumber,(seen.get(onu.serialNumber)||0)+1);
 if(options.serialNumber&&(!/^[A-Z0-9]{12}$/.test(options.serialNumber)||seen.get(options.serialNumber)!==1))throw Error('SN sinkronisasi tidak ditemukan atau belum tunggal');
 const selected=snapshot.onus.filter(onu=>!options.serialNumber||onu.serialNumber===options.serialNumber);
 if(job?.status==='pending'&&job.url===config.acsUrl){if(!job.urlOnly&&job.items.some(row=>row.status==='running'))throw Error('Tunggu verifikasi URL sebelumnya sebelum mengubah metode');job.urlOnly=true;for(const onu of selected){const item=job.items.find(row=>row.address===String(onu.id)&&row.serialNumber===onu.serialNumber);if(item?.status==='protected'&&!onu.identityAmbiguous&&seen.get(onu.serialNumber)===1&&overrides.get(device,onu.serialNumber).acs==='inherit')Object.assign(item,{status:'pending',reads:0,nextAt:'',message:'Pemeriksaan ulang URL saja; VLAN dan IP Host tetap.',updatedAt:new Date().toISOString()});}return summary(device);}
 const at=new Date().toISOString(),allowedUrls=[...new Set([previous?.acsUrl,job?.url,...(job?.allowedUrls||[])].filter(Boolean))].slice(0,8),items=selected.map(onu=>{
  const valid=require('./olt-zte-profiles').address(onu.id)&&/^[A-Z0-9]{12}$/.test(onu.serialNumber||'')&&!onu.identityAmbiguous&&seen.get(onu.serialNumber)===1,manual=valid&&overrides.get(device,onu.serialNumber).acs!=='inherit';
  return{address:String(onu.id),serialNumber:String(onu.serialNumber||''),name:String(onu.customerName||onu.name||'').slice(0,160),...(onu.modelSource==='zte-configured-type'?{type:onu.model}:{}),status:!valid||manual?'protected':onu.status==='offline'?'offline':'pending',message:!valid?'SN atau posisi belum tunggal.':manual?'ACS ONU diatur manual atau dinonaktifkan; tidak ditimpa.':onu.status==='offline'?'Menunggu ONU online.':'Menunggu pemeriksaan URL existing.',...(onu.status==='offline'?{nextAt:new Date(Date.now()+300000).toISOString()}:{}),updatedAt:at};
 });
 device.onuUrlSync={id:crypto.randomUUID(),actorId:actor.id,connection:connection(device),url:config.acsUrl,allowedUrls,urlOnly:true,status:items.every(row=>terminal.has(row.status))?'complete':'pending',createdAt:at,updatedAt:at,items};return summary(device);
}
function cancel(device){if(current(device)?.status==='pending'){device.onuUrlSync.status='cancelled';device.onuUrlSync.updatedAt=new Date().toISOString();}}
function record(device,id,item){const job=current(device);if(!pending(device)||job.id!==id)throw Error('Pengaturan atau antrean URL berubah');const row=job.items.find(row=>row.address===item.address&&row.serialNumber===item.serialNumber);if(!row)throw Error('Target URL berubah');Object.assign(row,item);job.updatedAt=new Date().toISOString();if(job.items.every(row=>terminal.has(row.status)))job.status='complete';}
function review(device,serial,verifiedProof,already){const job=current(device),item=job?.items.find(row=>row.serialNumber===serial);if(!job?.urlOnly||job.url!==policy.settings(device).acsUrl||!policy.settings(device).enabled||overrides.get(device,serial).acs!=='inherit'||item?.status!=='uncertain'||!/^[a-f0-9]{64}$/.test(verifiedProof)||item.urlOnlyProof!==verifiedProof)throw Error('Hasil baca ulang atau pengaturan URL berubah; peninjauan ditahan');Object.assign(item,{status:already?'applied':'pending',nextAt:'',unsentRetries:0,updatedAt:new Date().toISOString(),message:already?'URL terverifikasi melalui pemeriksaan ulang native.':'URL belum tersimpan; SN dan seluruh konfigurasi lain cocok. Pengiriman ulang dikonfirmasi.'});job.updatedAt=item.updatedAt;job.status=job.items.every(row=>terminal.has(row.status))?'complete':'pending';return summary(device);}
async function run(data,device,commands,options,spec){
 const[,context,transport]=await vendors.loadLibrary();return context.withContext(data,device,()=>{if(spec)context.authorizeRegistrationOperation(spec);return transport.executeOltCommands({olt:vendors.legacyDevice(device),password:context.decryptSecret(device.cliPasswordEnc),commands,timeoutMs:16000});},{...(options.transportOptions||{}),registrationActionAllowed:Boolean(spec),cliQueue:true,timeoutMs:18000});
}
function probe(raw,item,job){
 const out=command=>{const matches=raw.outputs?.filter(row=>row.command===command);if(!raw.success||matches?.length!==1)throw Error('Pembacaan URL belum lengkap');return matches[0].stdout;};
 const found=reg.bySerial(out('show gpon onu by sn '+item.serialNumber),item.serialNumber);if(found.length!==1||found[0]!==item.address)throw Error('SN berpindah atau digunakan pada posisi lain; sinkronisasi ditahan');
 const management=tr.managementLines(out('show onu running config gpon-onu_'+item.address),'pon-onu-mng gpon-onu_'+item.address),rows=management.filter(line=>/^tr069-mgmt\b/.test(line)),match=rows.length===1&&rows[0].match(/^tr069-mgmt \d+ state (unlock|lock) tag pri [0-7] vlan (\d+) acs (\S+)$/);
 if(rows.length&&!match)throw Error('Konfigurasi TR069 belum tunggal.');
 if(match){const url=tr.setting({enabled:true,acsUrl:match[3]}).acsUrl;if(url===job.url)return{already:true};if(!job.allowedUrls.includes(url))throw Error('URL ACS existing berbeda dari URL sebelumnya; tidak dialihkan otomatis.');}
 else if(!management.some(line=>/^service \S+ gemport \d+ vlan 100$|^flow \d+ pri [0-7] vlan 100$/.test(line)))throw Error('Jalur VLAN100 belum tersedia setelah pemeriksaan preset; periksa hasil sinkronisasi VLAN.');
 return{already:false};
}
async function tick(data,options={}){
 if(process.env.MIGRATION_MODE==='1')return{processed:0};
 const available=(device,item)=>ready(item)&&(current(device).urlOnly||!vlans.jobs(device).some(job=>vlans.pending(device,job)&&job.items.some(row=>row.address===item.address&&row.serialNumber===item.serialNumber&&!['done','protected','uncertain'].includes(row.status))));
 const device=(data.oltDevices||[]).find(row=>pending(row)&&current(row).items.some(item=>available(row,item)));if(!device)return{processed:0};
 const job=current(device),actor=(data.users||[]).find(row=>row.id===job.actorId);if(!pnp.canManage(data,device,actor))return{processed:0};
 if(reg.isBusy(device.id)||require('./olt-zte-bridge').isBusy(device.id)||require('./olt-terminal').isOpen(device.id))return{processed:0,waiting:true,deviceId:device.id};
 if(typeof options.persist!=='function'||typeof options.validate!=='function')throw Error('Audit dan validasi URL wajib tersedia');
 const save=(item,patch)=>options.persist(device,job.id,{...item,...patch,updatedAt:new Date().toISOString()});
 try{return await reg.managementOperation(data,device,actor,async()=>{
  const snapshot=await(options.snapshot||require('./olt-monitor').snapshotFor)(device),inventory=new Map((snapshot?.onus||[]).map(row=>[row.serialNumber,row])),due=job.items.filter(item=>available(device,item)),selected=due.find(row=>row.status==='running'||row.status==='eligible'||job.urlOnly);
  if(!selected){
   const batch=[];for(const item of due.slice(0,4)){
    if(overrides.get(device,item.serialNumber).acs!=='inherit'){await save(item,{status:'protected',message:'ACS ONU diatur manual atau dinonaktifkan; tidak ditimpa.'});continue;}
    if(inventory.get(item.serialNumber)?.status==='offline'){await save(item,{status:'offline',nextAt:new Date(Date.now()+300000).toISOString(),message:'Menunggu ONU online.'});continue;}batch.push(item);
   }
   if(!batch.length)return{processed:1,deviceId:device.id,more:true};
   const commands=['enable','terminal length 0',...batch.flatMap(item=>['show gpon onu by sn '+item.serialNumber,'show onu running config gpon-onu_'+item.address])];let raw;
   try{raw=await run(data,device,commands,options);}catch{}
   for(const item of batch){try{if(!raw?.success)throw Error('Pembacaan URL belum lengkap');const result=probe(raw,item,job);await save(item,{status:result.already?'already':'eligible',message:result.already?'URL di OLT sudah sesuai; tidak dikirim ulang.':'Jalur existing tersedia; menunggu verifikasi native lengkap.'});}catch(error){const retry=!raw?.success&&(item.reads||0)<2;await save(item,{status:retry?'pending':'protected',reads:(item.reads||0)+1,...(retry?{nextAt:new Date(Date.now()+60000).toISOString()}:{}),message:String(error.message).slice(0,200)});}}
   return{processed:batch.length,deviceId:device.id,more:true};
  }
  const item=selected;
  if(overrides.get(device,item.serialNumber).acs!=='inherit'){await save(item,{status:'protected',message:'ACS ONU memakai pengecualian; tidak ditimpa.'});return{processed:1,deviceId:device.id,more:true};}
  if(inventory.get(item.serialNumber)?.status==='offline'){await save(item,{status:item.status==='running'?'running':'offline',nextAt:new Date(Date.now()+300000).toISOString(),message:'Menunggu ONU online.'});return{processed:1,deviceId:device.id,more:true};}
  let loaded,native;const module=job.urlOnly?require('./olt-zte-url-only'):acs;
  try{loaded=await module.load(data,device,item,options);native=job.urlOnly?module.build(loaded.state,job.url,job.allowedUrls):module.buildUrl(loaded.state,job.url,job.allowedUrls);}catch(error){await save(item,error.status===429?{status:item.status,nextAt:new Date(Date.now()+11000).toISOString(),message:'Menunggu jeda pembacaan OLT; URL akan dilanjutkan.'}:{status:'protected',message:String(error.message).slice(0,200)});return{processed:1,deviceId:device.id,more:true};}
  if(!(job.urlOnly?native.writes:native.managementWrites).length){const changed=job.urlOnly&&item.status==='running'&&item.urlOnlyProof&&module.proof(loaded.state)!==item.urlOnlyProof;await save(item,{status:changed?'uncertain':item.status==='running'?'applied':'already',message:changed?'URL terbaca, tetapi konfigurasi lain berubah. Periksa manual; tidak dikirim ulang.':item.status==='running'?'URL di OLT terverifikasi setelah pengiriman.':'URL di OLT sudah sesuai; tidak dikirim ulang.'});return{processed:1,deviceId:device.id,more:true};}
  if(item.status==='running'){await save(item,{status:'uncertain',message:'Hasil pengiriman sebelumnya belum pasti. Periksa manual; tidak dikirim ulang.'});return{processed:1,deviceId:device.id,more:true};}
  await save(item,{status:'running',...(job.urlOnly?{urlOnlyProof:module.resultProof(loaded.state,native)}:{}),message:'Mengirim URL ACS saja; VLAN, IP Host dan layanan internet tetap.'});await options.validate(device,job.id,actor);
  const value={...loaded.value,operation:job.urlOnly?'url-only':'url-sync',tr069:native.config},spec={phase:job.urlOnly?'url-only':'acs-onu',device,value,state:loaded.state,native};let raw;
  try{raw=await run(data,device,module.writeCommands(spec),options,spec);if(!raw.success)throw Error(raw.error||'Respons belum lengkap');module.verifyResult(raw,spec);await save(item,{status:'applied',message:'URL di OLT terverifikasi; Inform modem diperiksa terpisah.'});}
  catch(error){const notSent=raw?.submitted===false,attempts=(item.unsentRetries||0)+1;await save(item,{status:notSent?(attempts<=3?'pending':'protected'):'running',...(notSent?{unsentRetries:attempts}:{}),nextAt:new Date(Date.now()+(notSent?15000:30000)).toISOString(),lastError:String(error.message).slice(0,180),message:notSent?(attempts<=3?'Perintah URL belum dikirim. Menunggu jeda lalu mencoba kembali.':'URL belum dikirim setelah beberapa percobaan; periksa koneksi CLI.'):'Menunggu baca ulang hasil URL; tidak mengirim ulang perintah.'});}
  return{processed:1,deviceId:device.id,more:true};
 });}catch(error){if(error.status===429)return{processed:0,waiting:true,deviceId:device.id};throw error;}
}
module.exports={current,pending,summary,report,enqueue,cancel,record,review,tick,probe,connection};
