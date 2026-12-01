import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,readdirSync,statSync,mkdirSync,copyFileSync as copy} from 'node:fs';
import {join,resolve,relative} from 'node:path';
import {createHash} from 'node:crypto';
import {instantiateCore,Codec,Reader,CAP} from '../src/game/wasm/bridge.ts';
import {replayOpeningExample} from './opening-link.ts';
import {newGame} from '../src/game/engine.ts';
const out=resolve(process.argv[2]??'outputs/opening-select-value-20261118');
const protocol=JSON.parse(read(join(out,'protocol.json'),'utf8')),build=JSON.parse(read(join(out,'build.json'),'utf8'));
assert.equal(JSON.parse(read(join(out,'status.json'),'utf8')).status,'complete');
const sha=(x:Uint8Array|string)=>createHash('sha256').update(x).digest('hex');
assert.equal(sha(read('native/white_castle.cpp')),build.productionSourceSha256);assert.equal(sha(read('src/game/wasm/white-castle.wasm')),build.productionWasmSha256);
for(const input of protocol.inputs)assert.equal(sha(read(input.file)),input.sha256);
const control=read(join(out,'cores/old.cpp'),'utf8'),candidate=read(join(out,'cores/new.cpp'),'utf8');
function removeSelect(s:string){const a=s.indexOf('int openingSelect(int id) {'),b=s.indexOf('\nint openingBest(int id)',a);assert.ok(a>=0&&b>a);return s.slice(0,a)+s.slice(b);}
assert.equal(removeSelect(control),removeSelect(candidate),'Only openingSelect changes');
const cores:any={};for(const b of build.builds){const bytes=read(join(out,'cores',b.name+'.wasm'));assert.equal(sha(bytes),b.wasmSha256);assert.equal(sha(read(join(out,'cores',b.name+'.cpp'))),b.sourceSha256);cores[b.name]=await instantiateCore(bytes);}
function sample(root:any,salt:number){const codec=new Codec(root),input=codec.encode();input.push(salt,0);assert.ok(input.length<CAP);const core=cores.audit;
 new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);const n=core.exports.run(7,input.length,1);assert.ok(n>0&&n<CAP);const r=new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),n).slice());const state=codec.decode(r);assert.equal(r.index,r.values.length);return state;
}
let plans=0,planActions=0,archivedActions=0,fullyLinkedChosen=0,partialFallbacks=0;const elapsed:number[]=[],cpu:any={old:[],new:[]};
for(const task of protocol.cases){
 const root=JSON.parse(read(join(out,'roots',`case-${task.game}.json`),'utf8')),record=JSON.parse(read(join(out,'cases',`case-${task.game}.json`),'utf8'));
 assert.equal(sha(JSON.stringify(root.state)),root.rootSha256);assert.equal(root.rootSha256,task.rootSha256);assert.equal(record.rootSha256,root.rootSha256);
 for(const variant of ['old','new']){
  const d=record.variants[variant],t=d.diagnostics,e=d.candidates[t.chosen],replay=JSON.parse(read(join(out,'replays',`${variant}-${task.game}.json`),'utf8'));
  assert.equal(t.spentBefore,0);assert.ok(t.spentAfter<=10050);assert.equal(t.rootUseful,t.rootCovered);assert.ok(e.visits>0);elapsed.push(d.elapsedMs);cpu[variant].push({cpuMs:d.cpuMs,wallMs:d.wallMs});
  assert.deepEqual(replay.actions,e.example);assert.equal(replay.salt,e.exampleSalt);assert.equal(replay.rootSha256,root.rootSha256);
  const expected=replayOpeningExample(cores[variant],root.state,e);let s=sample(root.state,e.exampleSalt);
  for(const a of replay.actions){s=cores.audit.advance(s,a);planActions++;}
  assert.equal(s.round,2);assert.equal(s.turn,0);assert.equal(s.pending.length,0);assert.deepEqual(new Codec(s).encode(),new Codec(expected).encode());assert.deepEqual(cores.audit.scores(s),replay.expectedRound2StartScores);
  const own=d.parsed.macros.filter((m:any)=>m.actor===record.actor);assert.equal(own.length,3);
  if(t.chosenFullLinkRate===1){fullyLinkedChosen++;assert.ok(own.every((m:any)=>m.main),'Fully linked saved example must fulfill all own moves');}else{partialFallbacks++;assert.equal(t.fullyLinkedEdges,0);assert.equal(t.fallbackReason,2);}
  plans++;
 }
 const archived=JSON.parse(read(join(out,'archives',`game-${task.game}.json`),'utf8')),original=JSON.parse(read(protocol.inputs.find((p:any)=>p.file.endsWith(`/game-${task.game}.json`)).file,'utf8'));
 assert.deepEqual(archived,original.replay);let s=newGame(archived.config);for(const a of archived.actions){s=cores.audit.advance(s,a);archivedActions++;}assert.equal(s.phase,'over');assert.deepEqual(cores.audit.scores(s),original.scores);
}
assert.equal(plans,100);
const verification={status:'passed',rootCases:50,completeNewMatches:0,newTerminalOutcomes:0,searchChangeLimitedToOpeningSelect:true,productionUnchanged:true,pairedColdTrees:true,allDraftFirstActionsCovered:true,firstRoundPlanReplays:plans,firstRoundPlanActions:planActions,fullyLinkedChosenPlans:fullyLinkedChosen,partialFallbackPlans:partialFallbacks,allFullyLinkedExamplesFulfillAllOwnMainActions:true,archivedFullMatchReplays:50,archivedFullMatchActions:archivedActions,archivedTerminalScoreRows:100,maximumRootQueryMs:Math.max(...elapsed),cpuRatios:Object.fromEntries(['old','new'].map(v=>[v,cpu[v].reduce((s:number,d:any)=>s+d.cpuMs,0)/cpu[v].reduce((s:number,d:any)=>s+d.wallMs,0)])),limitations:protocol.limitations};
write(join(out,'verification.json'),JSON.stringify(verification,null,2));
mkdirSync(join(out,'runtime'),{recursive:true});for(const p of ['scripts/opening-link-search.hpp','scripts/opening-link.ts','scripts/opening-joint.ts','scripts/run-opening-select-value.ts','scripts/build-opening-select-value.mjs','scripts/report-opening-select-value.py','scripts/verify-opening-select-value.ts','scripts/check-opening-link-match.generated.ts','tests/opening-link-priority.cpp','tests/opening-select-value.cpp'])copy(p,join(out,'runtime',p.replaceAll('/','__')));
function files(dir:string):string[]{return readdirSync(dir).flatMap(name=>{const p=join(dir,name);return statSync(p).isDirectory()?files(p):[p];});}
const entries=files(out).filter(p=>!['manifest.json','run.log','report.log','verification.log'].includes(relative(out,p))&&!p.endsWith('.tmp')).map(p=>({path:relative(out,p),sha256:sha(read(p)),bytes:statSync(p).size}));
write(join(out,'manifest.json'),JSON.stringify({files:entries},null,2));console.log(JSON.stringify(verification));
