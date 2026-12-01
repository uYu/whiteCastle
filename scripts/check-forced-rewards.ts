import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {instantiateCore,decodeAction} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import type {Game,Action} from '../src/game/types.ts';
import {uniformDecision} from './uct-uniform.ts';
import {macroTrace} from './macro-mcts.ts';

const root=resolve('outputs/mcts-forced-rewards-20261114');
const parent=resolve('outputs/mcts-optimized-vs-yesterday-20261113-10s');
const build=JSON.parse(readFileSync(join(root,'build.json'),'utf8'));
for(const [file,hash] of [[join(root,'candidate.cpp'),build.sourceSha256],
  [join(root,'candidate.wasm'),build.wasmSha256],
  [join(parent,'match/cores/new.cpp'),build.parentSourceSha256],
  [join(parent,'match/cores/new.wasm'),build.parentWasmSha256]]) {
  assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),hash);
}
const binary=join(tmpdir(),'whitecastle-forced-reward-check');
const flags=['-std=c++20','-O1','-Wall','-Wextra','-Wpedantic','-Werror'];
if(process.platform==='darwin') {
  const sdk=spawnSync('xcrun',['--show-sdk-path'],{encoding:'utf8'});assert.equal(sdk.status,0);
  flags.push('-isystem',join(sdk.stdout.trim(),'usr/include/c++/v1'));
}
const compile=spawnSync(process.env.CXX??'c++',[...flags,'tests/forced-reward-search.cpp','-o',binary],{encoding:'utf8'});
assert.equal(compile.status,0,compile.stderr);
const native=spawnSync(binary,[],{encoding:'utf8'});assert.equal(native.status,0,native.stderr);
const nativeChecks=JSON.parse(native.stdout);
const before=await instantiateCore(readFileSync(join(parent,'match/cores/new.wasm')));
const after=await instantiateCore(readFileSync(join(root,'candidate.wasm')));
const db=new DatabaseSync(join(parent,'match/run.sqlite3'),{readOnly:true});
const games=db.prepare('SELECT payload FROM games ORDER BY game').all().map((r:any)=>JSON.parse(inflateSync(r.payload).toString()));db.close();
const sampleIds=[1,2,13,14,25,26,37,38,49,50];
const selected=new Set(sampleIds);
let transitions=0,checkedTransitions=0,scoreComponents=0,groupStates=0,lanternStates=0;
let collapsibleStates=0,collapsibleLanternStates=0,collapsedPrimitiveSteps=0,rawChoices=0,canonicalChoices=0;
let freeBirdStates=0,freeBirdPrimitiveSteps=0,paidBirdStates=0;
const examples:any[]=[],reasons:Record<string,number>={};
const probes:{game:number,startStep:number,state:Game}[]=[];
const filtered=(s:Game)=>{const r=after.run(s,21).reader;const collapsible=!!r.n();
  const actions=Array.from({length:r.n()},()=>decodeAction(r));assert.equal(r.index,r.values.length);return {collapsible,actions};};
