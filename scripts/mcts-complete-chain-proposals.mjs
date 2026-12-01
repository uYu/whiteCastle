import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

export function applyCompleteChainProposals(input) {
  let src=input;
  function change(from,to) {
    assert.equal(src.split(from).length,2,from);
    src=src.replace(from,()=>to);
  }
  const header=readFileSync(new URL('./mcts-complete-chain-proposals.hpp',import.meta.url),'utf8');
  change('static UniformTree uniformTree;', 'static UniformTree uniformTree;\n'+header);
  change('replySearch.startCall();uniformTrace={};','replySearch.startCall();complete_chains::menus.clear();uniformTrace={};');
  change('      proposeStochastic(uniformTree,root,source,deadline,transitions);',
         '      proposeStochastic(uniformTree,root,source,deadline,transitions);\n      complete_chains::widen(uniformTree,root,source,deadline,transitions);');
  change('auto &path=sample.path;int current=root;',`auto &path=sample.path;int current=root;
    const int moveRound=world.round,moveTurn=world.turn,moveActor=world.actor;
    auto sameMove=[&]{return world.phase!=Over&&world.phase!=Round&&world.round==moveRound&&world.turn==moveTurn&&world.actor==moveActor;};`);
  change('      int edge=path.empty()?rootEdge:choose(current,true);',`      if(!path.empty()&&sameMove()&&uniformTree.nodes[current].visits>=2)
        complete_chains::widen(uniformTree,current,world,deadline,transitions);
      int edge=path.empty()?rootEdge:choose(current,true);`);
  change('      if(!uniformTree.nodes[current].visits)break;', '      if(!uniformTree.nodes[current].visits&&!sameMove())break;');
  return src;
}
