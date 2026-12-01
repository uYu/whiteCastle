import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const parent=resolve('outputs/mcts-optimized-vs-yesterday-20261113-10s/match');
const root=resolve(process.argv.slice(2).find(x=>!x.startsWith('--'))??'outputs/mcts-forced-rewards-20261114');
if(existsSync(join(root,'build.json'))) {
 const own=JSON.parse(readFileSync(join(root,'build.json'),'utf8'));
 assert.ok(process.argv.includes('--refresh')&&own.productionChanged===false&&own.parentDirectory===parent,
  'Only an explicit refresh of this experimental candidate can replace its own build');
}
mkdirSync(root,{recursive:true});
const b=JSON.parse(readFileSync(join(parent,'protocol.json'),'utf8')).builds.find(b=>b.name==='new');
const sha=x=>createHash('sha256').update(x).digest('hex'),original=readFileSync(join(parent,'cores/new.cpp'),'utf8');assert.equal(sha(original),b.sourceSha256);
let source=original;const position=source.indexOf('vector<Action> searchActions(');assert.ok(position>0);
source=source.slice(0,position)+readFileSync('scripts/forced-reward-search.hpp','utf8')+'\n'+source.slice(position);
const start=source.indexOf('vector<Action> searchActions('),end=source.indexOf('\ndouble resourceValueAt',start);
assert.ok(end>start);let actions=source.slice(start,end);assert.ok(actions.endsWith('  return actions;\n}\n'));
actions=actions.replace('  return actions;','  canonicalizeRewardActions(s,actions);\n  return actions;');source=source.slice(0,start)+actions+source.slice(end);
const marker='vector<Node> planTurn(';const begin=source.indexOf(marker);assert.ok(begin>0);
const prefix=`
// Only contracts an already proved commutative gain group, and records every
// ordinary C++ action for legal real-game replay. Never crosses into the next
// group or creates a new opportunity to trade after a turn has ended.
void advanceSearchPrefix(State &s,const Action &first,vector<Action> &path,SearchBudget &budget) {
  int left=first.t==ChooseA&&first.a==0&&collapsibleRewardGroup(s)?int(s.pending.front().kids.size()):0;
  auto apply=[&](const Action &a){advanceInPlace(s,a);path.push_back(a);budget.nodes++;};
  if(first.t==PayA&&freeInfluenceStep(s)) {
    int steps=s.pending.front().a;
    while(steps-->0&&freeInfluenceStep(s)) {
      apply({PayA});
      if(budget.exhausted())break;
    }
    return;
  }
  if(!left){apply(first);return;}
  while(left>0) {
    const bool confirmSingle=s.confirmRewardsAfterStep>=0&&s.steps+1>s.confirmRewardsAfterStep&&
      (s.confirmRewardsMask&(1<<s.actor));
    apply({ChooseA,0});
    if(left==1||(left==2&&!confirmSingle))break;
    left--;
    if(budget.exhausted())break;
  }
}
`;
source=source.slice(0,begin)+prefix+source.slice(begin);
const replace=(a,c)=>{assert.ok(source.includes(a),a);source=source.replace(a,c);};
replace('n.s=start;advanceInPlace(n.s,a);n.v=plannerValue(n,index);n.root=a;\n    n.path.clear();n.path.push_back(a);pool.beam.push_back(slot);budget.nodes++;',
 'n.s=start;n.path.clear();advanceSearchPrefix(n.s,a,n.path,budget);n.v=plannerValue(n,index);n.root=a;\n    pool.beam.push_back(slot);');
replace('next.s=node.s;advanceInPlace(next.s,a);budget.nodes++;','next.s=node.s;next.path=node.path;advanceSearchPrefix(next.s,a,next.path,budget);');
replace('next.path=node.path;next.path.push_back(a);pool.children.push_back(child);','pool.children.push_back(child);');
replace('op != 19 && op != 20)','op != 19 && op != 20 && op != 21 && op != 22)');
replace('  } else if(op==20){',`  } else if(op==21){auto a=searchActions(s);put(collapsibleRewardGroup(s));put(a.size());for(const auto &x:a)writeAction(x);
  } else if(op==22){int nodes=0;SearchBudget budget{nodes,2147483647,wc_now()+10000};vector<Action> path;
    if(collapsibleRewardGroup(s))advanceSearchPrefix(s,{ChooseA,0},path,budget);
    else if(freeInfluenceStep(s))advanceSearchPrefix(s,{PayA},path,budget);
    put(path.size());for(const auto &a:path)writeAction(a);put(nodes);
  } else if(op==20){`);
// The entire rule implementation and public legal/advance/score ABI are copied
// verbatim from the verified best core, including its presentation flags.
const ruleEnd=original.indexOf('bool rewardHasRoom(');assert.ok(ruleEnd>0);
assert.equal(source.slice(0,ruleEnd),original.slice(0,ruleEnd));
const cpp=join(root,'candidate.cpp'),wasm=join(root,'candidate.wasm');writeFileSync(cpp,source);
const compile=spawnSync(process.env.EMXX??'em++',[cpp,...b.flags,'-o',wasm],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
if(compile.error)throw compile.error;assert.equal(compile.status,0);
writeFileSync(join(root,'build.json'),JSON.stringify({scope:'Search-only contraction of commutative free gains and free influence movement up to the next paid checkpoint. Same C++ rule bytes and ABI; full primitive paths retained. Changes search graph, not an equal-work identical-policy engineering change. Mixed/capacity/exchange-currency effects stay explicit.',
 ruleReferences:[{url:'https://www.brdgmz.nl/wp-content/uploads/Spelregels-Het-Witte-Kasteel-van-Himeji-English.pdf',pages:[12,13],findings:'Lantern benefits may be taken in chosen order. Season boundaries require 1/2/3 seals; players may refuse payment. Free movement is contracted only until a checkpoint, effect end or track end.'}],
 parentDirectory:parent,parentSourceSha256:b.sourceSha256,parentWasmSha256:b.wasmSha256,
 sourceSha256:sha(source),wasmSha256:sha(readFileSync(wasm)),flags:b.flags,draftEndRound:2,rulesPrefixByteIdentical:true,productionChanged:false},null,2));console.log(root);
