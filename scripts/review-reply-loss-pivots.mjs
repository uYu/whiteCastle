import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {gzipSync} from 'node:zlib';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {loadReviewContinuation} from './mcts-resource-future.mjs';

const archive=resolve('outputs/mcts-reply-ab-v1'),screen=resolve('outputs/mcts-reply-loss-review-v1/screen'),out=join(screen,'targeted');
mkdirSync(out,{recursive:true});
const read=f=>JSON.parse(readFileSync(f)),rules=await instantiateCore(readFileSync(join(archive,'rules.wasm'))),
  simulate=await loadReviewContinuation('outputs/mcts-resource-review-20261121');
const fast={width:16,work:2200},wide={width:48,work:12000},eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const isEnd=(root,s)=>root.round!==s.round||root.turn!==s.turn||s.phase==='round'||s.phase==='over';
for(const id of [6,8,10,7,9,1,5]){
  const game=read(join(archive,'games','game-'+id+'.json')),replay=read(join(archive,'replays','game-'+id+'.json'));
  const states=[newGame(replay.config)];for(const a of replay.actions)states.push(rules.advance(states.at(-1),a));
  for(const [i,m] of game.moves.entries()){
    if(m.seat!==game.candidateSeat||m.round<2)continue;
    const root=states[m.firstStep],seat=m.seat,actualPath=replay.actions.slice(m.firstStep,m.endStep),tag='case-'+id+'-'+m.firstStep;
    const broad=read(join(screen,tag+'.json')),expected=broad.coverage.futureRolls;
    const rows=[],trace=[];
    const compact=(r,method,index)=>{
      assert.deepEqual(r.rolls.map(d=>[d.round,d.rng,d.faces]),expected);
      for(let tier=0;tier<2;tier++){
        const n=root.decks[tier].length-r.remainingDecks[tier];
        assert.deepEqual(r.draws.filter(d=>d.tier===tier).map(d=>d.card),root.decks[tier].slice(0,n).map(x=>x.id));
      }
      trace.push(JSON.stringify({method,index,actions:r.actions}));
      return {scores:r.scores,totals:r.totals,margin:r.margin,winner:r.winner};
    };
    const actual={path:actualPath,fast:compact(simulate(root,actualPath,fast),'fast','actual'),
      wide:compact(simulate(root,actualPath,wide),'wide','actual')};
    const numBroad=broad.fastCandidates.length;
    const consider=(step,to,kind)=>{
      const prefix=[...replay.actions.slice(m.firstStep,step),to];
      let run=simulate(root,prefix,wide),s=root;const path=[];
      for(const a of run.actions){assert.ok(rules.actions(s).some(x=>eq(x,a)));path.push(a);s=rules.advance(s,a);if(isEnd(root,s))break;}
      assert(isEnd(root,s));assert.deepEqual(path.slice(0,prefix.length),prefix);
      const index=rows.length,wideScore=compact(run,'wide',index);
      // For both rollouts, the entire action must be identical through the die
      // boundary. In particular its follow-up on a real draw is held fixed.
      const fixed=simulate(root,path,wide);assert.deepEqual(fixed.scores,run.scores);assert.deepEqual(fixed.actions,run.actions);
      const from=replay.actions[step];
      rows.push({index,globalIndex:numBroad+1+index,kind,step,from,to,fromLabel:formatAction(states[step],from).label,toLabel:formatAction(states[step],to).label,
        path,first:path[0],fast:compact(simulate(root,path,fast),'fast',index),wide:wideScore});
    };
    for(let step=m.firstStep;step<m.endStep;step++){
      const options=rules.actions(states[step]),actualMove=replay.actions[step];
      const personnel=options.filter(x=>x.type==='warrior'||x.type==='garden');
      for(const a of personnel)if(!eq(a,actualMove))consider(step,a,'alternative-personnel-placement');
    }
    const next=game.moves[i+1];if(next?.round===m.round&&next.seat!==m.seat){
      const opponentDie=replay.actions.slice(next.firstStep,next.endStep).find(a=>a.type==='place');
      if(opponentDie&&!eq(opponentDie,actualPath[0])&&rules.actions(root).some(a=>eq(a,opponentDie)))consider(m.firstStep,opponentDie,'take-opponent-next-die-and-space');
    }
    writeFileSync(join(out,tag+'.json'),JSON.stringify({game:id,step:m.firstStep,seat,round:m.round,turn:m.turn,actual,alternatives:rows})+'\n');
    writeFileSync(join(out,tag+'-replays.ndjson.gz'),gzipSync(trace.join('\n')+'\n'));
    if(rows.length)console.log(tag,rows.length,rows.map(x=>x.wide.margin).reduce((a,b)=>Math.max(a,b)),actual.wide.margin);
  }
}
