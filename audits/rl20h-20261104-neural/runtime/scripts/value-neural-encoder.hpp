// Included only in isolated training cores. All rule queries use the production C++ rules.
// Signed feature hashing preserves fixed model size for variable-length public effect trees.
[[maybe_unused]] constexpr int LEARN_D = 4096, LEARN_H = 16, LEARN_O = 7;
struct PublicFeatureEncoder {
  std::array<float,LEARN_D> x{};
  uint32_t key(uint32_t parent, int field) const { return (parent ^ uint32_t(field+1013))*16777619u; }
  void num(uint32_t k, float v) { uint32_t h=key(k,797); x[h&(LEARN_D-1)]+=(h&0x80000000u)?-v:v; }
  void cat(uint32_t k,int v) { num(key(k,v),1); }
  void effect(uint32_t k,const Effect &e,int depth=0) {
    if(depth>64){ invalid=true; return; }
    cat(key(k,0),e.k); num(key(k,1),e.a/10.f); num(key(k,2),e.b/10.f);
    num(key(k,3),float(e.kids.size())/8.f);
    for(int i=0;i<int(e.kids.size());i++) effect(key(key(k,4),i),effects[e.kids[i]],depth+1);
  }
  void card(uint32_t k,int id) {
    const auto &c=cards[id];cat(key(k,0),c.tier);effect(key(k,1),effects[c.lantern]);
    num(key(k,2),float(c.rows.size())/3.f);
    for(int i=0;i<int(c.rows.size());i++)effect(key(key(k,3),i),effects[c.rows[i]]);
  }
  void die(uint32_t k,const Die &d) {
    num(key(k,0),d.value>0?1:0);num(key(k,1),d.value>0?d.value/6.f:0);
    if(d.value>0){cat(key(k,2),d.color);cat(key(k,3),d.pos);}
  }
  PublicFeatureEncoder(const State &s,int ego) {
    cat(1,s.phase);cat(2,s.round);num(3,s.turn/6.f);cat(4,s.actor==ego);num(5,s.clock/20.f);
    for(int i=0;i<int(s.order.size());i++)cat(key(6,i),s.order[i]==ego);
    for(int i=0;i<int(s.draft.size());i++)cat(key(7,i),s.draft[i]==ego);
    num(8,float(s.draft.size())/4.f);
    for(int c=0;c<3;c++){
      num(key(10,c),float(s.bridges[c].size())/3.f);
      for(int i=0;i<int(s.bridges[c].size());i++)die(key(key(11,c),i),s.bridges[c][i]);
      for(int side=0;side<2;side++)die(key(key(12,c),side),getDie(s,c,side));
    }
    // Shared locations 0..7, then ego and opponent's personal domain locations.
    for(int i=0;i<14;i++){
      int actual=i<8?i:i<11?i+ego*3:i-ego*3;
      die(key(13,i),s.occupied[actual]);
    }
    for(int i=0;i<11;i++)num(key(14,i),spaceValue(i)/6.f);
    for(int room=0;room<5;room++){
      card(key(15,room),s.rooms[room]);
      for(int row=0;row<int(colors[room].size());row++)cat(key(key(16,room),row),colors[room][row]);
    }
    for(int i=0;i<int(gardens.size());i++){
      auto k=key(17,i);num(key(k,0),gardens[i].cost/7.f);num(key(k,1),gardens[i].points/10.f);cat(key(k,2),gardens[i].bridge);effect(key(k,3),effects[gardens[i].effect]);
    }
    for(int i=0;i<int(yards.size());i++){
      auto k=key(18,i);num(key(k,0),yards[i].cost/7.f);num(key(k,1),yards[i].value/10.f);
      for(int j=0;j<int(yards[i].effects.size());j++)effect(key(key(k,2),j),effects[yards[i].effects[j]]);
      num(key(k,3),float(yards[i].effects.size())/4.f);
    }
    for(int i=0;i<int(well.size());i++)effect(key(19,i),effects[well[i]]);
    num(20,float(well.size())/4.f);
    for(int i=0;i<int(favorEffects.size());i++){
      effect(key(21,i),effects[favorEffects[i]]);
      cat(key(22,i),s.favors[i]<0?-1:s.favors[i]==ego?1:0);
    }
    // Domain-board rows are public printed information, including currently covered cells.
    for(int c=0;c<3;c++)for(int i=0;i<int(domain[c].size());i++)effect(key(key(23,c),i),effects[domain[c][i]]);
    for(int i=0;i<int(s.starts.size());i++){
      const auto &st=starts[s.starts[i]];auto k=key(24,i);effect(key(k,0),effects[st.gain]);effect(key(k,1),effects[st.lantern]);cat(key(k,2),st.decree);card(key(k,3),st.card);cat(key(k,4),st.name);
    }
    num(25,float(s.starts.size())/10.f);
    for(int relative=0;relative<2;relative++){
      int index=relative?1-ego:ego;const auto &p=s.players[index];auto k=key(30,relative);
      for(int r=0;r<6;r++)num(key(key(k,0),r),p.res[r]/(r<3?7.f:r==3?20.f:r==4?5.f:50.f));
      num(key(k,1),p.influence/20.f);num(key(k,2),p.arrival/20.f);num(key(k,3),p.turns/3.f);cat(key(k,4),p.start);
      auto currentScore=score(s,index);for(int j=0;j<7;j++)num(key(key(k,5),j),currentScore[j]/50.f);
      num(key(k,6),float(p.court.size())/5.f);
      for(int i=0;i<int(p.court.size());i++){auto t=key(key(k,7),i);cat(key(t,0),p.court[i].floor);cat(key(t,1),p.court[i].room);}
      for(int i=0;i<6;i++)num(key(key(k,8),i),has(p.garden,i)?1:0);
      for(int i=0;i<3;i++)num(key(key(k,9),i),std::count(p.warrior.begin(),p.warrior.end(),i)/5.f);
      num(key(k,10),float(p.lantern.size())/20.f);
      for(int i=0;i<int(p.lantern.size());i++)effect(key(key(k,11),i),effects[p.lantern[i]]);
      card(key(k,12),p.card);
      for(int c=0;c<3;c++){effect(key(key(k,13),c),effects[domainRow(p.card,c)]);num(key(key(k,14),c),float(visible(s,index,c).size())/6.f);}
      if(index==s.actor)for(int c=0;c<3;c++)for(int side=0;side<2;side++)for(int place=0;place<11;place++)num(key(key(key(key(k,15),c),side),place),canPlace(s,c,side,place)?1:0);
    }
    num(40,float(s.pending.size())/10.f);
    for(int i=0;i<int(s.pending.size());i++){
      auto e=s.pending[i];if(e.k==Actor)e.a=e.a==ego?1:0;
      effect(key(41,i),e);
    }
    for(int c=0;c<3;c++)num(key(42,c),has(s.used,c)?1:0);
    for(int i=0;i<2;i++)num(key(43,i),float(s.decks[i].size())/20.f);
    // Deliberately excluded: hidden deck contents/order, seed, RNG, temporary IDs,
    // event/log counters, ref display tags, and UI-only reward confirmation flags.
  }
};
