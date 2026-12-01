// Conditional completed-public-chain ranking targets from saved MCTS records only.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,renameSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync,gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {offlineFeatures} from './uct-value-offline.ts';
import {layerParts,layerBoundary} from './opening-layer-abi.ts';
import type {Game} from '../src/game/types.ts';
const root=resolve(process.argv[2]??'outputs/completed-chain-policy-20261116'),source=resolve('outputs/mcts-optimized-vs-yesterday-20261113-10s/match');
assert.ok(!existsSync(join(root,'protocol.json')));for(const d of ['data','replays','roots'])mkdirSync(join(root,d),{recursive:true});
const sha=(x:any)=>createHash('sha256').update(x).digest('hex');
const test=new Set([38700,38706,38712,38718,38724]);const seeds=Array.from({length:25},(_,i)=>38700+i);
const val=new Set(seeds.filter(s=>!test.has(s)).sort((a,b)=>sha(`macro-policy-v1:${a}`).localeCompare(sha(`macro-policy-v1:${b}`))).slice(0,4));
const split=(s:number)=>test.has(s)?'test':val.has(s)?'validation':'train';
const db=new DatabaseSync(join(source,'run.sqlite3'),{readOnly:true});const games=db.prepare('SELECT game,payload FROM games ORDER BY game').all().map(r=>({payload:r.payload as Uint8Array,game:JSON.parse(inflateSync(r.payload as Uint8Array).toString())}));db.close();assert.equal(games.length,50);
const protocol={id:'conditional-completed-chain-policy-v1',newCompleteGames:0,newTrainingRuns:1,architecture:[4096,16,1],featureVersion:3,activation:'tanh',objective:'conditional-completed-chain-policy-v1',outputUnit:'logit',
 feature:'Shared signed-hash public end-state encoder v3, both root-actor perspectives. Score=f(rootActor)-f(opponent), no current-score residual or x50 conversion.',
 dataScope:'All18 actual macro-start searches per saved game. Exclude cached/fallback/incomplete-first-action-coverage roots from labels. Only boundary1 complete, nonrevealing public chains receive conditional targets; boundary2 reveal prefixes remain missing labels.',
 aliasHandling:'Group identical model input arrays within each root. Target weight is maximum recorded edge visit count per input class, matching the archived best-edge rule and avoiding a duplicate-path prior. This is conditional rank distillation, never a full-root policy label.',
 target:'Normalize max edge visits across the complete public input classes. Saved Q/N are teacher estimates, not optimal or true counterfactual returns.',
 eligibility:'At least two distinct feature classes and no terminal-only root. Terminal-only roots retain exact C++ scoring and are not learned.',
 splits:{train:seeds.filter(s=>split(s)==='train'),validation:[...val],test:[...test]},
 splitRole:'Whole environment seed; both seats, all roots, and all classes stay together. Test seeds are previously seen diagnostic seeds, a retrospective held-out benchmark, not fresh release evidence.',
 training:{epochs:20,batchRoots:8,learningRate:.001,l2:1e-5,seed:20261116,initialization:'fresh random, no value-model warm start',loss:'listwise cross entropy to conditional visit target',weighting:'equal game weight; equal eligible root weight per game',selection:'minimum validation first-round root cross entropy only'},
 primaryMetric:'Test first-round conditional max-visit top-set agreement vs existing H rank; report teacher probability mass and exact archived conditional winner agreement too.',
 secondary:'All rounds and per-game/seed reports; original global winner representation, reveal mass and alias counts are mandatory coverage diagnostics.',
 runtimeInterface:'Only rerank the already completed rollout candidates if the entire finished pool contains no revealing transition. Otherwise retain H for the whole pool; preserve exact terminal ranking. Never mix raw H points and learned logits within a pool.',
 inferenceGate:'A ranker is not a value head and cannot be loaded by the frozen V loader. No production promotion.',
 onFailure:'One fixed fit only; no parameter sweep or added games. If held-out opening agreement does not beat H with positive seed-bootstrap interval, leave experimental runtime mode disabled.',
 sourceGames:games.map(({game:g,payload})=>({game:g.game,seed:g.seed,split:split(g.seed),compressedPayloadSha256:sha(payload)})),source,
 rulesSha256:sha(read('native/white_castle.cpp')),sourceProtocolSha256:sha(read(join(source,'protocol.json'))),createdAt:new Date().toISOString()};
