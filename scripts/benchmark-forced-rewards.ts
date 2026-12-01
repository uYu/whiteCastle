import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {spawn} from 'node:child_process';
import {instantiateCore,decodeAction} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import type {Game,Action} from '../src/game/types.ts';
import {uniformDecision} from './uct-uniform.ts';
import {macroTrace} from './macro-mcts.ts';

const root=resolve('outputs/mcts-forced-rewards-20261114');
const parent=resolve('outputs/mcts-optimized-vs-yesterday-20261113-10s');
const checks=JSON.parse(readFileSync(join(root,'checks.json'),'utf8'));
const budgetMs=10000,sampleIds=checks.sampleGameIds as number[];
const bytes={before:readFileSync(join(parent,'match/cores/new.wasm')),
  after:readFileSync(join(root,'candidate.wasm'))};
const rules=await instantiateCore(bytes.before);
const db=new DatabaseSync(join(parent,'match/run.sqlite3'),{readOnly:true});
const fixtures=[];
for(const game of sampleIds) {
  const row=db.prepare('SELECT payload FROM games WHERE game=?').get(game) as any;
  const g=JSON.parse(inflateSync(row.payload).toString());
  const macro=g.macros[game%g.macros.length];let state=newGame(g.replay.config),prefix=0;
  while(state.steps<macro.startStep)state=rules.advance(state,g.replay.actions[prefix++]);
  assert.equal(state.steps,macro.startStep);assert.equal(state.phase,'turn');
  fixtures.push({game,seed:g.seed,macro,state,prefix});
}
db.close();
const rows:any[]=[];
let guard:ReturnType<typeof spawn>|undefined;
if(process.platform==='darwin')guard=spawn('/usr/bin/caffeinate',['-i','-w',String(process.pid)],{stdio:'ignore'});
try {
  for(const [index,fixture] of fixtures.entries()) {
    const versions=index%2?['after','before'] as const:['before','after'] as const;
    const row:any={game:fixture.game,seed:fixture.seed,startStep:fixture.state.steps,
      prefixActionCount:fixture.prefix,round:fixture.state.round,turn:fixture.state.turn,
      actor:fixture.state.actor,order:versions,budgetMs};
    for(const version of versions) {
      const core=await instantiateCore(bytes[version]);
      // Same bounded planner warm-up, with no MCTS tree/cache carried in.
      core.run(fixture.state,15);
      let s=fixture.state,calls=0,coreMs=0,iterations=0,rollouts=0,nodes=0,rolloutSteps=0;
      let cacheHits=0,maxMemoryBytes=0,maxTreeNodes=0,exactStops=0;
      const actions:Action[]=[];const started=performance.now();
      while(s.phase!=='over'&&s.turn===fixture.state.turn&&s.round===fixture.state.round) {
        assert.ok(calls<80,'The whole dice action must finish');
        const decision=uniformDecision(core,s,budgetMs);macroTrace(core,s);
        assert.ok(rules.actions(s).some(a=>JSON.stringify(a)===JSON.stringify(decision.action)));
        const next=core.advance(s,decision.action);assert.deepEqual(next,rules.advance(s,decision.action));
        iterations+=decision.iterations;rollouts+=decision.rollouts;nodes+=decision.nodes;
        rolloutSteps+=decision.rolloutSteps;coreMs+=decision.elapsedMs;cacheHits+=decision.cacheHit?1:0;
        maxTreeNodes=Math.max(maxTreeNodes,decision.treeNodes);exactStops+=decision.exactStop?1:0;
        maxMemoryBytes=Math.max(maxMemoryBytes,core.exports.memory.buffer.byteLength);
        actions.push(decision.action);calls++;s=next;
      }
      const wallMs=performance.now()-started;
      assert.ok(coreMs<=budgetMs+30,'Linked choices must share the whole-action budget');
      row[version]={calls,coreMs,wallMs,iterations,rollouts,nodes,rolloutSteps,cacheHits,
        maxMemoryBytes,maxTreeNodes,exactStops,actions,afterScores:rules.scores(s)};
      console.log(JSON.stringify({game:row.game,version,round:row.round,turn:row.turn,
        calls,coreMs:Number(coreMs.toFixed(2)),iterations,memoryMiB:Number((maxMemoryBytes/1048576).toFixed(1))}));
    }
    row.throughputRatio=(row.after.iterations/row.after.coreMs)/(row.before.iterations/row.before.coreMs);
    row.iterationRatio=row.after.iterations/row.before.iterations;
    rows.push(row);
    const output={status:rows.length===fixtures.length?'complete':'running',generatedAt:new Date().toISOString(),
      build:checks.build,budgetMs,completed:rows.length,planned:fixtures.length,sampleGameIds:sampleIds,rows,
      method:'Same 10 archived positions; alternating AB/BA; one process, sequential real wall-clock whole-action budgets; identical bounded warm-up and fresh MCTS core per position/version; linked choices share remaining time. Search graph and rollout policy change: throughput is not a same-policy equal-work speedup or a strength result.'};
    writeFileSync(join(root,'performance.json'),JSON.stringify(output,null,2));
    (globalThis as any).gc?.();
  }
  const sum=(version:'before'|'after',key:string)=>rows.reduce((n,r)=>n+r[version][key],0);
  const rate=(v:'before'|'after')=>1000*sum(v,'iterations')/sum(v,'coreMs');
  const logs=rows.map(r=>Math.log(r.throughputRatio)),logMean=logs.reduce((a,b)=>a+b,0)/logs.length;
  const logSE=Math.sqrt(logs.reduce((n,x)=>n+(x-logMean)**2,0)/(logs.length-1)/logs.length);
  const summary={completed:rows.length,budgetMs,beforeIterations:sum('before','iterations'),
    afterIterations:sum('after','iterations'),beforeIterationsPerSecond:rate('before'),
    afterIterationsPerSecond:rate('after'),aggregateThroughputRatio:rate('after')/rate('before'),
    geometricMeanPositionRatio:Math.exp(rows.reduce((n,r)=>n+Math.log(r.throughputRatio),0)/rows.length),
    positionGeometricApproxCI95:[Math.exp(logMean-2.262*logSE),Math.exp(logMean+2.262*logSE)],
    fasterPositions:rows.filter(r=>r.throughputRatio>1).length,
    maximumCoreMs:Math.max(...rows.flatMap(r=>[r.before.coreMs,r.after.coreMs])),
    maximumMemoryMiB:Object.fromEntries(['before','after'].map(v=>[v,Math.max(...rows.map(r=>r[v].maxMemoryBytes))/1048576]))};
  const report=JSON.parse(readFileSync(join(root,'performance.json'),'utf8'));report.summary=summary;
  writeFileSync(join(root,'performance.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(summary,null,2));
} finally {guard?.kill();}
