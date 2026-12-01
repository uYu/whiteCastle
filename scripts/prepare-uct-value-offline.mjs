import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,existsSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]??'outputs/uct-value-offline-20261107');
assert.ok(!existsSync(resolve(root,'data-plan.json')),'Preserve registered data split');
const sha=x=>createHash('sha256').update(x).digest('hex'),read=p=>JSON.parse(readFileSync(p,'utf8'));
const historical=resolve('outputs/policy-overnight-20261105'),retention=read(resolve(historical,'archive-retention.json'));
const selected=Array.from({length:100},(_,i)=>retention.keptGenerations[Math.round(i*(retention.keptGenerations.length-1)/99)]);
assert.equal(new Set(selected).size,100);
const records=[];
const split=seed=>{const n=parseInt(sha(`uct-value-offline-v1:${seed}`).slice(0,8),16)%10;return n===0?'selfplay-test':n<=2?'validation':'train';};
for(const generation of selected){
 const dir=resolve(historical,'selfplay',`generation-${String(generation).padStart(4,'0')}`),summary=read(resolve(dir,'summary.json'));
 assert.equal(summary.games.length,10);
 for(const game of summary.games){
  assert.equal(game.opponentType,'self');
  const source=resolve(game.replay),bytes=readFileSync(source);assert.equal(sha(bytes),game.replaySha256);
  records.push({index:records.length,id:`historical-${generation}-${game.seed}`,family:'historical-selfplay',generation,seed:game.seed,
   split:split(game.seed),replay:source,replaySha256:sha(bytes),scores:game.scores,score7:game.componentScores,
   summary:resolve(dir,'summary.json'),summarySha256:sha(readFileSync(resolve(dir,'summary.json'))),sourcePurpose:'training'});
 }
}
for(const [dir,arm] of [['outputs/uct-uniform-20261107',null],['outputs/uct-policy-rollout-20261107','uniform-control'],['outputs/uct-policy-rollout-20261107','policy-rollout']]){
 const games=resolve(dir,...(arm?[arm,'games']:['games']));
 for(let i=1;i<=10;i++){
  const path=resolve(games,`game-${i}.json`),game=read(path),replay=resolve(games,game.replay),bytes=readFileSync(replay);
  assert.equal(sha(bytes),game.replaySha256);
  records.push({index:records.length,id:`${arm??'uct-uniform'}-${game.seed}-${game.candidateSeat}`,family:'strong-ai-holdout',
   arm:arm??'uct-uniform',seed:game.seed,split:'strong-test',replay,replaySha256:sha(bytes),scores:game.scores,
   score7:game.breakdown.map(row=>['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'].map(label=>row[label])),
   summary:path,summarySha256:sha(readFileSync(path)),sourcePurpose:'evaluation'});
 }
}
const splitSeeds={};
for(const record of records){const prior=splitSeeds[record.seed];assert.ok(prior===undefined||prior===record.split);splitSeeds[record.seed]=record.split;}
const counts=Object.fromEntries(['train','validation','selfplay-test','strong-test'].map(split=>[split,records.filter(r=>r.split===split).length]));
assert.equal(records.length,1030);assert.equal(counts['strong-test'],30);
const core=read(resolve(root,'extract-core/manifest.json'));
const protocol={experiment:'uct-value-offline-20261107-v1',scope:'Offline supervised value fitting and validation only; no change to UCT or new RL selfplay',
 architecture:[4096,16,1],activation:'tanh',objective:'antisymmetric-terminal-margin-residual-v1',scale:50,initialization:'Fresh random weights; no existing model weights',
 formula:'V0=CppCurrentMargin+50*(f(public0)-f(public1)); V1=-V0; terminal exact C++ bypass',
 data:'100 temporal strata across retained overnight training generations, 10 games each; all policy strengths; 30 strong-opponent games reserved for external test',
 split:'Whole environment seed; sha256(uct-value-offline-v1:seed) modulo10:0 selfplay-test,1..2 validation,3..9 train; strong games external-test only',
 counts,selectedGenerations:selected,workers:4,
 sampling:'One score-independent public state per each of 18 dice actions: hash-balanced first Turn vs minimum-hash branching Resolve; plus one minimum-hash branching setup and round-end state per stage; exclude terminal',
 weighting:'Equal game weight; test uncertainty and metrics aggregate whole seed clusters',
 training:{epochs:40,batchSize:256,learningRate:.001,l2:1e-5,seed:20261107,selection:'Minimum validation seed-weighted MSE only; no test-based selection'},
 baselines:['Exact current C++ score margin','Train-fitted phase-specific scalar linear calibration of current margin'],
 gate:{primary:'Strong-test RMSE improves over current-margin baseline with positive 95% seed-cluster bootstrap improvement interval',
  secondary:'Strong-test RMSE lower than phase calibration; rounds1 and2 each no worse than current-margin baseline; selfplay-test improves over current-margin baseline',
  disclaimer:'Prediction gate only, never proof of better MCTS decisions; game-strength evaluation would be separate'},
 continuation:'Targets are realized returns of archived policies/opponents, not optimal minimax values; historical generating policies were updated over time',
 extractCoreSha256:core.wasmSha256,encoderSha256:core.encoderSha256,
 productionSourceSha256:core.productionSourceSha256,productionWasmSha256:core.productionWasmSha256};
writeFileSync(resolve(root,'experiment-protocol.json'),JSON.stringify(protocol,null,2)+'\n');
const plan={protocolSha256:sha(JSON.stringify(protocol)),records,counts};
writeFileSync(resolve(root,'data-plan.json'),JSON.stringify(plan,null,2)+'\n');
const copy=(from,to)=>{mkdirSync(dirname(to),{recursive:true});copyFileSync(from,to);};
copy(resolve('audits/strategy-normal-37000-1041dad8f879/after.wasm'),resolve(root,'frozen/strongest-legacy.wasm'));
for(const path of ['src/game/wasm/bridge.ts','src/game/engine.ts','src/game/types.ts','src/game/data.ts','src/game/yards.ts','scripts/uct-value-offline.ts','scripts/extract-uct-value-offline.mjs'])
 copy(resolve(path),resolve(root,'executor',path));
writeFileSync(resolve(root,'executor/package.json'),'{"type":"module"}\n');
console.log(JSON.stringify({counts,selectedGenerations:selected.length,total:records.length}));