for(const g of games) {
  let s=newGame(g.replay.config);
  const probeStep=selected.has(g.game)?g.macros[g.game%g.macros.length].startStep:-1;
  for(const a of g.replay.actions as Action[]) {
    if(s.steps===probeStep)probes.push({game:g.game,startStep:s.steps,state:s});
    const task=s.pending[0];
    if(s.phase==='resolve'&&task?.kind==='influence') {
      const raw=after.actions(s),pay=raw.find(a=>a.type==='pay');
      // Isolate the step: completing the real effect can normalize later
      // seal income, which must not be mistaken for the current step's cost.
      const isolated=structuredClone(s);
      isolated.pending=[{kind:'influence',n:2},{kind:'resource',n:1}];
      const free=pay&&after.advance(isolated,pay).players[s.actor].seal===s.players[s.actor].seal;
      const search=filtered(s);
      if(free) {
        freeBirdStates++;assert.ok(search.actions.every(a=>a.type!=='stop'));
        assert.deepEqual(search.actions,raw.filter(a=>a.type!=='stop'));
        const r=after.run(s,22).reader;const path=Array.from({length:r.n()},()=>decodeAction(r));
        assert.equal(r.n(),path.length);assert.ok(path.length>0);
        let old=s,next=s;
        for(const move of path) {old=before.advance(old,move);next=after.advance(next,move);assert.deepEqual(next,old);}
        freeBirdPrimitiveSteps+=path.length;
      } else {paidBirdStates++;assert.deepEqual(search.actions,raw);}
    }
    if(s.phase==='resolve'&&task?.kind==='group') {
      groupStates++;const lantern=task.label?.includes('灯笼')??false;if(lantern)lanternStates++;
      const search=filtered(s);
      if(search.collapsible) {
        collapsibleStates++;if(lantern)collapsibleLanternStates++;
        const raw=after.actions(s);const count=raw.filter(a=>a.type==='choose').length;
        assert.equal(search.actions.filter(a=>a.type==='choose').length,1);
        assert.ok(search.actions.every(a=>a.type!=='stop'));
        assert.deepEqual(search.actions.filter(a=>a.type==='trade'),raw.filter(a=>a.type==='trade'));
        rawChoices+=count;canonicalChoices++;
        const r=after.run(s,22).reader;
        const path=Array.from({length:r.n()},()=>decodeAction(r));assert.equal(r.n(),path.length);
        assert.equal(r.index,r.values.length);collapsedPrimitiveSteps+=path.length;
        let old=s,next=s;
        for(const move of path) {
          assert.ok(before.actions(old).some(a=>JSON.stringify(a)===JSON.stringify(move)));
          old=before.advance(old,move);next=after.advance(next,move);assert.deepEqual(old,next);
        }
        if(examples.length<12&&count>=2)examples.push({game:g.game,step:s.steps,round:s.round,
          lantern,effects:task.effects,legalCollectionChoices:count,searchCollectionChoices:1,
          legalExchanges:raw.filter(a=>a.type==='trade').length,primitivePath:path});
      } else if(lantern) {
        const key=task.effects.some(e=>e.kind==='gain'&&e.resource==='seal'&&e.n>0)?'印章收入影响兑换时机'
          :task.effects.some(e=>e.kind!=='gain')?'包含真实选择或人物行动':'容量边界';
        reasons[key]=(reasons[key]??0)+1;
      }
    }
    const next=after.advance(s,a);
    if(selected.has(g.game)) {
      assert.deepEqual(after.actions(s),before.actions(s));
      assert.deepEqual(next,before.advance(s,a));checkedTransitions++;
    }
    s=next;transitions++;
  }
  assert.equal(s.phase,'over');assert.deepEqual(after.scores(s),g.scores);
  if(selected.has(g.game)){assert.deepEqual(before.scores(s),g.scores);scoreComponents+=14;}
}
// Exercise real search and its linked-action cache, not just stored moves.
// The short budget checks accounting/legality; it measures no playing strength.
const searchChecks=[];
for(const probe of probes) {
  const core=await instantiateCore(readFileSync(join(root,'candidate.wasm')));
  let s=probe.state,calls=0,cacheHits=0,coreMs=0,iterations=0;
  const actions:Action[]=[],budgetMs=200;
  while(s.phase!=='over'&&s.turn===probe.state.turn&&s.round===probe.state.round) {
    assert.ok(calls<60,'Linked chain must finish');
    const decision=uniformDecision(core,s,budgetMs);
    macroTrace(core,s); // Also asserts every stored macro prefix is valid.
    assert.ok(before.actions(s).some(a=>JSON.stringify(a)===JSON.stringify(decision.action)));
    const next=core.advance(s,decision.action);
    assert.deepEqual(next,before.advance(s,decision.action));
    coreMs+=decision.elapsedMs;iterations+=decision.iterations;
    cacheHits+=decision.cacheHit?1:0;calls++;actions.push(decision.action);s=next;
  }
  assert.ok(coreMs<=budgetMs+5,`Shared budget exceeded: ${coreMs}`);
  searchChecks.push({game:probe.game,startStep:probe.startStep,budgetMs,coreMs,calls,cacheHits,iterations,actions});
}
assert.equal(searchChecks.length,10);
const result={generatedAt:new Date().toISOString(),build,nativeChecks,
  archiveGames:games.length,replayedPrimitiveTransitions:transitions,
  identicalPrimitiveTransitionChecks:checkedTransitions,scoreComponentsCheckedWithBothCores:scoreComponents,
  sampleGameIds:sampleIds,groupStates,lanternStates,collapsibleStates,collapsibleLanternStates,
  rawCollectionChoicesAtCollapsibleStates:rawChoices,canonicalCollectionChoicesAtTheseStates:canonicalChoices,
  checkedCollapsedPrimitiveSteps:collapsedPrimitiveSteps,explicitLanternReasons:reasons,examples,
  freeBirdStates,freeBirdPrimitiveSteps,paidBirdStates,
  searchChecks,
  method:'Archive audit only, no new strength match. All 50 full archives and scores retained in parent match/run.sqlite3. Fixed 10 games verified with both frozen and candidate C++ cores, all intermediate states and legal actions identical.',
  games:games.map(g=>({game:g.game,seed:g.seed,newSeat:g.newSeat,scores:g.scores,totals:g.totals,
    replaySource:'../mcts-optimized-vs-yesterday-20261113-10s/match/run.sqlite3',replayGame:g.game}))};
writeFileSync(join(root,'checks.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify({...result,build:undefined,examples:undefined,games:undefined,
  searchChecks:{wholeDiceActions:searchChecks.length,calls:searchChecks.reduce((n,x)=>n+x.calls,0),
    maximumCoreMs:Math.max(...searchChecks.map(x=>x.coreMs)),sharedBudgetMs:200}},null,2));
