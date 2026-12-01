// Representation-only extension of the frozen public-board encoder.
// No tactical valuation, new rules, search or post-reveal endpoint features.
#include <map>
struct DmcBoard : DmcBoardBase {
  int ego;
  std::array<std::array<int,6>,2> resources{};
  vector<vector<int>> children;
  std::map<vector<int>,std::pair<int,int>> targets;
  vector<int> entityKey(int id) const {
    const auto &e=rows[id];vector<int> key{e.code,e.arg,int(std::llround(e.numbers[0]*100)),int(children[id].size())};
    for(int child:children[id]){auto sub=entityKey(child);key.insert(key.end(),sub.begin(),sub.end());}
    return key;
  }
  vector<int> effectKey(const Effect &e,int depth=0) const {
    if(depth>64){invalid=true;return {};}
    vector<int> key{e.k,e.k==Actor?(e.a==ego?1:2):e.a+1,e.b,int(e.kids.size())};
    for(int child:e.kids){auto sub=effectKey(effects[child],depth+1);key.insert(key.end(),sub.begin(),sub.end());}
    return key;
  }
  explicit DmcBoard(const State &s):DmcBoardBase(s),ego(s.actor) {
    children.resize(rows.size());
    for(int i=0;i<int(rows.size());i++)if(rows[i].type==6&&rows[i].parent>=0&&rows[rows[i].parent].type==6)children[rows[i].parent].push_back(i);
    for(int i=0;i<int(rows.size());i++)if(rows[i].type==6){
      // Equivalent printed effects share semantics. Prefer the pending instance,
      // then actor-owned/public instances; this only selects an entity reference.
      int priority=rows[i].location==100?4:rows[i].owner==1?3:rows[i].owner==0?2:1;
      auto key=entityKey(i);auto old=targets.find(key);
      if(old==targets.end()||priority>=old->second.first)targets[key]={priority,i};
    }
    for(int relative=0;relative<2;relative++){
      int actual=relative?1-ego:ego,parent=-1;
      for(int i=0;i<int(rows.size());i++)if(rows[i].type==1&&rows[i].owner==relative+1&&rows[i].code==0){parent=i;break;}
      for(int r=0;r<6;r++){
        int id=add(1,relative+1,0,r,1,r+1,parent);resources[relative][r]=id;
        rows[id].numbers[0]=s.players[actual].res[r]/(r==5?100.:10.);
      }
    }
  }
  std::array<double,7> action(const Action &a,const State &current,int actor) const {
    auto feature=DmcBoardBase::action(a,actor);
    if(a.t==ResourceA||a.t==TradeA){
      int relative=current.actor==ego?0:1;
      feature[5]=resources[relative][a.a];
      if(a.t==TradeA)feature[6]=resources[relative][4];
    }else if(a.t==ChooseA&&!current.pending.empty()){
      const auto &pending=current.pending[0];
      if(a.a>=0&&a.a<int(pending.kids.size())){
        auto found=targets.find(effectKey(effects[pending.kids[a.a]]));
        if(found!=targets.end())feature[5]=found->second.second;
      }
    }
    return feature;
  }
};
