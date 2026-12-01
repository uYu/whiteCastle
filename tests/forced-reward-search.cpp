#define main white_castle_cli_main
#include "../outputs/mcts-forced-rewards-20261114/candidate.cpp"
#undef main
#include <cassert>
#include <set>
#include <string>
#include <iostream>

static State fixture(const vector<Effect> &gains, int seals=0, bool confirm=false) {
  effects=gains;
  State s;s.phase=Resolve;s.round=1;s.turn=1;s.order={0,1};
  s.players[0].res={1,2,3,2,seals,0};
  s.confirmRewardsAfterStep=confirm?0:-1;s.confirmRewardsMask=confirm?1:0;
  auto group=make(Group);group.ref=-2;
  for(int i=0;i<int(effects.size());i++)group.kids.push_back(i);
  s.pending={group,make(Resource,1)};
  return s;
}

static vector<Action> contract(State &s,int limit=1000,Action first={ChooseA,0}) {
  int nodes=0;SearchBudget budget{nodes,limit,wc_now()+10000};vector<Action> path;
  const State before=s;
  advanceSearchPrefix(s,first,path,budget);
  assert(nodes==int(path.size()));
  State replay=before;
  for(const auto &a:path) {
    const auto legalActions=legal(replay);
    assert(std::find(legalActions.begin(),legalActions.end(),a)!=legalActions.end());
    advanceInPlace(replay,a);
  }
  assert(positionHash(s)==positionHash(replay)&&s.steps==replay.steps);
  return path;
}

using Outcomes=std::set<std::array<int,6>>;
static void enumerate(const State &s,bool canonical,Outcomes &out,int depth=0) {
  assert(depth<16);
  if(s.phase!=Resolve||s.pending.empty()||s.pending.front().k!=Group) {
    out.insert(s.players[0].res);return;
  }
  auto actions=legal(s);
  if(canonical)canonicalizeRewardActions(s,actions);
  for(const auto &a:actions) {
    if(a.t==StopA)continue; // Compare all fully collected, legally traded outcomes.
    State next=s;
    if(canonical&&a.t==ChooseA&&collapsibleRewardGroup(s))contract(next);
    else advanceInPlace(next,a);
    enumerate(next,canonical,out,depth+1);
  }
}

