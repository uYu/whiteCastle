// Paired terminal differences cancel a common world's additive difficulty.
// A directly solved reward stays exact even if another comparison was noisy.
#include <algorithm>
#include <cassert>
#include <cmath>
#include <vector>
using std::vector;
struct Edge {int group=0,visits=0;bool prepared=false,chance=false;};
struct Node {vector<int> firstActions;vector<Edge> edges;bool solved=false;};
struct Outcome {int child;};
struct Branch {vector<Outcome> outcomes;double estimate;};
struct Reply {vector<Branch> branches;};
struct {vector<Node> nodes;} uniformTree;
struct Search {
  vector<Reply> graph;
  double branchValue(int id,int e)const{return graph[id].branches[e].estimate;}
#include "../scripts/mcts-root-race.hpp"
};
int main(){
  uniformTree.nodes.resize(3);
  auto &n=uniformTree.nodes[0];
  n.firstActions={0,1,2};
  n.edges={{0,60,true,false},{1,30,true,true},{2,6,true,false}};
  uniformTree.nodes[2].solved=true;
  Search s;s.graph.push_back({{{{{1}},3.},{{{1}},1.},{{{2}},2.}}});
  assert(s.firstsCovered(0));
  s.raceRoot=0;s.reference=0;
  const int rival=s.challenger(0);
  assert(rival>=1);
  assert(s.decisionValue(0,0)>s.decisionValue(0,1));
  for(int world=0;world<12;++world){
    double difficulty=world%2?50.:-50.;
    s.differences[1].add((difficulty+6.)-(difficulty+2.));
    ++s.racingPairs;
  }
  assert(s.differences[1].mean==4.);
  assert(s.decisionValue(0,1)>s.decisionValue(0,0));
  assert(s.decisionValue(0,2)==2.);
  s.differences[2].add(-100.);
  assert(s.decisionValue(0,2)==2.);
  n.edges[2].visits=0;
  assert(!s.firstsCovered(0));
}
