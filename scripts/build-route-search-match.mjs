// Build the frozen dice A/B in a new directory. Run --start separately,
// after validating the candidate. Use run.mjs in that directory to resume.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,openSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,resolve,relative} from 'node:path';
import {withDraft} from './compose-opening-pick.mjs';

// Use --garden for both build and start to isolate the garden valuation.
const gardenOnly=process.argv.includes('--garden');
const args=process.argv.slice(2).filter(arg=>arg!=='--garden');
const engineDir=gardenOnly?'outputs/garden-engine-v1':'outputs/route-engine-v1';
const defaultRoot=gardenOnly?'outputs/garden-vs-opening-5s-100-v1':'outputs/route-search-vs-opening-5s-100-v1';
const start=args[0]==='--start';
assert(args.length<=(start?2:3),'build-route-search-match.mjs [CANDIDATE.cpp CANDIDATE.wasm OUTPUT] | --start [OUTPUT]');
if(gardenOnly)assert(args.length===(start?1:0),'Use the frozen --garden build without overrides');
const root=resolve(args[start?1:2]??defaultRoot);
const file=name=>join(root,name);
const save=(name,data)=>writeFileSync(file(name),data,{flag:'wx'});
const sha=data=>createHash('sha256').update(data).digest('hex');
const read=path=>JSON.parse(readFileSync(path,'utf8'));
const frozen=read('native/baselines/current.json');
assert.equal(frozen.id,'opening-pick-adaptive-v1');
const {fromFirstDie:die,draftAndStartingRewards:draft}=frozen;
assert.equal(die.wasmSha256,'668bc45c373dd73e80e2d3193473597790f8ac6e50ec6cc41391444d61952617');
assert.equal(draft.wasmSha256,'2f3a47fadd9d664f57e834e323e85987f2a3455cbd28cf81d98254d21205e9f1');
assert.equal(frozen.completeDieBudgetMs,5000);
const label=gardenOnly?'园丁估值版':'路线优化版';
const names=['新基线 · 5 秒',label+' · 5 秒'];
if(start){
  const spec=read(file('long-build.json'));
  assert(spec.routeSearch && spec.baselineId===frozen.id);
  assert.deepEqual(spec.versions,names);
  assert.equal(Boolean(spec.gardenOnly),gardenOnly);
  assert.equal(spec.builds.before.wasmSha256,die.wasmSha256);
  assert.equal(spec.builds.draft.wasmSha256,draft.wasmSha256);
  for(const [id,expected] of Object.entries(spec.files))
    assert.equal(sha(readFileSync(file(id))),expected,id);
  const log=openSync(file('runner.log'),'wx');
  const proc=spawn(process.execPath,['--experimental-strip-types',file('run.mjs'),root,'--long-match','10','100'],
    {stdio:['ignore',log,log],detached:true,env:{...process.env,WC_EXTERNAL_MONITOR:'0'}});
  save('runner.pid',proc.pid+'\n');
  proc.unref();
  console.log(proc.pid,file('live.html'));
  process.exitCode=0;
}else{
  build();
}

function freshSeeds(){
  const used=new Set();
  for(const d of readdirSync('outputs',{withFileTypes:true})){
    if(!d.isDirectory())continue;
    for(const name of ['protocol.json','long-build.json']){
      const path=join('outputs',d.name,name);
      if(!existsSync(path))continue;
      const data=read(path);
      for(const seed of data.seeds??[])used.add(seed);
      if(Array.isArray(data.games)) for(const g of data.games)used.add(g.seed);
    }
  }
  for(let i=7125401;;i+=100){
    const block=Array.from({length:50},(_,k)=>i+k);
    if(block.every(s=>!used.has(s)))return block;
  }
}

