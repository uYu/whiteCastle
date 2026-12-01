// Scratch values are valid for one immutable State/player evaluation only.
// Every context gets a fresh generation; nothing is cached across states,
// rule transitions, sampled worlds or changes of the Codec's effect table.
struct EffectValueMemo {
  vector<std::array<double,4>> values;
  vector<std::array<uint32_t,4>> stamps;
  uint32_t generation=0;
  uint32_t begin() {
    if(values.size()<effects.size()) {
      values.resize(effects.size());stamps.resize(effects.size());
    }
    if(++generation==0) {
      for(auto &row:stamps)row.fill(0);
      generation=1;
    }
    return generation;
  }
};
static std::array<EffectValueMemo,2> effectValueMemos;
struct EvaluationContext {
  const State &s;
  const Player &p;
  EffectValueMemo &memo;
  uint32_t generation;
  std::array<double,6> resourceValues{};
  unsigned resourceMask=0;
  int insideCount=-1,climbPossible=-1;
  EvaluationContext(const State &state,const Player &player,int slot)
      :s(state),p(player),memo(effectValueMemos[slot]),generation(memo.begin()){}
  double resource(int r) {
    const unsigned bit=1u<<r;
    if(!(resourceMask&bit)) {
      resourceValues[r]=resourceValue(p,r);resourceMask|=bit;
    }
    return resourceValues[r];
  }
  int inside() {
    if(insideCount<0){insideCount=0;for(const auto &c:p.court)insideCount+=c.floor>0;}
    return insideCount;
  }
  bool canClimb() {
    if(climbPossible<0)climbPossible=std::any_of(p.court.begin(),p.court.end(),[](const auto &c){return c.floor<3;});
    return climbPossible;
  }
  double raw(const Effect &e,int depth=0);
  double effect(int id,int depth=0) {
    if(depth>3)return 0;
    const auto &e=effects[id];
    // These cases are cheaper than a memo lookup; use the shared context.
    if(e.k==Gain||e.k==Resource||e.k==Influence||e.k==Overflow)
      return raw(e,depth);
    if(memo.stamps[id][depth]==generation)return memo.values[id][depth];
    const double v=raw(e,depth);
    memo.values[id][depth]=v;memo.stamps[id][depth]=generation;
    return v;
  }
};
