'use strict';

const crypto=require('node:crypto');
const DELAYS=[5000,10000,20000,40000,60000],MAX_AGE=600000;
const fail=message=>{throw Object.assign(Error(message),{status:409});};
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function transportFailure(error){
 const value=String(error?.registrationDiagnostic?.error||error?.error||error?.message||'');
 return !/%Code|ditolak|menolak|not supported|belum didukung|ambigu|ganda|berubah|cadangan|backup|izin|permission|authorization|Konfirmasi/i.test(value)
  &&/timeout|timed? out|batas waktu|budget exhausted|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EPIPE|socket closed|connection (?:closed|lost|reset)|koneksi (?:CLI )?terputus|antrean.*penuh/i.test(value);
}
function readFailure(raw,phase){
 if(raw?.success)return raw;
 throw Object.assign(Error('Pembacaan OLT terputus. '+String(raw?.error||'Respons belum lengkap')),{status:503,registrationDiagnostic:{phase,submitted:false,error:raw?.error||'Respons belum lengkap',retryableTransport:transportFailure(raw),completedCommands:raw?.completedCommands??0}});
}
function schedule(job,error,now=Date.now()){
 if(!job.automatic||!transportFailure(error))return null;
 const previous=job.recovery,attempt=(previous?.attempt||0)+1,firstAt=previous?.firstAt||now;
 if(attempt>DELAYS.length||now-firstAt>=MAX_AGE)return null;
 return{pending:true,attempt,firstAt,nextAt:now+DELAYS[attempt-1],phase:error.registrationDiagnostic?.phase||'preflight'};
}
const pending=job=>job?.status==='retrying'&&job.automatic===true&&job.recovery?.pending===true;
const due=(job,now=Date.now())=>pending(job)&&Number.isFinite(job.recovery.nextAt)&&job.recovery.nextAt<=now;
function reads(value){const reg=require('./olt-zte-registration');return['enable','terminal length 0','show gpon onu by sn '+value.serialNumber,...reg.unitCommands(value),'show onu running config gpon-onu_'+value.address];}

