import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {stockValue} from './stock-value.ts';
import type {Game,Action} from '../src/game/types.ts';
const root=resolve('outputs/stock-value-20261115');
const fixtures=JSON.parse(readFileSync('outputs/opening-resources-20261114/fixtures.json','utf8')).filter((f:any)=>f.category==='仅拿资源');
const family=(p:any)=>[p.courtiers.length,p.warriors.length,p.gardeners.length,p.courtiers.reduce((s:number,c:any)=>s+c.floor,0)];
const rows=[];
for(const [i,f] of fixtures.entries()){
 const results:any={};
 for(const who of i%2?['new','old']:['old','new']){
  const core=await instantiateCore(readFileSync(join(root,'native/cores',who+'.wasm')));
  let s:Game=f.state;const actions:Action[]=[],diagnostics:any[]=[];let spent=0;
  while(s.turn===f.state.turn&&s.round===f.state.round&&s.phase!=='round'&&s.phase!=='over'){
   assert.ok(actions.length<150);const result=core.choose(s);spent+=result.elapsedMs;diagnostics.push(result.diagnostics);
   actions.push(result.action);s=core.advance(s,result.action);
  }
  const before=family(f.state.players[f.state.actor]),after=family(s.players[f.state.actor]);
  results[who]={actions,spentMs:spent,personnel:after.some((x,j)=>x>before[j]),scores:core.scores(s),diagnostics,finalState:s};
  assert.ok(spent<5050,'Entire action must retain a single 5s allowance');
 }
 const row={game:f.game,step:f.step,initialState:f.state,results};rows.push(row);
 console.log(JSON.stringify({game:f.game,step:f.step,oldPersonnel:results.old.personnel,newPersonnel:results.new.personnel,spent:[results.old.spentMs,results.new.spentMs]}));
 writeFileSync(join(root,'fixed-positions.json'),JSON.stringify({scope:'Eight existing positions, alternating AB/BA order. One full legal dice chain per version with shared real 5s allowance; describes choices, not strength.',rows},null,2));
}
const core=await instantiateCore(readFileSync(join(root,'native/cores/new.wasm')));
const values=fixtures.map((f:any)=>({game:f.game,step:f.step,players:stockValue(core,f.state)}));
writeFileSync(join(root,'static-values.json'),JSON.stringify(values,null,2));
