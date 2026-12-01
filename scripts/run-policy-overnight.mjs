// Finite, resumable supervision of complete ten-game policy updates.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {accessSync,appendFileSync,closeSync,constants,copyFileSync,existsSync,mkdirSync,openSync,readFileSync,readSync,readdirSync,renameSync,statSync,statfsSync,unlinkSync,writeFileSync} from 'node:fs';
import {delimiter,dirname,isAbsolute,join,relative,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {policyRuntimeManifest} from './policy-run-lifecycle.mjs';

const self=fileURLToPath(import.meta.url),repository=resolve(dirname(self),'..');
const read=file=>JSON.parse(readFileSync(file,'utf8'));
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const atomic=(file,data)=>{writeFileSync(file+'.tmp',typeof data==='string'?data:JSON.stringify(data,null,2)+'\n');renameSync(file+'.tmp',file);};
const alive=pid=>{if(!Number.isInteger(pid)||pid<1)return false;try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;if(error.code==='EPERM')return true;throw error;}};
const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const localTime=value=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'medium'}).format(new Date(value));
const tag=generation=>`generation-${String(generation).padStart(4,'0')}`;

function executable(value) {
  const candidates=isAbsolute(value)||value.includes('/')?[resolve(value)]:String(process.env.PATH??'').split(delimiter).map(dir=>resolve(dir,value));
  for(const candidate of candidates)try{accessSync(candidate,constants.X_OK);return candidate;}catch{}
  throw new Error(`Executable unavailable: ${value}`);
}
function treeSize(directory) {
  if(!existsSync(directory))return {bytes:0,files:0};
  let bytes=0,files=0;
  for(const entry of readdirSync(directory,{withFileTypes:true})){
    const file=join(directory,entry.name);
    if(entry.isDirectory()){const child=treeSize(file);bytes+=child.bytes;files+=child.files;}
    else if(entry.isFile()){bytes+=statSync(file).size;files++;}
  }
  return {bytes,files};
}
function tail(file) {
  if(!existsSync(file))return '';
  const length=Math.min(65536,statSync(file).size),buffer=Buffer.alloc(length),descriptor=openSync(file,'r');
  try{readSync(descriptor,buffer,0,length,statSync(file).size-length);return buffer.toString('utf8');}
  finally{closeSync(descriptor);}
}
function controllerIdle(root) {
  const file=join(root,'policy-controller.lock');
  if(existsSync(file))assert.ok(!alive(read(file).pid),'A policy training controller is already active in this run directory');
}
function acquire(root) {
  const file=join(root,'overnight-supervisor.lock');
  const token=randomUUID();
  if(existsSync(file)){
    const before=readFileSync(file,'utf8'),owner=JSON.parse(before);
    assert.ok(!alive(owner.pid),'An overnight supervisor is already active in this run directory');
    assert.equal(readFileSync(file,'utf8'),before,'Supervisor ownership changed during stale-lock inspection');
    unlinkSync(file);
  }
  writeFileSync(file,JSON.stringify({pid:process.pid,token,startedAt:new Date().toISOString(),root})+'\n',{flag:'wx'});
  const pidFile=join(root,'overnight-supervisor.pid');writeFileSync(pidFile,String(process.pid)+'\n');
  return ()=>{
    if(existsSync(file)&&read(file).token===token){unlinkSync(file);if(existsSync(pidFile))unlinkSync(pidFile);}
  };
}
function dashboard(root,config,status) {
  const latest=status.latestReport?`<p><a href="${escape(status.latestReport)}">最近完整十局：全部逐项计分和重放</a> · <a href="overnight-latest-summary.json">最新摘要</a></p>`:'';
  const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>策略持续训练</title><style>body{max-width:900px;margin:40px auto;padding:20px;font:16px/1.7 system-ui;color:#213c36;background:#f5f3eb}code{overflow-wrap:anywhere}dt{font-weight:600}dd{margin-bottom:12px}</style><h1>策略持续训练</h1><p>${escape(status.status)} · ${escape(status.reason??status.phase??'准备')}</p><dl><dt>开始 / 截止（北京时间）</dt><dd>${localTime(config.startedAt)} / ${localTime(config.deadlineAt)}</dd><dt>完整批次 / 对局</dt><dd>${status.completedBatches??0} 批 / ${(status.completedBatches??0)*10} 局</dd><dt>最近批耗时 / 下批估计</dt><dd>${((status.lastBatchDurationMs??0)/1000).toFixed(1)} 秒 / ${((status.estimatedNextBatchMs??0)/1000).toFixed(1)} 秒</dd><dt>磁盘剩余</dt><dd>${((status.freeBytes??0)/2**30).toFixed(2)} GiB；低于 ${(config.minimumFreeBytes/2**30).toFixed(0)} GiB 在批次边界停止</dd><dt>策略</dt><dd>${escape(config.runnerOptions.head)} / ${escape(config.runnerOptions.candidatePolicy)} / ${escape(config.runnerOptions.probabilityPolicy)}</dd></dl>${latest}<p>每批十局共享冻结配置，完整更新后才继续；保留全部逐项计分与重放。自弈训练分数不能单独证明棋力提高。</p><p><a href="overnight-reports.html">全部批次逐项得分</a> · <a href="overnight-status.json">状态</a> · <a href="overnight-config.json">冻结配置</a> · <a href="overnight-batches.jsonl">逐批轻量索引</a> · <a href="overnight.log">日志</a></p></html>`;
  atomic(join(root,'overnight.html'),html);
}
function recordBatch(root,generation,durationMs) {
  const name=tag(generation),summaryPath=join(root,'selfplay',name,'summary.json'),metricsPath=join(root,'checkpoints',name,'training-metrics.json');
  const summary=read(summaryPath),metrics=read(metricsPath);
  assert.equal(summary.games.length,10,'A supervisor batch must contain exactly ten complete games');
  assert.equal(summary.completed,10,'An incomplete batch cannot advance the supervisor');
  const reports=join(root,'reports');mkdirSync(reports,{recursive:true});
  const report=`reports/${name}.html`;
  const html=readFileSync(join(root,'index.html'),'utf8');
  assert.ok(html.includes('全部十局'),'Latest runner report must retain all ten score tables');
  const archived=html.replace(/(<html[^>]*>)/i,'$1<base href="../">');
  if(!existsSync(join(root,report)))atomic(join(root,report),archived);
  const selfplay=treeSize(join(root,'selfplay',name)),checkpoint=treeSize(join(root,'checkpoints',name));
  const receipt=join(reports,`${name}.json`);
  const entry=existsSync(receipt)?read(receipt):{generation,games:10,durationMs,completedAt:new Date().toISOString(),report:resolve(root,report),summaryPath,metricsPath,
    checkpoint:join(root,'checkpoints',name),artifactBytes:selfplay.bytes+checkpoint.bytes,artifactFiles:selfplay.files+checkpoint.files,
    modelSha256:metrics.outputModelSha256,updateAccepted:metrics.updateAccepted??true,
    kl:metrics.weightedKLOldToNew,totalVariation:metrics.weightedProbabilityTotalVariation,
    scores:summary.games.map(game=>({seed:game.seed,scores:game.scoreTotals??game.scores,breakdown:game.breakdown,replay:game.replay}))};
  atomic(receipt,entry);
  const journal=join(root,'overnight-batches.jsonl');
  let lastGeneration=0;try{lastGeneration=JSON.parse(tail(journal).trimEnd().split('\n').at(-1)).generation??0;}catch{}
  if(lastGeneration<generation)appendFileSync(journal,JSON.stringify(entry)+'\n');
  const index=join(root,'overnight-reports.html');
  if(!existsSync(index))writeFileSync(index,'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>全部批次逐项得分</title><h1>全部批次逐项得分</h1><p><a href="overnight.html">持续训练状态</a></p>\n');
  if(!tail(index).includes(`href="${report}"`))appendFileSync(index,`<p><a href="${report}">${name} · 全部十局计分与重放</a> · <a href="reports/${name}.json">摘要</a> · 模型 <code>${escape(entry.modelSha256??'')}</code></p>\n`);
  atomic(join(root,'overnight-latest-summary.json'),entry);
  return {...entry,relativeReport:report};
}

export async function runPolicyOvernight(options,dependencies={}) {
  const root=resolve(options.root),now=dependencies.now??Date.now;
  mkdirSync(root,{recursive:true});controllerIdle(root);
  const release=acquire(root),configFile=join(root,'overnight-config.json'),statusFile=join(root,'overnight-status.json');
  const logFile=join(root,'overnight.log');
  const log=message=>{const line=`[${new Date(now()).toISOString()}] ${message}\n`;appendFileSync(logFile,line);(dependencies.output??process.stdout).write(line);};
  const signals=dependencies.signals??process;
  const freeSpace=dependencies.freeBytes??(()=>{const fs=statfsSync(root,{bigint:true});return Number(fs.bavail*fs.bsize);});
  let config,status,child,requestedSignal=null;
  const save=patch=>{status={...status,...patch,updatedAt:new Date(now()).toISOString()};atomic(statusFile,status);dashboard(root,config,status);};
  const signal=name=>{requestedSignal=name;if(status)save({status:'stopping',reason:name});if(child&&!child.killed)child.kill('SIGTERM');};
  const onTerm=()=>signal('SIGTERM'),onInt=()=>signal('SIGINT');
  signals.on('SIGTERM',onTerm);signals.on('SIGINT',onInt);
  try {
    const supplied={...options};delete supplied.root;
    if(existsSync(configFile)){
      config=read(configFile);
      for(const [name,value] of Object.entries(supplied))if(value!==undefined){
        const previous=name==='hours'?config.hours:config.requestedOptions[name];
        assert.deepEqual(value,previous,`Overnight resume configuration changed: ${name}`);
      }
      assert.equal(config.supervisorSha256,hash(self),'Supervisor source changed; start a new overnight run directory');
    }else{
      const hours=options.hours??20;
      assert.ok(Number.isFinite(hours)&&hours>0&&hours<=168,'Expected a finite positive hour budget, at most seven days');
      const runnerOptions={workers:options.workers??4,seed:options.seed??4900000,head:options.head??'bilinear-tanh',scoreScale:options.scoreScale??8,
        candidatePolicy:options.candidatePolicy??'prefix-v1',probabilityPolicy:options.probabilityPolicy??'flat-v1',
        learningRate:options.learningRate??.001,calibrate:options.calibrate??false,
        initialModel:resolve(options.initialModel??''),python:executable(options.python??'python3')};
      assert.ok(options.initialModel,'--initial-model is required for a new overnight run');
      assert.ok(Number.isInteger(runnerOptions.workers)&&runnerOptions.workers>=1&&runnerOptions.workers<=16);
      assert.ok(Number.isSafeInteger(runnerOptions.seed)&&runnerOptions.seed>=0);
      assert.ok(['bilinear-tanh','additive-relu'].includes(runnerOptions.head));
      assert.ok(['prefix-v1','root-deterministic-endpoint-v1'].includes(runnerOptions.candidatePolicy));
      assert.ok(['flat-v1','root-mean-exp-v1'].includes(runnerOptions.probabilityPolicy));
      assert.ok(Number.isFinite(runnerOptions.scoreScale)&&runnerOptions.scoreScale>0&&Number.isFinite(runnerOptions.learningRate)&&runnerOptions.learningRate>0);
      const started=now(),sourceRepository=resolve(dependencies.sourceRepository??repository);
      const sourceRunner=resolve(dependencies.runnerPath??join(sourceRepository,'scripts/run-policy-training.mjs'));
      const runtimePaths=dependencies.runtimePaths??Object.keys(policyRuntimeManifest(sourceRepository).files).map(file=>resolve(sourceRepository,file));
      const executor=join(root,'executor');mkdirSync(executor,{recursive:true});
      const copy=(source,target)=>{
        mkdirSync(dirname(target),{recursive:true});
        if(existsSync(target))assert.equal(hash(target),hash(source),`Partially created executor differs: ${target}`);
        else copyFileSync(source,target);
      };
      const runtimeFiles=runtimePaths.map(source=>{
        const name=relative(sourceRepository,source);assert.ok(!name.startsWith('..')&&!isAbsolute(name),'Executor source lies outside its source repository');
        const target=join(executor,name);copy(source,target);return {path:target,sha256:hash(target)};
      });
      const runnerPath=join(executor,relative(sourceRepository,sourceRunner));
      assert.ok(existsSync(runnerPath),'Runner must be included in the executor snapshot');
      const requestedOptions={...runnerOptions};
      const frozenInput=join(executor,'initial-input.json');copy(runnerOptions.initialModel,frozenInput);runnerOptions.initialModel=frozenInput;
      const frozenSupervisor=join(executor,'scripts/run-policy-overnight.mjs');copy(self,frozenSupervisor);
      const packageFile=join(executor,'package.json');atomic(packageFile,{type:'module'});
      config={schemaVersion:1,root,hours,startedAt:new Date(started).toISOString(),deadlineAt:new Date(started+hours*3600000).toISOString(),
        node:process.execPath,executor,runnerPath,runnerSha256:hash(runnerPath),supervisorPath:frozenSupervisor,supervisorSha256:hash(self),
        resumeCommand:[process.execPath,frozenSupervisor,root],initialModelSource:requestedOptions.initialModel,
        initialModelSha256:hash(runnerOptions.initialModel),requestedOptions,runnerOptions,
        runtimeFiles:[...runtimeFiles,{path:frozenSupervisor,sha256:hash(frozenSupervisor)},{path:packageFile,sha256:hash(packageFile)}],
        toolchain:{path:process.env.PATH??'',compiler:dependencies.compilerPath??executable(process.env.EMXX??'em++')},
        minimumFreeBytes:dependencies.minimumFreeBytes??8*2**30,
        estimation:{initialBatchMs:dependencies.initialBatchEstimateMs??300000,floorMs:dependencies.estimateFloorMs??120000,
          overheadMs:dependencies.estimateOverheadMs??30000,factor:dependencies.estimateFactor??1.5},
        storagePlanning:{measuredMiBPerTenGameBatch:10.76,estimatedTwentyHourGiB:[100,150],automaticDeletion:false},
        reportMode:'latest',timePolicy:'Deadline checked only between complete ten-game batches. Do not start a batch whose conservative duration estimate exceeds remaining time; an unexpectedly slow in-flight batch is completed.'};
      atomic(configFile,config);
    }
    const verify=()=>{
      assert.equal(config.root,root);assert.equal(hash(config.runnerPath),config.runnerSha256,'Frozen runner changed');
      assert.equal(hash(config.runnerOptions.initialModel),config.initialModelSha256,'Frozen initial model changed');
      for(const file of config.runtimeFiles)assert.equal(hash(file.path),file.sha256,`Frozen runtime changed: ${file.path}`);
    };
    verify();
    const runnerState=()=>existsSync(join(root,'status.json'))?read(join(root,'status.json')):{completedBatches:0};
    status=existsSync(statusFile)?read(statusFile):{schemaVersion:1,startedAt:config.startedAt,completedBatches:runnerState().completedBatches,
      supervisorCompletedBatches:0,totalBatchDurationMs:0,maximumBatchDurationMs:0,artifactBytes:0,artifactFiles:0};
    save({status:'running',phase:'boundary',pid:process.pid,deadlineAt:config.deadlineAt,finishedAt:null,reason:null});
    const commit=(generation,duration)=>{
      const entry=recordBatch(root,generation,duration),after=runnerState();
      save({phase:'boundary',childPid:null,completedBatches:generation,supervisorCompletedBatches:status.supervisorCompletedBatches+1,
        latest:after.latest,latestReport:entry.relativeReport,lastBatchDurationMs:duration,
        totalBatchDurationMs:status.totalBatchDurationMs+duration,maximumBatchDurationMs:Math.max(status.maximumBatchDurationMs,duration),
        artifactBytes:status.artifactBytes+entry.artifactBytes,artifactFiles:status.artifactFiles+entry.artifactFiles});
      log(`batch ${generation}: complete; ${(duration/1000).toFixed(1)}s; added ${(entry.artifactBytes/2**20).toFixed(2)}MiB; update=${entry.updateAccepted}`);
    };
    const recovered=runnerState();
    if(recovered.completedBatches>status.completedBatches){
      assert.equal(recovered.completedBatches,status.completedBatches+1,'External runner advanced more than one supervised batch');
      const end=Date.parse(recovered.updatedAt)||now(),start=Date.parse(status.batchStartedAt)||end;
      commit(recovered.completedBatches,Math.max(0,end-start));
    }
    const finish=reason=>{
      const current=now(),deadline=Date.parse(config.deadlineAt);
      save({status:reason.startsWith('deadline')?'complete':'stopped',phase:'idle',reason,finishedAt:new Date(current).toISOString(),
        elapsedMs:current-Date.parse(config.startedAt),remainingAtStopMs:Math.max(0,deadline-current),deadlineOverrunMs:Math.max(0,current-deadline)});
      log(`stopped: ${reason}; complete batches=${status.completedBatches}; elapsed=${(status.elapsedMs/3600000).toFixed(3)}h`);
      return status;
    };
    while(true){
      const start=now(),remaining=Date.parse(config.deadlineAt)-start;
      const estimate=status.supervisorCompletedBatches?Math.max(config.estimation.floorMs,status.maximumBatchDurationMs*config.estimation.factor+config.estimation.overheadMs):config.estimation.initialBatchMs;
      const available=freeSpace();save({phase:'boundary',freeBytes:available,estimatedNextBatchMs:estimate});
      if(requestedSignal)return finish(requestedSignal);
      if(existsSync(join(root,'STOP')))return finish('STOP');
      if(available<config.minimumFreeBytes)return finish('disk-reserve');
      if(remaining<=0)return finish('deadline-reached');
      if(remaining<estimate)return finish('deadline-reserve');
      verify();controllerIdle(root);
      const before=runnerState(),generation=before.completedBatches+1;
      const o=config.runnerOptions;
      const args=[config.runnerPath,root,`--batches=${generation}`,`--workers=${o.workers}`,`--seed=${o.seed}`,`--head=${o.head}`,
        `--score-scale=${o.scoreScale}`,`--candidate-policy=${o.candidatePolicy}`,`--probability-policy=${o.probabilityPolicy}`,
        `--learning-rate=${o.learningRate}`,`--initial-model=${o.initialModel}`,`--python=${o.python}`,'--report-mode=latest',...(o.calibrate?['--calibrate']:[])];
      save({phase:'batch',activeGeneration:generation,batchStartedAt:new Date(start).toISOString(),childArguments:[config.node,...args]});
      log(`batch ${generation}: starting; remaining=${(remaining/3600000).toFixed(3)}h; disk=${(available/2**30).toFixed(1)}GiB`);
      const output=openSync(logFile,'a');
      let result;
      try{
        result=await new Promise((done,fail)=>{
          child=spawn(config.node,args,{cwd:config.executor,stdio:['ignore',output,output],env:{...process.env,PATH:config.toolchain.path,EMXX:config.toolchain.compiler}});
          save({childPid:child.pid});
          child.once('error',fail);child.once('exit',(code,signal)=>done({code,signal}));
          if(requestedSignal)child.kill('SIGTERM');
        });
      }finally{closeSync(output);child=undefined;}
      const after=runnerState();
      if(requestedSignal&&after.completedBatches!==generation)return finish(requestedSignal);
      if(!requestedSignal)assert.equal(result.code,0,`Policy batch ${generation} failed: exit ${result.code}, signal ${result.signal}; no automatic retry`);
      assert.equal(after.completedBatches,generation,'Runner did not complete exactly the next ten-game update');
      commit(generation,now()-start);
      if(requestedSignal)return finish(requestedSignal);
    }
  }catch(error){
    if(config&&status)save({status:'failed',phase:'idle',reason:'error',error:String(error.stack??error),finishedAt:new Date(now()).toISOString(),childPid:null});
    log(`failed: ${error.message}`);throw error;
  }finally{
    signals.removeListener('SIGTERM',onTerm);signals.removeListener('SIGINT',onInt);release();
  }
}

export function parseOvernightArguments(args) {
  const root=args[0];assert.ok(root&&!root.startsWith('--'),'Usage: node scripts/run-policy-overnight.mjs ROOT --hours=20 --initial-model=/absolute/model.json [training options]');
  const options={root:resolve(root)};
  const names={hours:['hours',Number],workers:['workers',Number],seed:['seed',Number],head:['head',String],
    'score-scale':['scoreScale',Number],'candidate-policy':['candidatePolicy',String],'probability-policy':['probabilityPolicy',String],
    'learning-rate':['learningRate',Number],'initial-model':['initialModel',value=>resolve(value)],python:['python',executable]};
  for(const argument of args.slice(1)){
    if(argument==='--calibrate'){options.calibrate=true;continue;}
    const match=/^--([^=]+)=(.*)$/.exec(argument);assert.ok(match&&names[match[1]],`Unknown overnight option: ${argument}`);
    const [name,convert]=names[match[1]];assert.ok(!Object.hasOwn(options,name),`Repeated overnight option: ${name}`);options[name]=convert(match[2]);
  }
  return options;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{await runPolicyOvernight(parseOvernightArguments(process.argv.slice(2)));}
  catch(error){process.stderr.write(`Overnight supervision stopped: ${error.message}\n`);process.exitCode=1;}
}
