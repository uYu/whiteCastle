#include <cassert>
#define main whitecastle_experiment_main
#include WC_COMPLETE_CHAIN_CORE
#undef main

int main() {
  auto coin=make(Gain,3,1),point=make(Gain,5,1);
  effects={coin,point};
  cards={{1,0,{0,1}},{1,1,{1,0}}};
  auto choose=make(Choice);choose.kids={0,1};
  State s;s.phase=Resolve;s.round=3;s.turn=5;s.order={0,1};
  s.decks[0]={0,1};
  s.pending.assign(9,choose);s.pending.push_back(make(EndTurn));
  auto first=searchActions(s).front();
  complete_chains::Group alternatives;
  int work=0;
  complete_chains::generate(alternatives,s,first,32,wc_now()+5000,work);
  assert(!invalid&&alternatives.exhausted&&alternatives.pool.size()>=8);
  for(const auto &path:alternatives.pool) {
    State t=s;
    for(const auto &a:path.path){
      assert(!turnDone(t,s));const auto legalNow=legal(t);
      assert(std::find(legalNow.begin(),legalNow.end(),a)!=legalNow.end());
      t=advance(t,a);
    }
    assert(t.phase==Over&&path.path.size()==9);
  }

  // A card changes inside the same player's action. The cached public
  // prefix stops there. The rest belongs to the successor observation.
  s.pending.insert(s.pending.begin()+4,make(RefillRoom,0));
  vector<vector<Action>> expected;
  for(int k=0;k<2;++k){
    complete_chains::Group beforeReveal;
    const auto root=sampleHidden(s,0);
    complete_chains::generate(beforeReveal,root,first,32,wc_now()+5000,work);
    vector<vector<Action>> paths;
    for(const auto &p:beforeReveal.pool){
      State t=s;
      for(const auto &a:p.path){assert(t.decks[0].size()==2);t=advance(t,a);}
      assert(p.path.size()==4&&t.decks[0].size()==1&&!turnDone(t,s));
      complete_chains::Group afterReveal;
      complete_chains::generate(afterReveal,sampleHidden(t,0),searchActions(t).front(),32,wc_now()+5000,work);
      assert(afterReveal.exhausted&&!afterReveal.pool.empty());
      for(const auto &other:afterReveal.pool){State end=t;for(const auto &a:other.path)end=advance(end,a);assert(end.phase==Over);}
      paths.push_back(p.path);
    }
    assert(!paths.empty());
    if(k)assert(paths==expected);else expected=paths;
    std::reverse(s.decks[0].begin(),s.decks[0].end());s.rng+=851;
  }
  UniformTree tree;int id=tree.add(s,work);
  const auto edges=tree.nodes[id].edges.size();const int before=work;
  complete_chains::widen(tree,id,s,wc_now()-1,work);
  assert(!invalid&&edges==tree.nodes[id].edges.size()&&before==work);
}
