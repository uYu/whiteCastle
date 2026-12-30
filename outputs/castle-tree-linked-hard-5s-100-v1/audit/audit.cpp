// Run on the frozen experiment's actual die boundaries. No live search is changed.
#define main whiteCastleProtocolMain
#include "../production.cpp"
#undef main
#include "../castle-tree-value.hpp"
#include <cassert>
#include <fstream>

int main(int argc, char **argv) {
  assert(argc == 4);
  std::ifstream f(argv[1],std::ios::binary);
  int repeats=std::stoi(argv[2]), skip=std::stoi(argv[3]);
  int id=0;
  std::cout << std::setprecision(13);
  std::cout << "game,ply,prev,eligible,seat0_final,heuristic,cat,rollout,one_rollout,rollout_sd\n";
  while(f.peek()!=EOF){
    double length=0;
    f.read(reinterpret_cast<char*>(&length),sizeof(length));
    assert(length>=1 && length<=CAP);
    ilen=int(length);
    f.read(reinterpret_cast<char*>(input),ilen*sizeof(double));
    assert(f);
    if(++id<=skip) continue;
    ri=wi=0;invalid=record=false;events.clear();
    const int version=get(); assert(version==1 || version==2);
    readGlobals();
    State s=readState();
    if(version==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
    assert(!invalid && check(s));
    const int actions=count(10000),expected=ri+actions*5;
    assert(expected+32==ilen);
    int completed=0, prev=-1, times[2]={0,0},y=0;
    for(int k=0;k<7;k++)y+=input[expected+18+k]-input[expected+25+k];
    for(int i=0;i<actions;i++){
      if(s.phase==Turn && (s.round-1)*6+s.turn==completed){
        assert(completed<18 && i==input[expected+completed]);
        const double h=positionValue(s,0),tree=castle_tree::estimate(s,0);
        const bool eligible=prev>=0 && times[prev]>=2;
        double sum=0,sq=0,first=0;
        for(int j=0;j<repeats;j++){
          // The same salt sequence is used within paired games. Never read the real future.
          auto n=sampleHidden(s,0x40f71a23u ^ (uint32_t(j+1)*0x9e3779b9u));
          int nodes=0;
          SearchBudget b{nodes,2147483647,1e100};
          bool ok=rolloutPolicy(n,b,24,2);
          assert(ok && n.phase==Over && !invalid);
          double v=terminalMargin(n,0);
          if(!j)first=v;
          sum+=v; sq+=v*v;
        }
        double m=sum/repeats;
        std::cout<<id<<','<<completed+1<<','<<prev<<','<<eligible<<','<<y<<','<<h<<','<<tree<<','<<m<<','<<first<<','<<std::sqrt(std::max(0.,sq/repeats-m*m))<<'\n';
        prev=s.actor; ++times[prev]; ++completed;
      }
      const Action a{get(),get(),get(),get(),get()};
      auto acts=legal(s);
      assert(!invalid && std::find(acts.begin(),acts.end(),a)!=acts.end());
      s=advance(std::move(s),a);
    }
    assert(completed==18 && s.phase==Over);
    ri+=18;
    for(int seat:{0,1})for(int p:score(s,seat)){int expectedScore=get();assert(p==expectedScore);}
    assert(!invalid && ri==ilen);
    std::cout.flush();
  }
  std::cerr<<id-skip<<" replays, "<<repeats<<" continuations per position\n";
}
