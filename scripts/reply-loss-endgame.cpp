// Exact fixed-card two-die minimax. One verified legal opponent reply suffices
// to refute an alternative; stronger alternatives must survive every reply.
#define WC_ENDPOINT_LIBRARY
#include "mcts-resource-alternatives.cpp"
#include <numeric>
struct NodePath {vector<Action> path;};
struct RootSet {
  const State &root;
  std::unordered_map<std::string,int> endpointIds;
  std::unordered_set<std::string> intermediate;
  vector<NodePath> arms;
  vector<Action> path;
  void walk(const State &s){
    auto key=stateKey(s);
    if(complete(s,root)){
      auto [it,added]=endpointIds.try_emplace(std::move(key),int(arms.size()));
      if(added)arms.push_back({path});return;
    }
    if(!intermediate.insert(std::move(key)).second)return;
    for(auto a:legal(s)){path.push_back(a);walk(advance(s,a));path.pop_back();}
  }
};
struct Outcome {
  int grade=1000000;
  std::array<int,14> scores{};
  vector<Action> path;
};
int grade(const State &finalState,int seat){
  assert(finalState.phase==Over);
  const int diff=total(finalState,seat)-total(finalState,1-seat);
  return diff?diff*4:(finalState.order[0]==seat?1:-1);
}
void setResult(Outcome &out,const State &s,int seat,const vector<Action> &path){
  out.grade=grade(s,seat);out.path=path;
  for(int p=0;p<2;p++){auto row=score(s,p);for(int i=0;i<7;i++)out.scores[p*7+i]=row[i];}
}
bool execLegal(State &s,const vector<Action> &path){
  for(auto a:path){
    if(s.phase==Over)return false;
    auto ls=legal(s);if(std::find(ls.begin(),ls.end(),a)==ls.end())return false;
    s=advance(std::move(s),a);
  }
  return true;
}
struct Replies {
  int seat,threshold;int64_t expanded=0,leaves=0;Outcome result;
  std::unordered_set<std::string> seen;
  vector<Action> path;
  bool visit(const State &s){
    if(!seen.insert(stateKey(s)).second)return true;
    if(s.phase==Over){
      leaves++;
      if(grade(s,seat)<result.grade)setResult(result,s,seat,path);
      return result.grade>threshold;
    }
    expanded++;
    assert(s.actor==1-seat);
    for(const auto a:legal(s)){
      path.push_back(a);const bool go=visit(advance(s,a));path.pop_back();
      if(!go)return false;
    }
    return true;
  }
};
vector<Action> readPath(){int n;std::cin>>n;assert(n>=0&&n<300);vector<Action> path(n);for(auto &a:path)std::cin>>a.t>>a.a>>a.b>>a.c>>a.d;return path;}
int main(){
  std::cin>>ilen;for(int i=0;i<ilen;i++)std::cin>>input[i];int version=get();readGlobals();
  State root=readState();if(version==2){root.confirmRewardsAfterStep=get();root.confirmRewardsMask=get();}
  assert(!invalid&&ri==ilen&&check(root)&&root.phase==Turn&&root.round==3&&root.turn==4);
  RootSet all{root,{},{},{},{}};all.walk(root);
  int count;std::cin>>count;vector<int> priorities;
  for(int j=0;j<count;++j){
    auto path=readPath();State s=root;assert(execLegal(s,path));const int id=all.endpointIds.at(stateKey(s));
    if(std::find(priorities.begin(),priorities.end(),id)==priorities.end())priorities.push_back(id);
  }
  vector<vector<Action>> witnesses{readPath()};
  vector<int> schedule=priorities;for(int j=0;j<int(all.arms.size());j++)if(std::find(priorities.begin(),priorities.end(),j)==priorities.end())schedule.push_back(j);
  int best=-1000000,bestId=-1,budgetCuts=0,checked=0,witnessCuts=0,searchCuts=0,proved=0;
  int64_t totalExpanded=0;
  for(size_t k=0;k<schedule.size();k++){
    bool exactPriority=k<priorities.size();
    if(!exactPriority&&totalExpanded>3500000){budgetCuts=int(schedule.size()-k);break;}
    const int index=schedule[k];const auto &path=all.arms[index].path;
    State other=root;assert(execLegal(other,path)&&other.phase==Turn&&other.turn==5);
    Outcome trial;bool done=false;int threshold=exactPriority?-1000000:best;
    int cut=0;int64_t expanded=0,leaves=0;
    if(!exactPriority){
      for(auto &cached:witnesses){
        State st=other;if(!execLegal(st,cached)||st.phase!=Over)continue;
        const int candidate=grade(st,root.actor);
        if(candidate<trial.grade)setResult(trial,st,root.actor,cached);
        if(trial.grade<=threshold){cut=1;++witnessCuts;done=true;break;}
      }
    }
    if(!done){
      Replies solver{root.actor,threshold,0,0,{},{},{}};
      const bool exact=solver.visit(other);trial=std::move(solver.result);expanded=solver.expanded;leaves=solver.leaves;totalExpanded+=expanded;
      if(!exact){cut=2;++searchCuts;}else {proved++;if(trial.grade>best){best=trial.grade;bestId=index;}}
      if(std::find(witnesses.begin(),witnesses.end(),trial.path)==witnesses.end()){
        witnesses.insert(witnesses.begin(),trial.path);if(witnesses.size()>48)witnesses.pop_back();
      }
    }
    checked++;
    std::cout<<"R "<<index<<' '<<int(exactPriority)<<' '<<cut<<' '<<expanded<<' '<<leaves<<' '<<trial.grade;
    for(int x:trial.scores)std::cout<<' '<<x;
    std::cout<<' ';printPath(path);std::cout<<' ';printPath(trial.path);std::cout<<'\n';
  }
  std::cout<<"S "<<all.arms.size()<<' '<<all.intermediate.size()<<' '<<legal(root).size()<<' '<<checked<<' '<<witnessCuts<<' '<<searchCuts<<' '<<proved<<' '<<budgetCuts<<' '<<best<<' '<<bestId<<' '<<priorities[0]<<' '<<totalExpanded<<'\n';
}
