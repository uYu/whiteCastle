import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {basename,resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from './native-runtime.ts';
import {NEURAL_FEATURE_VERSION,neuralFeatures,readNeuralData} from './value-neural-data.ts';

const root=resolve(process.argv[2]),dir=resolve(process.argv[3]);
const model=JSON.parse(readFileSync(resolve(dir,'model.json'),'utf8'));
const build=JSON.parse(readFileSync(resolve(dir,'wasm-build.json'),'utf8'));
const data=readNeuralData(resolve(root,'historical-trajectories.json.gz'));
assert.equal(model.featureVersion,NEURAL_FEATURE_VERSION);
assert.equal(build.featureVersion,NEURAL_FEATURE_VERSION);
assert.equal(data.featureVersion,NEURAL_FEATURE_VERSION);

const [before,after,extractor]=await Promise.all([
  resolve(root,'before.wasm'),resolve(dir,'after.wasm'),resolve(root,'extract.wasm'),
].map(path=>instantiateCore(readFileSync(path))));

let checkedTransitions=0,predictions=0;
for(const g of data.trajectories.filter((_:unknown,i:number)=>i%14===0)) {
  const replay=readFileSync(resolve(root,'historical-replays',basename(g.path)));
  assert.equal(createHash('sha256').update(replay).digest('hex'),g.sha256);
  const save=JSON.parse(replay.toString('utf8'));
  let state=newGame(save.config);
  for(let step=0;step<=save.actions.length;step++) {
    if(step%31===0 || state.phase==='over') {
      const input=neuralFeatures(after,state);
      assert.deepEqual(input,neuralFeatures(extractor,state));
      const {reader}=after.run(state,5);
      for(let p=0;p<2;p++) {
        const hidden=model.b1.map((bias:number,j:number)=>Math.max(0,
          bias+input.x[p].reduce((sum,x,i)=>sum+x*model.w1[i][j],0),
        ));
        let total=0;
        for(let o=0;o<7;o++) {
          const expected=50*(model.b2[o]+hidden.reduce((sum:number,v:number,j:number)=>sum+v*model.w2[j][o],0));
          const actual=reader.n();
          assert.ok(Math.abs(expected-actual)<.01,`compiled inference ${expected} != ${actual}`);
          total+=actual;
          predictions++;
        }
        const exactTotal=input.current[p].reduce((sum,v)=>sum+v,0);
        assert.ok(Math.abs(reader.n()-(state.phase==='over'?exactTotal:total))<1e-5);
      }
      const hidden=structuredClone(state);
      hidden.rng=(hidden.rng+1234)>>>0;
      hidden.decks.forEach(d=>d.reverse());
      assert.deepEqual(neuralFeatures(after,hidden),input);
    }
    assert.deepEqual(before.scores(state),after.scores(state));
    if(step===save.actions.length) break;
    assert.deepEqual(before.actions(state),after.actions(state));
    const action=save.actions[step],next=before.advance(state,action);
    assert.deepEqual(after.advance(state,action),next);
    state=next;
    checkedTransitions++;
  }
}
const result={
  passed:true,featureVersion:NEURAL_FEATURE_VERSION,
  checkedTransitions,predictions,extractorParity:true,handcraftedEvaluator:!build.learnedOnly,
};
writeFileSync(resolve(dir,'validation.json'),JSON.stringify(result,null,2)+'\n');
console.log(result);
