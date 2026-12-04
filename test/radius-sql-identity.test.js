'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { patchQueries, patchModule, HEX_USERNAME, apply, restore } = require('../deploy/radius-sql-identity');
const QUERY_USERNAME = HEX_USERNAME.replaceAll('"', '\\"');
const queries = `# custom comment\nsql_user_name = "%{User-Name}"\n# auto_escape = yes\nauthorize_check_query = "SELECT * FROM radcheck WHERE username='%{SQL-User-Name}'"\ngroup_membership_query = "\\\n SELECT GroupName \\\n FROM \${usergroup_table} \\\n WHERE UserName='%{SQL-User-Name}' \\\n ORDER BY priority"\n# untouched tail\n`;
test('query patch retains exact identity and uses only a hex attribute in SQL', () => {
 const result=patchQueries(queries);assert(result.includes(QUERY_USERNAME));assert.match(HEX_USERNAME,/^\(SELECT convert_from\(decode\(/);assert.match(result,/COLLATE \\"default\\"/);assert.match(result,/^auto_escape = yes$/m);assert(result.includes('authorize_check_query = "SELECT * FROM radcheck WHERE username=\'%{SQL-User-Name}\'"'));assert(!/LOWER\(|TRIM\(|CREATE FUNCTION/.test(result));assert.equal(patchQueries(result),result);
});
test('existing native SQL escape is enabled once without duplicate directives', () => {
 const result=patchQueries('auto_escape = no\n'+queries);assert.equal((result.match(/^auto_escape\s*=/gm)||[]).length,1);assert.match(result,/^auto_escape = yes/m);
 assert.throws(()=>patchQueries('auto_escape = no\nauto_escape = yes\n'+queries),/ganda/);
});
test('runtime compatibility function can be replaced without a schema dependency', () => {
 const old=queries.replace("UserName='%{SQL-User-Name}'","UserName=public.billing_radius_unescape('%{SQL-User-Name}')");const result=patchQueries(old);assert(result.includes(QUERY_USERNAME));assert(!result.includes('billing_radius_unescape'));
});
test('custom predicates, duplicate assignments and missing queries are not overwritten', () => {
 for(const value of[queries.replace("UserName='%{SQL-User-Name}'","LOWER(UserName)=LOWER('%{SQL-User-Name}')"),queries+'\ngroup_membership_query = "custom"\n',queries.replace('group_membership_query','custom_query')])assert.throws(()=>patchQueries(value));
});
test('SQL module patch preserves credentials and other configuration exactly', () => {
 const source='sql {\n dialect = "postgresql"\n password = "fixture-special!"\n auto_escape = no\n read_clients = yes\n}\n';assert.equal(patchModule(source),source.replace(' auto_escape = no\n',''));assert.equal(patchModule(patchModule(source)),patchModule(source));assert.throws(()=>patchModule('dialect = "mysql"\n'),/PostgreSQL/);
});
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'radius-identity-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));for(const name of['mods-enabled','mods-available','mods-config/sql/main/postgresql'])fs.mkdirSync(path.join(dir,name),{recursive:true});
 const moduleFile=path.join(dir,'mods-available/sql'),queryFile=path.join(dir,'mods-config/sql/main/postgresql/queries.conf');fs.writeFileSync(moduleFile,'sql {\n dialect = "postgresql"\n password = "fixture-private"\n}\n');fs.writeFileSync(queryFile,queries);fs.symlinkSync('../mods-available/sql',path.join(dir,'mods-enabled/sql'));return{dir,moduleFile,queryFile,state:path.join(dir,'backup/state.json')};
}
function runner(log,options={}){return(name,args)=>{log.push([name,...args]);if(args[0]==='-v')return{status:0,stdout:'FreeRADIUS Version 3.2.5',stderr:''};if(args[0]==='-XC')return{status:options.invalid?1:0,stdout:'fixture',stderr:''};if(args[0]==='is-active')return{status:options.inactive?3:0};return{status:0};};}
test('inactive gateway is not activated or reconfigured', t=>{
 const f=fixture(t),log=[],before=fs.readFileSync(f.queryFile,'utf8'),result=apply(f.state,{configRoot:f.dir,exec:runner(log,{inactive:true})});assert.equal(result.skipped,'inactive');assert.equal(fs.readFileSync(f.queryFile,'utf8'),before);assert.equal(log.length,1);
});
test('apply validates and restarts only RADIUS and records private rollback', t=>{
 const f=fixture(t),log=[],before=fs.readFileSync(f.queryFile,'utf8');assert(apply(f.state,{configRoot:f.dir,exec:runner(log)}).changed);assert(fs.readFileSync(f.queryFile,'utf8').includes(QUERY_USERNAME));assert.equal(fs.statSync(f.state).mode&0o777,0o600);assert(log.some(row=>row.join(' ')==='systemctl restart freeradius.service'));assert(!log.some(row=>row.some(x=>/genieacs|billing\.service/.test(x))));assert(restore(f.state,{exec:runner(log)}).restored);assert.equal(fs.readFileSync(f.queryFile,'utf8'),before);
});
test('failed validation restores old configuration without restarting the daemon', t=>{
 const f=fixture(t),log=[],before=fs.readFileSync(f.queryFile,'utf8');assert.throws(()=>apply(f.state,{configRoot:f.dir,exec:runner(log,{invalid:true})}),/divalidasi/);assert.equal(fs.readFileSync(f.queryFile,'utf8'),before);assert(!log.some(row=>row[1]==='restart'));assert.equal(fs.statSync(f.state+'.validation.log').mode&0o777,0o600);
});
test('later failure cannot overwrite concurrent operator configuration', t=>{
 const f=fixture(t),log=[];apply(f.state,{configRoot:f.dir,exec:runner(log)});fs.appendFileSync(f.queryFile,'# operator change\n');assert.throws(()=>restore(f.state,{exec:runner(log)}),/perubahan konfigurasi lain/);assert(fs.readFileSync(f.queryFile,'utf8').includes('operator change'));
});
test('second apply is idempotent and does not restart a working gateway', t=>{
 const f=fixture(t),log=[];apply(f.state,{configRoot:f.dir,exec:runner(log)});const second=[];assert(apply(path.join(f.dir,'backup/second.json'),{configRoot:f.dir,exec:runner(second)}).alreadyConfigured);assert(!second.some(row=>row[1]==='restart'));
});
test('query symlink outside the configuration root is refused before writes', t=>{
 const f=fixture(t),outside=path.join(f.dir,'../'+path.basename(f.dir)+'-outside');fs.writeFileSync(outside,queries);t.after(()=>fs.rmSync(outside,{force:true}));fs.unlinkSync(f.queryFile);fs.symlinkSync(outside,f.queryFile);assert.throws(()=>apply(f.state,{configRoot:f.dir,exec:runner([])}),/di luar/);assert.equal(fs.readFileSync(outside,'utf8'),queries);
});
test('fresh installer and updater both include identity patch and rollback handling',()=>{
 const root=path.join(__dirname,'..'),installer=fs.readFileSync(path.join(root,'install.sh'),'utf8'),updater=fs.readFileSync(path.join(root,'deploy/bin/fakenet-billing-update'),'utf8');assert(installer.includes('radius-sql-identity.js" queries'));assert(updater.includes('radius-sql-identity.js" apply'));assert(updater.includes('radius-sql-identity.js" rollback'));assert(fs.readFileSync(path.join(root,'deploy/release-files.list'),'utf8').includes('deploy/radius-sql-identity.js'));
});
