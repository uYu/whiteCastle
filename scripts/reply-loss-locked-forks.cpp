// Find alternative complete actions compatible with every later recorded
// atomic choice. Only strict final improvements are emitted.
#define WC_ENDPOINT_LIBRARY
#include "mcts-resource-alternatives.cpp"
struct Recorded { int actor,phase,round,turn; Action action; };
vector<Action> parse(){int n;std::cin>>n;vector<Action> p(n);for(auto &a:p)std::cin>>a.t>>a.a>>a.b>>a.c>>a.d;return p;}
struct Forks {
 const State &root;
 const vector<Recorded> &tail;
 int actualGrade;
 int64_t budget,visited=0,valid=0,improved=0;bool capped=false;
 vector<Action> path;
 std::unordered_set<std::string> intermediate,ends;
 void test(State s){
   for(const auto &r:tail){
     if(s.actor!=r.actor||s.phase!=r.phase||s.round!=r.round||s.turn!=r.turn)return;
     auto ls=legal(s);if(std::find(ls.begin(),ls.end(),r.action)==ls.end())return;
     s=advance(std::move(s),r.action);
   }
   if(s.phase!=Over)return;
   ++valid;int margin=total(s,root.actor)-total(s,1-root.actor);int grade=margin?margin*4:(s.order[0]==root.actor?1:-1);
   if(grade<=actualGrade)return;
   ++improved;std::cout<<"I "<<grade;
   for(int k=0;k<2;k++)for(int n:score(s,k))std::cout<<' '<<n;
   std::cout<<' ';printPath(path);std::cout<<'\n';
 }
 void visit(const State &s){
   if(capped)return;
   if(++visited>budget){capped=true;return;}
   auto key=stateKey(s);
   if(complete(s,root)){if(ends.insert(std::move(key)).second)test(s);return;}
   if(!intermediate.insert(std::move(key)).second)return;
   for(auto a:legal(s)){path.push_back(a);visit(advance(s,a));path.pop_back();}
 }
};
int main(){
 std::cin>>ilen;for(int i=0;i<ilen;i++)std::cin>>input[i];auto v=get();readGlobals();auto root=readState();
 if(v==2){root.confirmRewardsAfterStep=get();root.confirmRewardsMask=get();}assert(check(root)&&!invalid&&ri==ilen);
 auto original=parse(),tail=parse();State real=root;for(auto a:original)real=advance(std::move(real),a);vector<Recorded> frames;
 for(auto a:tail){frames.push_back({real.actor,real.phase,real.round,real.turn,a});real=advance(std::move(real),a);}assert(real.phase==Over);
 int m=total(real,root.actor)-total(real,1-root.actor);
 int grade=m?m*4:(real.order[0]==root.actor?1:-1);Forks f{root,frames,grade,1600000};
 f.visit(root);std::cout<<"S "<<f.visited<<' '<<f.ends.size()<<' '<<f.valid<<' '<<f.improved<<' '<<f.capped<<'\n';
}
