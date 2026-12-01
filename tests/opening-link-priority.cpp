#include <cassert>
#include <iostream>
#define main white_castle_protocol_main
#include "../native/white_castle.cpp"
#undef main
#include "../scripts/opening-link-search.hpp"

OpeningEdge edge(bool certificate,double payoff,double coverage,int visits=10) {
  OpeningEdge e(vector<Action>{{ChooseA,certificate?1:0}});e.certified=certificate;e.visits=visits;e.sum=payoff*visits;
  for(int actor=0;actor<2;actor++){
    e.linkSum[actor]=coverage*visits;e.linkedVisits[actor]=coverage==1?visits:0;e.linkedProfit[actor]=coverage==1?e.sum:0;
  }
  return e;
}
int main(){
  OpeningNode node;node.actor=0;node.diceActive=true;node.certificates=1;node.visits=20;
  node.edges.push_back(edge(false,1000,1));node.edges.push_back(edge(true,-100,1));
  openingTree={};openingTree.perspective=0;openingTree.nodes.push_back(node);
  assert(openingBest(0)==1);assert(openingSelect(0)==1); // profit cannot veto a current certificate
  openingTree.nodes[0].mainDone=true;
  assert(openingBest(0)==0); // no second deployment is demanded after progress
  openingTree.nodes[0]=node;openingTree.nodes[0].diceActive=false;openingTree.nodes[0].certificates=0;
  openingTree.nodes[0].edges[0]=edge(false,1000,.5);openingTree.nodes[0].edges[1]=edge(false,-100,1);
  assert(openingBest(0)==1); // drafting prioritises linked plans over terminal profit
  openingTree.nodes[0].edges[0]=edge(false,1000,.5);openingTree.nodes[0].edges[1]=edge(false,-100,.8);
  assert(openingBest(0)==1); // if none fully satisfies the goal, coverage remains primary
  openingTree.nodes[0].edges[0]=edge(false,100,1);openingTree.nodes[0].edges[1]=edge(false,-10,1);
  assert(openingBest(0)==0);openingTree.nodes[0].actor=1;assert(openingBest(0)==1); // profit uses the acting player's sign
  openingTree.nodes[0].edges[0].linkSum[1]=2;openingTree.nodes[0].edges[0].linkedVisits[1]=0;
  assert(openingBest(0)==1); // each player pursues its own linkage, not sabotage of the other's goal
  assert(node.edges[0].sum==10000&&node.edges[1].sum==-1000); // no score bonus was inserted
  std::cout<<"Link-first eligibility, completed-action release, drafting priority and actor objectives pass\n";
}
