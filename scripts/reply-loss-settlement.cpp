// Enumerate the current actor's round-end reward sequence in the real referee.
#define WC_ENDPOINT_LIBRARY
#include "mcts-resource-alternatives.cpp"

int main() {
  std::cin>>ilen;for(int i=0;i<ilen;i++)std::cin>>input[i];
  const int version=get();readGlobals();State root=readState();
  if(version==2){root.confirmRewardsAfterStep=get();root.confirmRewardsMask=get();}
  assert(!invalid&&check(root)&&ri==ilen&&root.phase==Resolve&&root.turn==6);
  std::unordered_set<std::string> seen;
  vector<Action> path;int ends=0;
  const auto visit=[&](const auto &self,const State &s)->void {
    if(!seen.insert(stateKey(s)).second)return;
    if(turnDone(s,root)){std::cout<<ends++<<' ';printPath(path);std::cout<<'\n';return;}
    for(const auto &a:legal(s)){path.push_back(a);self(self,advance(s,a));path.pop_back();}
  };
  visit(visit,root);
}
