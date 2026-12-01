// Offline counterfactual probes; never linked into the playing policy.
#define WC_ENDPOINT_LIBRARY
#include "mcts-resource-alternatives.cpp"
#include <numeric>
#include <random>

struct Route {
  vector<Action> path;
  std::array<int,7> differential;
  double heuristic;
  std::string key;
};

vector<Route> routes(const State &root,const Action first,std::mt19937 &rng) {
  State after=advance(root,first);
  vector<Route> completed;
  std::unordered_set<std::string> seen;
  auto admit=[&](const State &s,vector<Action> path) {
    if(!complete(s,root))return;
    auto k=stateKey(s);if(!seen.insert(k).second)return;
    const auto a=score(s,root.actor),b=score(s,1-root.actor);
    Route x{std::move(path),{},positionValue(s,root.actor),std::move(k)};
    for(int i=0;i<7;i++)x.differential[i]=a[i]-b[i];
    completed.push_back(std::move(x));
  };
  if(complete(after,root)){admit(after,{first});return completed;}
  for(int width:{24,72}){
    int nodes=0;SearchBudget budget{nodes,width*220,1e30};
    for(const auto &p:planTurn(after,width,24,budget)){
      auto path=p.path;path.insert(path.begin(),first);admit(p.s,std::move(path));
    }
  }
  // Include legal choices which the production heuristic can eliminate.
  // For each draw, randomize one or more decisions along a mostly greedy
  // chain. Alternate which score component breaks ties. This is retrospective
  // proposal generation on the frozen physical world, not online foresight.
  for(int sample=0;sample<60;sample++){
    State s=after;vector<Action> path{first};
    const int criterion=sample%9;
    while(!complete(s,root)){
      auto actions=legal(s);assert(!actions.empty()&&path.size()<250);
      double maximum=-1e100;Action selected=actions.front();State bestState;
      for(const auto &a:actions){
        State t=advance(s,a);
        const auto own=score(t,root.actor),op=score(t,1-root.actor);
        double v=value(t,root.actor);
        if(criterion<7)v+=2.*(own[criterion]-op[criterion]);
        else if(criterion==7)v+=total(t,root.actor)-total(t,1-root.actor);
        const double noise=(double(rng())/double(rng.max()))*(sample%4)*5.;
        if(v+noise>maximum){maximum=v+noise;selected=a;bestState=std::move(t);}
      }
      path.push_back(selected);s=std::move(bestState);
    }
    admit(s,std::move(path));
  }
  return completed;
}
int main(){
  std::cin>>ilen;for(int i=0;i<ilen;i++)std::cin>>input[i];const int version=get();readGlobals();
  State s=readState();if(version==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
  assert(!invalid&&ri==ilen&&check(s)&&s.phase==Turn);
  auto first=legal(s);std::mt19937 rng(592718);std::unordered_map<std::string,int> idsByState;
  for(size_t group=0;group<first.size();++group){
    auto options=routes(s,first[group],rng);assert(!options.empty());
    std::vector<int> ids(options.size());std::iota(ids.begin(),ids.end(),0);
    std::vector<int> chosen;
    auto add=[&](int i){if(std::find(chosen.begin(),chosen.end(),i)==chosen.end())chosen.push_back(i);};
    for(int criterion=0;criterion<9;criterion++){
      auto metric=[&](int j){const auto &r=options[j];if(criterion==0)return r.heuristic;
        if(criterion==1)return double(std::accumulate(r.differential.begin(),r.differential.end(),0));
        return double(r.differential[criterion-2]);};
      std::stable_sort(ids.begin(),ids.end(),[&](int a,int b){
        double va=metric(a),vb=metric(b);return va==vb?options[a].heuristic>options[b].heuristic:va>vb;});
      const size_t k=criterion==0?5:criterion>=7?3:2;
      for(size_t i=0;i<std::min(k,ids.size());i++)add(ids[i]);
    }
    std::shuffle(ids.begin(),ids.end(),rng);for(size_t i=0;i<std::min(size_t(5),ids.size());i++)add(ids[i]);
    std::cout<<"G "<<group<<' '<<options.size()<<' '<<chosen.size()<<' ';printAction(first[group]);std::cout<<'\n';
    for(int id:chosen){const auto &r=options[id];const int endpoint=idsByState.try_emplace(r.key,int(idsByState.size())).first->second;
      std::cout<<"E "<<group<<' '<<endpoint<<' ';printPath(r.path);std::cout<<'\n';}
  }
  int count=0;std::cin>>count;State actual=s;
  for(int i=0;i<count;++i){
    Action a;std::cin>>a.t>>a.a>>a.b>>a.c>>a.d;
    auto ls=legal(actual);assert(std::find(ls.begin(),ls.end(),a)!=ls.end());
    actual=advance(std::move(actual),a);
  }
  assert(complete(actual,s));auto it=idsByState.find(stateKey(actual));
  std::cout<<"A "<<(it==idsByState.end()?-1:it->second)<<'\n';
}
