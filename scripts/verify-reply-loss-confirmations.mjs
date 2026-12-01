import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {newGame} from '../src/game/engine.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';

const source=resolve('outputs/mcts-reply-ab-v1'),out=resolve('outputs/mcts-reply-loss-review-v1');
const partial=process.argv.includes('--partial');
assert.ok(process.argv.slice(2).every(s=>s==='--partial'));
const read=path=>JSON.parse(readFileSync(path));
const digest=b=>createHash('sha256').update(b).digest('hex');
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const files=dir=>readdirSync(dir).filter(f=>f.endsWith('.json')).sort();
const exact=s=>{const {log,...state}=s;return digest(JSON.stringify(state));};
const board=s=>{assert.equal(s.config.confirmRewardsAfterStep,undefined);const {log,steps,...state}=s;return digest(JSON.stringify(state));};
const closed=(s,r)=>s.actor!==r.actor||s.turn!==r.turn||s.round!==r.round||s.phase==='over'||s.phase==='round';
const match=read(join(source,'mcts-build.json')),protocol=read(join(source,'protocol.json'));
const frozenRules=readFileSync(join(source,'rules.wasm'));
assert.equal(digest(frozenRules),protocol.rulesHash);
assert.equal(match.rulesHash,protocol.rulesHash);
assert.equal(protocol.completeDieBudgetMs,5000);
for (const [name,hash] of Object.entries(protocol.hashes)){
  assert.equal(digest(readFileSync(join(source,name+'.wasm'))),hash);
  assert.equal(match.builds[name].wasmSha256,hash);
}
const rules=await instantiateCore(frozenRules);
function result(s) {
  assert.equal(s.phase,'over');const scores=rules.scores(s);
  assert.equal(scores.length,2);for(const row of scores)assert.equal(row.length,7);
  const totals=scores.map(sum);
  return {scores,totals,winner:totals[0]===totals[1]?s.order[0]:Number(totals[1]>totals[0]),order:s.order};
}
function checked(s,a,initialDecks,rolls,step) {
  assert(rules.actions(s).some(l=>equal(l,a)),'Illegal step '+step+' '+JSON.stringify(a));
  const n=rules.advance(s,a);
  for(let t=0;t<2;t++) {
    assert.ok(n.decks[t].length<=s.decks[t].length);
    const consumed=initialDecks[t].length-n.decks[t].length;
    assert.deepEqual(n.decks[t],initialDecks[t].slice(consumed),'Deck tier '+t+' at '+step);
  }
  if(rolls){
    assert.equal(n.rng,rolls[n.round].rng,'Unexpected random state in round '+n.round+' step '+step);
    if(n.round!==s.round)assert.deepEqual(n.bridges,rolls[n.round].bridges,'Changed dice in round '+n.round);
  }
  return n;
}
const families=new Map(), originally=[];
for(let id=1;id<=10;id++){
  const g=read(join(source,'games','game-'+id+'.json'));
  const schedule=protocol.games.find(entry=>entry.id===id);
  assert.deepEqual([g.id,g.seed,g.candidateSeat],[schedule.id,schedule.seed,schedule.candidateSeat]);
  if(g.winner===g.candidateSeat)continue;
  const original=join(source,g.replayPath),copy=join(out,'ledger','replays','game-'+id+'.json');
  const sha=digest(readFileSync(original));assert.equal(digest(readFileSync(copy)),sha);
  assert.deepEqual(g.hashes,protocol.hashes);assert.equal(g.id,id);
  const replay=read(original);assert.equal(replay.config.seed,g.seed);assert.equal(g.actionsVerified,replay.actions.length);
  const start=newGame(replay.config),states=[start],rolls={};
  rolls[start.round]={rng:start.rng,bridges:start.bridges};
  for(const [step,a] of replay.actions.entries()) {
    const s=states.at(-1),n=checked(s,a,start.decks,null,step);
    if(n.round!==s.round){assert.equal(n.round,s.round+1);assert.equal(rolls[n.round],undefined);rolls[n.round]={rng:n.rng,bridges:n.bridges};}
    assert.equal(n.rng,rolls[n.round].rng);
    states.push(n);
  }
  const end=result(states.at(-1)),ledger=read(join(out,'ledger','game-'+id+'.json'));
  assert.equal(ledger.replaySha256,sha);assert.deepEqual(end.scores,g.scores);assert.deepEqual(end.scores,ledger.scores);
  assert.deepEqual(end.order,ledger.order);assert.deepEqual(end.totals,g.totals);assert.equal(end.winner,g.winner);
  assert.deepEqual(Object.keys(rolls),['1','2','3']);
  families.set(id,{g,replay,states,start,rolls});
  originally.push({game:id,sha256:sha,actions:replay.actions.length,seed:g.seed,...end});
}
assert.deepEqual(originally.map(x=>x.game),[1,5,6,7,8,9,10]);
const planned=new Map(),stateOwners=new Map(),boardOwners=new Map(),sameBoardDifferentSteps=[];
const key=(id,step,arm)=>[id,step,arm].join('/');
for(const filename of files(join(out,'selections')))for(const c of read(join(out,'selections',filename))) {
  const {g,states,replay,start,rolls}=families.get(c.game);
  const root=states[c.step];
  assert.equal(root.actor,g.candidateSeat);assert.ok(root.round>=2);
  let end=c.step+1;
  while(!closed(states[end],root))end++;
  const actual=replay.actions.slice(c.step,end);
  assert.ok(c.arms.some(a=>a.arm==='actual'));
  for(const a of c.arms) {
    const k=key(c.game,c.step,a.arm),path=a.arm==='actual'?actual:a.path;
    assert.ok(path.length);
    if(planned.has(k)){assert.deepEqual(planned.get(k).path,path);continue;}
    let s=root;const labels=[],reveal=[],events=[];
    for(const [i,action] of path.entries()) {
      assert.ok(!closed(s,root),'Forced line crosses end of whole move '+k);
      labels.push(formatAction(s,action).label);
      const n=checked(s,action,start.decks,rolls,c.step+i);
      const beforeScore=rules.scores(s)[root.actor],afterScore=rules.scores(n)[root.actor];
      const delta=afterScore.map((x,j)=>x-beforeScore[j]);
      if(delta.some(x=>x!==0)||['garden','warrior','gate','climb'].includes(action.type))
        events.push({i,action,label:labels.at(-1),delta});
      if(n.rng!==s.rng||n.decks.some((xs,t)=>xs.length!==s.decks[t].length))reveal.push(i);
      s=n;
    }
    assert.ok(closed(s,root),'Incomplete forced whole move '+k);
    if(a.arm==='actual')assert.deepEqual(s,states[end]);
    const full=exact(s),physical=board(s),group=c.game+'/'+c.step+'/';
    const previous=stateOwners.get(group+full);
    assert.ok(!previous,'Duplicate selected rule endpoint '+k+' and '+previous);
    stateOwners.set(group+full,k);
    const other=boardOwners.get(group+physical);
    if(other)sameBoardDifferentSteps.push({first:other,next:k,physicalEndpoint:physical});
    else boardOwners.set(group+physical,k);
    planned.set(k,{game:c.game,step:c.step,arm:a.arm,path,labels,events,reveal,full,physical,root,forcedEnd:s,rep:new Set()});
  }
}
const details=[],missing=[];
let budgetsVerified=0,decisionsOverBudget=0,maximumSharedMs=0;
const published=files(join(out,'confirmations'));
if(!partial)assert.deepEqual(files(join(out,'replays')),published,'Every saved replay must have a confirmation');
for(const file of published) {
  const rec=read(join(out,'confirmations',file)),tag=key(rec.id,rec.step,rec.arm);
  assert.ok(planned.has(tag),'No selection metadata for '+tag);
  const p=planned.get(tag),family=families.get(rec.id);
  assert.ok([1,2].includes(rec.rep));assert.ok(!p.rep.has(rec.rep));p.rep.add(rec.rep);
  assert.equal(file,'g'+rec.id+'-s'+rec.step+'-'+rec.arm+'-r'+rec.rep+'.json');
  assert.equal(rec.replay,'replays/'+file);
  const raw=readFileSync(join(out,rec.replay));assert.equal(digest(raw),rec.sha256);
  assert.deepEqual(rec.hashes,protocol.hashes);
  const replay=JSON.parse(raw),orig=family.replay;
  const {actions,...meta}=replay,{actions:originalActions,...originalMeta}=orig;assert.deepEqual(meta,originalMeta);
  assert.equal(rec.actions,actions.length);assert.equal(rec.seat,family.g.candidateSeat);
  assert.deepEqual(rec.path,p.path);assert.deepEqual(rec.labels,p.labels);assert.deepEqual(rec.events,p.events);
  assert.deepEqual(rec.revealIndices,p.reveal);assert.equal(rec.endpoint,p.full);
  assert.deepEqual(actions.slice(0,rec.step),originalActions.slice(0,rec.step));
  assert.deepEqual(actions.slice(rec.step,rec.step+p.path.length),p.path);
  let s=newGame(replay.config),decisions=0,previous=null,maxMs=0;
  for(const [i,a] of actions.entries()) {
    if(i===rec.step)assert.deepEqual(s,p.root);
    if(i===rec.step+p.path.length)assert.deepEqual(s,p.forcedEnd);
    if(i>=rec.step+p.path.length&&s.phase!=='round') {
      const d=rec.elapsed[decisions++];
      assert(d,'Missing controller decision for '+tag+' step '+i);
      assert.deepEqual([d.round,d.turn,d.seat],[s.round,s.turn,s.actor]);
      assert.ok(Number.isFinite(d.spentBefore)&&Number.isFinite(d.spentAfter)&&d.spentAfter>=d.spentBefore);
      assert.ok(Number.isFinite(d.elapsed)&&d.elapsed>=0&&Number.isInteger(d.iterations)&&d.iterations>=0);
      const same=previous&&previous.round===d.round&&previous.turn===d.turn&&previous.seat===d.seat;
      assert.equal(d.spentBefore,same?previous.spentAfter:0,'Budget continuity on '+tag+' step '+i);
      maxMs=Math.max(maxMs,d.spentAfter);
      if(d.spentAfter>protocol.completeDieBudgetMs)decisionsOverBudget++;
      previous=d;
    }
    s=checked(s,a,family.start.decks,family.rolls,i);
  }
  if(actions.length===rec.step+p.path.length)assert.deepEqual(s,p.forcedEnd);
  assert.equal(decisions,rec.elapsed.length);
  const verdict=result(s);assert.deepEqual(verdict.scores,rec.scores);assert.deepEqual(verdict.totals,rec.totals);
  assert.equal(verdict.winner,rec.winner);assert.equal(rec.margin,verdict.totals[rec.seat]-verdict.totals[1-rec.seat]);
  budgetsVerified+=decisions;maximumSharedMs=Math.max(maximumSharedMs,maxMs);
  details.push({game:rec.id,step:rec.step,arm:rec.arm,rep:rec.rep,replay:rec.replay,sha256:rec.sha256,
    endpoint:p.full,actions:actions.length,decisions,maximumSharedMs:maxMs,margin:rec.margin,...verdict});
}
for(const [k,p] of planned)for(const rep of [1,2])if(!p.rep.has(rep))missing.push(k+'/r'+rep);
const summary={partial,complete:!missing.length,source:'outputs/mcts-reply-ab-v1',rulesSha256:protocol.rulesHash,
  versions:protocol.hashes,originalGames:originally.length,originalSteps:sum(originally.map(r=>r.actions)),
  cases:new Set([...planned.values()].map(p=>p.game+'/'+p.step)).size,routes:planned.size,
  alternatives:[...planned.values()].filter(p=>p.arm!=='actual').length,confirmedReplays:details.length,
  expectedReplays:2*planned.size,confirmedActions:sum(details.map(r=>r.actions)),budgetsVerified,maximumSharedMs,decisionsOverBudget,
  sameBoardDifferentSteps,missing,originals:originally,records:details,
  checks:['All archived and forced actions legal in the verified C++ rules, restored from original configurations.',
    'Every prefix through the research root, every forced path and its full end state match the selected line.',
    'Unseen decks always shrink from their original top. Later rolls and RNG match the original round at every transition.',
    'Final order, score tuple in all seven categories, totals, winner, margin, hashes and per-die shared time ledger checked.',
    'A unique exact forced endpoint (including steps) per game and decision step across all selected lines; gameplay-equivalent boards with differing steps recorded.']};
if(!partial)assert.deepEqual(missing,[],'Full report requires both repetitions');
const file=join(out,partial?'validation.partial.json':'validation.json'),tmp=file+'.'+process.pid+'.tmp';
writeFileSync(tmp,JSON.stringify(summary,null,2)+'\n');renameSync(tmp,file);
console.log(JSON.stringify({originalGames:summary.originalGames,originalSteps:summary.originalSteps,cases:summary.cases,
  routes:summary.routes,alternatives:summary.alternatives,replays:details.length,expected:summary.expectedReplays,actions:summary.confirmedActions,
  missing:missing.length,sameBoardDifferentSteps:sameBoardDifferentSteps.length,maximumSharedMs,decisionsOverBudget}));
