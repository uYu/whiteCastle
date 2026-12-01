// Measure the consequence of changing exactly one full die, holding every
// subsequent recorded rule action and the acting seat/phase fixed.
#define WC_ENDPOINT_LIBRARY
#include "mcts-resource-alternatives.cpp"
vector<Action> inputPath(){
  int size;std::cin>>size;assert(size>=0&&size<=1800);vector<Action> path(size);
  for(auto &a:path)std::cin>>a.t>>a.a>>a.b>>a.c>>a.d;return path;
}
struct Frame {int actor,round,turn,phase;};
int main(){
 std::cin>>ilen;for(int i=0;i<ilen;i++)std::cin>>input[i];int ver=get();readGlobals();State root=readState();
 if(ver==2){root.confirmRewardsAfterStep=get();root.confirmRewardsMask=get();}assert(!invalid&&ri==ilen&&check(root));
 auto actual=inputPath(),tail=inputPath();State observed=root;for(auto a:actual)observed=advance(std::move(observed),a);
 vector<Frame> frames;for(auto a:tail){
   frames.push_back({observed.actor,observed.round,observed.turn,observed.phase});observed=advance(std::move(observed),a);
 }
 assert(observed.phase==Over);
 int rows;std::cin>>rows;
 for(int i=0;i<rows;i++){
   int index;std::cin>>index;auto path=inputPath();State s=root;
   for(auto a:path){const auto ls=legal(s);assert(std::find(ls.begin(),ls.end(),a)!=ls.end());s=advance(std::move(s),a);}
   size_t applied=0;for(int j=0;j<int(tail.size());j++){
     const auto &f=frames[j];if(f.actor!=s.actor||f.round!=s.round||f.turn!=s.turn||f.phase!=s.phase)break;
     const auto &a=tail[j];const auto ls=legal(s);if(std::find(ls.begin(),ls.end(),a)==ls.end())break;
     s=advance(std::move(s),a);++applied;
   }
   if(applied!=tail.size()||s.phase!=Over)continue;
   std::cout<<index;for(int side=0;side<2;side++)for(int c:score(s,side))std::cout<<' '<<c;std::cout<<' '<<s.order[0]<<'\n';
 }
}
