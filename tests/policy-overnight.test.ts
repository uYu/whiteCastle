import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runPolicyOvernight} from '../scripts/run-policy-overnight.mjs';

// A real child process implements only the runner's external batch contract.
// It does not simulate game rules, optimization, or the supervisor's decisions.
const fakeRunner=`
import {existsSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const root=process.argv[2],read=p=>JSON.parse(readFileSync(p,'utf8'));
const schedule=read(join(root,'fake-schedule.json'));
const generation=Number(process.argv.find(a=>a.startsWith('--batches=')).split('=')[1]);
const file=join(root,'policy-controller.lock');writeFileSync(file,JSON.stringify({pid:process.pid}));
writeFileSync(join(root,'child-started'),String(generation));
writeFileSync(join(root,'argv-'+generation+'.json'),JSON.stringify({args:process.argv,cwd:process.cwd()}));
if(schedule.mode==='wait'){
 process.on('SIGTERM',()=>{writeFileSync(join(root,'signal-seen'),'yes');unlinkSync(file);process.exit(0);});
 setInterval(()=>{},1000);
}else if(schedule.mode==='fail'){
 unlinkSync(file);process.exit(7);
}else{
 const tag='generation-'+String(generation).padStart(4,'0');
 const data=join(root,'selfplay',tag),checkpoint=join(root,'checkpoints',tag);
 mkdirSync(data,{recursive:true});mkdirSync(checkpoint,{recursive:true});
 const games=Array.from({length:10},(_,i)=>({seed:generation*10+i,scores:[1,2],breakdown:[{},{}],replay:join(data,'game-'+i+'.json')}));
 writeFileSync(join(data,'summary.json'),JSON.stringify({completed:10,games}));
 writeFileSync(join(checkpoint,'training-metrics.json'),JSON.stringify({outputModelSha256:'fake-'+generation,updateAccepted:true}));
 writeFileSync(join(root,'index.html'),'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><h1>全部十局</h1><a href="selfplay/'+tag+'/summary.json">scores</a></html>');
 writeFileSync(join(root,'status.json'),JSON.stringify({status:'complete',completedBatches:generation,latest:checkpoint}));
 const clock=join(root,'fake-clock');writeFileSync(clock,String(Number(readFileSync(clock,'utf8'))+100));
 if(schedule.mutateSource&&generation===1)writeFileSync(schedule.mutateSource,'throw Error("changed source must not run");');
 if(schedule.stopAfter===generation)writeFileSync(join(root,'STOP'),'stop at next boundary');
 if(schedule.mode==='complete-wait'){
   process.on('SIGTERM',()=>{unlinkSync(file);process.exit(0);});
   writeFileSync(join(root,'child-completed'),'yes');setInterval(()=>{},1000);
 }else unlinkSync(file);
}
`;

