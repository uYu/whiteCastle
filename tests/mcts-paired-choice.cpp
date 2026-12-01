// A toy terminal game whose random difficulty is shared by all actions. It
// isolates evidence fusion and deadline behavior from any White Castle route.
#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <vector>
using std::vector;
enum {Turn,Over};
struct State {int phase=Turn,world=0,reward=0;};
struct UniformEdge {
  int group=0,visits=1,boundary=1;
  bool prepared=true;
  double sum=0;
  vector<int> path;
  vector<uint64_t> keys{0};
};
struct UniformNode {int visits=0,leafVisits=0;vector<int> firstActions;vector<UniformEdge> edges;};
struct SearchBudget {int &nodes;int limit;double deadline;};
static double ticks;
static bool exactMode;
static vector<int> payoffs;
double wc_now(){return ticks++;}
State sampleHidden(State s,uint32_t seed){s.world=static_cast<int>(seed%173)-86;return s;}
uint64_t publicHash(State){return 0;}
State advance(State s,int a){s.reward=payoffs.at(a);if(exactMode)s.phase=Over;return s;}
bool macroChance(State,State){return false;}
bool turnDone(State,State){return true;}
bool rollout(State &s,SearchBudget&,int){s.phase=Over;return true;}
struct {
  vector<UniformNode> nodes;
  double terminal(State s)const{return s.reward+(exactMode?0:s.world);}
  void prepare(int root,int edge,const State&,double,int&){nodes[root].edges[edge].prepared=true;}
} uniformTree;
void put(double){}
void writeContinuationProposals(){}
#include "../scripts/mcts-paired-choice.hpp"

void setup(const vector<int> &rewards,const vector<double> &treeMeans) {
  ticks=0;exactMode=false;payoffs=rewards;pairedChoice={};
  UniformNode node;
  for(int i=0;i<int(rewards.size());++i){
    UniformEdge edge;edge.group=i;edge.visits=100;edge.sum=treeMeans[i]*100;
    node.firstActions.push_back(i);edge.path={i};node.visits+=100;node.edges.push_back(edge);
  }
  uniformTree.nodes={node};
}
int main(){
  int transitions=0;
  setup({0,4},{5,0});
  const int winner=pairedChoiceBest({},0,0,4000,transitions);
  assert(winner==1&&pairedChoice.rows[1].samples>100);
  assert(pairedChoice.rows[1].pairedDelta==4&&pairedChoice.rows[1].standardError()==0);
  assert(ticks>=4000);
  setup({0,20},{5,0});
  pairedChoiceBest({},0,0,8,transitions);
  assert(pairedChoice.rows[1].samples==1&&pairedChoice.selected==0);
  setup({0,1,2,3,4,5,6,7,8,25},{9,8,7,6,5,4,3,2,1,0});
  uniformTree.nodes[0].edges[9].prepared=false;
  uniformTree.nodes[0].edges[9].visits=0;
  assert(!pairedChoiceReady(0));
  exactMode=true;
  assert(pairedChoiceBest({},0,0,4000,transitions)==9);
  assert(ticks<4000&&int(pairedChoice.rows.size())==10);
}
