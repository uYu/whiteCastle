import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {newGame} from './native-runtime.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game,Save} from '../src/game/types.ts';
export const NEURAL_FEATURE_VERSION = 3;
export function neuralFeatures(core:NativeCore,s:Game) {
  const {reader}=core.run(s,4);
  const dimension=reader.n();
  assert.equal(dimension,4096);
  assert.equal(reader.values.length,2+2*(7+dimension),'Incompatible neural feature payload');
  assert.equal(reader.n(),NEURAL_FEATURE_VERSION,'Incompatible neural feature core');
  const current:number[][]=[],x:number[][]=[];
  for(let p=0;p<2;p++) {
    current.push(Array.from({length:7},()=>reader.n()));
    x.push(Array.from({length:dimension},()=>reader.n()));
  }
  return {x,current};
}
export function neuralTrajectory(core:NativeCore,save:Save,path:string){let s=newGame(save.config),started=false;const groups=new Map<number,any[]>();for(let step=0;step<=save.actions.length;step++){if(s.phase==='turn')started=true;if(started){const completed=(s.round-1)*6+s.turn;const list=groups.get(completed)??[];list.push({step,state:s});groups.set(completed,list);}if(step===save.actions.length)break;s=core.advance(s,save.actions[step]);}assert.equal(s.phase,'over');const target=core.scores(s),states:any[]=[];let previous=0;for(const [completed,group]of groups){const indices=[...new Set(Array.from({length:Math.min(4,group.length)},(_,i)=>Math.floor(i*(group.length-1)/Math.max(1,Math.min(4,group.length)-1))))];for(const index of indices){const {step,state}=group[index];states.push({x:neuralFeatures(core,state).x,step,boundary:completed>previous,completed});previous=completed;}}assert.equal(states.filter(s=>s.boundary).length,18);return {featureVersion:NEURAL_FEATURE_VERSION,seed:save.config.seed,path,sha256:createHash('sha256').update(readFileSync(path)).digest('hex'),target,z:target[0].reduce((a,b)=>a+b,0)-target[1].reduce((a,b)=>a+b,0),states};}
export const writeNeuralData=(path:string,data:unknown)=>writeFileSync(path,gzipSync(JSON.stringify(data),{level:1}));
export const readNeuralData=(path:string)=>JSON.parse(gunzipSync(readFileSync(path)).toString());
