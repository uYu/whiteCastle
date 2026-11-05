import assert from 'node:assert/strict';import {readFileSync,writeFileSync} from 'node:fs';import {resolve} from 'node:path';import {instantiateCore} from '../src/game/wasm/bridge.ts';import {newGame} from './native-runtime.ts';import {neuralFeatures,readNeuralData} from './value-neural-data.ts';
const root=resolve(process.argv[2]),dir=resolve(process.argv[3]),m=JSON.parse(readFileSync(resolve(dir,'model.json'),'utf8')),data=readNeuralData(resolve(root,'historical-trajectories.json.gz'));
const [before,after]=await Promise.all([resolve(root,'before.wasm'),resolve(dir,'after.wasm')].map(p=>instantiateCore(readFileSync(p))));let checked=0,predictions=0;
for(const g of data.trajectories.filter((_:unknown,i:number)=>i%14===0)){const save=JSON.parse(readFileSync(g.path,'utf8'));let s=newGame(save.config);for(let step=0;step<=save.actions.length;step++){
if(step%31===0||s.phase==='over'){
const input=neuralFeatures(after,s),{reader:r}=after.run(s,5);
for(let p=0;p<2;p++){const h=m.b1.map((v:number,j:number)=>Math.max(0,v+input.x[p].reduce((sum,x,i)=>sum+x*m.w1[i][j],0)));let total=0;for(let o=0;o<7;o++){const expected=50*(m.b2[o]+h.reduce((sum:number,v:number,j:number)=>sum+v*m.w2[j][o],0));const actual=r.n();assert.ok(Math.abs(expected-actual)<.01,`compiled inference ${expected} != ${actual}`);total+=actual;predictions++;}const value=r.n();assert.ok(Math.abs(value-(s.phase==='over'?input.current[p].reduce((a,b)=>a+b,0):total))<1e-5);}
const hidden=structuredClone(s);hidden.rng=(hidden.rng+1234)>>>0;hidden.decks.forEach(d=>d.reverse());assert.deepEqual(neuralFeatures(after,hidden),input);
}
assert.deepEqual(before.scores(s),after.scores(s));if(step===save.actions.length)break;assert.deepEqual(before.actions(s),after.actions(s));const a=save.actions[step],next=before.advance(s,a);assert.deepEqual(after.advance(s,a),next);s=next;checked++;
}}
writeFileSync(resolve(dir,'validation.json'),JSON.stringify({passed:true,checkedTransitions:checked,predictions,handcraftedEvaluator:false},null,2)+'\n');console.log({checked,predictions,passed:true});