int main() {
  int cases=0,outcomes=0;
  for(bool confirm:{false,true})for(int n=1;n<=5;n++) {
    vector<Effect> gains;
    for(int i=0;i<n;i++)gains.push_back(make(Gain,i%3,1));
    auto s=fixture(gains,0,confirm);assert(collapsibleRewardGroup(s));
    const auto raw=legal(s),filtered=searchActions(s);
    assert(raw.size()==size_t(n+1));assert((filtered==vector<Action>{{ChooseA,0}}));
    const auto path=contract(s);
    assert(path.size()==size_t(confirm?n:std::max(1,n-1)));
    assert(s.pending.size()==1&&s.pending.front().k==Resource);
    assert(s.turn==1&&s.actor==0);cases++;
  }
  for(bool confirm:{false,true})for(int seals:{0,1,2,5}) {
    auto start=fixture({make(Gain,0,1),make(Gain,1,1),make(Gain,2,1)},seals,confirm);
    Outcomes baseline,candidate;enumerate(start,false,baseline);enumerate(start,true,candidate);
    assert(baseline==candidate);outcomes+=int(baseline.size());cases++;
  }
  // A trade can fill storage before collection. It stays legal, and the
  // now-capacity-sensitive group goes back to explicit search.
  auto capped=fixture({make(Gain,0,3),make(Gain,0,3)},2);
  assert(collapsibleRewardGroup(capped));
  auto actions=searchActions(capped);
  assert(std::find(actions.begin(),actions.end(),Action{TradeA,0})!=actions.end());
  advanceInPlace(capped,{TradeA,0});assert(!collapsibleRewardGroup(capped));cases++;
  for(const auto &special:vector<Effect>{make(Gain,4,1),make(Resource,1),make(Influence,1),
      make(Overflow,1),make(Pay,3,1),make(Courtier),make(Group),make(Choice),make(Gain,0,-1)}) {
    auto s=fixture({make(Gain,0,1),special,make(Gain,1,1)});
    assert(!collapsibleRewardGroup(s));auto raw=legal(s),a=raw;
    canonicalizeRewardActions(s,a);assert(a==raw);cases++;
  }
  auto overflowing=fixture({make(Gain,0,7),make(Gain,1,1)});
  assert(!collapsibleRewardGroup(overflowing));cases++;
  // Do not cross into a second group, even if it looks identical.
  auto chained=fixture({make(Gain,0,1),make(Gain,1,1),make(Gain,2,1)});
  const auto second=chained.pending.front();chained.pending.insert(chained.pending.begin()+1,second);
  contract(chained);assert(chained.pending.size()==2&&chained.pending.front().kids.size()==3);cases++;
  // No extra exchange timing is introduced after the actual end of a turn.
  for(bool confirm:{false,true}) {
    auto s=fixture({make(Gain,0,1),make(Gain,1,1),make(Gain,2,1)},2,confirm);
    s.round=3;s.turn=5;s.pending.back()=make(EndTurn);
    contract(s);assert(s.phase==Over&&s.turn==6&&s.players[0].res[4]==2);cases++;
  }
  auto limited=fixture({make(Gain,0,1),make(Gain,1,1),make(Gain,2,1),make(Gain,3,1)});
  assert(contract(limited,1).size()==1&&limited.pending.front().kids.size()==3);cases++;
  // Seal-first can enable an exchange that seal-last cannot: retain order.
  auto timing=fixture({make(Gain,4,1),make(Gain,0,1),make(Gain,3,1)});
  assert(!collapsibleRewardGroup(timing));
  auto sealFirst=advance(timing,{ChooseA,0});auto after=legal(sealFirst);
  assert(std::find(after.begin(),after.end(),Action{TradeA,3})!=after.end());
  auto sealLast=advance(advance(timing,{ChooseA,1}),{ChooseA,1});
  assert(sealLast.pending.front().k==Resource);cases++;
  // Derive the expected cost from the actual C++ transition. All affordable
  // free steps remove only Stop; paid boundaries and all trades stay explicit.
  int freeSteps=0,paidBoundaries=0,blockedBoundaries=0;
  for(int actor:{0,1})for(int influence=0;influence<20;influence++)for(int seals=0;seals<=5;seals++) {
    auto s=fixture({make(Gain,0,1)},seals);s.actor=actor;
    s.players[actor].res={0,0,0,0,seals,0};s.players[actor].influence=influence;
    s.pending={make(Influence,7),make(Resource,1)};
    auto raw=legal(s),expected=raw;
    const bool canPay=std::find(raw.begin(),raw.end(),Action{PayA})!=raw.end();
    bool free=false;
    if(canPay) {
      const auto moved=advance(s,{PayA});
      free=moved.players[actor].res[4]==seals;
      if(!free)paidBoundaries++;
    } else blockedBoundaries++;
    assert(freeInfluenceStep(s)==free);
    if(free) {
      expected.erase(std::remove(expected.begin(),expected.end(),Action{StopA}),expected.end());
      const int start=influence;const auto path=contract(s,1000,{PayA});
      assert(!path.empty()&&path.size()==size_t(s.players[actor].influence-start));
      assert(s.players[actor].res[4]==seals);assert(!freeInfluenceStep(s));
      assert(std::all_of(path.begin(),path.end(),[](const auto&a){return a==Action{PayA};}));
      freeSteps++;
    }
    auto original=fixture({make(Gain,0,1)},seals);original.actor=actor;
    original.players[actor].res={0,0,0,0,seals,0};original.players[actor].influence=influence;
    original.pending={make(Influence,7),make(Resource,1)};
    assert(searchActions(original)==expected);cases++;
  }
  auto birds=fixture({make(Gain,0,1)},2);birds.players[0].influence=4;
  birds.pending={make(Influence,7),make(Resource,1)};
  assert(contract(birds,1000,{PayA}).size()==1);assert(birds.players[0].influence==5);
  assert(!freeInfluenceStep(birds));advanceInPlace(birds,{PayA});
  assert(birds.players[0].influence==6&&birds.players[0].res[4]==1);
  assert(contract(birds,1000,{PayA}).size()==4);assert(birds.players[0].influence==10);
  assert(birds.pending.front().a==1&&birds.players[0].res[4]==1);cases++;
  auto twoBirds=fixture({make(Gain,0,1)});twoBirds.pending={make(Influence,1),make(Influence,2),make(Resource,1)};
  assert(contract(twoBirds,1000,{PayA}).size()==1);
  assert(twoBirds.pending.front().k==Influence&&twoBirds.pending.front().a==2);cases++;
  assert(!invalid);
  std::cout<<"{\"cases\":"<<cases<<",\"matchedCompleteCollectionOutcomes\":"<<outcomes
           <<",\"freeInfluenceCases\":"<<freeSteps<<",\"affordableCheckpointCases\":"<<paidBoundaries
           <<",\"unaffordableCheckpointCases\":"<<blockedBoundaries
           <<",\"primitiveReplayLegal\":true,\"capsAndExchangeTimingPreserved\":true}\n";
}
