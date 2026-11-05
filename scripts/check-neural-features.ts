import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame,DEFAULT_CONFIG,core as referee} from './native-runtime.ts';
import {neuralFeatures} from './value-neural-data.ts';
import type {Game} from '../src/game/types.ts';
const root=resolve(process.argv[2]),core=await instantiateCore(readFileSync(resolve(root,'extract.wasm')));
const save=JSON.parse(readFileSync(resolve(root,'historical-replays/game-33000.json'),'utf8'));let s=newGame(save.config);for(const a of save.actions){s=referee.advance(s,a);if(s.phase==='turn'&&s.turn>=2)break;}
const original=neuralFeatures(core,s).x,changed:string[]=[],excluded:string[]=[];
function check(name:string,edit:(g:Game)=>void,invariant=false){const copy=structuredClone(s);edit(copy);const actual=neuralFeatures(core,copy).x;if(invariant){assert.deepEqual(actual,original,name);excluded.push(name);}else{assert.notDeepEqual(actual,original,name);changed.push(name);}}
for(let p=0;p<2;p++)for(const r of ['food','iron','pearl','coin','seal','point'] as const)check(`player${p}.${r}`,g=>{g.players[p][r]++;});
for(let p=0;p<2;p++){
check(`player${p}.influence`,g=>{g.players[p].influence=(g.players[p].influence+1)%20;});check(`player${p}.arrival`,g=>{g.players[p].arrival++;});check(`player${p}.turns`,g=>{g.players[p].turns=(g.players[p].turns+1)%3;});
check(`player${p}.courtiers`,g=>{g.players[p].courtiers=[{floor:2,room:'room3'}];});check(`player${p}.gardeners`,g=>{g.players[p].gardeners=g.players[p].gardeners.includes(5)?[]:[5];});check(`player${p}.warriors`,g=>{g.players[p].warriors=g.players[p].warriors.length?[0,1,2,2,2]:[2];});
check(`player${p}.lanterns`,g=>{g.players[p].lanterns.push({kind:'gain',resource:'coin',n:3});});check(`player${p}.card.rows`,g=>{g.players[p].card.rows[0]={kind:'gain',resource:'iron',n:6};});check(`player${p}.card.lantern`,g=>{g.players[p].card.lantern={kind:'influence',n:4};});}
check('round',g=>{g.round=g.round===3?2:3;});check('actor',g=>{g.actor=1-g.actor;});check('turn',g=>{g.turn=(g.turn+1)%6;});check('order',g=>g.order.reverse());check('clock',g=>{g.clock++;});check('phase',g=>{g.phase='resolve';g.pending=[{kind:'resource',n:1}];});
check('bridge.values',g=>{const die=Object.values(g.bridges).flat()[0];die.value=die.value===6?5:6;});check('bridge.position',g=>{Object.values(g.bridges).flat()[0].position=1;});
check('occupied.shared',g=>{g.occupied.well={id:'audit-die',color:'coral',value:4,position:0};});
for(let i=0;i<5;i++){check(`room${i}.card`,g=>{g.rooms[i].card.rows[0]={kind:'gain',resource:'pearl',n:6};});check(`room${i}.color`,g=>{g.rooms[i].colors[0]=g.rooms[i].colors[0]==='coral'?'black':'coral';});}
check('garden.cost',g=>{g.gardens[0].cost++;});check('garden.points',g=>{g.gardens[0].points++;});check('garden.bridge',g=>{g.gardens[0].bridge=g.gardens[0].bridge==='coral'?'black':'coral';});check('garden.effect',g=>{g.gardens[0].effect={kind:'gain',resource:'coin',n:6};});
// At draft there are no gardeners, so printed points affect only one bucket.
const boardState=newGame(save.config),boardFeatures=neuralFeatures(core,boardState).x;
function changedBuckets(edit:(g:Game)=>void) {
  const copy=structuredClone(boardState);
  edit(copy);
  return neuralFeatures(core,copy).x.map((row,p)=>
    row.flatMap((v,i)=>Math.abs(v-boardFeatures[p][i])>1e-6?[i]:[]));
}
function checkDistinct(a:(g:Game)=>void,b:(g:Game)=>void) {
  const first=changedBuckets(a),second=changedBuckets(b);
  for(let p=0;p<2;p++) {
    assert.equal(first[p].length,1);
    assert.equal(second[p].length,1);
    assert.notEqual(first[p][0],second[p][0]);
  }
}
for(const garden of [0,1]) {
  const yard=1-garden;
  checkDistinct(g=>g.gardens[garden].cost++,g=>g.yards[yard].cost++);
  checkDistinct(g=>g.gardens[garden].points++,g=>g.yards[yard].value++);
}
assert.deepEqual(neuralFeatures(core,boardState).x,boardFeatures,'Board features must reset between ABI calls');
check('yard.cost',g=>{g.yards[0].cost++;});check('yard.multiplier',g=>{g.yards[0].value++;});check('yard.effects',g=>{g.yards[0].effects.push({kind:'gain',resource:'food',n:3});});
check('well.effects',g=>{g.well.push({kind:'influence',n:4});});check('daimyo.effects',g=>{g.daimyo.effects[0]={kind:'gain',resource:'coin',n:5};});check('daimyo.claim',g=>{g.daimyo.taken[0]=g.daimyo.taken[0]===null?0:null;});
check('pending.chain',g=>{g.pending=[{kind:'choice',effects:[{kind:'gain',resource:'food',n:2},{kind:'pay',resource:'coin',n:1,effect:{kind:'gain',resource:'point',n:3}}]}];g.phase='resolve';});check('domain.used',g=>{g.domainUsed=g.domainUsed.includes('coral')?[]:['coral'];});
check('hidden.order',g=>g.decks.forEach(d=>d.reverse()),true);check('hidden.RNG',g=>{g.rng=(g.rng+9999)>>>0;},true);check('hidden.seed',g=>{g.config.seed++;},true);check('display.log',g=>g.log.push('display only'),true);check('display.steps',g=>{g.steps++;},true);check('temporary.cardIDs',g=>{g.rooms[0].card.id+='-alias';g.rooms[0].card.name+='alias';},true);
// Audit starting offers separately because those are absent after the draft.
const draft=newGame(DEFAULT_CONFIG),draftFeatures=neuralFeatures(core,draft).x,other=structuredClone(draft);other.starts[0].gain={kind:'gain',resource:'food',n:6};assert.notDeepEqual(neuralFeatures(core,other).x,draftFeatures);changed.push('draft.starting-offer');
writeFileSync(resolve(root,'feature-audit.json'),JSON.stringify({passed:true,changed,excluded,regressionPairs:4,representation:'4096 signed hashed semantic features; collisions are possible and it is not a lossless serialization'},null,2)+'\n');console.log({passed:true,changed:changed.length,excluded:excluded.length});
