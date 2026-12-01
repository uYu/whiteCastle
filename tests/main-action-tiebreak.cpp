#define main white_castle_cli_main
#include "../native/white_castle.cpp"
#undef main
#include <cassert>

int main() {
  const vector<size_t> active{0, 1, 2};
  vector<MainActionOption> options{{10, false, false}, {9.7, true, false},
                                    {9.6, true, false}};
  assert(preferMainAction(options, active, 0) == 1);
  options[1].score = 9.49; options[2].score = 9.48;
  assert(preferMainAction(options, active, 0) == 0);
  options[1].score = 9.5;
  assert(preferMainAction(options, active, 0) == 1);
  // Do not chain close comparisons: 9.49 stays outside the band anchored at 10.
  options = {{10, false, false}, {9.6, false, false}, {9.49, true, false}};
  assert(preferMainAction(options, active, 0) == 0);
  options = {{10, true, false}, {9.9, true, false}, {9.8, true, false}};
  assert(preferMainAction(options, active, 0) == 0);
  options = {{10, false, true}, {9.75, true, true}, {9.7, true, true}};
  assert(preferMainAction(options, active, 0) == 0);
  options = {{10, false, false}, {9.75, true, false}, {9.7, true, false}};
  assert(preferMainAction(options, vector<size_t>{0}, 0) == 0);
  assert(preferMainAction(options, active, 0, 0) == 0);
  options[1].score = 10;
  assert(preferMainAction(options, active, 0, 0) == 1);

  vector<Trial> trials(2);
  for (auto &t : trials) t.plan.s.phase = Turn;
  trials[0].sum = 20; trials[0].outcomes = {10,10};
  trials[1].sum = 19.4; trials[1].outcomes = {9.7,9.7};
  trials[1].mainAction = true;
  assert(preferMainActionTrial(trials, vector<size_t>{0,1}, 0) == 1);
  trials[1].outcomes.push_back(9.7);
  trials[1].sum += 9.7; // keep its mean close; mismatched evidence alone rejects it
  assert(preferMainActionTrial(trials, vector<size_t>{0,1}, 0) == 0);
  trials[0].outcomes.clear(); trials[1].outcomes.clear();
  assert(preferMainActionTrial(trials, vector<size_t>{0,1}, 0) == 0);

  State before;before.actor=0;before.phase=Turn;before.rng=123;
  const auto signature=mainActionSignature(before,0);
  State resources=before;resources.players[0].res[0]=7;
  assert(!completedMainAction(signature,resources,0));
  State court=before;court.players[0].court.push_back({0,0});
  assert(completedMainAction(signature,court,0));
  State garden=before;garden.players[0].garden.push_back(0);
  assert(completedMainAction(signature,garden,0));
  State warrior=before;warrior.players[0].warrior.push_back(0);
  assert(completedMainAction(signature,warrior,0));
  const auto atGate=mainActionSignature(court,0);court.players[0].court[0].floor=1;
  assert(completedMainAction(atGate,court,0));
  State opponent=before;opponent.players[1].garden.push_back(0);
  assert(!completedMainAction(signature,opponent,0));

  bool known=true,mainAction=false;const std::array<size_t,2> decks{0,0};
  State reveal=before;reveal.rng=456;
  observePublicMainAction(signature,reveal,0,123,decks,known,mainAction);
  assert(!known&&!mainAction);
  reveal.players[0].court.push_back({0,0});
  observePublicMainAction(signature,reveal,0,456,decks,known,mainAction);
  assert(!mainAction); // a promised action after an unknown reveal is not credit
  known=true;mainAction=false;
  observePublicMainAction(signature,reveal,0,123,decks,known,mainAction);
  assert(!known&&mainAction); // actual progress on the revealing action counts

  CachedPlan macro;macro.diceStarted=true;macro.mainStartKnown=true;
  macro.mainStart=signature;macro.spent=4400;
  assert(completedMainAction(macro.mainStart,court,0));
  options={{10, completedMainAction(macro.mainStart,court,0), false},
           {9.9, true, false},{9.8,true,false}};
  assert(preferMainAction(options,active,0)==0); // already done means no extra credit
  assert(macro.spent==4400);
  assert(!invalid);
  std::cout << "Main-action half-point preference, exact terminals, reveal boundary and macro baseline pass\n";
}
