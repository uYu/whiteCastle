// Ten partial opening branches: five archived seeds x two controllers; never a complete new game.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {instantiateCore,Codec} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import type {Game,Action,Save} from '../src/game/types.ts';
import {chooseOpening as chooseV1,replayOpeningExample} from './opening-joint.ts';
import {chooseOpeningLink as chooseOpening} from './opening-link.ts';
const out=resolve(process.argv[2]??'outputs/opening-link-first-20261117'),old=resolve('outputs/main-action-match-20261116');
const build=JSON.parse(read(join(out,'build.json'),'utf8')),bytes=read(join(out,'core.wasm')),baseline=read('outputs/opening-joint-20261117/core.wasm'),referenceBytes=read(join(old,'after.wasm'));
const sha=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex');
assert.equal(sha(bytes),build.wasmSha256);assert.equal(sha(baseline),build.controlV1WasmSha256);
assert.equal(JSON.parse(read(join(out,'checks.json'),'utf8')).fullRoundStatefulRulesParity,true);
for(const dir of ['archives','branches','replays','roots'])mkdirSync(join(out,dir),{recursive:true});
const seeds=[41600,41601,41602,41603,41604];
const protocol={seeds,completeNewGames:0,partialBranches:10,variants:['baseline','joint'],diceBudgetMs:5000,
  labels:{baseline:'无衔接约束的v1联合搜索',joint:'衔接优先v2'},
  controllers:'Both seats use independent instances of the same variant; stop after round1 garden settlement, before any round2 dice.',
  variantOrder:'alternate v1/v2 execution order by seed',baselineSha256:sha(baseline),jointSha256:sha(bytes),rulesSha256:sha(referenceBytes),
  currentActionConstraint:'During an unfinished dice action, any known public main-action prefix is mandatory eligibility; terminal reward and visits cannot override it. After personnel progress in that action, eligibility is released.',
  setupAndFutureObjective:'Each actor separately maximises first-round main-action linkage coverage. Prefer candidates whose every observed continuation is fully linked; then compare linkage coverage and terminal profit among qualified candidates, without adding point bonuses.',
  proofScope:'Public-prefix certificates are replayed C++ legal paths. Complete-round feasibility is empirical over observed sampled continuations, not a guarantee over unseen opponent/reveal branches.',
  absence:'Bounded generic certificate search supplements planTurn. No certificate found, unresolved budget, and an expired-budget immediate-main fallback are logged separately, never labelled impossible without proof.',
  caches:'Only certified prefixes, already-completed main actions and setup chains may be reused before a main action is fulfilled. Reveals replan with the same remaining macro budget and objective.',
  fairness:'Real clock, same 5s per complete action, sequential searches, same old boards. Extra certificate work consumes the existing allowance; no extra time for linked choices. Default production is unchanged.'};
