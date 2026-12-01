// Count the exact full-move endpoints to put the retrospective shortlist's
// coverage in context. A capped run is labelled a lower bound.
#define WC_ENDPOINT_LIBRARY
#include "mcts-resource-alternatives.cpp"
#include <chrono>

struct Census {
  const State &root;
  std::unordered_set<std::string> terminals,intermediate;
  int64_t visits=0;
  bool capped=false;
  int64_t limit=1300000;
  void visit(State s){
    if(capped)return;
    if(++visits>limit){capped=true;return;}
    auto k=stateKey(s);
    if(complete(s,root)){terminals.insert(std::move(k));return;}
    if(!intermediate.insert(std::move(k)).second)return;
    for(const auto &a:legal(s))visit(advance(s,a));
  }
};
int main(int argc,char **argv){
  std::cin>>ilen;for(int i=0;i<ilen;i++)std::cin>>input[i];int version=get();readGlobals();
  State s=readState();if(version==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
  assert(!invalid && check(s) && ri==ilen);
  Census c{s,{},{}};if(argc==2)c.limit=std::stoll(argv[1]);c.visit(s);
  std::cout<<c.terminals.size()<<' '<<c.intermediate.size()<<' '<<c.visits<<' '<<c.capped<<'\n';
}
