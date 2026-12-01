// Check each serialized counterexample independently of the minimax search.
#define WC_ENDPOINT_LIBRARY
#include "mcts-resource-alternatives.cpp"
State applySequence(State s) {
  int size;std::cin>>size;assert(size>0&&size<300);
  for(int i=0;i<size;i++) {
    Action a;std::cin>>a.t>>a.a>>a.b>>a.c>>a.d;
    const auto before=legal(s);assert(std::find(before.begin(),before.end(),a)!=before.end());
    s=advance(std::move(s),a);
  }
  return s;
}
int main(){
  std::cin>>ilen;for(int i=0;i<ilen;i++)std::cin>>input[i];const int ver=get();readGlobals();
  State root=readState();if(ver==2){root.confirmRewardsAfterStep=get();root.confirmRewardsMask=get();}
  assert(!invalid&&ri==ilen&&check(root)&&root.phase==Turn&&root.round==3&&root.turn==4);
  int rows,rootCount,best;std::cin>>rows>>rootCount>>best;
  std::unordered_set<std::string> ends;
  int exact=0,dominated=0;
  for(int i=0;i<rows;i++){
    int isExact,upper;std::cin>>isExact>>upper;std::array<int,14> scores{};for(auto &v:scores)std::cin>>v;
    auto child=applySequence(root);assert(child.phase==Turn&&child.turn==5&&child.actor!=root.actor);
    assert(ends.insert(stateKey(child)).second);
    auto final=applySequence(std::move(child));assert(final.phase==Over);
    const int diff=total(final,root.actor)-total(final,1-root.actor);
    assert(upper==(diff?diff*4:(final.order[0]==root.actor?1:-1)) && upper<=best);
    for(int side=0;side<2;side++){auto fs=score(final,side);for(int col=0;col<7;col++)assert(fs[col]==scores[7*side+col]);}
    if(isExact)exact++;else dominated++;
  }
  assert(int(ends.size())==rootCount);
  std::cout<<ends.size()<<' '<<exact<<' '<<dominated<<'\n';
}
