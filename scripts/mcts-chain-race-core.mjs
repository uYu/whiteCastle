import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {applyCompleteChainProposals} from './mcts-complete-chain-proposals.mjs';

const header=name=>readFileSync(new URL(name,import.meta.url),'utf8');
export function chainRaceCore(original) {
  let source=applyCompleteChainProposals(original);
  function replace(from,to) {
    assert.equal(source.split(from).length,2,'Source anchor '+from);
    source=source.replace(from,()=>to);
  }
  replace('  void startCall() { shared=',`  struct Trail {int count=0;std::unordered_map<uint64_t,int> next;};
  vector<Trail> trail{1};
  static uint64_t trailKey(int edge,int child){return (uint64_t(uint32_t(edge))<<32)|uint32_t(child);}
  void startCall() {
    trail.assign(1,Trail{});raceRoot=reference=-1;racingPairs=0;differences.clear();
    shared=`);
  replace('  int choose(int id,bool explore,int avoid=-1) const {',
    header('mcts-root-race.hpp')+'\n  int choose(int id,bool explore,int avoid=-1) const {');
  replace('const double backed=sign*branchValue(id,i);','const double backed=sign*(explore?branchValue(id,i):decisionValue(id,i));');
  replace('struct Leg {int parent,edge,child;bool chance;};','struct Leg {int parent,edge,child;bool chance,endDie;};');
  replace('int &transitions,Sample &sample) {','int &transitions,Sample &sample,bool fixedPolicy=false) {');
  replace('if(!path.empty()&&sameMove()&&uniformTree.nodes[current].visits>=2)',
    'if(!fixedPolicy&&!path.empty()&&sameMove()&&uniformTree.nodes[current].visits>=2)');
  replace('int edge=path.empty()?rootEdge:choose(current,true);',
    `int edge=path.empty()?rootEdge:choose(current,!fixedPolicy);
      if(fixedPolicy&&edge<0&&!path.empty())break;`);
  replace('auto &path=sample.path;int current=root;',
    'auto &path=sample.path;int current=root;const int traceActor=world.actor,traceRound=world.round,traceTurn=world.turn;');
  replace('path.push_back({current,edge,child,chance});current=child;',
    `const bool endDie=world.phase==Round||world.phase==Over||world.round!=traceRound||world.turn!=traceTurn||world.actor!=traceActor;
      path.push_back({current,edge,child,chance,endDie});current=child;
      if(fixedPolicy&&!uniformTree.nodes[current].visits)break;`);
  replace('auto &leaf=graph[current];++leaf.leafSamples;',`int prefix=0;
    for(const auto &leg:path){
      const auto key=trailKey(leg.edge,leg.child);
      const auto it=trail[prefix].next.find(key);
      int next;
      if(it==trail[prefix].next.end()){
        next=int(trail.size());trail[prefix].next.emplace(key,next);trail.emplace_back();
      } else next=it->second;
      ++trail[next].count;prefix=next;
      if(leg.endDie)break;
    }
    auto &leaf=graph[current];++leaf.leafSamples;`);
  replace('    ensure(root,source);\n    while(wc_now()<deadline) {',
    `    ensure(root,source);
    const double begin=wc_now(),reviewAt=begin+(deadline-begin)*.5;
    int rounds=0;
    while(wc_now()<deadline) {`);
  replace('      const int first=choose(root,true);',`      // Continue discovering new lines after comparisons start. A common
      // budget, not a fixed visit count, determines when these stop.
      bool reviewing=(++rounds%4!=0)&&wc_now()>=reviewAt&&firstsCovered(root);
      if(reviewing&&reference<0){
        reference=choose(root,false);
        if(reference>=0)raceRoot=root;
      }
      const int rival=reviewing&&reference>=0?challenger(root):-1;
      reviewing=rival>=0;
      const int first=reviewing?reference:choose(root,true);`);
  replace('const int second=choose(root,true,first);','const int second=reviewing?rival:choose(root,true,first);');
  replace('root,first,deadline,transitions,a))break;','root,first,deadline,transitions,a,reviewing))break;');
  replace('root,second,deadline,transitions,b);','root,second,deadline,transitions,b,reviewing);');
  replace('      commit(root,a);',`      if(reviewing&&both){
        differences[second].add(b.result-a.result);++racingPairs;
      }
      if(!reviewing||both)commit(root,a);`);
  replace('put(root<0?0:replySearch.graph[root].estimate);',
    'const int winner=root<0?-1:replySearch.choose(root,false);put(winner<0?0:replySearch.decisionValue(root,winner));');
  replace('int count(int limit = 2048)',header('mcts-root-audit.hpp')+'\nint count(int limit = 2048)');
  replace('op != 22) || difficulty','op != 22 && op != 23 && op != 24) || difficulty');
  replace('} else if(op==22){writeReplyTrace();','} else if(op==23){writeReplySnapshot(s);\n  } else if(op==24){writeRaceTrace();\n  } else if(op==22){writeReplyTrace();');
  return source;
}
