// Launch only a frozen, already preflighted run; do not reset its model or clock.
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync,openSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
const root=resolve(process.argv[2]??'outputs/mcts-rl-20261107');
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const config=read(join(root,'config.json')),status=read(join(root,'status.json'));
assert.ok(['preflight-complete','requested-stop','error'].includes(status.phase),'Validate a real update or preserved failed checkpoint before launching');
assert.ok(['ready','stopped','failed'].includes(status.status));assert.ok(status.generation>=1);
assert.ok(!existsSync(join(root,'STOP')),'Explicit stop marker must be cleared before resuming');
assert.ok(Date.now()/1000<config.deadlineAt);
const alive=pid=>{try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}};
assert.ok(!alive(status.pid),'Foreground preflight has not exited yet');
if(existsSync(join(root,'launcher.json')))assert.ok(!alive(read(join(root,'launcher.json')).telemetryPid),'Previous telemetry process has not finished yet');
const vendor=resolve('outputs/policy-overnight-20261105/telemetry/vendor');
const credential=resolve('outputs/policy-overnight-20261105/credentials/swanlab.key');
assert.ok(existsSync(vendor)&&existsSync(credential),'Reuse the existing SwanLab dependency and explicit credential file');
const env={...process.env,OPENBLAS_NUM_THREADS:'2',VECLIB_MAXIMUM_THREADS:'2',OMP_NUM_THREADS:'2'};
const script=join(root,'runtime/scripts/mcts-rl.py');
const log=openSync(join(root,'launcher.log'),'a',0o600);
function start(args){const child=spawn(config.python,[script,...args],{cwd:process.cwd(),env,detached:true,stdio:['ignore',log,log]});child.unref();return child;}
const controller=start(['supervise',root,`--node=${config.node}`]);
await new Promise((ok,fail)=>{controller.once('spawn',ok);controller.once('error',fail);});
let verified=false;
for(let i=0;i<100;i++){
 const db=new DatabaseSync(join(root,'run.sqlite3'),{readOnly:true});
 const row=db.prepare("SELECT value FROM metadata WHERE key='supervision'").get();db.close();
 if(row&&JSON.parse(row.value).pid===controller.pid){verified=true;break;}
 await new Promise(ok=>setTimeout(ok,100));
}
assert.ok(verified,'Supervisor did not acquire its lock');
const logger=start(['telemetry',root,`--vendor=${vendor}`,`--credential-file=${credential}`]);
await new Promise((ok,fail)=>{logger.once('spawn',ok);logger.once('error',fail);});
const receipt={supervisorPid:controller.pid,controllerPid:controller.pid,telemetryPid:logger.pid,startedAt:new Date().toISOString(),root,deadlineAt:config.deadlineAt,
 frozenRuntime:script,swanlabProject:'white-castle-rl',credentialsCopied:false,detached:true};
writeFileSync(join(root,'launcher.json'),JSON.stringify(receipt,null,2)+'\n');closeSync(log);console.log(JSON.stringify(receipt));
