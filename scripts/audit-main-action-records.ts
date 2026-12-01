// Existing ten-game archives only. No choose/search/rollout is executed.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,copyFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {Codec,Reader,encodeAction,instantiateCore,CAP} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import type {Game} from '../src/game/types.ts';
const source=resolve('outputs/main-action-match-20261116'),out=resolve('outputs/main-action-record-audit-20261116');
const bank=JSON.parse(read(join(source,'opening-analysis.json'),'utf8'));
const archivedManifest:Record<string,string>=JSON.parse(read(join(source,'manifest.json'),'utf8'));
const build=JSON.parse(read(join(out,'build.json'),'utf8'));
const sha=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
for(const [path,expected] of Object.entries(archivedManifest))assert.equal(sha(read(join(source,path))),expected,`Original archive changed: ${path}`);
const noClock=()=>{throw Error('Search clock called during replay-only audit');};
const diagBytes=read(join(out,'diagnostic.wasm'));
assert.equal(sha(diagBytes),build.diagnosticWasmSha256);
const [diag,before,after]=await Promise.all([
  instantiateCore(diagBytes,noClock),instantiateCore(read(join(source,'before.wasm')),noClock),instantiateCore(read(join(source,'after.wasm')),noClock),
]);
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const records:any[]=[],games:any[]=[],calls:any[]=[];let transitions=0;
mkdirSync(join(out,'replays'),{recursive:true});
let rejectTested=false;
for(const archived of bank.games){
  const raw=JSON.parse(read(join(source,'games',`game-${archived.number}.json`),'utf8'));
  const save=JSON.parse(read(join(source,archived.replay),'utf8'));
  const times=new Map<number,any>(raw.timings.map((t:any)=>[t.step,t]));
  const starts=new Map<number,any>(archived.macros.map((m:any)=>[m.startStep,m]));
  const roots=new Map<string,any>();
  let s:Game=newGame(save.config);
  for(let step=0;step<save.actions.length;step++){
    const macro=starts.get(step);
    if(macro){
      if(!rejectTested){assert.throws(()=>diag.run(s,3),/拒绝操作（-8）/);rejectTested=true;}
      const input=new Codec(s).encode();input.push(macro.actions.length,...macro.actions.flatMap(encodeAction));assert.ok(input.length<=CAP);
      new Float64Array(diag.exports.memory.buffer,diag.exports.input_ptr(),input.length).set(input);
      const length=diag.exports.run(51,input.length,1);assert.ok(length>0&&length<=CAP);
      const r=new Reader(new Float64Array(diag.exports.memory.buffer,diag.exports.output_ptr(),length).slice());
      assert.equal(r.n(),1);const actualMain=!!r.n(),publicMain=!!r.n(),hasReveal=!!r.n(),firstMain=r.n(),firstReveal=r.n();
      const initialSignature=Array.from({length:4},()=>r.n()),finalSignature=Array.from({length:4},()=>r.n());
      const count=r.n();assert.equal(count,macro.actions.length);
      const steps=Array.from({length:count},()=>({actualMain:!!r.n(),publicMain:!!r.n(),known:!!r.n(),phase:r.n()}));
      assert.equal(r.index,r.values.length);assert.equal(actualMain,macro.main);
      assert.ok(!publicMain||actualMain);
      const t=times.get(step);assert.ok(t);assert.equal(t.phase,'turn');
      const d=t.diagnostics;
      // This is a source/control-flow inference, not a recorded runtime hit counter.
      const finalPreferenceCallInferred=d.cacheHit===0&&d.candidates>0&&d.worlds>0&&d.active>0&&d.reason!==5;
      const record={game:archived.number,seed:archived.seed,actor:macro.actor,version:macro.version,round:macro.round,turn:macro.turn,
        startStep:step,endStep:macro.endStep,category:macro.category,actualMain,publicMain,hasReveal,firstMain,firstReveal,
        initialSignature,finalSignature,steps,descriptions:macro.descriptions,diagnostics:d,finalPreferenceCallInferred,
        bestMainScoreGap:null,reasonForNoSwitch:'not identifiable from retained log fields'};
      records.push(record);roots.set(`${macro.round}/${macro.turn}/${macro.actor}`,record);
    }
    const t=times.get(step);
    if(t&&t.version==='after'&&t.kind==='dice'){
      const root=roots.get(`${s.round}/${s.turn}/${s.actor}`);assert.ok(root);
      const offset=step-root.startStep,alreadyMain=offset>0&&root.steps[offset-1].actualMain;
      const d=t.diagnostics;
      const inferred=d.cacheHit===0&&d.candidates>0&&d.worlds>0&&d.active>0&&d.reason!==5;
      calls.push({game:archived.number,step,round:s.round,turn:s.turn,phase:s.phase,alreadyMain,diagnostics:d,
        finalPreferenceCallInferred:inferred,firstMacroCall:offset===0});
    }
    assert.deepEqual(before.actions(s),after.actions(s));
    const n=before.advance(s,save.actions[step]);assert.deepEqual(n,after.advance(s,save.actions[step]));s=n;transitions++;
  }
  const scores=after.scores(s);assert.deepEqual(scores,before.scores(s));assert.equal(s.phase,'over');
  assert.deepEqual(scores,raw.breakdown.map((p:any)=>labels.map(k=>p[k])));
  copyFileSync(join(source,archived.replay),join(out,archived.replay));
  games.push({number:archived.number,seed:archived.seed,currentSeat:archived.currentSeat,replay:archived.replay,players:archived.players});
}
const newer=records.filter(r=>r.version==='after'),opening=newer.filter(r=>r.round===1);
assert.equal(newer.length,90);assert.equal(opening.length,30);
assert.ok(opening.every(r=>r.finalPreferenceCallInferred));
const observedKeys=[...new Set(bank.games.flatMap((g:any)=>{
  const raw=JSON.parse(read(join(source,'games',`game-${g.number}.json`),'utf8'));
  return raw.timings.filter((t:any)=>t.version==='after').flatMap((t:any)=>Object.keys(t.diagnostics));
}))];
const missingFields=['numericBestMean','bestEligibleMainMean','activeMainCandidateCount','numericBestIndex','preferredIndex','preferenceGuardReason','pairedSamplesPerCandidate'];
const summary={newGames:0,newSearches:0,newRollouts:0,newTraining:0,oldGames:10,transitions,originalArchiveUnchanged:true,
  newVersionDiceCalls:calls.length,cacheReturns:calls.filter(c=>c.diagnostics.cacheHit).length,
  exactTerminalReturns:calls.filter(c=>c.diagnostics.reason===5).length,
  soleActionReturns:calls.filter(c=>!c.diagnostics.cacheHit&&!c.diagnostics.candidates).length,
  finalPreferenceCallsInferred:calls.filter(c=>c.finalPreferenceCallInferred).length,
  opening:{roots:opening.length,callsInferred:opening.filter(r=>r.finalPreferenceCallInferred).length,
    minimumWorlds:Math.min(...opening.map(r=>r.diagnostics.worlds)),maximumWorlds:Math.max(...opening.map(r=>r.diagnostics.worlds)),
    actualMain:opening.filter(r=>r.actualMain).length,publicMain:opening.filter(r=>r.publicMain).length,
    mainOnlyAfterReveal:opening.filter(r=>r.actualMain&&!r.publicMain).length,
    resource:opening.filter(r=>r.category==='只拿资源').length,otherNoMain:opening.filter(r=>!r.actualMain&&r.category!=='只拿资源').length},
  openingNoMain:opening.filter(r=>!r.actualMain).map(r=>({game:r.game,turn:r.turn,category:r.category,worlds:r.diagnostics.worlds,active:r.diagnostics.active,descriptions:r.descriptions,bestMainScoreGap:null})),
  observedDiagnosticKeys:observedKeys,missingDiagnosticFields:missingFields,
  inferenceLimits:'Callsite entry is inferred from archived source plus diagnostics; candidate scores, flags and before/after indices were not retained. No historical threshold sweep or hit count can be reconstructed.',
  productionBytesUnchanged:sha(read('src/game/wasm/white-castle.wasm'))===bank.protocol.currentSha256,
};
assert.ok(summary.productionBytesUnchanged);
write(join(out,'analysis.json'),JSON.stringify({summary,records,calls,games,build},null,2));
copyFileSync(join(source,'game-scores.csv'),join(out,'game-scores.csv'));
console.log(JSON.stringify(summary));
