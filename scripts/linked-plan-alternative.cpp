// Offline paired ablation at the original decision boundary. Includes all
// rule transitions, the hidden-state sampler and search from the frozen core.
#define main whiteCastleProtocolMain
#include CORE_FILE
#undef main
#include <cassert>
#include <fstream>
#include <iomanip>
#include <limits>
#include <numeric>
#include <stdexcept>
using Path = vector<Action>;
using std::cout;
using std::cin;
constexpr int holdout = 32;
static std::ofstream archive;
static int gameId, ply, seat;

void actionsJson(std::ostream& w, const Path& actions) {
  w << '[';
  for(size_t i=0;i<actions.size();++i) {
    auto a=actions[i];
    if(i) w<<',';
    w<<a.t<<','<<a.a<<','<<a.b<<','<<a.c<<','<<a.d;
  }
  w<<']';
}
static State checked(const State& s, Action a) {
  const auto choices=legal(s);
  assert(std::find(choices.begin(),choices.end(),a)!=choices.end());
  State n=advance(s,a);
  assert(!invalid);
  return n;
}
static Action die(const Path& p) {
  for(auto a:p) if(a.t==PlaceA) return a;
  throw std::logic_error("Missing placement");
}
static bool sameDie(Action a,Action b) {return a.a==b.a && a.b==b.b;}
static bool reveal(const State& s, const State& n) {
  return n.rng!=s.rng || n.decks[0].size()!=s.decks[0].size() ||
         n.decks[1].size()!=s.decks[1].size();
}
// A script is valid up to and including a reveal. Its continuation belongs
// to the same rollout policy on both sides of the comparison.
static State prefix(const State& s, Path& p) {
  State n=s;
  for(size_t i=0;i<p.size();++i) {
    n=checked(n,p[i]);
    if(reveal(s,n)||turnDone(n,s)) {p.resize(i+1); break;}
  }
  return n;
}

struct Proposal {
  Path actions;
  Action placement;
  double value;
  double sum=0;
  int probes=0;
};
static uint32_t salt(uint32_t block,int world) {
  // Distinct indexed streams for generating candidates, ranking and evaluation.
  // The same game and decision share a stream across both policies and routes.
  return ((block<<24) | (uint32_t(gameId)<<16) | (uint32_t(ply)<<8) |
          uint32_t(world+1)) * 0x9e3779b9u;
}
static vector<Proposal> proposals(const State& s, Action played) {
  vector<Proposal> pool;
  const auto start=mainActionSignature(s,seat);
  auto consider = [&](const State& model,Path p,double value) {
    auto t=prefix(model,p);
    if(!completedMainAction(start,t,seat)) return;
    if(std::any_of(pool.begin(),pool.end(),[&](const auto& x){return x.actions==p;}))return;
    pool.push_back({p,die(p),value});
  };
  for(int k=0;k<2;++k){
    State model=sampleHidden(s,salt(1,k));
    int nodes=0;
    SearchBudget b{nodes,180000,1e100};
    vector<Node> scoring;
    auto plans=planTurn(model,128,72,b,&scoring);
    for(const auto* block:{&plans,&scoring})
      for(const auto& n:*block)if(turnDone(n.s,model))consider(model,n.path,n.v);
  }
  // Supply a legal witness when a narrow proposal beam missed a feasible
  // same-die deployment. This search never follows any unobserved reveal.
  auto witness=[&](bool onlySame) {
    auto model=sampleHidden(s,salt(1,2));
    Path path;
    std::unordered_set<uint64_t> visited;
    auto dfs=[&](auto&& recur,const State& t)->bool {
      if(turnDone(t,model)||reveal(model,t)) {
        if(!completedMainAction(start,t,seat))return false;
        consider(model,path,positionValue(t,seat));
        return true;
      }
      if(!visited.insert(positionHash(t)).second)return false;
      for(const auto& a:legal(t)){
        if(a.t==PlaceA&&onlySame&&!sameDie(a,played))continue;
        path.push_back(a);
        State n=advance(t,a);assert(!invalid);
        if(recur(recur,n))return true;
        path.pop_back();
      }
      return false;
    };
    dfs(dfs,model);
  };
  if(std::none_of(pool.begin(),pool.end(),[&](const auto& x){return sameDie(x.placement,played);}))witness(true);
  if(pool.empty())witness(false);
  std::stable_sort(pool.begin(),pool.end(),[](const auto&a,const auto&b){return a.value>b.value;});
  vector<Proposal> out;
  for(const auto& x:pool)if(sameDie(x.placement,played)){out.push_back(x);break;}
  for(bool diverse:{true,false})for(const auto& x:pool) {
    if(out.size()>=8)return out;
    if(std::none_of(out.begin(),out.end(),[&](const auto& p){
        return diverse ? p.placement==x.placement : p.actions==x.actions;}))out.push_back(x);
  }
  return out;
}

