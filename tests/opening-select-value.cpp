#include <cassert>
#include <cmath>
#include <iostream>
#define main white_castle_protocol_main
#include "../native/white_castle.cpp"
#undef main
#include "../scripts/opening-link-search.hpp"

OpeningEdge option(int first,bool certified,double payoff,double coverage,int visits=1){
  OpeningEdge e(vector<Action>{{ChooseA,first}});e.certified=certified;e.visits=visits;e.sum=payoff*visits;
  for(int p=0;p<2;p++){e.linkSum[p]=coverage*visits;e.linkedVisits[p]=coverage==1?visits:0;e.linkedProfit[p]=coverage==1?e.sum:0;}
  return e;
}
void install(vector<OpeningEdge> edges,int actor=0){
  openingTree={};openingTree.perspective=0;OpeningNode n;n.actor=actor;n.edges=std::move(edges);
  for(const auto &e:n.edges)n.visits+=e.visits;
  openingTree.nodes.push_back(std::move(n));
}
vector<int> simulate(const vector<double> &payoffs,const vector<double> &coverages,int actor=0){
  vector<OpeningEdge> edges;for(size_t i=0;i<payoffs.size();i++)edges.push_back(option(int(i),true,payoffs[i],coverages[i]));install(std::move(edges),actor);
  for(int j=0;j<2000;j++){
    const int i=openingSelect(0);assert(i>=0);auto &n=openingTree.nodes[0];auto &e=n.edges[i];n.visits++;e.visits++;e.sum+=payoffs[i];
    for(int p=0;p<2;p++){e.linkSum[p]+=coverages[i];if(coverages[i]==1){e.linkedVisits[p]++;e.linkedProfit[p]+=payoffs[i];}}
  }
  vector<int> counts;for(const auto &e:openingTree.nodes[0].edges)counts.push_back(e.visits);return counts;
}
int main(){
  auto counts=simulate({20,0},{1,1});assert(counts[0]>counts[1]*5);
  const auto shifted=simulate({20200,200},{1,1});assert(counts==shifted); // units and offset do not alter allocation
  const auto opponent=simulate({20,0},{1,1},1);assert(opponent[1]>opponent[0]*5);
  const auto equal=simulate({0,0},{1,1});assert(std::abs(equal[0]-equal[1])<=1);
  const auto a=simulate({20,0,10000},{1,1,.5}),b=simulate({0,20,-10000},{1,1,.5});
  assert(a[0]+a[1]==b[0]+b[1]);assert(a[2]==b[2]); // value cannot buy a different tier's linkage budget
  install({option(0,false,10000,1),option(1,true,-100,1)});auto &n=openingTree.nodes[0];n.diceActive=true;n.certificates=1;
  assert(openingSelect(0)==1&&openingBest(0)==1);n.mainDone=true;assert(openingBest(0)==0);
  install({option(0,true,10000,.5),option(1,true,-100,1)});assert(openingBest(0)==1);
  install({option(0,true,0,1,0),option(0,true,0,1,0),option(1,true,0,1,0)});
  assert(openingSelect(0)==0);openingTree.nodes[0].edges[0]=option(0,true,0,1);openingTree.nodes[0].visits=1;
  assert(openingSelect(0)==2); // a different first action is covered before extra variants
  std::cout<<"Value UCT allocations "<<counts[0]<<":"<<counts[1]<<"; eligibility, actor sign, tier independence, coverage and scale invariance pass\n";
}