function build(){
  const source=readFileSync(die.source,'utf8');
  const output={},builds={};
  function add(id,cpp,wasm,expected){
    const data=builds[id]={sourceSha256:sha(cpp),wasmSha256:sha(wasm)};
    if(expected)for(const key of Object.keys(data))assert.equal(data[key],expected[key],id+'.'+key);
    const exports=WebAssembly.Module.exports(new WebAssembly.Module(wasm));
    for(const name of ['run','triple_stat',...(id==='draft'?['draft_stat']:[])])
      assert(exports.some(v=>v.name===name),id+'.'+name);
    output[id+'.cpp']=cpp;
    output[id+'.wasm']=wasm;
  }
  add('before',source,readFileSync(join('native/baselines',die.wasm)),die);
  add('draft',withDraft(source,readFileSync(draft.header,'utf8')),readFileSync(join('native/baselines',draft.wasm)),draft);
  const after=readFileSync(args[0]??join(engineDir,'die.cpp'),'utf8');
  assert(after.includes('const double totalBudget = difficulty == 2 ? 8000 : 5000;'));
  const candidate=args.length ? null : read(join(engineDir,'build.json'));
  if(candidate){
    assert.equal(candidate.base,frozen.id);
    assert.deepEqual(candidate.parent,die);
    assert.equal(Boolean(candidate.gardenOnly),gardenOnly);
    output[gardenOnly?'garden-engine.json':'route-engine.json']=JSON.stringify(candidate,null,2)+'\n';
  }
  add('after',after,readFileSync(args[1]??join(engineDir,'die.wasm')),candidate);
  assert.equal(new Set(Object.values(builds).map(b=>b.wasmSha256)).size,3);
  const seeds=freshSeeds();
  // Keep the previous tools and their manifests intact. Freeze local copies for
  // this match, with exact anchors so a changed shared runner fails at build time.
  const script=name=>readFileSync('scripts/'+name+'.mjs','utf8');
  const adapt=src=>src.replaceAll("'../src/","'"+relative(root,'src')+'/')
    .replace(/'\.\/(opening-link|uct-uniform|mcts-paired-choice|linked-opening-report)\./g,"'"+relative(root,'scripts')+'/$1.');
  function change(src,from,to){
    assert.equal(src.split(from).length,2,from);
    return src.replace(from,()=>to);
  }
  const versions=JSON.stringify(names);
  let run=adapt(script('run-resource-search-ab'));
  run=change(run,"const binaryIds = mcts ? Object.keys(mcts.builds) : baselineDuel ? [...versions,'die'] : versions;",`
assert(longBuild?.routeSearch && adaptiveReview && !baselineDuel && !openingPick && !mcts);
const binaryIds=[...versions,'draft'];`);
  run=change(run,"    if (baselineDuel) {",`    if (longBuild.routeSearch) {
      assert.deepEqual(longBuild.versions,${versions});
      assert.equal(hashes.before,'${die.wasmSha256}');
      assert.equal(hashes.draft,'${draft.wasmSha256}');
      assert.equal(hashes.draft,longBuild.builds.draft.wasmSha256);
      assert.equal(hash(readFileSync(dir('draft.cpp'))),longBuild.builds.draft.sourceSha256);
      assert.deepEqual(longBuild.budgets,{before:5000,after:5000});
    } else if (baselineDuel) {`);
  run=change(run,'Object.assign(spec, {longMatch, versions, candidate:versions[1], budgets, difficulties, method,',
    'Object.assign(spec, {longMatch, versions, candidate:versions[1], budgets, difficulties, method, routeSearch:true, gardenOnly:Boolean(longBuild.gardenOnly), draftBudgetMs:5000, baselineId:longBuild.baselineId,');
  run=change(run,'const candidateDie = openingPick ? await instantiateCore(bytes.before) : baselineDuel ? cores.die : null;',
    'const openings={before:cores.draft,after:await instantiateCore(bytes.draft)};');
  run=change(run,"const engine=candidateDie && version==='after' && diePhase ? candidateDie : cores[version];",
    "const engine=diePhase ? cores[version] : openings[version];");
  run=change(run,`if (openingPick || baselineDuel) {
          decision.engineHash=diePhase && version==='after' ? spec.dieEngine : hashes[version];
          if (!diePhase && state.phase==='draft' && version==='after') {`,`if (spec.routeSearch) {
          decision.engineHash=diePhase ? hashes[version] : hashes.draft;
          if (!diePhase && state.phase==='draft') {`);
  run=change(run,'  const check = verifyReplay(read(replayPath), referee, cores, scores);',`  for(const d of decisions) {
    assert.equal(d.engineHash,d.step<moves[0].firstStep?hashes.draft:hashes[d.version]);
  }
  const check = verifyReplay(read(replayPath), referee, cores, scores);`);
  let report=adapt(script('report-linked-search-match'));
  report=change(report,"const tripleLabel = adaptiveReview ? '动态复评版'", `const tripleLabel = adaptiveReview ? '${label}'`);
  report=change(report,'    if (baselineDuel) {',`    assert(protocol.routeSearch && build.routeSearch && !draftAudit);
    if (protocol.routeSearch) {
      assert.equal(protocol.baselineId,build.baselineId);
      assert.deepEqual(protocol.versions,${versions});
      assert.equal(protocol.hashes.before,'${die.wasmSha256}');
      assert.equal(protocol.hashes.draft,'${draft.wasmSha256}');
      assert.equal(protocol.hashes.draft,build.builds.draft.wasmSha256);
      assert.equal(digest(readFileSync(join(root,'draft.cpp'))),build.builds.draft.sourceSha256);
    } else if (baselineDuel) {`);
  report=change(report,"(baselineDuel ? [...roles,'die'] : roles)","[...roles,'draft']");
  report=change(report,`    if(baselineDuel){
      assert.deepEqual(legal,cores.die.actions(state));
      assert.deepEqual(next,cores.die.advance(state,action));
    }`,`    assert.deepEqual(legal,cores.draft.actions(state));
    assert.deepEqual(next,cores.draft.advance(state,action));`);
  report=change(report,`      if (draftAudit) {
        const useDie=role==='after' && step>=game.moves[0].firstStep;
        assert.equal(d.engineHash,useDie ? protocol.dieEngine : protocol.hashes[role]);
        if (action.type==='draft' && role==='after') {`,`      if (protocol.routeSearch) {
        const useDie=step>=game.moves[0].firstStep;
        assert.equal(d.engineHash,useDie ? protocol.hashes[role] : protocol.hashes.draft);
        if (action.type==='draft') {`);
  report=change(report,'hashes: protocol.hashes, budget, planned,','hashes: protocol.hashes, routeSearch:true, gardenOnly:protocol.gardenOnly, baselineId:protocol.baselineId, budget, planned,');
  report=change(report,'${baselineDuel ? "三份" : "两份"}冻结','三份冻结');
  output['run.mjs']=run;
  output['report-linked-search-match.mjs']=report;
  output['linked-chain-reports.mjs']=script('linked-chain-reports');
  output['monitor-linked-search.mjs']=script('monitor-linked-search');
  const files=Object.fromEntries(Object.entries(output).map(([k,v])=>[k,sha(v)]));
  const treatment=gardenOnly?'园丁估值版仅调整园丁行动与轮末收益估值，家臣、武士估值和候选搜索均沿用新基线':'路线优化版调整家臣与武士的联合估值、园丁轮末收益和跨路线候选覆盖';
  const spec={...frozen.features,routeSearch:true,gardenOnly,baselineId:frozen.id,versions:names,seeds,
    draftBudgetMs:5000,budgets:{before:5000,after:5000},difficulties:{before:'normal',after:'normal'},builds,files,
    method:`双方使用冻结的联动选牌引擎，选牌与起始资源共享 5 秒。从首个骰子行动起，新基线使用冻结的动态复评引擎，${treatment}。双方每次完整骰子行动和全部连锁选择共享 5 秒。50 个新开局逐一交换座位。`};
  mkdirSync(root,{recursive:false});
  for(const [key,data] of Object.entries(output))save(key,data);
  save('long-build.json',JSON.stringify(spec,null,2)+'\n');
  for(const name of Object.keys(files).filter(k=>k.endsWith('.mjs')))
    execFileSync(process.execPath,['--check',file(name)],{stdio:'inherit'});
  console.log(root,builds,seeds[0],seeds.at(-1));
}