write(join(root,'protocol.json'),JSON.stringify(protocol,null,2));
const cpp:any={},diag:any={};for(const arm of ['new','old']){cpp[arm]=await instantiateCore(read(join(source,'cores',arm+'.wasm')));diag[arm]=await instantiateCore(read(`outputs/opening-layer-diagnostic-20261115/cores/${arm}-diagnostic.wasm`));}
const features=await instantiateCore(read('outputs/value-cutoff-e1-20261115/cores/common.wasm'));
const manifest:any={protocolSha256:sha(read(join(root,'protocol.json'))),games:[],counts:{},newCompleteGames:0};
const status:any={status:'extracting',completedGames:0,totalGames:50};const flush=()=>{write(join(root,'status.tmp'),JSON.stringify(status,null,2));renameSync(join(root,'status.tmp'),join(root,'status.json'));};flush();
try{
 for(const {game:g} of games){
  const decisions=new Map<number,any>(g.decisions.map((d:any)=>[d.step,d])),macros=new Map<number,any>(g.macros.map((m:any)=>[m.startStep,m]));
  let s=newGame(g.replay.config);const roots:any[]=[];let replayTransitions=0,branchTransitions=0;
  for(const [step,action] of g.replay.actions.entries()){
   if(macros.has(step)){
    const d=decisions.get(step),arm=d.controller,core=cpp[arm],actor=s.actor;assert.equal(s.phase,'turn');
    const key=`g${g.game}-r${s.round}-t${s.turn}`,bs=d.trace.macro.branches;const classes:any[]=[],byFeature=new Map<string,number>(),branchMeta:any[]=[];
    const eligibleRoot=!d.cacheHit&&!d.fallback&&d.roots.length>=2&&d.roots.every((r:any)=>r.visits>0);
    let bestEdge=0;for(let i=1;i<bs.length;i++){const a=bs[i],b=bs[bestEdge];if(a.visits>b.visits||(a.visits===b.visits&&a.visits&&a.sum/a.visits>b.sum/b.visits))bestEdge=i;}
    assert.deepEqual(bs[bestEdge].path[0],d.action);
    const prefix=new Map<string,Game>([['',s]]);
    for(const [index,b] of bs.entries()){
     const bm:any={index,boundary:b.boundary,visits:b.visits,sum:b.sum,group:b.group,path:b.path,class:null};
     if(eligibleRoot&&b.boundary===1&&b.visits>0){
      let end=s,prefixKey='';for(const a of b.path){prefixKey+=JSON.stringify(a)+'|';const old=prefix.get(prefixKey);if(old)end=old;else{end=core.advance(end,a);prefix.set(prefixKey,end);branchTransitions++;}}
      const boundary=layerBoundary(diag[arm],s,end);assert.ok(boundary.complete&&!boundary.chance&&boundary.pending===0);
      const {scores,features:raw}=offlineFeatures(features,end),ordered=actor===0?raw:[raw[1],raw[0]],hash=sha(JSON.stringify(ordered));
      const manual=layerParts(diag[arm],end,actor);assert.ok((scores[0].reduce((a,b)=>a+b,0)-scores[1].reduce((a,b)=>a+b,0))*(actor===0?1:-1)===manual.terms[0]);
      let ix=byFeature.get(hash);
      if(ix===undefined){ix=classes.length;byFeature.set(hash,ix);classes.push({index:ix,featureSha256:hash,features:ordered,hand:manual.hand,raw:manual.terms[0],phase:end.phase,
        representative:index,visits:b.visits,bestEdgeMean:b.sum/b.visits,totalVisits:b.visits,edges:[index]});}
      else{const c=classes[ix];assert.ok(Math.abs(c.hand-manual.hand)<1e-8,'Feature alias changes H: preserve data and inspect encoder');c.totalVisits+=b.visits;c.edges.push(index);
       if(b.visits>c.visits||(b.visits===c.visits&&b.sum/b.visits>c.bestEdgeMean)){c.visits=b.visits;c.bestEdgeMean=b.sum/b.visits;c.representative=index;}}
      bm.class=ix;
     }
     branchMeta.push(bm);
    }
    const terminalOnly=classes.length>0&&classes.every(c=>c.phase==='over'),fitEligible=eligibleRoot&&classes.length>=2&&!terminalOnly;
    const total=classes.reduce((v,c)=>v+c.visits,0);for(const c of classes)c.target=total?c.visits/total:0;
    let teacher=0;for(let i=1;i<classes.length;i++){const a=classes[i],b=classes[teacher];if(a.visits>b.visits||(a.visits===b.visits&&(a.bestEdgeMean>b.bestEdgeMean||(a.bestEdgeMean===b.bestEdgeMean&&a.representative<b.representative))))teacher=i;}
    const completeVisits=branchMeta.filter(b=>b.class!==null).reduce((v,b)=>v+b.visits,0),allVisits=bs.reduce((v:number,b:any)=>v+b.visits,0);
    roots.push({key,game:g.game,seed:g.seed,split:split(g.seed),actor,controller:arm,round:s.round,turn:s.turn,step,eligibleRoot,fitEligible,terminalOnly,
      firstActions:d.roots.length,visitedFirstActions:d.roots.filter((r:any)=>r.visits>0).length,globalTeacherEdge:bestEdge,globalTeacherRepresented:branchMeta[bestEdge].class!==null,
      conditionalTeacherClass:classes.length?teacher:null,completeVisitMass:allVisits?completeVisits/allVisits:0,classes,branches:branchMeta});
    if(split(g.seed)==='test')write(join(root,'roots',key+'.json'),JSON.stringify(s));
   }
   const arm=decisions.get(step)?.controller??(s.actor===g.newSeat?'new':'old');s=cpp[arm].advance(s,action);replayTransitions++;
  }
  assert.equal(s.phase,'over');const scores=cpp.new.scores(s);assert.deepEqual(scores,g.scores);assert.equal(roots.length,18);
  const path=`data/game-${g.game}.json.gz`,payload={game:g.game,seed:g.seed,split:split(g.seed),scores,totals:g.totals,newSeat:g.newSeat,roots};const bytes=gzipSync(JSON.stringify(payload));write(join(root,path),bytes);
  const replay=`replays/game-${g.game}.json`;write(join(root,replay),JSON.stringify(g.replay));
  const row={game:g.game,seed:g.seed,split:split(g.seed),scores,totals:g.totals,newSeat:g.newSeat,roots:roots.length,fitRoots:roots.filter(r=>r.fitEligible).length,
    openingRoots:roots.filter(r=>r.fitEligible&&r.round===1).length,classes:roots.reduce((v,r)=>v+r.classes.length,0),path,sha256:sha(bytes),replay,replayTransitions,branchTransitions};manifest.games.push(row);
  const c=manifest.counts[row.split]??={games:0,roots:0,fitRoots:0,openingRoots:0,classes:0};for(const k of ['roots','fitRoots','openingRoots','classes'] as const)c[k]+=row[k];c.games++;
  status.completedGames++;if(status.completedGames%2===0){status.currentGame=g.game;flush();console.log(JSON.stringify({game:g.game,split:row.split,fitRoots:row.fitRoots,classes:row.classes}));}
 }
 write(join(root,'dataset-manifest.json'),JSON.stringify(manifest,null,2));status.status='extracted';status.counts=manifest.counts;flush();console.log(JSON.stringify({status:status.status,counts:manifest.counts}));
}catch(e){status.status='failed';status.error=(e instanceof Error?e.message:String(e)).slice(0,700);flush();throw e;}
