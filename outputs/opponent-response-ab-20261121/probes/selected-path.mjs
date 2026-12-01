import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const local=(rel)=>pathToFileURL(resolve(rel)).href;
const {newGame}=await import(local('src/game/engine.ts'));
const {instantiateCore}=await import(local('src/game/wasm/bridge.ts'));
const {formatAction}=await import(local('src/game/action-labels.ts'));
const folder=join(import.meta.dirname,'..'),read=(rel)=>JSON.parse(readFileSync(join(folder,rel),'utf8'));
const record=read('games/game-1.json'),save=read(record.replayPath);
const selected=record.decisions.find((x)=>x.diagnostics?.selectedScoringCandidate===1);
const macro=record.moves.find((x)=>x.firstStep===selected.step);
assert(macro && selected.phase==='turn');
const ref=await instantiateCore(readFileSync(join(folder,'before.wasm')));
const control=await instantiateCore(readFileSync(join(folder,'before.wasm')));
const candidate=await instantiateCore(readFileSync(join(folder,'after.wasm')));
const apply=(s,a)=>{
  assert(ref.actions(s).some((x)=>JSON.stringify(x)===JSON.stringify(a)));
  const n=ref.advance(s,a);assert.deepEqual(n,candidate.advance(s,a));return n;
};
const snapshot=s=>{
 const p=s.players[macro.seat];
 return {resources:[p.food,p.iron,p.pearl,p.coin,p.seal],point:p.point,influence:p.influence,court:p.courtiers,warriors:p.warriors,gardeners:p.gardeners,scores:ref.scores(s)};
};
const start=save.actions.slice(0,macro.firstStep).reduce(apply,newGame(save.config));
const result={game:record.id,seed:record.seed,step:macro.firstStep,round:macro.round,turn:macro.turn,seat:macro.seat,selectedDiagnostics:selected.diagnostics,hashes:record.hashes,scoreLabels:['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'],start:snapshot(start),variants:{}};
for(const arm of ['candidateAsPlayed','baselineRequery']){
 let s=start;
 const actions=[],labels=[],calls=[];
 while(s.phase!=='round'&&s.phase!=='over'&&s.turn===start.turn&&s.round===start.round&&s.actor===start.actor){
  const i=macro.firstStep+actions.length,d=arm==='candidateAsPlayed'?record.decisions.find((x)=>x.step===i):control.choose(s);
  const a=d.action;calls.push({ms:d.elapsedMs,diagnostics:d.diagnostics});
  labels.push(formatAction(s,a).label);actions.push(a);s=apply(s,a);assert(actions.length<100);
 }
 if(arm==='candidateAsPlayed')assert.deepEqual(actions,save.actions.slice(macro.firstStep,macro.endStep));
 result.variants[arm]={actions,labels,calls,ms:calls.reduce((sum,d)=>sum+d.ms,0),end:snapshot(s)};
}
result.interpretation = "同一公开局面，两条走法都将一名家臣晋升至大名并另派一名家臣到城门。候选先用园丁触发领地行动，因此在同一整动额外部署一名价值 5 分的园丁。这里比较的是两条均兑现人物行动的路线，记录的 5 分是本动结束时的局面分差。";
writeFileSync(join(folder,'probes','selected-path.json'),JSON.stringify(result,null,2)+'\n');
for(const [arm,row] of Object.entries(result.variants))console.log(arm,row.labels.join(' → '),JSON.stringify(row.end),row.ms);
