import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {uniformDecision} from './uct-uniform.ts';
import {terminalReviewTrace} from './terminal-review.ts';
const root=resolve('outputs/mcts-terminal-review-20261114-5s'),bytes=readFileSync(join(root,'cores/new.wasm'));
const fixtures=JSON.parse(readFileSync('outputs/opening-resources-20261114/fixtures.json','utf8')).filter((f:any)=>f.category==='仅拿资源');
const rows=[];
for(const f of fixtures){
 const core=await instantiateCore(bytes),decision=uniformDecision(core,f.state,5000),trace=terminalReviewTrace(core,f.state);
 assert.ok(trace.worlds>0);assert.ok(decision.spentAfterMs<5010);
 const path=trace.candidates.find(c=>c.edge===trace.selected)!.path;let end=f.state;for(const a of path)end=core.advance(end,a);
 const before=f.state.players[f.state.actor],after=end.players[f.state.actor];
 const personnel=after.courtiers.length>before.courtiers.length||after.warriors.length>before.warriors.length||after.gardeners.length>before.gardeners.length||after.courtiers.reduce((s:any,c:any)=>s+c.floor,0)>before.courtiers.reduce((s:any,c:any)=>s+c.floor,0);
 const row={game:f.game,step:f.step,personnel,decision,trace};rows.push(row);
 console.log(JSON.stringify({game:f.game,step:f.step,personnel,worlds:trace.worlds,changed:trace.selected!==trace.original,spentMs:decision.spentAfterMs}));
 writeFileSync(join(root,'fixed-position-checks.json'),JSON.stringify({scope:'Eight archived resource-action positions; one shared 5s search each. Personnel progress describes the selected visible prefix and is not a strength metric.',rows},null,2));
}