struct Result { int mine,theirs; int margin() const {return mine-theirs;} };
static Result scoreBranch(const State& world,const Path& script,bool direct,
                          int policy,int worldIndex,int plan) {
  State s=world;
  for(auto a:script)s=checked(s,a);
  assert(completedMainAction(mainActionSignature(world,seat),s,seat)==direct);
  traceActions=script;
  int nodes=0;
  SearchBudget b{nodes,10000000,1e100};
  const int width=policy==0?16:policy==1?8:12;
  bool ok=rolloutPolicy(s,b,width,policy==1?1:2);
  assert(ok && !invalid && s.phase==Over);
  // Independently reapply each recorded operation. Include screening trials
  // as well as both arms of every holdout pair in the terminal ledger.
  State replay=world;
  for(const auto& a:traceActions)replay=checked(replay,a);
  assert(replay.phase==Over && replay.order==s.order);
  archive<<"{\"id\":"<<gameId<<",\"ply\":"<<ply<<",\"seat\":"<<seat
         <<",\"policy\":"<<policy<<",\"world\":"<<worldIndex
         <<",\"salt\":"<<salt(policy==2?2:3,worldIndex)<<",\"proposal\":"<<plan
         <<",\"prefix\":"<<script.size()<<",\"scores\":[";
  for(int k:{0,1}) {
    auto v=score(s,k);
    assert(score(replay,k)==v);
    archive<<(k?",[":"[");
    for(int j=0;j<7;++j)archive<<(j?",":"")<<v[j];
    archive<<']';
  }
  archive<<"],\"firstSeat\":"<<s.order[0]<<",\"actions\":";
  actionsJson(archive,traceActions);
  archive<<"}\n";
  return {int(total(s,seat)),int(total(s,1-seat))};
}

struct Differences {
  double sum=0,ss=0,own=0,other=0;
  int higher=0,lower=0;
  void add(Result a,Result b) {
    const double d=a.margin()-b.margin();
    sum+=d;ss+=d*d;own+=a.mine-b.mine;other+=a.theirs-b.theirs;
    higher+=d>0;lower+=d<0;
  }
  void report(const char* suffix) const {
    const double se=std::sqrt(std::max(0.,ss-sum*sum/holdout)/(holdout-1)/holdout);
    cout<<",\"delta"<<suffix<<"\":"<<sum/holdout<<",\"se"<<suffix<<"\":"<<se
        <<",\"own"<<suffix<<"\":"<<own/holdout<<",\"other"<<suffix<<"\":"<<other/holdout
        <<",\"higher"<<suffix<<"\":"<<higher<<",\"lower"<<suffix<<"\":"<<lower;
  }
};
static void examinePosition(const State& s,Path actual) {
  const auto n=prefix(sampleHidden(s,salt(1,3)),actual);
  assert(turnDone(n,s)&&!completedMainAction(mainActionSignature(s,seat),n,seat));
  const auto played=die(actual);
  auto pool=proposals(s,played);
  cout<<"{\"id\":"<<gameId<<",\"ply\":"<<ply<<",\"seat\":"<<seat
      <<",\"candidates\":"<<pool.size()<<",\"hasSameDie\":"
      <<(std::any_of(pool.begin(),pool.end(),[&](const auto& x){return sameDie(played,x.placement);})?"true":"false");
  if(pool.empty()){
    cout<<",\"n\":0,\"delta\":null,\"se\":null,\"deltaAlt\":null,\"seAlt\":null,\"sameDie\":null,\"path\":[]}"<<std::endl;
    return;
  }
  vector<int> active(pool.size());
  std::iota(active.begin(),active.end(),0);
  for(int j=0;j<12;++j) {
    auto world=sampleHidden(s,salt(2,j));
    for(int k:active) {
      auto& c=pool[k];
      c.sum+=scoreBranch(world,c.actions,true,2,j,k).margin();
      ++c.probes;
    }
    std::stable_sort(active.begin(),active.end(),[&](int a,int b){return pool[a].sum>pool[b].sum;});
    if(j==3 && active.size()>3)active.resize(3);
  }
  const int pick=active.front();
  const auto& p=pool[pick];
  cout<<",\"n\":"<<holdout<<",\"winnerIndex\":"<<pick<<",\"sameDie\":"
      <<(sameDie(played,p.placement)?"true":"false")<<",\"path\":";
  actionsJson(cout,p.actions);
  Differences stats[2];
  for(int j=0;j<holdout;++j) {
    const auto world=sampleHidden(s,salt(3,j));
    for(int policy:{0,1}){
      auto r=scoreBranch(world,actual,false,policy,j,-1);
      auto a=scoreBranch(world,p.actions,true,policy,j,pick);
      stats[policy].add(a,r);
    }
  }
  stats[0].report("");stats[1].report("Alt");
  cout<<'}'<<std::endl;
}
int main(int argc,char**argv) {
  assert(argc==2);archive.open(argv[1]);assert(archive.good());
  cout<<std::setprecision(12);
  while(cin>>gameId>>ilen) {
    assert(ilen>0&&ilen<CAP);
    for(int j=0;j<ilen;j++)cin>>input[j];
    ri=wi=0;invalid=record=false;events.clear();
    int v=get();readGlobals();State s=readState();
    assert(v==1||v==2);
    if(v==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
    assert(!invalid&&check(s));
    vector<State> states{s};
    Path actions;
    const int count=get();
    for(int j=0;j<count;j++){
      Action a{get(),get(),get(),get(),get()};
      s=checked(s,a);
      states.push_back(s);actions.push_back(a);
    }
    assert(s.phase==Over);
    for(int k:{0,1})for(int x:score(s,k))assert(get()==x);
    seat=get();ply=0;
    for(int j=0;j<18;j++){
      const int first=get(),end=get(),pure=get();
      if(states[first].actor!=seat)continue;
      ++ply;
      if(!pure)continue;
      assert(states[first].phase==Turn&&turnDone(states[end],states[first]));
      examinePosition(states[first],Path(actions.begin()+first,actions.begin()+end));
    }
    assert(ri==ilen&&ply==9&&!invalid);
  }
  archive.close();assert(!archive.fail());
  return 0;
}