function fixture(mode='normal') {
  const base=mkdtempSync(join(tmpdir(),'wc-overnight-test-')),source=join(base,'source'),root=join(base,'run');
  mkdirSync(join(source,'scripts'),{recursive:true});mkdirSync(root);
  const runner=join(source,'scripts/run-policy-training.mjs'),initial=join(base,'model.json');
  writeFileSync(runner,fakeRunner);writeFileSync(initial,'{"test":true}\n');
  writeFileSync(join(root,'fake-clock'),'0');writeFileSync(join(root,'fake-schedule.json'),JSON.stringify({mode}));
  const options={root,hours:250/3600000,workers:4,seed:4900000,initialModel:initial,python:process.execPath};
  const signals=new EventEmitter();
  const dependencies={sourceRepository:source,runnerPath:runner,runtimePaths:[runner],compilerPath:process.execPath,
    initialBatchEstimateMs:100,estimateFloorMs:100,estimateOverheadMs:0,estimateFactor:1,
    minimumFreeBytes:100,freeBytes:()=>1000,now:()=>Number(readFileSync(join(root,'fake-clock'),'utf8')),
    signals,output:{write(){}}};
  return {base,source,root,runner,options,dependencies,signals,clean:()=>rmSync(base,{recursive:true,force:true})};
}
test('overnight completes batches, stops before estimated next batch, and keeps an isolated executor',async()=>{
  const f=fixture();
  try{
    writeFileSync(join(f.root,'fake-schedule.json'),JSON.stringify({mode:'normal',mutateSource:f.runner}));
    const result=await runPolicyOvernight(f.options,f.dependencies);
    assert.equal(result.status,'complete');assert.equal(result.reason,'deadline-reserve');assert.equal(result.completedBatches,2);
    assert.equal(result.elapsedMs,200);assert.equal(result.remainingAtStopMs,50);
    assert.ok(!existsSync(join(f.root,'argv-3.json')));assert.ok(!existsSync(join(f.root,'overnight-supervisor.lock')));
    const args=JSON.parse(readFileSync(join(f.root,'argv-2.json'),'utf8'));
    assert.equal(realpathSync(args.cwd),realpathSync(join(f.root,'executor')));assert.ok(args.args.includes('--report-mode=latest'));
    assert.ok(args.args.includes('--initial-model='+join(f.root,'executor/initial-input.json')));
    assert.ok(readFileSync(join(f.root,'reports/generation-0002.html'),'utf8').includes('<base href="../">'));
    const index=readFileSync(join(f.root,'overnight-reports.html'),'utf8');
    assert.ok(index.includes('generation-0001.html')&&index.includes('generation-0002.html'));
    // A resumed expired budget cannot silently reset the clock or extend it.
    const resumed=await runPolicyOvernight({root:f.root},f.dependencies);
    assert.equal(resumed.completedBatches,2);assert.equal(resumed.remainingAtStopMs,50);
    // Simulate losing the supervisor's final atomic status commit while the
    // runner's complete batch and report receipt survived. Recovery is O(1).
    const statusFile=join(f.root,'overnight-status.json'),stale=JSON.parse(readFileSync(statusFile,'utf8'));
    stale.completedBatches=1;stale.supervisorCompletedBatches=1;writeFileSync(statusFile,JSON.stringify(stale));
    const recovered=await runPolicyOvernight({root:f.root},f.dependencies);
    assert.equal(recovered.completedBatches,2);assert.equal(recovered.supervisorCompletedBatches,2);
    assert.equal(readFileSync(join(f.root,'overnight-batches.jsonl'),'utf8').trim().split('\n').length,2);
  }finally{f.clean();}
});
test('overnight child failure is recorded once and never retried',async()=>{
  const f=fixture('fail');
  try{
    await assert.rejects(runPolicyOvernight(f.options,f.dependencies),/no automatic retry/);
    const status=JSON.parse(readFileSync(join(f.root,'overnight-status.json'),'utf8'));
    assert.equal(status.status,'failed');assert.ok(!existsSync(join(f.root,'argv-2.json')));
    assert.ok(!existsSync(join(f.root,'overnight-supervisor.lock')));
  }finally{f.clean();}
});
test('overnight refuses active supervisor and controller ownership',async()=>{
  const f=fixture();
  try{
    writeFileSync(join(f.root,'overnight-supervisor.lock'),JSON.stringify({pid:process.pid,token:'owned'}));
    await assert.rejects(runPolicyOvernight(f.options,f.dependencies),/supervisor is already active/);
    rmSync(join(f.root,'overnight-supervisor.lock'));
    writeFileSync(join(f.root,'policy-controller.lock'),JSON.stringify({pid:process.pid}));
    await assert.rejects(runPolicyOvernight(f.options,f.dependencies),/controller is already active/);
    assert.ok(!existsSync(join(f.root,'child-started')));
  }finally{f.clean();}
});
test('STOP and disk reserve are honored between full batches',async()=>{
  const f=fixture();
  try{
    writeFileSync(join(f.root,'fake-schedule.json'),JSON.stringify({mode:'normal',stopAfter:1}));
    const result=await runPolicyOvernight(f.options,f.dependencies);
    assert.equal(result.status,'stopped');assert.equal(result.reason,'STOP');assert.equal(result.completedBatches,1);
    assert.ok(!existsSync(join(f.root,'argv-2.json')));
  }finally{f.clean();}
  const disk=fixture();
  try{
    const result=await runPolicyOvernight(disk.options,{...disk.dependencies,freeBytes:()=>99});
    assert.equal(result.reason,'disk-reserve');assert.equal(result.completedBatches,0);
    assert.ok(!existsSync(join(disk.root,'child-started')));
  }finally{disk.clean();}
});
test('SIGTERM is forwarded to the live controller and does not restart it',async()=>{
  const f=fixture('wait');
  try{
    const running=runPolicyOvernight(f.options,f.dependencies);
    for(let n=0;n<200&&!existsSync(join(f.root,'child-started'));n++)await new Promise(done=>setTimeout(done,5));
    assert.ok(existsSync(join(f.root,'child-started')));
    f.signals.emit('SIGTERM');const result=await running;
    assert.equal(result.reason,'SIGTERM');assert.equal(result.status,'stopped');
    assert.ok(existsSync(join(f.root,'signal-seen')));assert.ok(!existsSync(join(f.root,'argv-2.json')));
    assert.ok(!existsSync(join(f.root,'overnight-supervisor.lock')));
  }finally{f.clean();}
});
test('SIGTERM after a complete child update still archives the full batch before stopping',async()=>{
  const f=fixture('complete-wait');
  try{
    const running=runPolicyOvernight(f.options,f.dependencies);
    for(let n=0;n<200&&!existsSync(join(f.root,'child-completed'));n++)await new Promise(done=>setTimeout(done,5));
    assert.ok(existsSync(join(f.root,'child-completed')));f.signals.emit('SIGTERM');
    const result=await running;
    assert.equal(result.reason,'SIGTERM');assert.equal(result.completedBatches,1);
    assert.ok(existsSync(join(f.root,'reports/generation-0001.html')));
    assert.ok(!existsSync(join(f.root,'argv-2.json')));
  }finally{f.clean();}
});
