// Independent C++ replay of every exposed main-action certificate and partial opening.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import type {Game} from '../src/game/types.ts';
const out=resolve(process.argv[2]??'outputs/opening-link-first-20261117');
const ref=await instantiateCore(read('src/game/wasm/white-castle.wasm'));
const signature=(s:Game,actor:number)=>{const p=s.players[actor];return [p.courtiers.length,p.gardeners.length,p.warriors.length,p.courtiers.reduce((n,c)=>n+c.floor,0)];};
let certificates=0,protectedDecisions=0,steps=0,branches=0;
for(const file of readdirSync(join(out,'branches')).filter(f=>f.endsWith('.json'))){
  const d=JSON.parse(read(join(out,'branches',file),'utf8'));let state=newGame(d.config);
  const timings=new Map<number,any>(d.timings.map((t:any)=>[t.step,t]));
  for(let step=0;step<d.actions.length;step++){
    const t=timings.get(step);
    if(d.variant==='joint'&&t&&t.diagnostics.root>=0){
      const z=t.diagnostics;
      if(z.activeDice&&!z.mainDone&&z.certificates){assert.ok(t.candidates[z.chosen].certified);protectedDecisions++;}
      for(const c of t.candidates)if(c.certified){
        let n=state,unknown=false,progress=false;const before=signature(state,state.actor);
        for(const a of c.path){
          const next=ref.advance(n,a),nowProgress=signature(next,state.actor).some((v,i)=>v>before[i]);
          if(!progress&&nowProgress)assert.ok(!unknown,'A certificate must not promise a main action after an unknown reveal');
          progress||=nowProgress;
          unknown||=next.rng!==n.rng||next.decks.some((deck,i)=>deck.length!==n.decks[i].length);n=next;
        }
        assert.ok(progress,'Flagged certificate has no actual personnel progress');certificates++;
      }
    }
    state=ref.advance(state,d.actions[step]);steps++;
  }
  // JSON archives omit optional keys whose in-memory value is undefined.
  assert.deepEqual(JSON.parse(JSON.stringify(state)),d.endState);assert.deepEqual(ref.scores(state),d.scores);assert.equal(state.round,2);assert.equal(state.turn,0);assert.equal(state.pending.length,0);branches++;
}
assert.equal(branches,10);
const result={status:'passed',branches,completeNewGames:0,protectedDecisions,certificatesIndependentlyReplayed:certificates,replayTransitions:steps,goalOverrides:0};
write(join(out,'certificate-verification.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
