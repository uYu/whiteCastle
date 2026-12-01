import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,renameSync,openSync,closeSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {spawn} from 'node:child_process';

const root=resolve(process.argv[2]);
const resume=process.argv.includes('--resume');
const suite=JSON.parse(readFileSync(join(root,'suite.json'),'utf8'));
const previous=JSON.parse(readFileSync(join(root,'suite-status.json'),'utf8'));
assert.ok(previous.status==='ready'||resume&&['stopped','failed','complete_with_errors'].includes(previous.status),'Never rerun a completed or active suite');
const view={status:'running',pid:process.pid,startedAt:new Date().toISOString(),groups:suite.groups.map(g=>({id:g.id,status:'pending'}))};
function flush(){view.updatedAt=new Date().toISOString();writeFileSync(join(root,'suite-status.tmp'),JSON.stringify(view));renameSync(join(root,'suite-status.tmp'),join(root,'suite-status.json'));}
const guard=process.platform==='darwin'?spawn('caffeinate',['-dimsu','-w',String(process.pid)],{stdio:'ignore'}):null;
guard?.on('error',error=>{view.sleepGuardError=String(error);flush();});view.sleepGuardPid=guard?.pid;flush();
let child=null;
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{
 view.status='stopped';view.finishedAt=new Date().toISOString();child?.kill(signal);guard?.kill();flush();process.exit(0);
});
try{
 for(const [index,group]of suite.groups.entries()){
  const stage=view.groups[index],dir=join(root,group.path);
  if(resume&&previous.groups?.find(g=>g.id===group.id)?.status==='complete'){
   Object.assign(stage,previous.groups.find(g=>g.id===group.id));continue;
  }
  Object.assign(stage,{status:'running',startedAt:new Date().toISOString()});view.activeGroup=group.id;flush();
  const fd=openSync(join(dir,'run.log'),'a');
  try{
   const exit=await new Promise((done,reject)=>{
    child=spawn(process.execPath,['--experimental-strip-types','scripts/run-live-ai-match.ts',dir,...(resume?['--resume']:[])],{stdio:['ignore',fd,fd]});
    stage.pid=child.pid;flush();child.once('error',reject);child.once('exit',(code,signal)=>done({code,signal}));
   });
   const status=JSON.parse(readFileSync(join(dir,'status.json'),'utf8'));
   Object.assign(stage,{status:exit.code===0&&status.status==='complete'?'complete':status.status==='complete_with_errors'?'complete_with_errors':'failed',completed:status.completed,exitCode:exit.code});
   if(exit.code!==0)stage.error=status.error||'Runner exited: '+JSON.stringify(exit);
  }catch(error){stage.status='failed';stage.error=String(error);}
  finally{closeSync(fd);child=null;stage.finishedAt=new Date().toISOString();flush();}
  // One group's failure never prevents the next independent experiment.
 }
 view.status=view.groups.every(g=>g.status==='complete')?'complete':'complete_with_errors';view.activeGroup=null;
}catch(error){view.status='failed';view.error=String(error);throw error;}
finally{view.finishedAt=new Date().toISOString();guard?.kill();flush();}
