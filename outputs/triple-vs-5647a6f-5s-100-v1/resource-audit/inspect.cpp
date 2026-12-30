#define main whiteCastleProtocolMain
#include "../after.cpp"
#undef main
#include <cassert>
#include <iostream>
using namespace std;
bool improved(const Player& now, const Player& old) {
  if (now.garden.size()>old.garden.size() || now.warrior.size()>old.warrior.size() || now.court.size()>old.court.size()) return true;
  for (size_t i=0; i<old.court.size(); ++i) if(now.court[i].floor > old.court[i].floor) return true;
  return false;
}
struct CheckMove {
  const vector<State>& states;
  const vector<Action>& actions;
  int begin,end,mode=0,actor=states[begin].actor;
  Action placed{};
  vector<Action> path,witness,better;
  int extra=0,nodes=0,suffix=0;
  bool available=false;
  unordered_set<uint64_t> seen;
  void evaluate(State n) {
    ++suffix;
    for (int j=end;j<(int)actions.size();++j) {
      if(n.actor!=states[j].actor || n.phase!=states[j].phase || n.round!=states[j].round || n.turn!=states[j].turn) return;
      auto a=legal(n);
      if(find(a.begin(),a.end(),actions[j])==a.end()) return;
      n=advance(std::move(n),actions[j]);
      assert(!invalid);
    }
    if(n.phase!=Over || score(n,1-actor)!=score(states.back(),1-actor)) return;
    int delta=total(n,actor)-total(states.back(),actor);
    if(delta>extra) {extra=delta; better=path;}
  }
  void dfs(const State& s) {
    ++nodes;
    if (turnDone(s,states[begin])) {
      if(!improved(s.players[actor],states[begin].players[actor])) return;
      if(!available) {witness=path;available=true;}
      if(mode<2 && suffix<180) evaluate(s);
      return;
    }

    for (const auto &a:legal(s)) {
      if(a.t==PlaceA) {
        int k=(a==placed)?0:((a.a==placed.a && a.b==placed.b)?1:2);
        if(k!=mode) continue;
      }
      path.push_back(a);
      State n=advance(s,a);
      assert(!invalid && path.size()<200);
      dfs(n);
      path.pop_back();
      if(available && (mode==2 || nodes>3000 || suffix>=180)) break;
    }
  }
  void run(int id,int ply) {
    for(int j=begin;j<end;j++) if(actions[j].t==PlaceA) placed=actions[j];
    assert(placed.t==PlaceA && states[begin].phase==Turn && !improved(states[end].players[actor],states[begin].players[actor]));
    int first=3,sum=0; vector<Action> firstChoice;
    for(mode=0;mode<3;mode++){
      if(mode==2 && first<2) break;
      seen.clear();nodes=0;suffix=0;available=false;
      dfs(states[begin]);sum+=nodes;
      if(available && first==3) {first=mode; firstChoice=witness;}
    }
    cout <<id<<' '<<actor<<' '<<ply<<' '<<first<<' '<<sum<<' '<<extra;
    cout <<' '<<firstChoice.size();
    for(auto a:firstChoice)cout<<' '<<a.t<<' '<<a.a<<' '<<a.b<<' '<<a.c<<' '<<a.d;
    for(auto a:better)cout<<' '<<a.t<<' '<<a.a<<' '<<a.b<<' '<<a.c<<' '<<a.d;
    cout<<'\n';
  }
};
int main(){
  int id;
  while(cin>>id>>ilen) {
    assert(ilen>0 && ilen<CAP);
    for(int j=0;j<ilen;j++)cin>>input[j];
    ri=wi=0;invalid=record=false;events.clear();
    int v=get();readGlobals();State s=readState();
    assert(v==1||v==2);
    if(v==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
    assert(!invalid && check(s));
    vector<State> states{s};vector<Action> actions;
    int n=get();
    for(int j=0;j<n;j++){
      Action a{get(),get(),get(),get(),get()};auto A=legal(s);
      assert(find(A.begin(),A.end(),a)!=A.end());
      s=advance(std::move(s),a);assert(!invalid);
      states.push_back(s);actions.push_back(a);
    }
    assert(s.phase==Over);
    for(int k:{0,1})for(int x:score(s,k)) assert(get()==x);
    int count[2]={0,0};
    for(int i=0;i<18;i++){
      int f=get(),e=get(),pure=get();
      int ply=++count[states[f].actor];
      if(pure)CheckMove{states,actions,f,e}.run(id,ply);
    }
    assert(ri==ilen && !invalid);
  }
}
