// Evaluate the two prefixes from the identical next observation. The stream
// contains no action from any later die, and no final score from the archive.
#define main whiteCastleProtocolMain
#include CORE_FILE
#undef main
#include <cassert>
#include <fstream>
#include <iomanip>
using Path = vector<Action>;
using std::cin;
using std::cout;
static std::ofstream ledger;

static State checked(const State& s,Action a){
  auto available=legal(s);
  assert(std::find(available.begin(),available.end(),a)!=available.end());
  State n=advance(s,a);assert(!invalid);return n;
}
static Path readPath(const State& s) {
  const int n=get();assert(n>0);
  State t=sampleHidden(s,0xf5482bcd);
  const auto observedRng=t.rng;
  Path p;
  for(int j=0;j<n;j++){
    Action a{get(),get(),get(),get(),get()};
    if(turnDone(t,s)||t.rng!=observedRng||s.decks[0].size()!=t.decks[0].size()||s.decks[1].size()!=t.decks[1].size())continue;
    p.push_back(a);t=checked(t,a);
  }
  assert(turnDone(t,s)||t.rng!=observedRng||s.decks[0].size()!=t.decks[0].size()||s.decks[1].size()!=t.decks[1].size());
  return p;
}

static int branch(const State& start,const Path& p,int policy,int actor) {
  State s=start;
  for(auto a:p)s=checked(s,a);
  traceActions=p;
  int nodes=0;
  SearchBudget b{nodes,10000000,1e100};
  assert(rolloutPolicy(s,b,policy?8:16,policy?1:2));
  assert(!invalid&&s.phase==Over);
  State replay=start;
  for(auto a:traceActions)replay=checked(replay,a);
  assert(replay.phase==Over&&replay.order==s.order);
  ledger<<"{\"prefix\":"<<p.size()<<",\"firstSeat\":"<<s.order.front()<<",\"scores\":[";
  for(int k:{0,1}){
    auto v=score(s,k);assert(v==score(replay,k));
    ledger<<(k?",[":"[");
    for(int j=0;j<7;j++)ledger<<(j?",":"")<<v[j];
    ledger<<']';
  }
  ledger<<"],\"actions\":[";
  bool first=true;
  for(const auto& a:traceActions){
    if(!first)ledger<<',';
    first=false;
    ledger<<a.t<<','<<a.a<<','<<a.b<<','<<a.c<<','<<a.d;
  }
  ledger<<"]}";
  return int(total(s,actor)-total(s,1-actor));
}

int main(int argc,char**argv) {
  assert(argc==2);ledger.open(argv[1]);assert(ledger.good());
  int id,ply;
  while(cin>>id>>ply>>ilen) {
    assert(ilen>0&&ilen<CAP);
    for(int j=0;j<ilen;++j)assert(cin>>input[j]);
    ri=wi=0;invalid=record=false;events.clear();
    int version=get();readGlobals();State s=readState();
    assert(version==1||version==2);
    if(version==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
    assert(!invalid&&check(s)&&s.phase==Turn);
    const auto expected=readPath(s),played=readPath(s);
    assert(ri==ilen&&!invalid);
    cout<<"{\"id\":"<<id<<",\"ply\":"<<ply<<",\"n\":32,\"seat\":"<<s.actor
        <<",\"samePrefix\":"<<(expected==played?"true":"false")<<",\"predictPrefix\":"<<expected.size()
        <<",\"actualPrefix\":"<<played.size();
    for(int policy:{0,1}){
      double sum=0,ss=0;int higher=0,lower=0;
      for(int i=0;i<32;++i) {
        uint32_t salt=(0x61000000u|(uint32_t(id)<<16)|(uint32_t(ply)<<8)|uint32_t(i+1))*0x9e3779b9u;
        State world=sampleHidden(s,salt);
        ledger<<"{\"id\":"<<id<<",\"ply\":"<<ply<<",\"seat\":"<<s.actor
              <<",\"policy\":"<<policy<<",\"world\":"<<i<<",\"salt\":"<<salt<<",\"expected\":";
        int a=branch(world,expected,policy,s.actor);
        ledger<<",\"actual\":";
        int b=branch(world,played,policy,s.actor);
        ledger<<"}\n";
        int d=a-b;
        sum+=d;ss+=d*d;higher+=d>0;lower+=d<0;
      }
      const char* suffix=policy?"Alt":"";
      const double se=std::sqrt(std::max(0.,ss-sum*sum/32)/31/32);
      cout<<std::setprecision(12)<<",\"delta"<<suffix<<"\":"<<sum/32<<",\"se"<<suffix<<"\":"<<se
          <<",\"higher"<<suffix<<"\":"<<higher<<",\"lower"<<suffix<<"\":"<<lower;
    }
    cout<<'}'<<std::endl;
  }
  ledger.close();assert(!ledger.fail());
}
