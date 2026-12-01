// Public entity observations and finite legal current-action proposals only.
// No learned/handwritten valuation, rollout, UCT, or future-turn search.
struct DmcEntity {
  int type=0,owner=0,location=0,slot=0,code=0,arg=0,parent=-1,depth=0;
  std::array<double,12> numbers{};
};
struct DmcBoard {
  vector<DmcEntity> rows;
  std::array<int,14> spaces{};
  std::array<std::array<int,2>,3> dice{};
  std::array<int,6> garden{};
  std::array<int,3> yard{};
  vector<int> court;
  int add(int type,int owner=0,int location=0,int slot=0,int code=0,int arg=0,int parent=-1,int depth=0) {
    DmcEntity row;row.type=type;row.owner=owner;row.location=location;row.slot=slot;row.code=code;row.arg=arg;row.parent=parent;row.depth=depth;
    rows.push_back(row);return int(rows.size())-1;
  }
  void effect(const Effect &e,int owner,int location,int slot,int parent,int ego,int depth=0) {
    if(depth>64){invalid=true;return;}
    int arg=e.k==Actor?(e.a==ego?1:2):e.a+1;
    int id=add(6,owner,location,slot,e.k,arg,parent,depth);
    rows[id].numbers[0]=e.b/100.;
    for(int i=0;i<int(e.kids.size());i++)effect(effects[e.kids[i]],owner,location,i,id,ego,depth+1);
  }
  void card(int cardId,int owner,int location,int parent,int ego) {
    const auto &c=cards[cardId];int id=add(5,owner,location,0,c.tier,0,parent);
    effect(effects[c.lantern],owner,location,0,id,ego);
    for(int j=0;j<int(c.rows.size());j++)effect(effects[c.rows[j]],owner,location,j+1,id,ego);
  }
  explicit DmcBoard(const State &s) {
    const int ego=s.actor;
    int g=add(0,0,0,0,s.phase);rows[g].numbers={s.round/3.,s.turn/6.,s.clock/20.,double(s.order[0]==ego),double(s.draft.size())/4.};
    for(int p=0;p<2;p++) {
      int actual=p?1-ego:ego,owner=p+1;const auto &player=s.players[actual];int id=add(1,owner,0,0,0,player.start+1,g);
      for(int r=0;r<6;r++)rows[id].numbers[r]=player.res[r]/(r==5?100.:10.);
      rows[id].numbers[6]=player.influence/20.;rows[id].numbers[7]=player.arrival/20.;rows[id].numbers[8]=player.turns/3.;
      int sc=add(14,owner,0,0,0,0,id);auto scores=score(s,actual);for(int j=0;j<7;j++)rows[sc].numbers[j]=scores[j]/100.;
      card(player.card,owner,32+p,id,ego);
      for(int j=0;j<int(player.court.size());j++){const auto &c=player.court[j];int k=add(4,owner,c.room+1,j,0,0,id);rows[k].numbers[0]=c.floor/3.;if(!p)court.push_back(k);}
      for(int j=0;j<int(player.garden.size());j++)add(4,owner,64+player.garden[j],j,1,0,id);
      for(int j=0;j<int(player.warrior.size());j++)add(4,owner,72+player.warrior[j],j,2,0,id);
      for(int j=0;j<int(player.lantern.size());j++)effect(effects[player.lantern[j]],owner,40+p,j,id,ego);
      for(int c=0;c<3;c++) {
        int visibleSize=int(visible(s,actual,c).size());
        int k=add(9,owner,80+c,0,c,0,id);rows[k].numbers[0]=visibleSize/6.;
        for(int j=0;j<int(domain[c].size());j++)effect(effects[domain[c][j]],owner,80+c,j,k,ego);
      }
    }
    for(int i=0;i<14;i++) {
      int owner=i<8?0:((i-8)/3==ego?1:2);
      int location=i<8?1+i:9+(owner-1)*3+(i-8)%3;
      int k=add(3,owner,location);spaces[i]=k;rows[k].numbers[0]=spaceValue(i)/6.;
      const auto &d=s.occupied[i];rows[k].numbers[1]=d.value>0?1:0;rows[k].numbers[2]=d.value>0?d.value/6.:0;
    }
    for(int room=0;room<5;room++) {
      card(s.rooms[room],0,room+1,spaces[room],ego);
      for(int row=0;row<int(colors[room].size());row++){int k=add(15,0,room+1,row,colors[room][row],0,spaces[room]);(void)k;}
    }
    for(int c=0;c<3;c++) {
      dice[c].fill(-1);
      for(int j=0;j<int(s.bridges[c].size());j++) {
        const auto &d=s.bridges[c][j];int k=add(2,0,48+c,j,c,d.pos+1,g);rows[k].numbers[0]=d.value/6.;
        for(int side=0;side<2;side++){auto end=getDie(s,c,side);if(end.value>0&&end.id==d.id)dice[c][side]=k;}
      }
    }
    for(int j=0;j<int(gardens.size());j++){const auto &x=gardens[j];int k=add(7,0,64+j,0,x.bridge,0,g);garden[j]=k;rows[k].numbers[0]=x.cost/7.;rows[k].numbers[1]=x.points/20.;effect(effects[x.effect],0,64+j,0,k,ego);}
    for(int j=0;j<int(yards.size());j++){const auto &x=yards[j];int k=add(8,0,72+j,0,0,0,g);yard[j]=k;rows[k].numbers[0]=x.cost/7.;rows[k].numbers[1]=x.value/20.;for(int i=0;i<int(x.effects.size());i++)effect(effects[x.effects[i]],0,72+j,i,k,ego);}
    for(int j=0;j<int(well.size());j++)effect(effects[well[j]],0,6,j,spaces[5],ego);
    for(int j=0;j<int(favorEffects.size());j++){int k=add(10,s.favors[j]<0?0:s.favors[j]==ego?1:2,90+j,j,0,0,g);effect(effects[favorEffects[j]],0,90+j,0,k,ego);}
    for(int j=0;j<int(s.starts.size());j++){const auto &x=starts[s.starts[j]];int k=add(11,0,96,j,0,x.decree+1,g);effect(effects[x.gain],0,96,0,k,ego);effect(effects[x.lantern],0,96,1,k,ego);card(x.card,0,96,k,ego);}
    for(int j=0;j<int(s.draft.size());j++)add(11,s.draft[j]==ego?1:2,97,j,0,0,g);
    for(int j=0;j<int(s.pending.size());j++)effect(s.pending[j],0,100,j,g,ego);
    for(int j=0;j<2;j++){int k=add(12,0,104+j,j,0,0,g);rows[k].numbers[0]=s.decks[j].size()/20.;}
    for(int c:s.used)add(13,1,80+c,0,c,0,g);
  }
  std::array<double,7> action(const Action &a,int actor) const {
    int first=-1,second=-1;
    if(a.t==PlaceA){first=spaces[a.c>=8?a.c+actor*3:a.c];second=dice[a.a][a.b];}
    else if(a.t==GardenA)first=garden[a.a];
    else if(a.t==WarriorA)first=yard[a.a];
    else if(a.t==ClimbA){first=spaces[a.c<5?a.c:4];if(a.a<int(court.size()))second=court[a.a];}
    else if(a.t==CastleA)first=spaces[a.a];
    return {double(a.t),a.a/16.,a.b/16.,a.c/16.,a.d/16.,double(first),double(second)};
  }
};
uint32_t dmcRandom(uint32_t &rng){rng^=rng<<13;rng^=rng>>17;rng^=rng<<5;return rng;}
bool dmcBoundary(const State &a,const State &start) {
  return a.phase==Over||a.phase==Round||a.actor!=start.actor||a.turn!=start.turn||a.round!=start.round||(a.phase==Turn&&start.phase==Draft);
}
bool dmcReveal(const State &a,const State &b){return a.rng!=b.rng||a.decks[0].size()!=b.decks[0].size()||a.decks[1].size()!=b.decks[1].size();}
void runDmc(const State &source) {
  int extra=get(),ms=get(),salt=get();if(invalid||extra<0||extra>256||ms<0||ms>2000){invalid=true;return;}
  double begin=wc_now(),deadline=begin+ms;uint32_t rng=uint32_t(salt);if(!rng)rng=1;
  DmcBoard board(source);auto roots=legal(source);
  struct Proposal{vector<Action> path;vector<std::array<double,7>> features;int boundary=0;};
  vector<Proposal> proposals;int nodes=0;
  int desired=int(roots.size())+extra;
  const int maxPath=std::max(1,std::min(80,(CAP-int(board.rows.size())*20-128-desired*3)/std::max(1,desired*12)));
  for(int i=0;i<desired&&!roots.empty();i++) {
    if(i>=int(roots.size())&&wc_now()>=deadline)break;
    State state=source;Proposal p;Action action=roots[i%roots.size()];
    for(int step=0;step<maxPath;step++) {
      p.path.push_back(action);p.features.push_back(board.action(action,source.actor));
      auto next=advance(state,action);nodes++;
      bool reveal=dmcReveal(state,next);state=std::move(next);
      if(reveal){p.boundary=2;break;}
      if(dmcBoundary(state,source)){p.boundary=1;break;}
      if(wc_now()>=deadline)break;
      auto choices=legal(state);if(choices.empty()){invalid=true;break;}
      action=choices[dmcRandom(rng)%choices.size()];
    }
    if(!std::any_of(proposals.begin(),proposals.end(),[&](const auto &old){return old.path==p.path;}))proposals.push_back(std::move(p));
  }
  put(1);put(20);put(7);put(board.rows.size());
  for(const auto &row:board.rows){put(row.type);put(row.owner);put(row.location);put(row.slot);put(row.code);put(row.arg);put(row.parent);put(row.depth);for(double x:row.numbers)put(x);}
  put(roots.size());put(proposals.size());put(nodes);put(wc_now()-begin);
  for(const auto &p:proposals){put(p.boundary);put(p.path.size());for(size_t j=0;j<p.path.size();j++){writeAction(p.path[j]);for(double x:p.features[j])put(x);}}
}
