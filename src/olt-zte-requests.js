'use strict';

const crypto=require('node:crypto');
const fail=(message,status=409)=>{throw Object.assign(Error(message),{status});};
function create({now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout,maxPending=64,maxPerOlt=16,waitMs=90000,resultMs=300000,maxBytes=2097152}={}){
 const jobs=new Map(),groups=new Map(),dedupe=new Map(),uncertain=new Set();let sequence=0,bytes=0,running=0;
 function remove(job){jobs.delete(job.id);dedupe.delete(job.key);bytes-=job.bytes||0;job.input=null;job.perform=null;job.validate=null;job.ready=null;}
 function sweep(){for(const job of jobs.values())if(job.finishedAt&&now()-job.finishedAt>resultMs)remove(job);while(jobs.size>=128){const old=[...jobs.values()].find(row=>row.finishedAt);if(!old)break;remove(old);}}
 function publicJob(job){return{id:job.id,sequence:job.sequence,state:job.state,queuedAt:job.queuedAt,startedAt:job.startedAt||null,finishedAt:job.finishedAt||null,...(job.state==='complete'?{result:structuredClone(job.result)}:{}),...(job.state==='failed'?{error:job.error,status:job.errorStatus}:{}),message:job.state==='queued'?'Permintaan diterima, menunggu giliran OLT.':job.state==='running'?'OLT sedang memproses permintaan.':job.state==='failed'?job.error:'Permintaan selesai.'};}
 function owned(job,owner){return job&&owner?.actorId===job.actorId&&owner?.session===job.session&&owner?.oltId===job.oltId;}
 function get(id,owner){sweep();const job=jobs.get(id);if(!owned(job,owner))fail('Hasil permintaan tidak tersedia. Baca ulang ONU; jangan mengirim ulang perubahan yang belum pasti.',410);return publicJob(job);}
 function arm(group,delay=0){if(group.timer||group.running)return;group.timer=setTimer(()=>{group.timer=null;void run(group);},delay);group.timer.unref?.();}
 async function run(group){
  if(group.running)return;if(running>=2){arm(group,500);return;}group.running=true;running++;
  try{while(group.ids.length){const job=jobs.get(group.ids[0]);if(!job){group.ids.shift();continue;}
   try{if(now()-job.queuedAt>waitMs)fail('Antrean OLT belum tersedia. Baca ulang ONU sebelum mencoba kembali.',429);
    if(!await job.ready()){group.running=false;arm(group,500);return;}
    await job.validate();
    const target=job.input.confirmTarget||job.input.serialNumber,identity=job.oltId+':'+target;
    if(job.input.action==='apply'&&uncertain.size>=128&&!uncertain.has(identity))fail('Terlalu banyak hasil ONU yang perlu diperiksa. Baca ulang hasil sebelumnya dahulu.');
    if(job.input.action==='apply'&&uncertain.has(identity))fail('Hasil perubahan ONU sebelumnya belum pasti. Baca ulang ONU sebelum menyimpan lagi.');
    job.state='running';job.startedAt=now();const value=await job.perform(),result=value?.body||value;
    if(job.input.action==='apply'&&result?.uncertain===true)uncertain.add(identity);
    if(job.input.action==='read'&&job.input.force===true&&result?.target?.serialNumber===target&&result.readOnly===false&&!result.stale)uncertain.delete(identity);
    const encoded=JSON.stringify(value);if(Buffer.byteLength(encoded)>131072||bytes+Buffer.byteLength(encoded)>maxBytes)fail('Hasil terlalu besar. Baca ulang konfigurasi ONU.',503);job.result=JSON.parse(encoded);job.bytes=Buffer.byteLength(encoded);bytes+=job.bytes;job.state='complete';
   }catch(error){job.state='failed';job.error=String(error.message||'Permintaan OLT belum dapat diselesaikan').slice(0,300);job.errorStatus=[400,401,403,404,409,410,422,429,500,502,503].includes(error.status)?error.status:409;}
   job.finishedAt=now();job.input=null;job.perform=null;job.validate=null;job.ready=null;group.ids.shift();
  }}finally{running--;group.running=false;if(!group.ids.length){if(group.timer)clearTimer(group.timer);groups.delete(group.id);}}
 }
 function submit({actorId,session,oltId,resource,input,perform,validate,ready=async()=>true}){
  sweep();if(!actorId||!session||!oltId||!['onu-settings','onu-acs','bridge','bandwidth'].includes(resource)||!input||!['read','prepare','apply'].includes(input.action)||typeof perform!=='function'||typeof validate!=='function')fail('Permintaan antrean OLT tidak valid',400);
  if(typeof input.requestId!=='string'||!/^[0-9a-f-]{36}$/i.test(input.requestId)||input.action==='apply'&&(typeof input.token!=='string'||input.token.length>128))fail('Identitas permintaan tidak valid',400);
  const content={...input};delete content.requestId;delete content.queued;const fingerprint=crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex'),key=JSON.stringify([actorId,session,oltId,resource,input.action==='apply'?input.token:input.requestId]),previous=jobs.get(dedupe.get(key));
  if(previous){if(previous.fingerprint!==fingerprint)fail('Permintaan yang sama memiliki isi berbeda',409);return publicJob(previous);}
  const group=groups.get(oltId)||{id:oltId,ids:[],running:false,timer:null},pending=[...groups.values()].reduce((total,row)=>total+row.ids.length,0);
  if(group.ids.length>=maxPerOlt||pending>=maxPending||jobs.size>=128||bytes>=maxBytes)fail('Antrean OLT penuh. Tunggu proses sebelumnya selesai.',429);
  const job={id:crypto.randomUUID(),actorId,session,oltId,resource,fingerprint,key,sequence:++sequence,queuedAt:now(),state:'queued',input:content,perform,validate,ready,bytes:0};jobs.set(job.id,job);dedupe.set(key,job.id);group.ids.push(job.id);groups.set(oltId,group);arm(group);return publicJob(job);
 }
 function status(){return{pending:[...groups.values()].reduce((n,row)=>n+row.ids.length,0),retained:jobs.size,bytes,activeOlts:groups.size};}
 return{submit,get,status};
}
module.exports={create,...create()};
