import {Codec,encodeAction} from '../../src/game/wasm/bridge.ts';
import {newGame} from '../../src/game/engine.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
const src=readFileSync('../baseline-opening-vs-5647a6f-5s-100-v1/die.cpp','utf8');
assert.equal(createHash('sha256').update(src).digest('hex'),'af789c3b25d989eae994ffbb65e7eaca0971c836cc3bf5594933db336af7d2e7');
const f=()=> 'core.cpp';
const begin=src.indexOf('bool rolloutPolicy('),end=src.indexOf('bool rollout(',begin);
assert(begin>=0&&end>begin);
let part=src.slice(begin,end);
function add(before,after){assert.equal(part.split(before).length,2);part=part.replace(before,after);}
add('s = advance(std::move(s), {NextA});','traceActions.push_back({NextA}); s = advance(std::move(s), {NextA});');
add('if (turnDone(plan[pick].s, s))','if (turnDone(plan[pick].s, s)) { traceActions.insert(traceActions.end(),plan[pick].path.begin(),plan[pick].path.end());');
add('s = std::move(plan[pick].s);','s = std::move(plan[pick].s); }');
add('State chosen;', 'State chosen; Action fallback;');
add('chosen = std::move(n);','chosen = std::move(n); fallback = a;');
add('s = std::move(chosen);','traceActions.push_back(fallback); s = std::move(chosen);');
writeFileSync(f('core.cpp'),src.slice(0,begin)+'static vector<Action> traceActions;\n'+part+src.slice(end));
const parts=Array.from({length:8},()=>[]);
for(const t of [5,10]){
 const dir='../baseline-opening-vs-5647a6f-'+(t===5?'5s':'10s-vs-5s')+'-100-v1/';
 const read=f=>JSON.parse(readFileSync(dir+f)),summary=read('summary.json');
 assert.equal(summary.gamesVerified,100);
 assert.equal(summary.verifiedScoreComponents,1400);
 for(let i=1;i<=100;i++){
 const g=read('games/game-'+i+'.json'), r=read(g.replayPath);
 assert.deepEqual(g.hashes,summary.hashes);
 const fields=[...new Codec(newGame(r.config)).encode(),r.actions.length,...r.actions.flatMap(encodeAction),g.candidateSeat,...g.moves.flatMap(m=>[m.firstStep,m.endStep,m.seat,m.projection]),...g.scores.flat()];
 parts[(i+(t===10?4:0))%8].push([t,i,fields.length,...fields].join(' '));
 }
}
parts.forEach((lines,i)=>writeFileSync(i+'.in',lines.join('\n')+'\n'));
