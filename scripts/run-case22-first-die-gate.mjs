import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {instantiateCore,decodeAction} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {chooseOpeningLink} from './opening-link.ts';

const out='outputs/first-die-match-20261119/gate', base='outputs/opening-select-value-20261118';
const json=path=>JSON.parse(readFileSync(path));
const sha=x=>createHash('sha256').update(x).digest('hex');
const bytes=path=>readFileSync(path);
const rulesBytes=bytes('outputs/opening-prefix-paired-20261118/probe.wasm'), agentBytes=bytes(base+'/cores/new.wasm'), defaultBytes=bytes('outputs/opening-link-match-20261117-10s/cores/old.wasm');
mkdirSync(out,{recursive:true});
// Prime the same macro context as a normal first die. Forcing its placement skips
// only the decision at that node. All subsequent choices retain the shared clock.
const parent=readFileSync(base+'/cores/new.cpp','utf8');
assert.equal(sha(parent),json(base+'/build.json').builds.find(b=>b.name==='new').sourceSha256);
const init=parent.replace('op != 6 && op != 7','op != 6 && op != 7 && op != 10').replace('} else if(op==6) {',` } else if(op==10) {
    if(s.phase!=Turn || s.round!=1) return -4;
    openingTree={}; openingCache={};
    openingTree.seed=s.seed; openingTree.perspective=s.actor;
    openingCache.round=s.round; openingCache.turn=s.turn; openingCache.actor=s.actor;
    openingCache.difficulty=difficulty; openingCache.diceStarted=true;
    openingCache.mainStartKnown=true; openingCache.mainStart=mainActionSignature(s,s.actor);
    put(1);
  } else if(op==6) {`);
writeFileSync(out+'/prime.cpp',init);
execFileSync('em++',[out+'/prime.cpp',...json(base+'/build.json').builds.find(b=>b.name==='new').flags,'-o',out+'/prime.wasm'],{env:{...process.env,EM_CACHE:join(tmpdir(),'whitecastle-emscripten-cache')}});
const primedBytes=bytes(out+'/prime.wasm');
function save(name,data){const path=out+'/'+name+'.json';writeFileSync(path+'.tmp',JSON.stringify(data));renameSync(path+'.tmp',path);}
const rules=await instantiateCore(rulesBytes),root=json(base+'/roots/case-22.json').state;
const case22=json('outputs/opening-prefix-paired-20261118/case-22.json'), self=case22.actor;
const original=case22.pairs.find(w=>w.salt==='archive').branches[1];
const first=original.moves.find(m=>m.actor===self).first;
const history=original.steps.slice(0,first).map(x=>x.a);
const state=history.reduce((s,a)=>rules.advance(s,a),root);
const starts={black:{type:'place',color:'black',side:'right',space:'outside1'},white:original.steps[first].a};
save('protocol',{seed:case22.seed,self,prefix:17,root,history,starts,stateHash:sha(JSON.stringify(state)),cores:[rulesBytes,agentBytes,defaultBytes,primedBytes].map(sha),budgetMs:10000,gate:'Within each opponent compare legal main action on third own turn and actual linkage, only first placement forced. Both fail autonomous linkage under both opponents: pause full matches.'});
const mask=p=>[p.courtiers.length,p.gardeners.length,p.warriors.length,p.courtiers.reduce((n,c)=>n+c.floor,0)];
for(const opp of ['fixed','default'])for(const arm of ['black','white']){
 const agent=await instantiateCore(primedBytes),foe=await instantiateCore(defaultBytes);
 assert.equal(agent.run(state,10).reader.n(),1);
 let s=state,queue=[],macro=null;
 const moves=[],actions=[],timing=[];
 while(s.round===1){
  let action,elapsed=0;
  if(!macro&&s.phase==='turn'){
   macro={actor:s.actor,turn:s.turn,before:mask(s.players[s.actor]),actions:[],labels:[],coreMs:0};
   if(s.actor===self&&moves.filter(m=>m.actor===self).length===2){const r=rules.run(s,9).reader;const truncated=r.n(),expanded=r.n();macro.reach={value:r.n()?'yes':truncated?'unknown':'no',expanded};}
  }
  if(!actions.length)action=starts[arm];
  else if(s.phase==='round')action={type:'next'};
  else if(s.actor===self||opp==='default'){
   const d=s.actor===self?chooseOpeningLink(agent,s):foe.choose(s);if(s.actor===self&&s.turn===state.turn)assert.equal(d.diagnostics.activeDice,1);action=d.action;elapsed=d.elapsedMs;
  }else{
   if(!queue.length){const r=rules.run(s,8,undefined,1).reader;queue=Array.from({length:r.n()},()=>decodeAction(r));}action=queue.shift();
  }
  const next=rules.advance(s,action);
  if(macro){
   macro.coreMs+=elapsed;macro.actions.push(action);macro.labels.push(formatAction(s,action).label);
   if(next.turn!==s.turn||next.phase==='round'||next.round!==s.round){
    macro.main=mask(next.players[macro.actor]).some((v,i)=>v>macro.before[i]);moves.push(macro);timing.push(macro.coreMs);macro=null;
   }
  }
  actions.push(action);s=next;
  if(actions.length>500)throw Error('loop');
 }
 assert.equal(moves.length,5);
 assert(Math.max(...timing)<10075,'macro time exceeded');
 const audit=await instantiateCore(bytes(base+'/cores/audit.wasm'));
 assert.deepEqual([...history,...actions].reduce((s,a)=>audit.advance(s,a),root),s);
 const scores=rules.scores(s);assert.deepEqual(scores,audit.scores(s));
 const own=moves.filter(m=>m.actor===self);
 const result={opp,arm,main:own.map(m=>m.main),reach:own[2].reach,scores,moves,actions,history};
 save(opp+'-'+arm,result);
 console.log(JSON.stringify({opp,arm,main:result.main,reach:result.reach,scores,first:own[0].labels}));
}
