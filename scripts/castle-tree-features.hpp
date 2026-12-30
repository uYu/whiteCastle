#pragma once

// Include after the White Castle core. Evaluation is only defined at the
// beginning of a complete die action, before the first seal exchange.
#include <utility>

namespace castle_tree {
namespace detail {

struct Column {
  const char *name;
  double value;
  template<class T> Column(const char *key, T x) : name(key), value(double(x)) {}
};

// A reward has a type as well as a current heuristic value. Retain both, so
// that a reward which is expensive today can still matter with more turns.
struct Rewards {
  int count = 0;
  double value = 0;
  std::array<int, 6> gains{};
  std::array<int, RefillRoom + 1> kinds{};
  void add(const State &s, const Player &p, int id) {
    const auto &e = effects[id];
    ++count;
    value += effectValue(s, e, p);
    ++kinds[e.k];
    if (e.k == Gain) gains[e.a] += e.b;
  }
};

inline auto side(const State &s, int seat) {
  const auto &p = s.players[seat];
  const auto points = score(s, seat);
  const int remaining = (3 - s.round) * 3 + 3 - p.turns;
  const int food = p.res[0], iron = p.res[1], pearl = p.res[2];
  const int coins = p.res[3], seals = p.res[4];
  double stock = 0;
  for (int r = 0; r < 3; ++r)
    for (int i = 0; i < p.res[r]; ++i) stock += resourceValueAt(i, r);
  std::array<int, 4> floors{};
  for (const auto &piece : p.court) ++floors[piece.floor];
  const int inside = int(p.court.size()) - floors[0];
  int strength = 0;
  for (int yard : p.warrior) strength += yards[yard].value;
  Rewards lantern, garden, activeGarden, personal;
  for (int id : p.lantern) lantern.add(s, p, id);
  int gardenDice = 0;
  for (int i : p.garden) {
    const auto &g = gardens[i];
    garden.add(s, p, g.effect);
    const auto n = s.bridges[g.bridge].size();
    if (s.round < 3 && n) {
      activeGarden.add(s, p, g.effect);
      gardenDice += int(n);
    }
  }
  std::array<double, 3> row{}, bonus{};
  std::array<int, 3> depth{};
  for (int color = 0; color < 3; ++color) {
    const auto ids = visible(s, seat, color);
    depth[color] = int(ids.size());
    for (int id : ids) {
      personal.add(s, p, id);
      bonus[color] += effectValue(s, effects[id], p);
    }
    const auto id = domainRow(p.card, color);
    personal.add(s, p, id);
    row[color] = effectValue(s, effects[id], p);
  }

  // Ask the rules for currently affordable destinations and for choices if
  // granted each action. No simulation, draws, or assumptions about the deck.
  State view;
  view.players[seat] = p;
  view.actor = seat;
  view.round = s.round;
  view.turn = s.turn;
  view.bridges = s.bridges;
  view.occupied = s.occupied;
  view.phase = Turn;
  int trades = 0, placements = 0, left = 0, profitable = 0;
  int rooms = 0, doubleRows = 0, outside = 0, domains = 0;
  std::array<int, 3> accessible{};
  std::array<bool, 11> places{};
  int maxGain = 0, bestLeftDie = 0, bestRightDie = 0;
  double bestDomain = 0, bestRoom = 0;
  for (const auto &a : legal(view)) {
    if (a.t == TradeA) {
      ++trades;
      continue;
    }
    const int die = getDie(view, a.a, a.b).value;
    const int gain = die - spaceValue(a.c);
    ++placements;
    ++accessible[a.a];
    places[a.c] = true;
    profitable += gain > 0;
    maxGain = std::max(maxGain, gain);
    if (a.b == 0) {
      ++left;
      bestLeftDie = std::max(bestLeftDie, die);
    } else {
      bestRightDie = std::max(bestRightDie, die);
    }
    if (a.c < 5) {
      ++rooms;
      int matches = 0;
      double reward = 0;
      const auto &rows = cards[s.rooms[a.c]].rows;
      for (std::size_t i = 0; i < rows.size(); ++i)
        if (colors[a.c][i] == a.a) {
          reward += effectValue(s, effects[rows[i]], p);
          ++matches;
        }
      doubleRows += matches > 1;
      bestRoom = std::max(bestRoom, reward);
    } else if (a.c >= 8) {
      ++domains;
      bestDomain = std::max(bestDomain, row[a.a] + bonus[a.a]);
    } else if (a.c != 5) {
      ++outside;
    }
  }
  view.phase = Resolve;
  auto choices = [&](Effect e) {
    view.pending.assign(1, std::move(e));
    return legal(view, false);
  };
  int gate = 0, climb = 0, jump = 0, top = 0, floorGain = 0;
  for (const auto &a : choices(make(Court, 1, 1))) {
    if (a.t == GateA) ++gate;
    if (a.t != ClimbA) continue;
    ++climb;
    jump += a.b > 1;
    top += p.court[a.a].floor + a.b == 3;
    floorGain = std::max(floorGain, a.b);
  }
  int gardensOpen = 0, gardenPoints = 0, yardsOpen = 0, yardPower = 0;
  double gardenReward = 0, yardReward = 0;
  for (const auto &a : choices(make(Gardener))) {
    if (a.t != GardenA) continue;
    ++gardensOpen;
    const auto &g = gardens[a.a];
    gardenPoints = std::max(gardenPoints, g.points);
    gardenReward = std::max(gardenReward, effectValue(s, effects[g.effect], p));
  }
  for (const auto &a : choices(make(Warrior))) {
    if (a.t != WarriorA) continue;
    ++yardsOpen;
    const auto &yard = yards[a.a];
    yardPower = std::max(yardPower, yard.value);
    double reward = 0;
    for (int id : yard.effects) reward += effectValue(s, effects[id], p);
    yardReward = std::max(yardReward, reward);
  }
  int influenceReady = 0;
  for (const auto &a : choices(make(Influence, 1))) influenceReady += a.t == PayA;
  const int active = s.actor == seat;
  const int office = gate || climb;
  const int ready = office + (gardensOpen > 0) + (yardsOpen > 0);
  return std::array{
      Column{"active", active}, Column{"first", s.order.front() == seat},
      Column{"turns_left", remaining}, Column{"influence", p.influence},
      Column{"influence_ready", influenceReady},
      Column{"favors", std::count(s.favors.begin(), s.favors.end(), seat)},
      Column{"family_points", points[0]}, Column{"currency_points", points[1]},
      Column{"stock_points", points[2]}, Column{"influence_points", points[3]},
      Column{"court_points", points[4]}, Column{"warrior_points", points[5]},
      Column{"garden_points", points[6]},
      Column{"food", food}, Column{"iron", iron}, Column{"pearl", pearl},
      Column{"coins", coins}, Column{"seals", seals},
      Column{"stock_total", food + iron + pearl}, Column{"stock_value", stock},
      Column{"stock_min", std::min({food, iron, pearl})},
      Column{"stock_max", std::max({food, iron, pearl})},
      Column{"coin_capacity", coins + seals}, Column{"trades", trades},
      Column{"court", p.court.size()}, Column{"inside", inside},
      Column{"gate", floors[0]}, Column{"floor_1", floors[1]},
      Column{"floor_2", floors[2]}, Column{"floor_3", floors[3]},
      Column{"floor_sum", floors[1] + 2 * floors[2] + 3 * floors[3]},
      Column{"warriors", p.warrior.size()}, Column{"strength", strength},
      Column{"gardeners", p.garden.size()},
      Column{"deployed", p.court.size() + p.warrior.size() + p.garden.size()},
      Column{"classes_ready", ready}, Column{"active_ready", active * ready},
      Column{"gate_ready", gate}, Column{"climbs", climb}, Column{"jumps", jump},
      Column{"top_choices", top}, Column{"floor_gain", floorGain},
      Column{"gate_strength", strength * floors[0]},
      Column{"court_value", effectValue(s, make(Courtier), p)},
      Column{"yards_open", yardsOpen}, Column{"yard_power", yardPower},
      Column{"yard_points", yardPower * inside}, Column{"yard_reward", yardReward},
      Column{"warrior_value", effectValue(s, make(Warrior), p)},
      Column{"gardens_open", gardensOpen}, Column{"garden_gain", gardenPoints},
      Column{"garden_reward", gardenReward},
      Column{"gardener_value", effectValue(s, make(Gardener), p)},
      Column{"garden_value", garden.value}, Column{"garden_dice", gardenDice},
      Column{"garden_active", activeGarden.count},
      Column{"garden_active_value", activeGarden.value},
      Column{"garden_future", (3 - s.round) * garden.value},
      Column{"lanterns", lantern.count}, Column{"lantern_value", lantern.value},
      Column{"lantern_future", remaining * lantern.value},
      Column{"lantern_food", lantern.gains[0]}, Column{"lantern_iron", lantern.gains[1]},
      Column{"lantern_pearl", lantern.gains[2]}, Column{"lantern_coins", lantern.gains[3]},
      Column{"lantern_seals", lantern.gains[4]}, Column{"lantern_points", lantern.gains[5]},
      Column{"lantern_flexible", lantern.kinds[Resource]},
      Column{"lantern_influence", lantern.kinds[Influence]},
      Column{"card_tier", cards[p.card].tier},
      Column{"card_lantern_value", effectValue(s, effects[cards[p.card].lantern], p)},
      Column{"card_0", row[0]}, Column{"card_1", row[1]}, Column{"card_2", row[2]},
      Column{"visible_0", bonus[0]}, Column{"visible_1", bonus[1]},
      Column{"visible_2", bonus[2]}, Column{"domain_value", personal.value},
      Column{"domain_longest", std::max({depth[0], depth[1], depth[2]})},
      Column{"domain_food", personal.gains[0]}, Column{"domain_iron", personal.gains[1]},
      Column{"domain_pearl", personal.gains[2]}, Column{"domain_coins", personal.gains[3]},
      Column{"domain_seals", personal.gains[4]}, Column{"domain_points", personal.gains[5]},
      Column{"domain_influence", personal.kinds[Influence]},
      Column{"domain_flexible", personal.kinds[Resource]},
      Column{"domain_paid", personal.kinds[Pay]}, Column{"domain_well", personal.kinds[Well]},
      Column{"domain_court", personal.kinds[Courtier]},
      Column{"domain_warrior", personal.kinds[Warrior]},
      Column{"domain_gardener", personal.kinds[Gardener]},
      Column{"placements", placements}, Column{"left_placements", left},
      Column{"profitable", profitable}, Column{"best_income", maxGain},
      Column{"destinations", std::count(places.begin(), places.end(), true)},
      Column{"color_0", accessible[0]}, Column{"color_1", accessible[1]},
      Column{"color_2", accessible[2]}, Column{"rooms", rooms},
      Column{"multi_rows", doubleRows}, Column{"outside", outside},
      Column{"domains", domains}, Column{"best_room", bestRoom},
      Column{"best_domain", bestDomain}, Column{"active_left", active * bestLeftDie},
      Column{"active_right", active * bestRightDie},
      Column{"active_income", active * maxGain},
      Column{"active_lantern", active * (left > 0) * lantern.value},
      Column{"active_room", active * bestRoom}, Column{"active_domain", active * bestDomain},
      Column{"active_outside", active * outside}, Column{"active_multi", active * doubleRows}
  };
}

} // namespace detail

inline constexpr std::size_t featureCount =
    3 + std::tuple_size_v<decltype(detail::side(std::declval<const State &>(), 0))>;

template<class Emit> void features(const State &s, Emit emit) {
  emit("ply", double((s.round - 1) * 6 + s.turn + 1));
  emit("heuristic", positionValue(s, 0));
  emit("secured", total(s, 0) - total(s, 1));
  const auto a = detail::side(s, 0), b = detail::side(s, 1);
  for (std::size_t i = 0; i < a.size(); ++i)
    emit(a[i].name, a[i].value - b[i].value);
}
} // namespace castle_tree