// Only fill exact, missing parts of this job's topology. Foreign edits are not repaired.
function servicePlan(raw,value){
 if(raw?.success!==true)fail('Pembacaan layanan belum berhasil.');
 const reg=require('./olt-zte-registration'),actual=reg.serviceProof(raw,value),{parsed,rows}=actual;
 const get=command=>{const found=raw.outputs.filter(row=>row.command===command);if(found.length!==1||typeof found[0].stdout!=='string'||Buffer.byteLength(found[0].stdout)>262144)fail('Respons pemulihan belum lengkap atau ganda.');return found[0].stdout;};
 const locations=reg.bySerial(get('show gpon onu by sn '+value.serialNumber),value.serialNumber);if(locations.length!==1||locations[0]!==value.address)fail('SN berpindah atau terdaftar ganda; pemulihan dibatalkan.');
 const management=get('show onu running config gpon-onu_'+value.address);
 if(!new RegExp('^pon-onu-mng gpon-onu_'+value.address+'\\s*$','m').test(management)||!/(?:^|\n)!\s*\n(?:end\s*\n)?[^\r\n<>]{1,100}[>#]\s*$/.test(management)||/%Code|--\s*More\s*--/.test(management))fail('Konfigurasi manajemen belum lengkap.');
 if(management.split('\n').some(line=>/^\s*(?:flow|gemport)\b/.test(line)||/^\s*service\b/.test(line)&&!/^\s*service FBV\d+ gemport \d+ vlan \d+\s*$/.test(line)))fail('Ada layanan lain di ONU; pemulihan otomatis dibatalkan.');
 const expected=value.vlans.map((vlan,i)=>({id:i+1,gem:i+1,userVlan:vlan,vlan})),up=value.policy.profiles[0].name,down=value.policy.profiles[1].name;
 if(parsed.tcont.some(row=>row.id!==1||row.profile!==up)||parsed.gems.some(row=>!expected.some(item=>item.id===row.id)||row.tcont!==1||row.downstream&&row.downstream!==down)||parsed.services.some(row=>!expected.some(item=>hash(item)===hash(row)))||rows.some(row=>!expected.some(item=>row.name==='FBV'+item.vlan&&row.gem===item.gem&&row.vlan===item.vlan))||new Set(rows.map(row=>row.name)).size!==rows.length)fail('Layanan ONU telah berubah; tidak ditimpa otomatis.');
 const missing=expected.map(row=>{const gem=parsed.gems.find(item=>item.id===row.gem),service=parsed.services.find(item=>item.id===row.id),mapping=rows.find(item=>item.gem===row.gem&&item.vlan===row.vlan);return{...row,interface:[...(!gem?['gemport '+row.gem+' tcont 1']:[]),...(!gem?.downstream?['gemport '+row.gem+' traffic-limit downstream '+down]:[]),...(!service?[`service-port ${row.id} vport ${row.gem} user-vlan ${row.vlan} vlan ${row.vlan}`]:[])],management:!mapping?[`service FBV${row.vlan} gemport ${row.gem} vlan ${row.vlan}`]:[]};}).filter(row=>row.interface.length||row.management.length);
 const selected=missing.slice(0,2),interfaceWrites=[...(!parsed.tcont.length&&selected.length?['tcont 1 profile '+up]:[]),...selected.flatMap(row=>row.interface)],managementWrites=selected.flatMap(row=>row.management);
 const normalized={address:parsed.address,serialNumber:parsed.serialNumber,type:parsed.type,limits:parsed.limits,tcont:parsed.tcont,gems:parsed.gems,services:parsed.services,management:management.replace(/\r/g,'')};
 return{parsed,rows,selected,interfaceWrites,managementWrites,complete:!missing.length,proof:hash(normalized)};
}
function commands(spec){const value=spec.value,plan=servicePlan(spec.before,value);return[...reads(value),'configure terminal','interface gpon-onu_'+value.address,...plan.interfaceWrites,'exit','pon-onu-mng gpon-onu_'+value.address,...plan.managementWrites,'end',...reads(value).slice(2)];}
function authorize(spec){
 const reg=require('./olt-zte-registration'),prior=reg.jobs(spec.device).find(row=>row.id===spec.recoveryId&&row.automatic&&row.recovery?.pending),job=spec.recoveryJob;
 if(!prior||!job||job.id!==prior.id||job.serialNumber!==spec.value.serialNumber||job.value?.address!==spec.value.address||job.recovery?.firstAt!==prior.recovery.firstAt)fail('Proses pemulihan ONU tidak lagi sesuai.');
 const plan=servicePlan(spec.before,spec.value);if(plan.complete)fail('Layanan sudah lengkap; tidak perlu dikirim ulang.');
 const list=commands(spec);return{...spec,plan,commands:list,mutationStart:list.indexOf('configure terminal')+1,mutationEnd:list.indexOf('end'),used:false,submitted:false,verified:false};
}
function verifyStep(outputs,grant,index,prompt){
 const start=reads(grant.value).length,command=grant.commands[index];
 if(index===start-1&&servicePlan({success:true,outputs},grant.value).proof!==grant.plan.proof)fail('Konfigurasi ONU berubah sebelum pemulihan.');
 if(index===start&&!/\(config\)#\s*$/.test(prompt)||index>start&&command.startsWith('interface ')&&!/\(config-if\)#\s*$/.test(prompt)||index>start&&command.startsWith('pon-onu-mng ')&&!new RegExp('\\(gpon-onu-mng '+grant.value.address+'\\)#\\s*$').test(prompt))fail('Mode konfigurasi pemulihan belum sesuai.');
 if(index>=start&&index<grant.mutationEnd&&/%Code|(?:^|\n)\s*%|\b(?:invalid|error|failed|failure)\b/i.test(outputs.at(-1)?.stdout||''))fail('OLT menolak pemulihan layanan.');
 if(index===grant.commands.length-1){verifyResult({success:true,outputs},grant);grant.verified=true;}
}
function verifyResult(raw,spec){
 const latest={...raw,outputs:reads(spec.value).map(command=>{const matches=raw.outputs.filter(row=>row.command===command);return matches.at(-1);}).filter(Boolean)},actual=servicePlan(latest,spec.value),before=spec.plan||servicePlan(spec.before,spec.value);
 if(before.selected.some(row=>actual.selected.some(other=>other.id===row.id))||actual.parsed.tcont.length!==1)fail('Bagian layanan yang dipulihkan belum lengkap.');
 const expected={tcont:[{id:1,profile:spec.value.policy.profiles[0].name}],gems:structuredClone(before.parsed.gems),services:structuredClone(before.parsed.services),rows:structuredClone(before.rows)};
 for(const row of before.selected){let gem=expected.gems.find(item=>item.id===row.id);if(!gem){gem={id:row.id,tcont:1};expected.gems.push(gem);}gem.downstream=spec.value.policy.profiles[1].name;if(!expected.services.some(item=>item.id===row.id))expected.services.push({id:row.id,gem:row.gem,userVlan:row.vlan,vlan:row.vlan});if(!expected.rows.some(item=>item.gem===row.gem&&item.vlan===row.vlan))expected.rows.push({name:'FBV'+row.vlan,gem:row.gem,vlan:row.vlan});}
 for(const key of['tcont','gems','services','rows']){const sort=rows=>rows.slice().sort((a,b)=>(a.id??a.gem)-(b.id??b.gem)),current=key==='rows'?actual.rows:actual.parsed[key];if(hash(sort(current))!==hash(sort(expected[key])))fail('Hasil pemulihan layanan berbeda dari rencana.');}
 return{working:actual.parsed.status.toLowerCase()==='working'&&actual.parsed.configState.toLowerCase()==='success',configured:actual.complete};
}
module.exports={DELAYS,MAX_AGE,transportFailure,readFailure,schedule,pending,due,reads,servicePlan,commands,authorize,verifyStep,verifyResult};