if(existsSync(join(out,'protocol.json')))assert.deepEqual(JSON.parse(read(join(out,'protocol.json'),'utf8')),protocol);else write(join(out,'protocol.json'),JSON.stringify(protocol,null,2));
const reference=await instantiateCore(referenceBytes),rules=await instantiateCore(bytes);
const res=['food','iron','pearl','coin','seal'] as const;
function snapshot(s:Game,actor:number){const p=s.players[actor];return {resources:res.map(r=>p[r]),people:[p.courtiers.length,p.warriors.length,p.gardeners.length],floors:p.courtiers.reduce((n,c)=>n+c.floor,0),point:p.point,influence:p.influence,card:p.card.id,lanterns:p.lanterns.length,favors:s.daimyo.taken.filter(x=>x===actor).length};}
function startMacro(s:Game,step:number){return {actor:s.actor,turn:s.turn,startStep:step,start:snapshot(s,s.actor),gain:res.map(()=>0),actions:[] as Action[],descriptions:[] as string[],end:null as any,main:false,resource:false,category:''};}
function finishMacro(m:ReturnType<typeof startMacro>,s:Game){m.end=snapshot(s,m.actor);m.main=m.end.people.some((v:number,i:number)=>v>m.start.people[i])||m.end.floors>m.start.floors;const other=m.end.point>m.start.point||m.end.influence>m.start.influence||m.end.card!==m.start.card||m.end.lanterns>m.start.lanterns||m.end.favors>m.start.favors;m.resource=!m.main&&!other&&m.gain.some(v=>v>0);m.category=m.main?'主行动':m.resource?'只拿资源':other?'其他进展':'无上述进展';return m;}
function parseOpening(config:Save['config'],actions:Action[]){
  let s=newGame(config),setup:Game|null=null,macro:ReturnType<typeof startMacro>|null=null;const macros:any[]=[],drafts:any[]=[];
  for(let i=0;i<actions.length;i++){
    const a=actions[i];if(!setup&&s.phase==='turn'){setup=s;}
    if(a.type==='draft')drafts.push({actor:s.actor,card:s.starts[a.index],step:i});
    if(!macro&&s.phase==='turn')macro=startMacro(s,i);
    const before=macro?snapshot(s,macro.actor):null,n=reference.advance(s,a);assert.deepEqual(n,rules.advance(s,a));
    if(macro){macro.actions.push(a);macro.descriptions.push(formatAction(s,a).label);const after=snapshot(n,macro.actor);res.forEach((_,j)=>macro!.gain[j]+=Math.max(0,after.resources[j]-before!.resources[j]));if(n.turn!==macro.turn||n.phase==='round'){macros.push(finishMacro(macro,n));macro=null;}}
    s=n;
  }
  assert.equal(s.round,2);assert.equal(s.turn,0);assert.equal(s.phase,'turn');assert.equal(s.pending.length,0);assert.equal(macros.length,6);assert.ok(setup);
  return {setupState:setup,drafts,macros,endState:s,scores:reference.scores(s)};
}
const originals=[];
for(let i=0;i<seeds.length;i++){
  const save:Save=JSON.parse(read(join(old,'replays',`game-${i*2+1}.json`),'utf8'));assert.equal(save.config.seed,seeds[i]);
  let s=newGame(save.config);const actions:Action[]=[];
  for(const a of save.actions){actions.push(a);s=reference.advance(s,a);if(s.round>1)break;}
  const archived={seed:seeds[i],originalGame:i*2+1,config:save.config,actions,...parseOpening(save.config,actions)};
  write(join(out,'archives',`seed-${seeds[i]}.json`),JSON.stringify(archived,null,2));
  write(join(out,'roots',`seed-${seeds[i]}.json`),JSON.stringify(newGame(save.config)));
  originals.push(archived);
}
const completed:any[]=[];
for(const original of originals){
  const order=original.seed%2===0?['baseline','joint']:['joint','baseline'];
  for(const variant of order){
    const target=join(out,'branches',`${variant}-${original.seed}.json`);
    if(existsSync(target)){const saved=JSON.parse(read(target,'utf8'));assert.equal(saved.jointSha256,build.wasmSha256);completed.push(saved);continue;}
    const cores=await Promise.all([0,1].map(()=>instantiateCore(variant==='joint'?bytes:baseline)));
    let state=newGame(original.config);const actions:Action[]=[],timings:any[]=[],examples:any[]=[];const started=performance.now();
    while(state.round===1){
      assert.ok(actions.length<500);let action:Action;
      const before=state;
      if(state.phase==='round')action={type:'next'};
      else{
        const cpu=process.cpuUsage(),begin=performance.now();
        const decision=variant==='joint'?chooseOpening(cores[state.actor],state):chooseV1(cores[state.actor],state);
        const wallMs=performance.now()-begin,used=process.cpuUsage(cpu);action=decision.action;
        timings.push({step:actions.length,actor:state.actor,turn:state.turn,phase:state.phase,...decision,wallMs,cpuMs:(used.user+used.system)/1000});
        if(variant==='joint'){
          const d=decision as ReturnType<typeof chooseOpening>;
          assert.ok(d.diagnostics.spentAfter<=5050);
          if(d.diagnostics.root>=0&&d.candidates[d.diagnostics.chosen].example.length&&(state.phase==='draft'||state.phase==='turn')){
            const candidate=d.candidates[d.diagnostics.chosen],end=replayOpeningExample(cores[state.actor],state,candidate);
            const expectedPlaces=state.phase==='draft'?6:6-state.turn;assert.equal(candidate.example.filter(a=>a.type==='place').length,expectedPlaces);
            examples.push({step:actions.length,actor:state.actor,turn:state.turn,phase:state.phase,candidate:candidate.index,salt:candidate.exampleSalt,actions:candidate.example,openingScores:candidate.openingScores,endState:end});
          }
        }
      }
      assert.ok(reference.actions(before).some(a=>JSON.stringify(a)===JSON.stringify(action)));
      const next=reference.advance(before,action);assert.deepEqual(next,rules.advance(before,action));state=next;actions.push(action);
      await new Promise<void>(done=>setImmediate(done));
    }
    const parsed=parseOpening(original.config,actions);assert.deepEqual(parsed.endState,state);
    const save:Save={version:1,rulesVersion:2,config:original.config,actions};const replay=`replays/${variant}-${original.seed}.json`;write(join(out,replay),JSON.stringify(save,null,2));
    const record={seed:original.seed,variant,config:original.config,jointSha256:build.wasmSha256,baselineSha256:sha(baseline),initialInputSha256:sha(JSON.stringify(new Codec(newGame(original.config)).encode())),...parsed,actions,timings,examples,replay,elapsedMs:performance.now()-started,newCompleteGames:0};
    write(target,JSON.stringify(record,null,2));completed.push(record);
    write(join(out,'progress.json'),JSON.stringify({completed:completed.length,planned:10,cases:completed.map(c=>({seed:c.seed,variant:c.variant,scores:c.scores,main:c.macros.filter((m:any)=>m.main).length}))},null,2));
    console.log(JSON.stringify({completed:completed.length,total:10,seed:original.seed,variant,main:parsed.macros.filter((m:any)=>m.main).length,resource:parsed.macros.filter((m:any)=>m.resource).length,scores:parsed.scores.map(row=>row.reduce((n,x)=>n+x,0)),elapsedMs:Math.round(record.elapsedMs)}));
  }
}
