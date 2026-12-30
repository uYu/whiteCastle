// The White Castle: C++20 rules, scoring and bounded action-chain search.
// Numeric ABI: no JSON, JavaScript calls, DOM or allocations across the
// boundary.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <unordered_set>
#include <vector>
#ifdef __EMSCRIPTEN__
extern "C" double wc_now()
    __attribute__((import_module("env"), import_name("now")));
#else
#include <chrono>
extern "C" double wc_now() {
  return std::chrono::duration<double, std::milli>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}
#endif
using std::vector;
constexpr int CAP = 131072;
static double input[CAP], output[CAP];
static bool invalid = false, record = false;
static int ri = 0, wi = 0, ilen = 0;
int get() {
  if (ri >= ilen) {
    invalid = true;
    return 0;
  }
  double v = input[ri++];
  if (!std::isfinite(v) || v < -2147483648.0 || v > 4294967295.0) {
    invalid = true;
    return 0;
  }
  return static_cast<int>(static_cast<int64_t>(v));
}
void put(double v) {
  if (wi >= CAP) {
    invalid = true;
    return;
  }
  output[wi++] = v;
}
vector<int> list() {
  int n = get();
  if (n < 0 || n > 2048) {
    invalid = true;
    return {};
  }
  vector<int> v;
  v.reserve(n);
  for (int i = 0; i < n; i++)
    v.push_back(get());
  return v;
}
template <class List> void putlist(const List &v) {
  put(v.size());
  for (int n : v)
    put(n);
}
enum Kind {
  Gain,
  Resource,
  Influence,
  Lantern,
  Well,
  Gardener,
  Warrior,
  Courtier,
  Domain,
  Castle,
  Group,
  Choice,
  Pay,
  Court,
  Favor,
  Overflow,
  Actor,
  EndTurn,
  EndRound,
  RefillRoom
};
enum Phase { Draft, Turn, Resolve, Round, Over };
enum Act {
  DraftA,
  PlaceA,
  ChooseA,
  GardenA,
  WarriorA,
  GateA,
  ClimbA,
  FavorA,
  ResourceA,
  DomainA,
  CastleA,
  TradeA,
  PayA,
  StopA,
  NextA
};
struct Effect {
  int k = 0, a = 0, b = 0, ref = -1;
  vector<int> kids;
};
Effect readEffect() {
  Effect e;
  e.k = get();
  e.a = get();
  e.b = get();
  e.ref = get();
  e.kids = list();
  return e;
}
void writeEffect(const Effect &e) {
  put(e.k);
  put(e.a);
  put(e.b);
  put(e.ref);
  putlist(e.kids);
}
struct Card {
  int tier, lantern;
  vector<int> rows;
};
struct Start {
  int gain, lantern, decree, card, name;
};
struct Garden {
  int cost, points, bridge, effect;
};
struct Yard {
  int cost, value;
  vector<int> effects;
};
struct Die {
  int value = -1, color = 0, pos = 0, id = -1;
};
struct CourtPiece {
  int floor, room;
};
// These piece lists are bounded by the rules and the ABI validator. Keeping
// their storage inside Player avoids three allocations on every state copy.
template <class T, size_t Capacity> class PieceList {
  std::array<T, Capacity> items{};
  size_t length = 0;

public:
  size_t size() const { return length; }
  bool empty() const { return length == 0; }
  T *begin() { return items.data(); }
  T *end() { return items.data() + length; }
  const T *begin() const { return items.data(); }
  const T *end() const { return items.data() + length; }
  T &operator[](size_t i) { return items[i]; }
  const T &operator[](size_t i) const { return items[i]; }
  void push_back(const T &value) {
    if (length == Capacity) {
      invalid = true;
      return;
    }
    items[length++] = value;
  }
  PieceList &operator=(const vector<T> &values) {
    length = 0;
    if (values.size() > Capacity) {
      invalid = true;
      return *this;
    }
    for (const auto &value : values)
      push_back(value);
    return *this;
  }
};
struct Player {
  std::array<int, 6> res{};
  int influence = 0, arrival = 0, card = 0, start = -1, turns = 0;
  PieceList<CourtPiece, 5> court;
  PieceList<int, 5> garden, warrior;
  vector<int> lantern;
};
struct State {
  int confirmRewardsAfterStep = -1, confirmRewardsMask = 0;
  uint32_t rng = 0, seed = 0;
  int round = 1, phase = Draft, actor = 0, turn = 0, steps = 0, clock = 0;
  vector<int> order, draft, starts;
  std::array<Player, 2> players;
  std::array<int, 5> rooms{};
  std::array<vector<int>, 2> decks;
  vector<int> favors;
  std::array<vector<Die>, 3> bridges;
  std::array<Die, 14> occupied;
  vector<Effect> pending;
  vector<int> used;
};
struct Action {
  int t = 0, a = 0, b = 0, c = 0, d = 0;
  bool operator==(const Action &) const = default;
};
struct Event {
  int type, player, a, b, c, d;
};
static vector<Effect> effects;
static vector<Card> cards;
static vector<Start> starts;
static vector<Garden> gardens;
static vector<Yard> yards;
static std::array<vector<int>, 5> colors;
static vector<int> favorEffects, well;
static std::array<vector<int>, 3> domain;
static vector<Event> events;
void emit(int type, const State &s, int a = 0, int b = 0, int c = 0,
          int d = 0) {
  if (record)
    events.push_back({type, s.actor, a, b, c, d});
}
Effect make(int k, int a = 0, int b = 0) {
  Effect e;
  e.k = k;
  e.a = a;
  e.b = b;
  return e;
}
void eraseFront(State &s) { s.pending.erase(s.pending.begin()); }
void push(State &s, const Effect &e) {
  s.pending.insert(s.pending.begin(), e);
  s.phase = Resolve;
}
void pushId(State &s, int id) {
  if (id < 0 || id >= int(effects.size())) {
    invalid = true;
    return;
  }
  push(s, effects[id]);
}
Effect groupOf(const vector<int> &ids) {
  Effect e = make(Group);
  e.kids = ids;
  return e;
}
int findEffect(int k, int a = 0, int b = 0) {
  for (int i = 0; i < int(effects.size()); i++)
    if (effects[i].k == k && effects[i].a == a && effects[i].b == b)
      return i;
  invalid = true;
  return 0;
}
template <class List> bool has(const List &v, int n) {
  return std::find(v.begin(), v.end(), n) != v.end();
}
uint32_t randomBits(State &s) {
  uint32_t t = (s.rng += 0x6D2B79F5u);
  t = (t ^ (t >> 15)) * (t | 1u);
  t ^= t + (t ^ (t >> 7)) * (t | 61u);
  return t ^ (t >> 14);
}
void roll(State &s) {
  for (int color = 0; color < 3; color++) {
    std::array<int, 3> values;
    for (int &i : values)
      i = 1 + int((double(randomBits(s)) / 4294967296.0) * 6);
    std::sort(values.begin(), values.end());
    s.bridges[color].clear();
    for (int i = 0; i < 3; i++)
      s.bridges[color].push_back(
          {values[i], color, i, (s.round - 1) * 9 + color * 3 + i});
  }
  for (auto &d : s.occupied)
    d = Die{};
  for (auto &p : s.players)
    p.turns = 0;
}
Die getDie(const State &s, int color, int side) {
  if (color < 0 || color > 2 || s.bridges[color].empty())
    return {};
  const auto &v = s.bridges[color];
  Die d = side ? v.back() : v.front();
  if (v.size() == 1 && ((d.pos == 0) != (side == 0)))
    return {};
  return d;
}
int spaceValue(int space) {
  return space == 5 ? 1 : space >= 8 ? 6 : space >= 6 ? 5 : space < 3 ? 3 : 4;
}
int occupiedKey(const State &s, int space) {
  return space >= 8 ? space + s.actor * 3 : space;
}
bool canPlace(const State &s, int color, int side, int space) {
  if (space < 0 || space > 10)
    return false;
  Die d = getDie(s, color, side);
  if (d.value < 1)
    return false;
  if (space != 5 && s.occupied[occupiedKey(s, space)].value > 0)
    return false;
  if (space >= 8 && space - 8 != color)
    return false;
  if (space < 5 && !has(colors[space], color))
    return false;
  return s.players[s.actor].res[3] >= spaceValue(space) - d.value;
}
int domainRow(int card, int color) {
  const auto &c = cards[card];
  return c.rows[c.tier == 2 ? (color == 2 ? 1 : 0) : color];
}
vector<int> visible(const State &s, int player, int color) {
  const auto &p = s.players[player];
  int n = color == 0   ? p.court.size()
          : color == 1 ? p.garden.size()
                       : p.warrior.size();
  return vector<int>(domain[color].begin(),
                     domain[color].begin() + std::min(n + 1, 6));
}
bool dark(int id) {
  const auto &e = effects[id];
  return e.k == Courtier || e.k == Gardener || e.k == Warrior ||
         (e.k == Pay && e.a == 4);
}
vector<Action> legal(const State &s, bool trades = true) {
  vector<Action> out;
  const auto &p = s.players[s.actor];
  if (s.phase == Over)
    return out;
  if (s.phase == Draft) {
    for (int i = 0; i < int(s.starts.size()); i++)
      out.push_back({DraftA, i});
    return out;
  }
  if (s.phase == Round)
    return {{NextA}};
  if (s.phase == Turn) {
    for (int color = 0; color < 3; color++)
      for (int side = 0; side < 2; side++)
        for (int space : std::array<int, 9>{5, 6, 7, 0, 1, 2, 3, 4, 8 + color})
          if (canPlace(s, color, side, space))
            out.push_back({PlaceA, color, side, space});
  } else if (!s.pending.empty()) {
    const auto &t = s.pending[0];
    switch (t.k) {
    case Group:
    case Choice:
      for (int i = 0; i < int(t.kids.size()); i++)
        out.push_back({ChooseA, i});
      break;
    case Pay:
      if (p.res[t.a] >= t.b)
        out.push_back({PayA});
      break;
    case Resource:
      for (int i = 0; i < 3; i++)
        out.push_back({ResourceA, i});
      break;
    case Gardener:
      if (p.garden.size() < 5)
        for (int i = 0; i < int(gardens.size()); i++)
          if (!has(p.garden, i) && p.res[0] >= gardens[i].cost)
            out.push_back({GardenA, i});
      break;
    case Warrior:
      if (p.warrior.size() < 5)
        for (int i = 0; i < int(yards.size()); i++)
          if (p.res[1] >= yards[i].cost)
            out.push_back({WarriorA, i});
      break;
    case Court:
      if (t.a && p.res[3] >= 2 && p.court.size() < 5)
        out.push_back({GateA});
      if (t.b)
        for (int i = 0; i < int(p.court.size()); i++)
          for (int steps = 1; steps <= 2; steps++) {
            int floor = p.court[i].floor + steps;
            if (floor > 3 || p.res[2] < (steps == 1 ? 2 : 5))
              continue;
            for (int room = 0; room < 6; room++)
              if ((floor == 1 && room < 3) ||
                  (floor == 2 && room >= 3 && room < 5) ||
                  (floor == 3 && room == 5))
                out.push_back({ClimbA, i, steps, room});
          }
      break;
    case Favor:
      for (int i = 0; i < int(s.favors.size()); i++)
        if (s.favors[i] < 0)
          out.push_back({FavorA, i});
      break;
    case Domain:
      for (int color = 0; color < 3; color++)
        if (!has(s.used, color))
          out.push_back({DomainA, color});
      break;
    case Castle:
      for (int room = 0; room < 5; room++)
        for (int row = 0; row < int(cards[s.rooms[room]].rows.size()); row++) {
          int id = cards[s.rooms[room]].rows[row];
          if ((t.b && dark(id)) || (t.a >= 0 && colors[room][row] != t.a))
            continue;
          out.push_back({CastleA, room, row});
        }
      break;
    case Influence: {
      int next = p.influence + 1, cost = next == 6    ? 1
                                         : next == 11 ? 2
                                         : next == 15 ? 3
                                                      : 0;
      if (p.influence < 20 && p.res[4] >= cost)
        out.push_back({PayA});
      break;
    }
    case Overflow:
      out.push_back({PayA});
      break;
    default:
      break;
    }
    bool startingRewards =
        s.round == 1 && s.turn == 0 &&
        std::all_of(s.occupied.begin(), s.occupied.end(),
                    [](const Die &d) { return d.value < 0; }) &&
        std::any_of(s.players.begin(), s.players.end(),
                    [](const Player &p) { return p.start >= 0; });
    if (!startingRewards)
      out.push_back({StopA});
  }
  if (trades && p.res[4] > 0) {
    out.push_back({TradeA, 3});
    if (p.res[4] >= 2)
      for (int r = 0; r < 3; r++)
        if (p.res[r] < 7)
          out.push_back({TradeA, r});
  }
  return out;
}
void normalize(State &s) {
  int guard = 0;
  while (s.phase == Resolve && !s.pending.empty()) {
    if (++guard > 300) {
      invalid = true;
      return;
    }
    Effect t = s.pending[0];
    auto &p = s.players[s.actor];
    switch (t.k) {
    case Gain:
      eraseFront(s);
      if (t.a == 4 && p.res[4] + t.b > 5) {
        push(s, make(Overflow, t.b));
        break;
      }
      p.res[t.a] = std::min(t.a == 4  ? 5
                            : t.a < 3 ? 7
                                      : 2147483647,
                            p.res[t.a] + t.b);
      emit(1, s, t.a, t.b);
      break;
    case Group:
    case Choice:
      if (t.kids.empty()) {
        eraseFront(s);
        break;
      }
      if (t.kids.size() == 1 && !(s.confirmRewardsAfterStep >= 0 &&
          s.steps > s.confirmRewardsAfterStep && (s.confirmRewardsMask & (1 << s.actor)))) {
        eraseFront(s);
        pushId(s, t.kids[0]);
        break;
      }
      return;
    case Courtier:
      s.pending[0] = make(Court, 1, 1);
      break;
    case RefillRoom: {
      eraseFront(s);
      auto &deck = s.decks[t.a < 3 ? 0 : 1];
      if (!deck.empty()) {
        s.rooms[t.a] = deck[0];
        deck.erase(deck.begin());
      }
      break;
    }
    case Lantern:
      eraseFront(s);
      emit(2, s);
      {
        auto g = groupOf(p.lantern);
        g.ref = -2;
        push(s, g);
      }
      break;
    case Well: {
      eraseFront(s);
      vector<int> ids = {findEffect(Gain, 4, 1)};
      ids.insert(ids.end(), well.begin(), well.end());
      push(s, groupOf(ids));
      break;
    }
    case Actor:
      eraseFront(s);
      s.actor = t.a;
      s.used.clear();
      break;
    case EndTurn:
      eraseFront(s);
      p.turns++;
      s.turn++;
      s.used.clear();
      if (s.turn == 6) {
        std::stable_sort(s.order.begin(), s.order.end(), [&](int a, int b) {
          const auto &x = s.players[a];
          const auto &y = s.players[b];
          return x.influence != y.influence ? x.influence > y.influence
                                            : x.arrival > y.arrival;
        });
        s.actor = s.order[0];
        if (s.round == 3) {
          s.phase = Over;
          emit(4, s);
        } else {
          s.phase = Round;
          emit(3, s, s.round);
        }
      } else {
        s.actor = s.order[s.turn % 2];
        s.phase = Turn;
      }
      break;
    case EndRound:
      eraseFront(s);
      s.round++;
      s.turn = 0;
      s.actor = s.order[0];
      roll(s);
      s.used.clear();
      s.phase = Turn;
      emit(5, s, s.round);
      break;
    case Favor:
      if (std::all_of(s.favors.begin(), s.favors.end(),
                      [](int n) { return n >= 0; })) {
        eraseFront(s);
        break;
      }
      return;
    case Influence:
      if (t.a <= 0 || p.influence >= 20) {
        eraseFront(s);
        break;
      }
      return;
    case Court:
      if (!t.a && !t.b) {
        eraseFront(s);
        break;
      }
      return;
    default:
      return;
    }
  }
  if (s.phase == Resolve && s.pending.empty()) {
    if (!s.draft.empty()) {
      s.actor = s.draft[0];
      s.phase = Draft;
    } else {
      s.phase = Turn;
      s.actor = s.order[0];
    }
  }
}
State advance(State s, const Action &a) {
  auto &p = s.players[s.actor];
  s.steps++;
  if (a.t == TradeA) {
    p.res[4] -= a.a == 3 ? 1 : 2;
    p.res[a.a]++;
    emit(6, s, a.a);
    return s;
  }
  Effect t = s.pending.empty() ? Effect{} : s.pending[0];
  switch (a.t) {
  case DraftA: {
    int id = s.starts[a.a];
    const auto &start = starts[id];
    s.starts.erase(s.starts.begin() + a.a);
    p.card = start.card;
    p.start = start.name;
    p.lantern = {start.lantern};
    if (start.decree >= 0)
      p.lantern.push_back(findEffect(Gain, start.decree, 1));
    s.draft.erase(s.draft.begin());
    emit(0, s, id);
    pushId(s, start.gain);
    break;
  }
  case PlaceA: {
    Die d = getDie(s, a.a, a.b);
    auto &v = s.bridges[a.a];
    v.erase(std::remove_if(v.begin(), v.end(),
                           [&](const Die &x) { return x.id == d.id; }),
            v.end());
    if (v.size() == 2) {
      if (a.b == 0)
        v.front().pos = 0;
      else
        v.back().pos = 2;
    }
    s.occupied[occupiedKey(s, a.c)] = d;
    int diff = d.value - spaceValue(a.c);
    p.res[3] += diff;
    emit(7, s, a.a, a.b, a.c, diff);
    push(s, make(EndTurn));
    if (a.c < 5) {
      vector<int> ids;
      const auto &card = cards[s.rooms[a.c]];
      for (int i = 0; i < int(card.rows.size()); i++)
        if (colors[a.c][i] == a.a)
          ids.push_back(card.rows[i]);
      auto e = groupOf(ids);
      e.ref = -10 - a.c;
      push(s, e);
    } else if (a.c == 5)
      push(s, make(Well));
    else if (a.c >= 8) {
      pushId(s, domainRow(p.card, a.a));
      push(s, groupOf(visible(s, s.actor, a.a)));
    } else {
      auto e = make(Choice);
      e.kids = a.c == 6
                   ? vector<int>{findEffect(Gardener), findEffect(Courtier)}
                   : vector<int>{findEffect(Courtier), findEffect(Warrior)};
      e.ref = -3;
      push(s, e);
    }
    if (a.b == 0)
      push(s, make(Lantern));
    break;
  }
  case ChooseA: {
    int id = t.kids[a.a];
    if (t.k == Choice)
      eraseFront(s);
    else
      s.pending[0].kids.erase(s.pending[0].kids.begin() + a.a);
    pushId(s, id);
    break;
  }
  case StopA:
    eraseFront(s);
    emit(8, s);
    break;
  case PayA:
    if (t.k == Pay) {
      p.res[t.a] -= t.b;
      eraseFront(s);
      pushId(s, t.kids[0]);
    } else if (t.k == Overflow) {
      p.res[4] = std::min(5, p.res[4] + t.a);
      eraseFront(s);
      emit(9, s);
    } else if (t.k == Influence) {
      int next = ++p.influence;
      p.res[4] -= next == 6 ? 1 : next == 11 ? 2 : next == 15 ? 3 : 0;
      p.arrival = ++s.clock;
      s.pending[0].a--;
      emit(10, s, next);
    }
    break;
  case ResourceA:
    p.res[a.a] = std::min(7, p.res[a.a] + 1);
    if (--s.pending[0].a == 0)
      eraseFront(s);
    emit(11, s, a.a);
    break;
  case GardenA:
    p.res[0] -= gardens[a.a].cost;
    p.garden.push_back(a.a);
    eraseFront(s);
    emit(12, s, a.a);
    pushId(s, gardens[a.a].effect);
    break;
  case WarriorA:
    p.res[1] -= yards[a.a].cost;
    p.warrior.push_back(a.a);
    eraseFront(s);
    emit(13, s, yards[a.a].cost);
    push(s, groupOf(yards[a.a].effects));
    break;
  case GateA:
    p.res[3] -= 2;
    p.court.push_back({0, -1});
    s.pending[0].a = 0;
    emit(14, s);
    break;
  case ClimbA: {
    s.pending[0].b = 0;
    p.res[2] -= a.b == 1 ? 2 : 5;
    auto &c = p.court[a.a];
    c.floor += a.b;
    c.room = a.c;
    emit(15, s, c.floor);
    if (c.floor == 3) {
      push(s, make(Favor));
      push(s, make(Lantern));
    } else {
      int id = s.rooms[c.room];
      auto e = make(Choice);
      for (int row : cards[id].rows)
        if (!dark(row))
          e.kids.push_back(row);
      e.ref = -4;
      e.a = c.room + 1; // Source room survives the bridge round trip.
      auto &deck = s.decks[c.floor - 1];
      if (!deck.empty()) {
        p.lantern.push_back(cards[p.card].lantern);
        p.card = id;
        emit(16, s, id);
        // Finish the acquired card's light action before revealing the next
        // room card. The old Domain card is already part of Lantern rewards.
        push(s, make(RefillRoom, c.room));
      }
      push(s, e);
    }
    break;
  }
  case FavorA:
    eraseFront(s);
    s.favors[a.a] = s.actor;
    pushId(s, favorEffects[a.a]);
    break;
  case DomainA:
    eraseFront(s);
    s.used.push_back(a.a);
    pushId(s, domainRow(p.card, a.a));
    push(s, groupOf(visible(s, s.actor, a.a)));
    break;
  case CastleA:
    eraseFront(s);
    pushId(s, cards[s.rooms[a.a]].rows[a.b]);
    break;
  case NextA: {
    s.pending.clear();
    for (int player : s.order) {
      s.pending.push_back(make(Actor, player));
      auto g = make(Group);
      g.ref = -5;
      for (int i : s.players[player].garden)
        if (!s.bridges[gardens[i].bridge].empty())
          g.kids.push_back(gardens[i].effect);
      s.pending.push_back(g);
    }
    s.pending.push_back(make(EndRound));
    s.phase = Resolve;
    emit(17, s);
    break;
  }
  default:
    invalid = true;
  }
  normalize(s);
  return s;
}
int moneyPoints(int coins, int seals) { return (coins + seals) / 5; }
int stockPoints(int amount) { return amount == 7 ? 2 : amount >= 3 ? 1 : 0; }
std::array<int, 7> score(const State &s, int index) {
  const auto &p = s.players[index];
  std::array<int, 7> v{};
  v[0] = p.res[5];
  v[1] = moneyPoints(p.res[3],p.res[4]);
  for (int r = 0; r < 3; r++)
    v[2] += stockPoints(p.res[r]);
  v[3] = p.influence >= 15   ? p.influence - 5
         : p.influence >= 11 ? 6
         : p.influence >= 6  ? 3
                             : 0;
  int inside = 0;
  for (const auto &c : p.court) {
    v[4] += std::array<int, 4>{1, 3, 6, 10}[c.floor];
    inside += c.floor > 0;
  }
  for (int i : p.warrior)
    v[5] += yards[i].value * inside;
  for (int i : p.garden)
    v[6] += gardens[i].points;
  return v;
}
double total(const State &s, int i) {
  double v = 0;
  for (int n : score(s, i))
    v += n;
  return v;
}
double resourceValueAt(int amount, int r) {
  if (r == 3)
    return amount < 3 ? 1.15 : amount < 8 ? .65 : .22;
  if (r == 4)
    return amount < 2 ? 1.35 : amount < 4 ? .8 : .25;
  if (r == 5)
    return 1;
  return (r == 2 ? 1.8 : 1.3) * (amount < 2 ? 1.2 : amount < 5 ? .85 : .4);
}
double resourceValue(const Player &p, int r) {
  return resourceValueAt(p.res[r], r);
}
double effectValue(const State &s, const Effect &e, const Player &p,
                   int depth = 0) {
  if (depth > 3)
    return 0;
  auto val = [&](int id) { return effectValue(s, effects[id], p, depth + 1); };
  switch (e.k) {
  case Gain:
    return e.b * resourceValue(p, e.a);
  case Resource:
    return e.a * std::max({resourceValue(p, 0), resourceValue(p, 1),
                           resourceValue(p, 2)});
  case Influence:
    return e.a * (p.influence < 14 ? .85 : 1.05);
  case Group: {
    double v = 0;
    for (int id : e.kids)
      v += val(id);
    return v;
  }
  case Choice: {
    double v = 0;
    for (int id : e.kids)
      v = std::max(v, val(id));
    return v;
  }
  case Pay:
    return p.res[e.a] >= e.b
               ? std::max(0.0, val(e.kids[0]) - e.b * resourceValue(p, e.a))
               : .1;
  case Courtier:
  case Court: {
    bool gate = e.k == Courtier || e.a, climb = e.k == Courtier || e.b;
    return (gate && p.court.size() < 5 && p.res[3] >= 2 ? 1.8 : 0) +
           (climb && p.res[2] >= 2 &&
                    std::any_of(p.court.begin(), p.court.end(),
                                [](const auto &c) { return c.floor < 3; })
                ? 5
                : 0);
  }
  case Gardener: {
    double v = 0;
    if (p.garden.size() >= 5)
      return 0;
    for (int i = 0; i < int(gardens.size()); i++) {
      const auto &g = gardens[i];
      if (!has(p.garden, i) && p.res[0] >= g.cost)
        v = std::max(v, g.points - g.cost * .8 + val(g.effect) +
                            (3 - s.round) * .5);
    }
    return v;
  }
  case Warrior: {
    double v = 0;
    int inside = 0;
    for (const auto &c : p.court)
      inside += c.floor > 0;
    if (p.warrior.size() >= 5)
      return 0;
    for (const auto &y : yards)
      if (p.res[1] >= y.cost) {
        double t = y.value * std::max(1, inside) - y.cost * .7;
        for (int id : y.effects)
          t += val(id);
        v = std::max(v, t);
      }
    return v;
  }
  case Lantern: {
    double v = 0;
    for (int id : p.lantern)
      v += val(id);
    return v;
  }
  case Well: {
    double v = resourceValue(p, 4);
    for (int id : well)
      v += val(id);
    return v;
  }
  case Domain: {
    double v = 0;
    for (int c = 0; c < 3; c++)
      v = std::max(v, val(domainRow(p.card, c)) + 2);
    return v;
  }
  case Castle: {
    double v = 0;
    for (int room = 0; room < 5; room++)
      for (int row = 0; row < int(cards[s.rooms[room]].rows.size()); row++) {
        int id = cards[s.rooms[room]].rows[row];
        if (e.b && dark(id))
          continue;
        if (e.a >= 0 && colors[room][row] != e.a)
          continue;
        v = std::max(v, val(id));
      }
    return v;
  }
  case Favor: {
    double v = 0;
    for (int i = 0; i < int(s.favors.size()); i++)
      if (s.favors[i] < 0)
        v = std::max(v, val(favorEffects[i]));
    return v;
  }
  case Overflow:
    return e.a * .3;
  default:
    return 0;
  }
}
// The score already includes unused inventory. Credit only the positive
// difference between its discounted use value and the retained points.
double stockPremium(const Player &p, int moneyPoints, double horizon) {
  constexpr double scale = .80;
  const double factor = scale * horizon;
  const double money = std::min(p.res[3], 12) * .4 + std::min(p.res[4], 4) * .55;
  double premium = std::max(0., factor * money - moneyPoints);
  for (int r = 0; r < 3; ++r) {
    double use = 0;
    for (int i = 0; i < p.res[r]; ++i) use += resourceValueAt(i, r);
    premium += std::max(0., factor * .72 * use - stockPoints(p.res[r]));
  }
  return premium;
}

// Collect only recurring lantern / garden rewards. Preserve the original
// depth, affordability and cost formulas inside projected choices. The normal
// pending-action evaluator does not use this collector.
struct RecurringIncome {
  std::array<double, 5> units{};
  double flexible = 0, other = 0;

  void add(const State &s, const Player &p, const Effect &e, double weight,
           int depth = 0) {
    if (depth > 3 || weight <= 0) return;
    auto visit = [&](int id) { add(s, p, effects[id], weight, depth + 1); };
    if (e.k == Gain && e.a < 5) units[e.a] += weight * e.b;
    else if (e.k == Resource) flexible += weight * e.a;
    else if (e.k == Group) for (int id : e.kids) visit(id);
    else if (e.k == Lantern) for (int id : p.lantern) visit(id);
    else if (e.k == Well) {
      units[4] += weight;
      for (int id : well) visit(id);
    } else if (e.k == Pay || e.k == Choice || e.k == Castle || e.k == Domain ||
               e.k == Favor || e.k == Gardener || e.k == Warrior) {
      if (e.k == Pay && p.res[e.a] < e.b) { other += weight * .1; return; }
      // Compare alternatives against the same accumulated income. Only the
      // selected branch contributes rewards, including those nested in a room.
      const double h = std::clamp(((3-s.round)*3+3-p.turns)/3.,0.,1.);
      RecurringIncome best = *this;
      double high = value(p,h);
      auto consider = [&](RecurringIncome option) {
        double v = option.value(p,h);
        if (v > high) { high = v; best = option; }
      };
      auto branch = [&](int id, double bonus = 0.) {
        RecurringIncome option = *this;
        option.other += weight * bonus;
        option.add(s,p,effects[id],weight,depth+1);
        consider(option);
      };
      if (e.k == Pay) branch(e.kids[0], -e.b * resourceValue(p,e.a));
      if (e.k == Choice) for (int id : e.kids) branch(id);
      if (e.k == Domain) for (int c=0;c<3;++c) branch(domainRow(p.card,c),2);
      if (e.k == Castle) {
        for (int room=0;room<5;++room) {
          const auto &rows = cards[s.rooms[room]].rows;
          for (int row=0;row<int(rows.size());++row) {
            if (e.b && dark(rows[row])) continue;
            if (e.a >= 0 && colors[room][row] != e.a) continue;
            branch(rows[row]);
          }
        }
      }
      if (e.k == Favor) for (int i=0;i<int(s.favors.size());++i)
        if (s.favors[i]<0) branch(favorEffects[i]);
      if (e.k == Gardener && p.garden.size()<5)
        for (int i=0;i<int(gardens.size());++i) {
          const auto &g = gardens[i];
          if (!has(p.garden,i) && p.res[0]>=g.cost)
            branch(g.effect,g.points-g.cost*.8+(3-s.round)*.5);
        }
      if (e.k == Warrior && p.warrior.size()<5) {
        int inside=0;
        for (const auto &c:p.court) inside += c.floor>0;
        for (const auto &y:yards) if (p.res[1]>=y.cost) {
          RecurringIncome option = *this;
          option.other += weight * (y.value*std::max(1,inside)-y.cost*.7);
          for (int id:y.effects) option.add(s,p,effects[id],weight,depth+1);
          consider(option);
        }
      }
      *this = best;
    } else other += weight * effectValue(s, e, p, depth);
  }

  double value(const Player &p, double horizon) const {
    // Interpolate the exact held-stock curve at fractional expected amounts.
    // Each resource is independent except coins and seals, which share points.
    Player shadow{};
    // Horizons are 1/3, 2/3 and 1. Build this small table once per core.
    static const auto curves = [] {
      std::array<std::array<std::array<double,8>,3>,4> out{};
      Player single{};
      for (int t=1;t<=3;++t) for (int r=0;r<3;++r) {
        for (int n=1;n<=7;++n) {
          single.res[r]=n;
          out[t][r][n]=stockPoints(n)+stockPremium(single,0,t/3.);
        }
        single.res[r]=0;
      }
      return out;
    }();
    const auto &curve=curves[int(horizon*3+.5)];
    auto material = [&](int r, int n) { return curve[r][n]; };
    double result = other;
    std::array<double, 3> end{};
    for (int r = 0; r < 3; ++r) {
      end[r] = std::min(7., p.res[r] + units[r]);
      if (units[r] <= 0) continue;
      int n = int(end[r]);
      double f = end[r] - n;
      double v = material(r,n);
      if (f > 0) v += f * (material(r,n+1) - v);
      result += v - material(r,p.res[r]);
    }
    // Allocate flexible gains after fixed payouts, respecting fractional room.
    for (double left = flexible; left > 1e-9;) {
      int best = -1;
      double price = -1;
      for (int r = 0; r < 3; ++r) if (end[r] < 7) {
        int n = int(end[r]);
        double d = material(r,n+1) - material(r,n);
        if (d > price) { price = d; best = r; }
      }
      if (best < 0) break;
      double take = std::min(left, int(end[best]) + 1. - end[best]);
      result += take * price;
      end[best] += take;
      left -= take;
    }
    if (units[3] > 0 || units[4] > 0) {
      auto money = [&](int c, int t) {
        shadow.res[3] = c;
        shadow.res[4] = t;
        int points = moneyPoints(c,t);
        return points + stockPremium(shadow, points, horizon);
      };
      double coins = p.res[3] + units[3], seals = std::min(5., p.res[4] + units[4]);
      int c = int(coins), t = int(seals);
      auto row = [&](int stamps) {
        double v = money(c,stamps);
        return v + (coins-c) * (money(c+1,stamps)-v);
      };
      double v = row(t);
      if (seals > t) v += (seals-t) * (row(t+1)-v);
      result += v - money(p.res[3],p.res[4]);
    }
    return result;
  }
};

double recurringValue(const State &s, const Player &p, int remaining, double horizon) {
  if (remaining <= 0) return 0;
  RecurringIncome income;
  for (int id : p.lantern) income.add(s,p,effects[id],remaining * .38);
  if (s.round < 3) {
    // First pool the fixed payouts, then compare optional branches.
    for (int pass : {0,1}) for (int i : p.garden) {
      const auto &e = effects[gardens[i].effect];
      const bool optional = e.k == Pay || e.k == Castle || e.k == Choice;
      if (optional == bool(pass)) income.add(s,p,e,(3 - s.round) * .55);
    }
  }
  return income.value(p,horizon);
}

double evaluate(const State &s, int index) {
  const auto &p = s.players[index];
  const int remaining = (3 - s.round) * 3 + 3 - p.turns;
  const double horizon = std::clamp(remaining / 3., 0., 1.);
  const auto scores = score(s, index);
  double base = 0;
  for (int points : scores) base += points;

  double investment = p.warrior.size() * (3 - s.round) * .55;
  for (const auto &c : p.court)
    investment += c.floor == 0   ? 1.6
                  : c.floor == 1 ? 1.2
                  : c.floor == 2 ? .8
                                 : 0;
  return base + stockPremium(p, scores[1], horizon) +
         horizon * (investment + recurringValue(s,p,remaining,horizon));
}
// Planning balances conversion potential and contested opportunities. Final
// trials use the actual score difference, with no arbitrary score threshold.
double positionValue(const State &s, int index) {
  return evaluate(s, index) - evaluate(s, 1 - index);
}
double value(const State &s, int index) {
  double v = positionValue(s, index);
  if (s.actor == index && s.phase == Resolve)
    for (int i = 0; i < std::min(5, int(s.pending.size())); i++)
      v += effectValue(s, s.pending[i], s.players[index]) * .65;
  return v;
}

bool rewardHasRoom(const Effect &e, const Player &p) {
  if (e.k == Resource)
    return e.a > 0 && (p.res[0] < 7 || p.res[1] < 7 || p.res[2] < 7);
  if (e.k != Gain || e.a < 0 || e.a >= 6 || e.b <= 0)
    return false;
  const int cap = e.a == 4 ? 5 : e.a < 3 ? 7 : 2147483647;
  return int64_t(p.res[e.a]) + e.b <= cap;
}
// A remaining single group child may normalize automatically. Only these
// frames can be abandoned before paying, moving influence or deploying pieces.
bool rewardRemainsOptional(const Effect &e, int depth = 0) {
  if (depth > 32) return false;
  switch (e.k) {
  case Pay: case Influence: case Resource: case Gardener: case Warrior:
  case Courtier: case Court: case Favor: case Domain: case Castle: case Overflow:
    return true;
  case Group: case Choice:
    return e.kids.size() != 1 || rewardRemainsOptional(effects[e.kids[0]], depth + 1);
  default:
    return false;
  }
}
bool freeRewardStopDominated(const State &s) {
  if (s.phase != Resolve || s.pending.empty())
    return false;
  const auto &reward = s.pending.front();
  const auto &p = s.players[s.actor];
  if (reward.k == Resource)
    return rewardHasRoom(reward, p);
  if (reward.k == Pay && reward.b == 0 && reward.kids.size() == 1)
    return rewardHasRoom(effects[reward.kids[0]], p);
  if ((reward.k != Group && reward.k != Choice) || reward.kids.empty())
    return false;
  if (reward.k == Choice)
    return std::any_of(reward.kids.begin(), reward.kids.end(),
                      [&](int id) { return rewardHasRoom(effects[id], p); });
  // In a mixed group, take the free gain before declining the optional cost.
  // With >=3 children the remainder stays an explicit group. With two, ensure
  // automatic normalization of the last child cannot introduce a forced cost.
  for (size_t i = 0; i < reward.kids.size(); i++) {
    const auto &e = effects[reward.kids[i]];
    if (e.k == Gain && rewardHasRoom(e, p) &&
        (reward.kids.size() > 2 || (reward.kids.size() == 2 &&
          rewardRemainsOptional(effects[reward.kids[1 - i]]))))
      return true;
  }
  // Taking a positive, direct gain cannot cost an action or reveal information.
  // Be conservative: exclude mixed effects, negative gains and ALL overflow,
  // including repeated gains of the same resource within a group. Legal human
  // actions remain untouched; only a dominated search continuation is removed.
  std::array<int64_t, 6> gains{};
  bool positive = false;
  for (int id : reward.kids) {
    const auto &e = effects[id];
    if (e.k != Gain || e.a < 0 || e.a >= 6 || e.b < 0)
      return false;
    gains[e.a] += e.b;
    positive |= e.b > 0;
  }
  for (int r = 0; r < 6; r++) {
    const int cap = r == 4 ? 5 : r < 3 ? 7 : 2147483647;
    if (int64_t(p.res[r]) + gains[r] > cap)
      return false;
  }
  return positive;
}
vector<Action> searchActions(const State &s) {
  // Do not prune exchanges at resource 3: buying a fifth iron or fifth pearl
  // often unlocks the strongest action. All exchanges are finite and legal.
  auto actions = legal(s);
  const bool collect = freeRewardStopDominated(s);
  const bool canStop = std::find(actions.begin(), actions.end(), Action{StopA}) != actions.end();
  if (collect || (s.phase == Resolve && !s.pending.empty() &&
                 s.pending.front().k == Resource && canStop))
    actions.erase(std::remove_if(actions.begin(), actions.end(),
                                 [&](const Action &a) {
                                   if (collect && a.t == StopA) return true;
                                   if (a.t == ResourceA && s.players[s.actor].res[a.a] >= 7)
                                     return true;
                                   if (collect && a.t == ChooseA && s.pending.front().k == Choice) {
                                     const auto &e = effects[s.pending.front().kids[a.a]];
                                     return e.k == Gain && e.a >= 0 && e.a < 6 &&
                                       (e.b == 0 || (e.b > 0 && e.a < 3 &&
                                         s.players[s.actor].res[e.a] >= 7));
                                   }
                                   return false;
                                 }),
                  actions.end());
  return actions;
}
vector<Action> useful(const State &s) { return searchActions(s); }
struct Node {
  State s;
  Action root;
  double v;
  vector<Action> path{};
};
struct SearchBudget {
  int &nodes;
  int limit;
  double deadline;
  bool exhausted() const { return nodes >= limit || wc_now() >= deadline; }
};
uint64_t mix(uint64_t h, int x) { return (h ^ uint32_t(x)) * 1099511628211ull; }
uint64_t effectHash(const Effect &e) {
  uint64_t h = mix(mix(mix(1469598103934665603ull, e.k), e.a), e.b);
  for (int id : e.kids)
    h = (h ^ effectHash(effects[id])) * 1099511628211ull;
  return h;
}
uint64_t cardHash(int id) {
  uint64_t h = mix(1469598103934665603ull, cards[id].tier);
  for (int row : cards[id].rows)
    h = (h ^ effectHash(effects[row])) * 1099511628211ull;
  return h;
}
uint64_t positionHash(const State &s) {
  uint64_t h = 1469598103934665603ull;
  auto add = [&](int x) { h = mix(h, x); };
  add(s.phase);
  add(s.actor);
  add(s.turn);
  add(s.round);
  for (int i : s.order)
    add(i);
  for (const auto &p : s.players) {
    for (int n : p.res)
      add(n);
    add(p.influence);
    add(p.arrival);
    add(p.turns);
    add(p.card);
    add(p.garden.size());
    add(p.warrior.size());
    add(p.lantern.size());
    add(p.court.size());
    for (const auto &c : p.court) {
      add(c.floor);
      add(c.room);
    }
    for (int n : p.garden)
      add(n + 20);
    for (int n : p.warrior)
      add(n + 30);
    for (int n : p.lantern)
      add(n + 40);
  }
  for (int n : s.rooms)
    add(n);
  for (const auto &ds : s.bridges) {
    add(ds.size());
    for (const auto &d : ds) {
      add(d.id);
      add(d.value);
      add(d.pos);
    }
  }
  for (const auto &d : s.occupied) {
    add(d.id);
    add(d.value);
  }
  for (int n : s.favors)
    add(n);
  for (int n : s.used)
    add(n + 50);
  add(s.used.size());
  add(s.pending.size());
  for (const auto &e : s.pending) {
    add(e.k);
    add(e.a);
    add(e.b);
    add(e.kids.size());
    for (int n : e.kids)
      add(n);
  }
  return h;
}
// Search receives the whole save for rules purposes, but must not exploit the
// real hidden deck order. Canonicalize by card contents before sampling, so
// permuting hidden cards cannot change a decision. No real RNG state is read.
State sampleHidden(const State &source, uint32_t salt) {
  State s = source;
  uint32_t rng = 0x9e3779b9u ^ salt ^ uint32_t(s.round * 113 + s.turn * 17);
  auto random = [&]() {
    rng ^= rng << 13;
    rng ^= rng >> 17;
    rng ^= rng << 5;
    return rng;
  };
  for (auto &deck : s.decks) {
    std::stable_sort(deck.begin(), deck.end(),
                     [](int a, int b) { return cardHash(a) < cardHash(b); });
    for (int i = int(deck.size()) - 1; i > 0; i--)
      std::swap(deck[i], deck[random() % (i + 1)]);
  }
  s.rng = random();
  return s;
}
bool turnDone(const State &s, const State &start) {
  return s.phase == Over || s.phase == Round || s.actor != start.actor ||
         s.turn != start.turn || s.round != start.round ||
         (s.phase == Turn && start.phase == Draft);
}
void rankNodes(vector<Node> &v) {
  std::stable_sort(v.begin(), v.end(),
                   [](const auto &a, const auto &b) { return a.v > b.v; });
}
// This set is only queried for membership, so its iteration order cannot
// affect stable beam ordering. Retain its storage across planning calls and
// start a new generation instead of allocating one hash node per position.
class SearchKeySet {
  vector<uint64_t> keys = vector<uint64_t>(2048);
  vector<uint32_t> generations = vector<uint32_t>(2048);
  uint32_t generation = 1;
  size_t entries = 0;

public:
  void clear() {
    entries = 0;
    if (++generation == 0) {
      std::fill(generations.begin(), generations.end(), 0);
      generation = 1;
    }
  }
  bool insert(uint64_t key) {
    // Keep a free slot and grow rather than dropping positions at capacity.
    if ((entries + 1) * 2 >= keys.size()) {
      auto oldKeys = std::move(keys);
      auto oldGenerations = std::move(generations);
      uint32_t oldGeneration = generation;
      keys = vector<uint64_t>(oldKeys.size() * 2);
      generations = vector<uint32_t>(keys.size());
      generation = 1;
      entries = 0;
      for (size_t i = 0; i < oldKeys.size(); i++)
        if (oldGenerations[i] == oldGeneration)
          insert(oldKeys[i]);
    }
    size_t slot = (key ^ (key >> 32)) & (keys.size() - 1);
    while (generations[slot] == generation) {
      if (keys[slot] == key)
        return false;
      slot = (slot + 1) & (keys.size() - 1);
    }
    keys[slot] = key;
    generations[slot] = generation;
    entries++;
    return true;
  }
};
// Complete atomic action chains before comparing turns. Deduplicate commuting
// reward orders, and retain root diversity so one promising action cannot use
// every beam slot before a longer combination has finished.
// The input is sorted by the ordinary planner. Offer one additional completed
// path per root when it has already scored more outside the two stock categories.
// This is a proposal criterion only. The root search still compares both paths
// by the complete seven-category terminal result in common sampled worlds.
void collectScoringContinuations(const vector<Node> &finished, int actor,
                                 vector<Node> &proposals) {
  struct Root {
    Action action;
    int points;
    const Node *alternative;
  };
  vector<Root> roots;
  for (const auto &node : finished) {
    const auto scores = score(node.s, actor);
    const int points = scores[0] + scores[3] + scores[4] + scores[5] + scores[6];
    auto root = std::find_if(roots.begin(), roots.end(),
                             [&](const Root &r) { return r.action == node.root; });
    if (root == roots.end())
      roots.push_back({node.root, points, nullptr});
    else if (points > root->points) {
      root->points = points;
      root->alternative = &node;
    }
  }
  for (const auto &root : roots)
    if (root.alternative)
      proposals.push_back(*root.alternative);
}
static std::array<int, 6> coverage{};
extern "C" int coverage_stat(int i) {
  return i >= 0 && i < int(coverage.size()) ? coverage[i] : -1;
}
double realized(const State &s, int seat) {
  return total(s, seat) - total(s, 1 - seat);
}
vector<Node> planTurn(const State &start, int width, int count,
                      SearchBudget &budget, vector<Node> *scoring = nullptr, vector<Node> *contrast = nullptr) {
  // planTurn is nonrecursive; completed plans own their states and paths, so
  // no reference to this scratch storage escapes a planning call.
  static SearchKeySet seen;
  int index = start.actor;
  auto chainKey = [scoring](const State &state, const Action &root) {
    auto key = positionHash(state);
    if (scoring) {
      for (int value : {root.t, root.a, root.b, root.c, root.d}) key = mix(key, value);
    }
    return key;
  };
  vector<Node> beam, finished;
  auto actions = useful(start);
  for (const auto &a : actions) {
    auto n = advance(start, a);
    double v = value(n, index);
    beam.push_back({std::move(n), a, v, {a}});
    budget.nodes++;
  }
  rankNodes(beam);
  Action fallback = beam.empty() ? Action{} : beam[0].root;
  for (int depth = 0; depth < 80 && !beam.empty(); depth++) {
    vector<Node> children;
    seen.clear();
    for (auto &node : beam) {
      if (turnDone(node.s, start)) {
        node.v = positionValue(node.s, index);
        finished.push_back(std::move(node));
        continue;
      }
      if (budget.exhausted())
        continue;
      for (const auto &a : useful(node.s)) {
        auto next = advance(node.s, a);
        budget.nodes++;
        if (!seen.insert(chainKey(next, node.root)))
          continue;
        double v = value(next, index) - (depth + 1) * .002;
        auto path = node.path;
        path.push_back(a);
        children.push_back({std::move(next), node.root, v, std::move(path)});
      }
    }
    rankNodes(children);
    vector<Node> kept;
    vector<std::pair<Action, int>> roots;
    // Candidate generation must first give each available first action a
    // continuation. Otherwise a large immediate reward can fill the beam
    // before another root reaches its resource/payment choices.
    if (count > 1) {
      for (auto &n : children) {
        if (std::any_of(roots.begin(), roots.end(),
                        [&](const auto &r) { return r.first == n.root; }))
          continue;
        roots.push_back({n.root, 1});
        kept.push_back(std::move(n));
        if (int(kept.size()) >= width) break;
      }
    }
    for (auto &n : children) {
      if (int(kept.size()) >= width) break;
      if (n.path.empty()) continue;
      auto it = std::find_if(roots.begin(), roots.end(),
                             [&](const auto &r) { return r.first == n.root; });
      if (it == roots.end()) {
        roots.push_back({n.root, 0});
        it = roots.end() - 1;
      }
      if (it->second++ >= std::max(3, width / 4))
        continue;
      kept.push_back(std::move(n));
      if (int(kept.size()) >= width)
        break;
    }
    // Diversity is a reservation, not a reason to leave beam slots empty.
    // This also retains more combinations when only a few resource choices
    // remain. Keep the established single-policy rollout unchanged.
    if (count > 1)
      for (auto &n : children) {
        if (int(kept.size()) >= width) break;
        if (!n.path.empty()) kept.push_back(std::move(n));
      }
    beam = std::move(kept);
    if (budget.exhausted())
      break;
  }
  rankNodes(finished);
  if (contrast && !finished.empty()) {
    const Node *best = &finished.front();
    double high = realized(best->s, index);
    for (const auto &n : finished) {
      const double points = realized(n.s, index);
      if (points > high) { high = points; best = &n; }
    }
    if (best != &finished.front()) contrast->push_back(*best);
  }
  vector<Node> result;
  if (scoring) collectScoringContinuations(finished, index, *scoring);
  seen.clear();
  // Cover distinct first actions before spending spare slots on materially
  // different completed continuations. No location or profession is special.
  for (auto &n : finished) {
    if (int(result.size()) >= count)
      break;
    if (std::any_of(result.begin(), result.end(),
                    [&](const auto &r) { return r.root == n.root; }))
      continue;
    if (!seen.insert(chainKey(n.s, n.root))) continue;
    result.push_back(std::move(n));
    if (int(result.size()) >= count)
      break;
  }
  // Round-robin extra continuations across roots. A root with few rivals may
  // use all remaining slots rather than silently stopping at two plans.
  for (int copies = 1; int(result.size()) < count; copies++) {
    bool added = false;
    for (auto &n : finished) {
      if (int(result.size()) >= count) break;
      if (n.path.empty()) continue;
      if (std::count_if(result.begin(), result.end(),
          [&](const auto &r) { return r.root == n.root; }) > copies) continue;
      if (!seen.insert(chainKey(n.s, n.root))) continue;
      result.push_back(std::move(n));
      added = true;
    }
    if (!added) break;
  }
  if (result.empty())
    result.push_back({start, fallback, value(start, index), {fallback}});
  return result;
}
// Semantic public-state fingerprint: Codec pool indices can change between
// Worker messages, whereas action indices and the actual visible effects do
// not.
uint64_t publicHash(const State &s) {
  uint64_t h = mix(
      mix(mix(mix(1469598103934665603ull, s.phase), s.actor), s.round), s.turn);
  auto add = [&](int x) { h = mix(h, x); };
  auto effect = [&](const Effect &e) {
    h = (h ^ effectHash(e)) * 1099511628211ull;
  };
  auto card = [&](int id) {
    h = (h ^ cardHash(id)) * 1099511628211ull;
    effect(effects[cards[id].lantern]);
  };
  add(s.seed);
  add(s.steps);
  add(s.clock);
  for (int n : s.order)
    add(n);
  for (int n : s.draft)
    add(n);
  for (int n : s.starts) {
    add(starts[n].name);
    effect(effects[starts[n].gain]);
    card(starts[n].card);
    effect(effects[starts[n].lantern]);
  }
  for (const auto &p : s.players) {
    for (int n : p.res)
      add(n);
    add(p.influence);
    add(p.arrival);
    add(p.turns);
    card(p.card);
    add(p.court.size());
    add(p.garden.size());
    add(p.warrior.size());
    add(p.lantern.size());
    for (const auto &c : p.court) {
      add(c.floor);
      add(c.room);
    }
    for (int n : p.garden)
      add(n);
    for (int n : p.warrior)
      add(n);
    for (int n : p.lantern)
      effect(effects[n]);
  }
  for (int n : s.rooms)
    card(n);
  for (const auto &v : colors)
    for (int n : v)
      add(n);
  for (const auto &g : gardens) {
    add(g.cost);
    add(g.points);
    add(g.bridge);
    effect(effects[g.effect]);
  }
  for (const auto &y : yards) {
    add(y.cost);
    add(y.value);
    for (int n : y.effects)
      effect(effects[n]);
  }
  for (const auto &v : s.bridges) {
    add(v.size());
    for (const auto &d : v) {
      add(d.id);
      add(d.value);
      add(d.pos);
    }
  }
  for (const auto &d : s.occupied) {
    add(d.id);
    add(d.value);
  }
  for (int n : s.favors)
    add(n);
  for (int n : well)
    effect(effects[n]);
  for (int n : favorEffects)
    effect(effects[n]);
  for (const auto &d : s.decks)
    add(d.size());
  for (int n : s.used)
    add(n);
  add(s.pending.size());
  for (const auto &e : s.pending)
    effect(e);
  return h;
}
// A secondary preference for a completed dice action, never a score bonus.
// Keep one baseline across exchanges, rewards and replanning after reveals.
using MainActionSignature = std::array<int, 4>;
MainActionSignature mainActionSignature(const State &s, int actor) {
  const auto &p = s.players[actor];
  int floors = 0;
  for (const auto &c : p.court) floors += c.floor;
  return {int(p.court.size()), int(p.garden.size()), int(p.warrior.size()), floors};
}
bool completedMainAction(const MainActionSignature &before, const State &after,
                         int actor) {
  const auto now = mainActionSignature(after, actor);
  for (size_t i = 0; i < before.size(); i++)
    if (now[i] > before[i]) return true;
  return false;
}
void observePublicMainAction(const MainActionSignature &baseline,
                            const State &after, int actor,
                            uint32_t previousRng,
                            const std::array<size_t, 2> &previousDeckSizes,
                            bool &publicPrefix, bool &mainAction) {
  // The revealing action itself can already deploy/promote a piece. Later
  // choices behind that reveal are not guaranteed by the present plan.
  if (publicPrefix)
    mainAction |= completedMainAction(baseline, after, actor);
  if (after.rng != previousRng || after.decks[0].size() != previousDeckSizes[0] ||
      after.decks[1].size() != previousDeckSizes[1])
    publicPrefix = false;
}
struct MainActionOption {
  double score;
  bool mainAction, terminal;
};
constexpr double mainActionTieMargin = .5;
size_t preferMainAction(const vector<MainActionOption> &options,
                       const vector<size_t> &active, size_t best,
                       double margin = mainActionTieMargin) {
  if (active.empty() || !std::isfinite(margin) || margin < 0) return best;
  // Terminal points and the real initiative tiebreak remain decisive.
  for (size_t i : active)
    if (options[i].terminal) return best;
  const double maximum = options[best].score;
  if (!std::isfinite(maximum) || options[best].mainAction) return best;
  size_t chosen = best;
  // Anchor the band to the numeric maximum. Pairwise epsilon comparators
  // would be non-transitive and can drift outside the intended score band.
  for (size_t i : active)
    if (options[i].mainAction && std::isfinite(options[i].score) &&
        options[i].score >= maximum - margin &&
        (!options[chosen].mainAction || options[i].score > options[chosen].score))
      chosen = i;
  return chosen;
}
struct CachedPlan {
  uint32_t seed = 0;
  int round = -1, turn = -1, actor = -1, difficulty = -1, lastStep = -1;
  double spent = 0;
  bool diceStarted = false;
  MainActionSignature mainStart{};
  bool mainStartKnown = false;
  vector<Action> actions;
  vector<uint64_t> keys;
  size_t cursor = 0;
  uint64_t lastKey = 0;
  Action lastAction;
};
static CachedPlan cached;
void remember(const State &source, const vector<Action> &path, uint32_t salt) {
  cached.actions = path;
  cached.keys.clear();
  cached.cursor = 0;
  State n = sampleHidden(source, salt);
  for (const auto &a : path) {
    cached.keys.push_back(publicHash(n));
    n = advance(std::move(n), a);
  }
}
bool rolloutPolicy(State &s, SearchBudget &budget, int width, int planCount) {
  // Complete both players' turns and the actual round-end garden phase. Future
  // dice use only the independent sampled RNG installed by sampleHidden().
  for (int segment = 0; s.phase != Over && segment < 60; segment++) {
    if (budget.exhausted())
      return false;
    if (s.phase == Round) {
      s = advance(std::move(s), {NextA});
      budget.nodes++;
      continue;
    }
    SearchBudget local{budget.nodes,
                       std::min(budget.limit, budget.nodes + 2200),
                       budget.deadline};
    // Both actors use the same generic action-chain search and value
    // function. Responses emerge from legal actions, with no turn-specific
    // opponent exceptions or scripted tactical preferences.
    auto plan = planTurn(s, width, planCount, local);
    constexpr size_t pick = 0;
    if (turnDone(plan[pick].s, s))
      s = std::move(plan[pick].s);
    else {
      // Budget-limited chains are finished by a bounded greedy policy, never
      // by silently discarding unplayed rewards or inventing terminal points.
      auto actions = useful(s);
      if (actions.empty())
        return false;
      double best = -1e99;
      State chosen;
      int actor = s.actor;
      for (const auto &a : actions) {
        auto n = advance(s, a);
        budget.nodes++;
        double v = value(n, actor);
        if (v > best) {
          best = v;
          chosen = std::move(n);
        }
      }
      s = std::move(chosen);
    }
  }
  return s.phase == Over;
}
bool rollout(State &s, SearchBudget &budget, int width) {
  return rolloutPolicy(s, budget, width, 1);
}
struct Trial {
  Node plan;
  uint32_t salt = 0;
  double sum = 0;
  vector<double> outcomes;
  vector<uint64_t> keys{};
  bool mainAction = false;
  double rank() const {
    return outcomes.empty() ? -1e99 : sum / outcomes.size();
  }
};
size_t preferMainActionTrial(const vector<Trial> &trials,
                            const vector<size_t> &active, size_t best) {
  if (active.empty() || trials[best].outcomes.empty()) return best;
  const size_t samples = trials[best].outcomes.size();
  for (size_t i : active)
    if (trials[i].outcomes.size() != samples) return best;
  vector<MainActionOption> options;
  options.reserve(trials.size());
  for (const auto &t : trials)
    options.push_back({t.rank(), t.mainAction, t.plan.s.phase == Over});
  return preferMainAction(options, active, best);
}
// Candidates share worlds, so uncertainty belongs to their paired differences,
// not independent score variances. A one-point margin guards tiny samples.
bool convincinglyWorse(const Trial &best, const Trial &other) {
  int n = int(best.outcomes.size());
  if (n < 6 || other.outcomes.size() != best.outcomes.size()) return false;
  double sum = 0, squares = 0;
  for (int i = 0; i < n; i++) {
    double d = best.outcomes[i] - other.outcomes[i];
    sum += d; squares += d * d;
  }
  double mean = sum / n;
  double variance = std::max(0.0, (squares - sum * sum / n) / (n - 1));
  return mean > 2.5 * std::sqrt(variance / n) + 1.0;
}
struct SearchDiagnostics {
  int linkedCandidates = 0, linkedWorlds = 0, linkedChanged = 0,
      replyBranches = 0, followBranches = 0;
  int scoringCandidates = 0, selectedScoringCandidate = 0;
  int candidates = 0, worlds = 0, active = 0, reason = 0,
      candidateWorlds = 0, eliminated = 0;
  int replanning = 0;
  double remainingMs = 0, allowanceMs = 0;
  int legalActions = 0, generatedRoots = 0, retainedRoots = 0,
      comparedRoots = 0, planLength = 0, cacheHit = 0;
};
static SearchDiagnostics diagnostics;

double terminalMargin(const State &s, int actor) {
  const double margin = total(s, actor) - total(s, 1 - actor);
  if (margin != 0) return margin;
  return s.order[0] == actor ? .25 : -.25;
}

// Stop at the last observation consistent with the proposed chain. Cards and
// dice in a sampled world can differ from the ones used to propose the path.
bool applyTrial(State &n, const Trial &trial, SearchBudget &budget) {
  bool chanceFree = true;
  for (size_t j = 0; j < trial.plan.path.size(); ++j) {
    if (publicHash(n) != trial.keys[j]) break;
    const auto rng = n.rng;
    const auto lower = n.decks[0].size(), upper = n.decks[1].size();
    n = advance(std::move(n), trial.plan.path[j]);
    ++budget.nodes;
    if (n.rng != rng || n.decks[0].size() != lower || n.decks[1].size() != upper)
      chanceFree = false;
  }
  return chanceFree;
}

#include <unordered_map>
namespace linked {
// Each arm contains only actions up to the next reveal. Its return is measured
// from the decision maker's seat, so the opponent learns their own response.
struct Arm {
  vector<Action> path;
  int visits = 0;
  double sum = 0;
};
struct Choice {
  vector<Arm> arms;
  Arm &select() {
    int visits = 0;
    for (auto &a : arms) visits += a.visits;
    size_t exposed = std::min<size_t>(arms.size(), 2 + visits / 3);
    for (size_t i = 0; i < exposed; ++i)
      if (!arms[i].visits) return arms[i];
    const double scale = 6 * std::sqrt(std::log(1.0 + visits));
    auto priority = [scale](const Arm &a) {
      return a.sum / a.visits + scale / std::sqrt(double(a.visits));
    };
    return *std::max_element(arms.begin(), arms.begin() + exposed, [&](const Arm &a, const Arm &b) {
      return priority(a) < priority(b);
    });
  }
};

// Do not plan on the rollout's private deck. The plan menu is a function of
// the observation, and a card revealed inside an action starts a new menu.
Choice propose(const State &s, SearchBudget &budget, int width) {
  const State planning = sampleHidden(s, 0x3762dd45u ^ uint32_t(s.steps));
  SearchBudget local{budget.nodes, std::min(budget.limit, budget.nodes + 9000),
                     budget.deadline};
  vector<Node> contrast;
  auto plans = planTurn(planning, width, 5, local, nullptr, &contrast);
  ++coverage[0];
  if (!contrast.empty()) {
    const auto &path = contrast.front().path;
    auto match = std::find_if(plans.begin(), plans.end(),
        [&](const Node &p) { return p.path == path; });
    if (match == plans.end()) {
      ++coverage[1];
      plans.insert(plans.begin() + 1, std::move(contrast.front()));
    } else if (match > plans.begin() + 1) {
      std::rotate(plans.begin() + 1, match, match + 1);
    }
  }
  Choice choice;
  for (const auto &plan : plans) {
    State t = planning;
    vector<Action> path;
    for (auto a : plan.path) {
      path.push_back(a);
      t = advance(std::move(t), a);
      ++budget.nodes;
      if (turnDone(t, planning) || t.rng != planning.rng ||
          t.decks[0].size() != planning.decks[0].size() ||
          t.decks[1].size() != planning.decks[1].size()) break;
    }
    if (!path.empty() && std::none_of(choice.arms.begin(), choice.arms.end(),
        [&](const Arm &a) { return a.path == path; }))
      choice.arms.push_back({std::move(path)});
  }
  return choice;
}

struct Sample {
  vector<std::pair<Arm *, int>> decisions;
  int replies = 0, follows = 0;
  double margin = 0;
};
struct Candidate {
  size_t id;
  std::unordered_map<uint64_t, Choice> choices;
  double sum = 0, squares = 0;
  explicit Candidate(size_t i) : id(i) {}
};

vector<Candidate> shortlist(const vector<Trial> &trials, size_t incumbent, const State &source) {
  vector<size_t> ranked;
  for (size_t i = 0; i < trials.size(); ++i)
    if (i != incumbent && !trials[i].outcomes.empty()) ranked.push_back(i);
  std::stable_sort(ranked.begin(), ranked.end(), [&](size_t a, size_t b) {
    const auto na = trials[a].outcomes.size(), nb = trials[b].outcomes.size();
    return na != nb ? na > nb : trials[a].rank() > trials[b].rank();
  });
  vector<Candidate> result;
  result.emplace_back(incumbent);
  // Keep a contrasting continuation even if the fast policy pruned it.
  // This reserves a comparison, never a score bonus or a forced action.
  for (size_t i : ranked)
    if (trials[i].mainAction != trials[incumbent].mainAction) {
      result.emplace_back(i);
      break;
    }
  size_t extra = incumbent;
  const auto n = trials[incumbent].outcomes.size();
  double best = realized(trials[incumbent].plan.s, source.actor);
  for (size_t i : ranked) {
    if (trials[i].outcomes.size() != n || !turnDone(trials[i].plan.s, source)) continue;
    const double points = realized(trials[i].plan.s, source.actor);
    if (points > best) { extra = i; best = points; }
  }
  if (extra != incumbent && std::none_of(result.begin(), result.end(),
      [&](const Candidate &c) { return c.id == extra; })) {
    result.emplace_back(extra);
    coverage[2] = int(result.size());
  }
  for (bool distinct : {true, false}) {
    for (size_t i : ranked) {
      if (result.size() >= 5) break;
      if (std::none_of(result.begin(), result.end(), [&](const Candidate &c) {
            return c.id == i || (distinct && trials[c.id].plan.root == trials[i].plan.root);
          })) result.emplace_back(i);
    }
  }
  return result;
}

// Included inside namespace linked after the ordinary shortlist builder.
// Nothing in this file changes legal moves, the opening or the scoring rules.
enum Stat { Train, Deep, Third, Validate, Alternate, Reversed, Known, Finalists };
static std::array<int, 24> counters{};
extern "C" int triple_stat(int i) {
  return i >= 0 && i < int(counters.size()) ? counters[i] : -1;
}

struct Observation : Sample {
  int third = 0, known = 0;
  bool differentReply = false, differentSpot = false;
};

// Arm rewards are already oriented towards the player making that choice.
// During verification use a fixed, sample-size-discounted recommendation.
// New observations follow the public proposal order. No UCB or learning here.
const Arm &recommend(const Choice &menu, const Arm *skip = nullptr) {
  const Arm *best = nullptr;
  double bestValue = -1e99;
  for (const auto &a : menu.arms) {
    if (&a == skip) continue;
    if (!best) best = &a;
    if (a.visits == 0) continue;
    const double v = a.sum / a.visits - 4. / std::sqrt(double(a.visits));
    if (v > bestValue) { best = &a; bestValue = v; }
  }
  return *best;
}

int diceUsed(const State &s, int seat) {
  return (s.round - 1) * 3 + s.players[seat].turns;
}

// Horizon counts complete dice of the original actor, including the proposed
// action. Follow actual turns through exchanges, reveals and round-end rewards.
bool examine(State n, const State &source, const Trial &trial, Candidate &candidate,
             SearchBudget &budget, int width, int horizon, bool frozen,
             bool challenge, Observation &sample, bool distinct = false) {
  applyTrial(n, trial, budget);
  const int actor = source.actor;
  const int start = diceUsed(source, actor);
  while (n.phase != Over && diceUsed(n, actor) < start + horizon) {
    if (budget.exhausted()) return false;
    if (n.phase == Round) {
      n = advance(std::move(n), {NextA});
      ++budget.nodes;
      continue;
    }
    const int seat = n.actor;
    const int before = diceUsed(n, seat);
    const auto key = publicHash(n);
    auto it = candidate.choices.find(key);
    Choice transient;
    if (it == candidate.choices.end()) {
      transient = propose(n, budget, width * 3);
      if (budget.exhausted() || transient.arms.empty()) return false;
      if (!frozen && candidate.choices.size() < 256)
        it = candidate.choices.emplace(key, std::move(transient)).first;
    }
    const bool stored = it != candidate.choices.end();
    Choice &menu = stored ? it->second : transient;
    const Arm *arm;
    if (frozen) {
      arm = &recommend(menu);
      // Test a second public reply only once, at a real opponent die start.
      // Never pick a reply by looking at the hidden outcome of this rollout.
      if (challenge && seat != actor && n.phase == Turn && menu.arms.size() > 1) {
        const Arm *second=&recommend(menu,arm);
        if (distinct) {
          auto spot=[](const Arm &a){
            for(const auto &x:a.path) if(x.t==PlaceA)return x;
            return Action{};
          };
          const auto first=spot(*arm);
          double top=-1e99;
          for(const auto &reply:menu.arms) {
            if(spot(reply)==first || spot(reply).t!=PlaceA) continue;
            const double v=reply.visits ? reply.sum/reply.visits-4./std::sqrt(double(reply.visits)) : -1e10;
            if(v>top){ top=v;second=&reply; }
          }
          sample.differentSpot=spot(*second).t==PlaceA && !(spot(*second)==first);
        }
        arm=second;
        sample.differentReply = true;
        challenge = false;
      }
      if (seat == actor && before > start && arm->visits) ++sample.known;
    } else if (stored) {
      Arm &chosen = menu.select();
      arm = &chosen;
      sample.decisions.push_back({&chosen, seat});
    } else {
      arm = &menu.arms.front();
    }
    for (const auto &a : arm->path) {
      n = advance(std::move(n), a);
      ++budget.nodes;
    }
    if (diceUsed(n, seat) > before) {
      if (seat != actor) ++sample.replies;
      else if (before == start + 1) ++sample.follows;
      else if (before == start + 2) ++sample.third;
    }
  }
  if (!rolloutPolicy(n, budget, width, 2) || budget.exhausted()) return false;
  sample.margin = terminalMargin(n, actor);
  return true;
}

void recordBranches(const Observation &s) {
  diagnostics.replyBranches += s.replies;
  diagnostics.followBranches += s.follows;
  counters[Third] += s.third;
  counters[Known] += s.known;
}

struct Evidence {
  double sum = 0, squares = 0;
  int n = 0;
  void add(double x) { sum += x; squares += x*x; ++n; }
  double mean() const { return n ? sum/n : 0.; }
  double error() const {
    if (n < 2) return 0.;
    return std::sqrt(std::max(0., (squares - sum*sum/n) / (n-1)) / n);
  }
  double lower() const { return mean() - error(); }
};

// Compare paired differences in the same sampled worlds. The two finalists
// are the screening incumbent and the most credible challenger.
struct Race {
  size_t challenger = 1;
  double gain = -1e99;
  bool close = false;
};
struct Prior { double mean = 0, weight = 0; };
vector<Prior> screeningPriors(const vector<Candidate> &c, const vector<Trial> &trials) {
  vector<Prior> result(c.size());
  const auto &b = trials[c.front().id].outcomes;
  for (size_t i=1; i<c.size(); ++i) {
    const auto &a = trials[c[i].id].outcomes;
    const size_t common = std::min(a.size(), b.size());
    if (!common) continue;
    double sum = 0;
    for (size_t j=0; j<common; ++j) sum += a[j] - b[j];
    result[i] = {sum / common, std::min(6., std::sqrt(double(common)))};
  }
  return result;
}
Race rankRace(const vector<Candidate> &c, const vector<Prior> &priors, int n) {
  Race race;
  double first = 0, second = -1e99, firstError = 0, secondError = 0;
  for (size_t i=1; i<c.size(); ++i) {
    const Evidence paired{c[i].sum, c[i].squares, n};
    const double w = priors[i].weight;
    const double estimate = (paired.sum + w * priors[i].mean) / (n+w);
    const double error = paired.error();
    if (estimate - error > race.gain) {
      race.challenger = i;
      race.gain = estimate - error;
    }
    if (estimate > first) {
      second = first; secondError = firstError;
      first = estimate; firstError = error;
    } else if (estimate > second) {
      second = estimate; secondError = error;
    }
  }
  // Small samples require room for uncertainty even if ties yield zero variance.
  race.close = first-second <= 2. + 1.5*(firstError + secondError);
  return race;
}

// Inserted inside the frozen triple-search namespace after rankRace.
// Measurement is one-way. No reference move or test position enters search.
enum ChainStat { ExtraChains=8, Reconsidered, RescueBatches, Rescued,
                 ValidationCuts, FinalActive, RescuedWin, ChainWin };
struct ChainRecord {
  vector<Action> path;
  int stage = 0;
  bool extra = false, rescued = false;
};
static vector<ChainRecord> trace;
extern "C" int chain_path(int i, int j) {
  if (i<0 || size_t(i)>=trace.size()) return -1;
  const auto &r=trace[i];
  if (j==-1) return r.stage;
  if (j<0 || size_t(j/5)>=r.path.size()) return -1;
  const auto &a=r.path[j/5];
  return std::array<int,5>{a.t,a.a,a.b,a.c,a.d}[j%5];
}

// Exchanges can precede placement. Retain distinct first actions as before,
// then group spare continuations by the die and space actually used.
Action landing(const Node &n) {
  for (const auto &a:n.path) if (a.t==PlaceA) return a;
  return n.root;
}

template<class Admit>
void addChains(const State &source,vector<vector<Node>> &generated,
               const vector<uint32_t> &salts,vector<Trial> &trials,Admit admit) {
  struct Proposal { Node *plan; uint32_t salt; Action spot; double merit; };
  vector<Proposal> extras;
  std::unordered_set<uint64_t> endpoints;
  auto key=[](const Node &n) {
    auto a=landing(n);
    auto h=positionHash(n.s);
    for (int v:{a.t,a.a,a.b,a.c,a.d}) h=mix(h,v);
    return h;
  };
  for (const auto &t:trials) endpoints.insert(key(t.plan));
  for (size_t w=0;w<generated.size();++w) for (auto &n:generated[w]) {
    if (n.path.empty() || !turnDone(n.s,source) || !endpoints.insert(key(n)).second) continue;
    // Plan value and booked points only order proposals. No extra reward
    // enters screening or any paired terminal comparison.
    extras.push_back({&n,salts[w],landing(n),n.v+.35*realized(n.s,source.actor)});
  }
  std::stable_sort(extras.begin(),extras.end(),[](const auto &a,const auto &b){
    return a.merit>b.merit;
  });
  const size_t first=trials.size();
  const size_t room=std::min<size_t>(10,2+(first+5)/6);
  vector<Action> visited;
  for (bool diverse:{true,false}) for (const auto &e:extras) {
    if (trials.size()>=first+room) break;
    if (e.plan->path.empty()) continue;
    if (diverse && std::find(visited.begin(),visited.end(),e.spot)!=visited.end()) continue;
    const size_t prev=trials.size();
    admit(*e.plan,e.salt);
    if (trials.size()>prev) visited.push_back(e.spot);
  }
  counters[ExtraChains]=int(trials.size()-first);
}

Evidence pairedScreen(const Trial &a,const Trial &b) {
  Evidence e;
  for(size_t j=0;j<std::min(a.outcomes.size(),b.outcomes.size());++j)
    e.add(a.outcomes[j]-b.outcomes[j]);
  return e;
}

// Challenge the initial shortlist with uncertain discarded plans. The
// incumbent is always paired on *fresh* draws. Never append these draws
// to the screening arrays, whose common indices are used as paired priors.
void reconsider(const State &s,const vector<Trial> &trials,
                vector<Candidate> &choices,SearchBudget &budget,int width) {
  const size_t slots=choices.size(), incumbent=choices[0].id;
  if (slots<3 || trials.size()<=slots) return;
  struct Entry { size_t id; Evidence prior, test; double upper; };
  vector<Entry> list, outside;
  for (const auto &c:choices)
    list.push_back({c.id,pairedScreen(trials[c.id],trials[incumbent]),{},0.});
  for (size_t i=0;i<trials.size();++i) {
    if (trials[i].outcomes.empty() || std::any_of(choices.begin(),choices.end(),
        [&](const Candidate &c){return c.id==i;})) continue;
    const auto e=pairedScreen(trials[i],trials[incumbent]);
    const double u=e.mean()+1.5*e.error()+4./std::sqrt(double(e.n));
    outside.push_back({i,e,{},u});
  }
  std::stable_sort(outside.begin(),outside.end(),[](const auto &a,const auto &b){
    return a.upper>b.upper;
  });
  vector<Action> visited;
  for (bool diverse:{true,false}) for (auto &e:outside) {
    if (list.size()>=slots+3 || e.upper < -2.) break;
    if (e.id==incumbent) continue;
    const Action a=landing(trials[e.id].plan);
    if (diverse && std::find(visited.begin(),visited.end(),a)!=visited.end()) continue;
    list.push_back(e);
    visited.push_back(a);
    e.id=incumbent;
  }
  if (list.size()==slots) return;
  const double start=wc_now();
  const double until=start+.19*(budget.deadline-start);
  SearchBudget local{budget.nodes,budget.limit,until};
  // Only the incumbent and the last two incumbent-list positions need
  // fresh samples. Do not spend this slice on slots that cannot be displaced.
  const size_t fixed=slots-2;
  vector<double> margins(list.size());
  while (!local.exhausted()) {
    const uint32_t salt=0x73d28b19u ^ (uint32_t(counters[RescueBatches]+1)*0xa24baed5u);
    bool complete=true;
    for (size_t i=0;i<list.size();++i) {
      if (i && i<fixed) continue;
      State n=sampleHidden(s,salt);
      applyTrial(n,trials[list[i].id],local);
      if (!rolloutPolicy(n,local,width,2) || local.exhausted()) { complete=false; break; }
      margins[i]=terminalMargin(n,s.actor);
    }
    if (!complete) break;
    ++counters[RescueBatches];
    for (size_t i=fixed;i<list.size();++i) list[i].test.add(margins[i]-margins[0]);
  }
  if (!counters[RescueBatches]) return;
  counters[Reconsidered]=int(list.size()-slots);
  for (size_t i=slots;i<list.size();++i) trace[list[i].id].stage=1;
  if (counters[RescueBatches]<2) return;
  const int oldExtra=coverage[2];
  const size_t idExtra=oldExtra ? choices[oldExtra-1].id : incumbent;
  auto merit=[](const Entry &e){
    const double w=std::min(5.,std::sqrt(double(e.prior.n)));
    return (e.test.sum+w*e.prior.mean())/(e.test.n+w)-.5*e.test.error();
  };
  // Two open slots, compared on exactly the same additional samples.
  std::stable_sort(list.begin()+fixed,list.end(),[&](const auto &a,const auto &b){
    return merit(a)>merit(b);
  });
  coverage[2]=0;
  for(size_t i=0;i<slots;++i) {
    const auto id=list[i].id;
    if(id==idExtra && oldExtra) coverage[2]=int(i+1);
    if(trace[id].stage==1) {
      ++counters[Rescued];
      trace[id].rescued=true;
    }
    choices[i]=Candidate(id);
  }
}

// Inside linked. Extract the next deployment sequence only from simulated
// public decisions. Tested fixtures and their continuations never enter search.
enum AdvanceStat { StockProbe=16, Goals, Matched, Added, Protected,
                   ReplyPairs, DifferentLanding, ProtectedWin };
using Path = vector<Action>;
bool placementStep(const Action &a) {
  return a.t==GardenA || a.t==WarriorA || a.t==GateA || a.t==ClimbA;
}
Path goal(const Path &path) {
  Path g;
  for (auto a:path) if (placementStep(a)) g.push_back(a);
  return g;
}
bool stockOnly(const State &s,const Trial &t) {
  if (t.mainAction || !turnDone(t.plan.s,s)) return false;
  const auto &p=s.players[s.actor], &q=t.plan.s.players[s.actor];
  if (p.res[5]!=q.res[5] || p.influence!=q.influence || p.card!=q.card ||
      p.lantern.size()!=q.lantern.size() || s.favors!=t.plan.s.favors ||
      s.decks[0].size()!=t.plan.s.decks[0].size() ||
      s.decks[1].size()!=t.plan.s.decks[1].size()) return false;
  for (int r=0;r<5;++r) if (q.res[r]>p.res[r]) return true;
  return false;
}

// Advance using public proposals until the next decision for our own die.
// Re-query at each reveal. Round rewards and consecutive turns follow the core.
vector<Path> forecast(const State &s,const Trial &stock,SearchBudget &b,int width) {
  vector<Path> targets;
  if (diceUsed(s,s.actor)>=8) return targets;
  for (uint32_t w=0;w<3 && !b.exhausted();++w) {
    State n=sampleHidden(s,0xf1384b71u+w*0x73ad145bu);
    applyTrial(n,stock,b);
    bool vary=w==1;
    for(int j=0;j<48 && n.phase!=Over && !b.exhausted();++j) {
      if (n.phase==Round) {
        n=advance(std::move(n),{NextA});
        ++b.nodes;
        continue;
      }
      auto menu=propose(n,b,width*3);
      if (menu.arms.empty() || b.exhausted()) break;
      if (n.phase==Turn && n.actor==s.actor) {
        for (const auto &a:menu.arms) {
          auto g=goal(a.path);
          if (g.empty()) continue;
          if (std::find(targets.begin(),targets.end(),g)==targets.end())
            targets.push_back(std::move(g));
          if(targets.size()>=6) return targets;
        }
        break;
      }
      size_t pick=0;
      if (vary && n.actor!=s.actor && n.phase==Turn && menu.arms.size()>1) {
        pick=1;
        vary=false;
      }
      for(auto a:menu.arms[pick].path) {n=advance(std::move(n),a); ++b.nodes;}
    }
  }
  return targets;
}

// Use the longest attainable part of a future goal to propose a route, never
// as a score bonus. Stop matching at the first public information boundary.
Path reachable(const State &s,const Node &plan,SearchBudget &b) {
  State n=s;
  Path g;
  for (auto a:plan.path) {
    n=advance(std::move(n),a);
    ++b.nodes;
    if(placementStep(a)) g.push_back(a);
    if(n.rng!=s.rng || n.decks[0].size()!=s.decks[0].size() ||
       n.decks[1].size()!=s.decks[1].size()) break;
  }
  return g;
}

template<class Admit>
size_t reserveAdvance(const State &s,vector<Trial> &trials,vector<Candidate> &choices,
                      SearchBudget &budget,int width,Admit admit) {
  const size_t none=choices.size();
  if(s.phase!=Turn || choices.size()<2) return none;
  // Only spend time forecasting a competitive resource plan. Compare on
  // common screening worlds. A new (unscored) plan can still win training.
  const auto lead=choices.front().id;
  size_t stock=trials.size();
  double bestStock=-1e99;
  for(const auto &c:choices) {
    if(!stockOnly(s,trials[c.id])) continue;
    if(c.id==lead){stock=lead;break;}
    const auto e=pairedScreen(trials[c.id],trials[lead]);
    if(e.n>=2 && e.mean()+std::min(1.5,.5*e.error())>=-1. && e.mean()>bestStock){
      stock=c.id;
      bestStock=e.mean();
    }
  }
  if(stock==trials.size()) return none;
  counters[StockProbe]=1;
  const double start=wc_now(), left=budget.deadline-start;
  if(left<=0) return none;
  SearchBudget find{budget.nodes,budget.limit,start+left*.055};
  const auto targets=forecast(s,trials[stock],find,width);
  counters[Goals]=int(targets.size());
  size_t match=trials.size(), bestLength=0;
  double bestValue=-1e99;
  auto check=[&](const State &model,const Node &p,size_t index) {
    if(find.exhausted() || !turnDone(p.s,s)) return;
    const auto path=reachable(model,p,find);
    for(const auto &t:targets) {
      if(t.size()<bestLength || t.size()>path.size() ||
         !std::equal(t.begin(),t.end(),path.begin())) continue;
      if(t.size()>bestLength || p.v>bestValue) {
        match=index;bestLength=t.size();bestValue=p.v;
      }
    }
  };
  if (!targets.empty()) {
    for(size_t j=0;j<trials.size() && !find.exhausted();++j)
      if(trials[j].mainAction) check(sampleHidden(s,trials[j].salt),trials[j].plan,j);
    // A wider current-turn beam revisits the die, space, trades and the
    // complete reward chain. Add at most one previously unseen matched path.
    const uint32_t salt=0xd59b37afu;
    State model=sampleHidden(s,salt);
    vector<Node> plans;
    if(!find.exhausted()) plans=planTurn(model,192,192,find);
    const auto oldSize=trials.size();
    for(size_t j=0;j<plans.size() && !find.exhausted();++j)
      check(model,plans[j],oldSize+j);
    if(bestLength && match>=oldSize) {
      auto &plan=plans[match-oldSize];
      const auto it=std::find_if(trials.begin(),trials.end(),
          [&](const Trial &t){return t.plan.path==plan.path;});
      if(it!=trials.end()) match=size_t(it-trials.begin());
      else {
        admit(plan,salt);
        match=oldSize;
        trace.push_back({trials.back().plan.path,0,true,false});
        diagnostics.candidates=int(trials.size());
        ++counters[ExtraChains]; counters[Added]=1;
      }
    }
    counters[Matched]=bestLength>0;
  }
  // Compare target match, fast leader and strongest static deployment on
  // common fresh worlds. The remaining review always keeps its own budget.
  vector<size_t> options;
  auto include=[&](size_t i){
    if(i<trials.size() && trials[i].mainAction &&
       std::find(options.begin(),options.end(),i)==options.end())options.push_back(i);
  };
  if(bestLength)include(match);
  for(const auto &c:choices) if(trials[c.id].mainAction){include(c.id);break;}
  size_t best=trials.size();
  for(size_t i=0;i<trials.size();++i) if(trials[i].mainAction &&
      (best==trials.size() || trials[i].plan.v>trials[best].plan.v)) best=i;
  include(best);
  if(options.empty())return none;
  SearchBudget race{budget.nodes,budget.limit,start+left*.15};
  vector<double> sums(options.size()),scores(options.size());
  for(uint32_t w=0;options.size()>1 && !race.exhausted();++w) {
    bool complete=true;
    for(size_t k=0;k<options.size();++k) {
      State n=sampleHidden(s,0x4d689c07u+w*0x8dc598f7u);
      applyTrial(n,trials[options[k]],race);
      if(!rolloutPolicy(n,race,width,2) || race.exhausted()){complete=false;break;}
      scores[k]=terminalMargin(n,s.actor);
    }
    if(!complete) break;
    for(size_t k=0;k<options.size();++k)sums[k]+=scores[k];
  }
  size_t pick=options[std::max_element(sums.begin(),sums.end())-sums.begin()];
  for(size_t i=0;i<choices.size();++i)if(choices[i].id==pick) return i;
  // Never replace the screening leader or the stock route being tested.
  size_t slot=choices.size()-1;
  if(choices[slot].id==stock && slot>1)--slot;
  if(choices[slot].id==stock)return none;
  if(coverage[2]==int(slot+1))coverage[2]=0;
  choices[slot]=Candidate(pick);
  return slot;
}

struct Duel {
  Evidence usual,stress,all;
  void add(double delta,bool challenged) {
    all.add(delta);
    (challenged?stress:usual).add(delta);
  }
  double lower() const {
    const double regular=usual.lower();
    return stress.n ? .75*regular+.25*std::min(regular,stress.lower()) : regular;
  }
};

// Compare 2-4 frozen plans in common worlds. Estimate affordable width
// from measured training cost. Drop separated challengers only between
// complete batches, leaving the last pair all remaining time.
size_t verifyChains(const State &s,const vector<Trial> &trials,
                    vector<Candidate> &choices,const vector<Prior> &priors,
                    const Race &race,bool canDeepen,SearchBudget &budget,
                    int width,double start,size_t guard) {
  const int depth=canDeepen && (race.close || counters[Deep]) ? 3 : 2;
  vector<size_t> active{0,race.challenger};
  // Keep the incumbent and strongest challenger. Admit more only if
  // measured cost leaves room for five full batches plus a safety margin.
  const double now=wc_now();
  const double unit=std::max(.001,(now-start)/(choices.size()*counters[Train]));
  const double cost=unit*(depth==3 && !counters[Deep] ? 1.35 : 1.);
  size_t cap=2;
  while(cap<4 && (cap+1)*cost*6.<=budget.deadline-now) ++cap;
  struct Bound { size_t index; double mean,err; };
  vector<Bound> bounds;
  double lower=0;
  for(size_t i=1;i<choices.size();++i){
    const Evidence e{choices[i].sum,choices[i].squares,counters[Train]};
    const auto &p=priors[i];
    const double m=(e.sum+p.weight*p.mean)/(e.n+p.weight);
    lower=std::max(lower,m-e.error());
    bounds.push_back({i,m,e.error()});
  }
  std::stable_sort(bounds.begin(),bounds.end(),[](const auto &a,const auto &b){
    return a.mean-.4*a.err>b.mean-.4*b.err;
  });
  for(auto b:bounds){
    if (active.size()>=cap) break;
    if (std::find(active.begin(),active.end(),b.index)==active.end() && b.mean+1.25*b.err+1.>=lower)
      active.push_back(b.index);
  }
  Duel pairs[5][5]{};
  Evidence replyChange[5]{};
  double batchCost=cost*active.size();
  while(!budget.exhausted()) {
    // Decide whether to stress the NEXT fresh world before observing it.
    // Require three finished ordinary batches and budget enough paired
    // samples to make the existing risk estimate usable.
    const double begin=wc_now();
    bool close=false;
    if(counters[Validate]>=3) {
      double best=0.,second=-1e99,err=0.,other=0.;
      for(auto i:active) if(i) {
        const auto &e=pairs[i][0].usual;
        if(e.mean()>best){
          second=best;other=err;best=e.mean();err=e.error();
        } else if(e.mean()>second){second=e.mean();other=e.error();}
      }
      close=best-second<=1.+1.5*(err+other);
    }
    const int need=std::max(1,3-counters[ReplyPairs]);
    const bool challenge=close && budget.deadline-begin>2.25*need*batchCost;
    const uint32_t salt=0xb1497d55u ^ (uint32_t(counters[Validate]+1)*0x27d4eb2du);
    Observation batch[5],alternateBatch[5];
    bool complete=true;
    for(auto i:active) {
      auto &c=choices[i];
      if (!examine(sampleHidden(s,salt),s,trials[c.id],c,budget,width,
                   depth,true,false,batch[i])) { complete=false;break; }
    }
    if (!complete) break;
    // Commit the whole ordinary batch first, even when a secondary
    // opponent reply is interrupted by the shared deadline.
    batchCost=.6*batchCost+.4*(wc_now()-begin);
    ++counters[Validate];
    ++diagnostics.linkedWorlds;
    counters[Finalists]=std::max(counters[Finalists],int(active.size()));
    for(auto i:active) {
      trace[choices[i].id].stage=3;
      if(i==guard) counters[Protected]=1;
      recordBranches(batch[i]);
      for(auto j:active) if(i!=j)
        pairs[i][j].add(batch[i].margin-batch[j].margin,false);
    }
    if(challenge) {
      for(auto i:active) {
        auto &c=choices[i];
        if(!examine(sampleHidden(s,salt),s,trials[c.id],c,budget,width,
                    depth,true,true,alternateBatch[i],true)){complete=false;break;}
      }
      if(!complete)break;
      ++counters[ReplyPairs];
      bool alternate=false;
      for(auto i:active){
        recordBranches(alternateBatch[i]);
        alternate |= alternateBatch[i].differentReply;
        counters[DifferentLanding]+=alternateBatch[i].differentSpot;
        replyChange[i].add(alternateBatch[i].margin-batch[i].margin);
      }
      counters[Alternate]+=alternate;
    }
    if (active.size()>2 && counters[Validate]>=5) {
      const auto leader=*std::max_element(active.begin()+1,active.end(),
        [&](size_t a,size_t b){return pairs[a][0].lower()<pairs[b][0].lower();});
      active.erase(std::remove_if(active.begin()+1,active.end(),[&](size_t i){
        if (i==leader) return false;
        const auto &e=pairs[i][leader].all;
        const auto &base=pairs[i][0].all;
        return e.mean()+2.*e.error()+1.<0 || base.mean()+2.*base.error()+1.<0;
      }),active.end());
    }
  }
  if (counters[Validate]) {
    counters[FinalActive]=int(active.size());
    counters[ValidationCuts]=counters[Finalists]-counters[FinalActive];
  }
  if (diagnostics.linkedWorlds<3) return choices[0].id;
  const size_t provisional=counters[Train]>=3 && race.gain>0 ? race.challenger : 0;
  size_t winner=provisional;
  if (counters[Validate]>=3) {
    winner=0;
    double best=0.;
    for(auto i:active) if(i && pairs[i][0].usual.n>=2) {
      // Estimate the opportunity offered to the opponent across paired
      // samples, not by choosing a clairvoyant best reply in each world.
      auto risk=[&](size_t k) {
        const auto &e=replyChange[k];
        return e.n>=3 ? std::min(0.,e.mean()+e.error()) : 0.;
      };
      const auto score=pairs[i][0].lower()+risk(i)-risk(0);
      if(score>best) { best=score;winner=i; }
    }
    counters[Reversed]=winner!=provisional;
  }
  counters[ProtectedWin]=counters[Protected] && winner==guard;
  diagnostics.linkedChanged=winner!=0;
  coverage[3]=coverage[2] && winner+1==size_t(coverage[2]);
  return choices[winner].id;
}

template<class Admit>
size_t review(const State &source, vector<Trial> &trials, size_t incumbent,
              SearchBudget &budget, int width,Admit admit) {
  auto candidates = shortlist(trials, incumbent, source);
  if (candidates.size() < 2) return incumbent;
  reconsider(source,trials,candidates,budget,width);
  const auto guard=reserveAdvance(source,trials,candidates,budget,width,admit);
  for (const auto &c:candidates) trace[c.id].stage=2;
  diagnostics.linkedCandidates = int(candidates.size());
  const auto priors = screeningPriors(candidates,trials);
  const bool canDeepen = diceUsed(source,source.actor) + 3 <= 9;
  const double start = wc_now();
  const double exploreUntil = start + .55 * (budget.deadline - start);
  Race race;
  while (!budget.exhausted()) {
    const double begin = wc_now();
    const bool deep = canDeepen && counters[Train] >= 2 && race.close;
    const uint32_t salt = 0x40f71a23u ^ (uint32_t(counters[Train]+1) * 0x9e3779b9u);
    vector<Observation> batch(candidates.size());
    bool complete = true;
    for (size_t i=0; i<candidates.size(); ++i) {
      auto &c = candidates[i];
      if (!examine(sampleHidden(source,salt),source,trials[c.id],c,budget,width,
                   deep ? 3 : 2,false,false,batch[i])) { complete = false; break; }
    }
    if (!complete) break;
    ++counters[Train];
    counters[Deep] += deep;
    ++diagnostics.linkedWorlds;
    for (size_t i=0; i<candidates.size(); ++i) {
      const auto &sample = batch[i];
      recordBranches(sample);
      for (auto [arm,seat] : sample.decisions) {
        ++arm->visits;
        arm->sum += seat == source.actor ? sample.margin : -sample.margin;
      }
      const double delta = sample.margin - batch.front().margin;
      candidates[i].sum += delta;
      candidates[i].squares += delta*delta;
    }
    race = rankRace(candidates,priors,counters[Train]);
    const double now = wc_now();
    // Switch phases between whole batches. All unused time goes to verifying
    // the frozen choices, including the time saved by a small shortlist.
    if (counters[Train] >= 2 &&
        (now >= exploreUntil || now + (now-begin)*(1.+7.5/candidates.size()) >= budget.deadline)) break;
  }

  if (!counters[Train]) return incumbent;
  return verifyChains(source,trials,candidates,priors,race,canDeepen,budget,width,start,guard);
}

} // namespace linked
Action search(const State &s, int difficulty, int &nodes) {
  diagnostics = {};
  coverage = {};
  linked::counters = {};
  linked::trace.clear();
  const auto actions = useful(s);
  diagnostics.legalActions = int(legal(s).size());
  if (actions.empty()) {
    invalid = true;
    return {};
  }
  const uint64_t key = publicHash(s);
  bool sameMacro = cached.seed == s.seed && cached.round == s.round &&
                   cached.turn == s.turn && cached.actor == s.actor &&
                   cached.difficulty == difficulty &&
                   s.steps >= cached.lastStep;
  if (s.phase == Turn && !cached.diceStarted) sameMacro = false;
  if (!sameMacro) {
    cached = CachedPlan{};
    cached.seed = s.seed;
    cached.round = s.round;
    cached.turn = s.turn;
    cached.actor = s.actor;
    cached.difficulty = difficulty;
  }
  if (s.phase == Turn) {
    if (!cached.diceStarted) {
      cached.mainStart = mainActionSignature(s, s.actor);
      cached.mainStartKnown = true;
    }
    cached.diceStarted = true;
  }
  if (sameMacro && key == cached.lastKey && cached.lastStep == s.steps &&
      std::find(actions.begin(), actions.end(), cached.lastAction) != actions.end()) {
    diagnostics.cacheHit = 1;
    return cached.lastAction;
  }
  auto deliver = [&](const Action &a) {
    cached.lastKey = key;
    cached.lastAction = a;
    cached.lastStep = s.steps;
    return a;
  };
  if (cached.cursor < cached.keys.size() && cached.keys[cached.cursor] == key &&
      std::find(actions.begin(), actions.end(),
                cached.actions[cached.cursor]) != actions.end()) {
    diagnostics.cacheHit = 1;
    diagnostics.planLength = int(cached.actions.size() - cached.cursor);
    return deliver(cached.actions[cached.cursor++]);
  }
  if (actions.size() == 1)
    return deliver(actions[0]);
  int index = s.actor;
  double begin = wc_now();
  if (difficulty == 0) {
    vector<Node> ranked;
    auto sample = sampleHidden(s, 0);
    for (const auto &a : actions) {
      auto n = advance(sample, a);
      nodes++;
      double v = value(n, index);
      ranked.push_back({std::move(n), a, v});
    }
    rankNodes(ranked);
    return deliver(ranked[(uint32_t(s.seed + s.steps) * 1664525u) %
                          std::min(size_t(4), ranked.size())]
                       .root);
  }
  const double totalBudget = difficulty == 2 ? 8000 : 5000;
  const bool primary = s.phase == Turn || s.phase == Draft || !sameMacro;
  const bool replanning = sameMacro && cached.diceStarted && s.phase == Resolve;
  double allowance = std::max(0.0, totalBudget - cached.spent);
  diagnostics.replanning = replanning;
  diagnostics.remainingMs = allowance;
  if (allowance <= 0) {
    // Expiry never grants another search budget to a linked choice.
    Action fallback = actions[0];
    double bestValue = -1e99;
    auto sample = sampleHidden(s, 0);
    for (const auto &a : actions) {
      auto n = advance(sample, a); nodes++;
      double v = value(n, index);
      if (v > bestValue) { bestValue = v; fallback = a; }
    }
    diagnostics.reason = 4;
    cached.spent += wc_now() - begin;
    return deliver(fallback);
  }
  // Reserve time within the SAME dice-action allowance for newly revealed
  // cards. A changed continuation can compare futures using the time left by
  // the initial search, while retaining a small reserve for another reveal.
  allowance =
      primary ? std::min(allowance, std::max(5.0, allowance - 600))
      : replanning ? allowance - std::min(100.0, allowance * .1)
                   : std::min(allowance, 700.0);
  diagnostics.allowanceMs = allowance;
  const bool diceSearch = cached.diceStarted && (primary || replanning);
  int limit = diceSearch ? 1000000000
      : primary ? (difficulty == 2 ? 12000000 : 8000000) : 160000;
  SearchBudget budget{nodes, limit, begin + allowance};
  // Generate across independent worlds. Each plan remembers the world that
  // produced its visible-state keys; never replay a post-reveal action under
  // a different invented card. Sampling itself is unchanged and not reused.
  const int generationWorlds = primary ? 3 : 1;
  const int candidateCount = primary ? std::max(24, int(actions.size()) + 8)
                                    : replanning ? std::max(8, int(actions.size()) + 4) : 1;
  vector<vector<Node>> generated;
  vector<vector<Node>> scoring(generationWorlds);
  vector<uint32_t> salts;
  for (int world = 0; world < generationWorlds; world++) {
    uint32_t salt = world == 0 ? 0 : uint32_t(world) * 0xc2b2ae35u;
    SearchBudget initial{nodes,
        std::min(limit, nodes + (primary ? std::max(20000, int(actions.size()) * 1200) : 120000)),
        std::min(budget.deadline, begin + (replanning
            ? std::min(150.0, allowance * .2)
            : 500.0 * (world + 1) / generationWorlds))};
    generated.push_back(planTurn(sampleHidden(s, salt),
        difficulty == 2 ? 192 : 128, diceSearch ? std::max(72,candidateCount+24) : candidateCount, initial,
        diceSearch ? &scoring[world] : nullptr));
    salts.push_back(salt);
    diagnostics.candidateWorlds++;
  }
  size_t best = 0;
  vector<Trial> trials;
  vector<Action> generatedRoots;
  for (const auto &plans : generated)
    for (const auto &n : plans)
      if (turnDone(n.s, s) && std::find(generatedRoots.begin(), generatedRoots.end(), n.root) == generatedRoots.end())
        generatedRoots.push_back(n.root);
  diagnostics.generatedRoots = int(generatedRoots.size());
  auto admit = [&](Node &n, uint32_t salt) {
      if (std::any_of(trials.begin(), trials.end(),
          [&](const auto &t) { return t.plan.path == n.path; })) return;
      Trial trial;
      trial.plan = std::move(n);
      trial.salt = salt;
      trial.mainAction = cached.mainStartKnown &&
          completedMainAction(cached.mainStart, s, index);
      State expected = sampleHidden(s, trial.salt);
      bool publicPrefix = true;
      for (const auto &a : trial.plan.path) {
        trial.keys.push_back(publicHash(expected));
        const uint32_t previousRng = expected.rng;
        const std::array<size_t, 2> previousDeckSizes = {
            expected.decks[0].size(), expected.decks[1].size()};
        expected = advance(std::move(expected), a);
        if (cached.mainStartKnown)
          observePublicMainAction(cached.mainStart, expected, index, previousRng,
                                  previousDeckSizes, publicPrefix, trial.mainAction);
      }
      trials.push_back(std::move(trial));
  };
  // Reserve a trial per root before considering alternative small-choice paths.
  for (int pass = 0; pass < 2; pass++)
  for (size_t row = 0; row < size_t(candidateCount) && trials.size() < size_t(candidateCount); row++) {
    for (size_t world = 0; world < generated.size() && trials.size() < size_t(candidateCount); world++) {
      if (row >= generated[world].size()) continue;
      auto &n = generated[world][row];
      if (n.path.empty()) continue;
      if (pass == 0 && std::any_of(trials.begin(), trials.end(),
          [&](const auto &t) { return t.plan.root == n.root; })) continue;
      admit(n, salts[world]);
    }
  }
  const size_t ordinaryCount = trials.size();
  for (size_t world = 0; world < scoring.size(); ++world) {
    for (auto &n : scoring[world]) {
      // Keep at most one extra trial per root across proposal worlds.
      if (std::none_of(trials.begin() + ordinaryCount, trials.end(),
                       [&](const auto &t) { return t.plan.root == n.root; }))
        admit(n, salts[world]);
    }
  }
  diagnostics.scoringCandidates = int(trials.size() - ordinaryCount);
  const size_t baseCount=trials.size();
  if (diceSearch) {
    linked::addChains(s,generated,salts,trials,admit);
    linked::trace.reserve(trials.size());
    for (size_t i=0;i<trials.size();++i)
      linked::trace.push_back({trials[i].plan.path,0,i>=baseCount,false});
  }
  diagnostics.candidates = int(trials.size());
  vector<Action> retainedRoots;
  for (const auto &t : trials)
    if (std::find(retainedRoots.begin(), retainedRoots.end(), t.plan.root) == retainedRoots.end())
      retainedRoots.push_back(t.plan.root);
  diagnostics.retainedRoots = int(retainedRoots.size());
  vector<size_t> active;
  for (size_t i = 0; i < trials.size(); i++)
    active.push_back(i);
  bool exactTerminalComparison = false;
  if ((primary || replanning) && trials.size() > 1) {
    int worlds = difficulty == 2 ? 64 : 48;
    if (replanning) worlds = difficulty == 2 ? 32 : 24;
    for (int world = 0; (diceSearch || world < worlds) && !budget.exhausted(); world++) {
      const double batchStart = diceSearch ? wc_now() : 0;
      // Common random numbers: every candidate sees the same sampled decks and
      // future rolls in a batch. Commit a batch only when every trial finishes.
      vector<double> batch;
      bool complete = true;
      bool exactBatch = true;
      for (size_t i : active) {
        auto n = sampleHidden(s, uint32_t(world + 1) * 0x85ebca6bu);
        const bool chanceFree = applyTrial(n, trials[i], budget);
        // Only a fully executed, chance-free path ending the real game has
        // an exact value. Repeating it cannot add information. Future turns,
        // sampled reveals and incomplete paths must keep comparing worlds.
        if (n.phase != Over || !chanceFree) exactBatch = false;
        if (!turnDone(n, s)) {
          SearchBudget continuation{nodes, std::min(limit, nodes + 18000),
                                    budget.deadline};
          auto plan = planTurn(n, 48, 1, continuation);
          n = std::move(plan[0].s);
        }
        if (!rollout(n, budget, difficulty == 2 ? 24 : 16)) {
          complete = false;
          break;
        }
        double v = terminalMargin(n, index);
        batch.push_back(v);
      }
      if (!complete)
        break;
      for (size_t j = 0; j < active.size(); j++) {
        auto &t = trials[active[j]];
        double v = batch[j];
        t.sum += v;
        t.outcomes.push_back(v);
      }
      std::stable_sort(active.begin(), active.end(), [&](size_t a, size_t b) {
        return trials[a].rank() > trials[b].rank();
      });
      best = active[0];
      diagnostics.worlds++;
      diagnostics.comparedRoots = diagnostics.retainedRoots;
      if (exactBatch) {
        exactTerminalComparison = true;
        break;
      }
      if (active.size() > 2) {
        vector<size_t> kept;
        for (size_t i : active) {
          if (kept.size() < 2 || !convincinglyWorse(trials[best], trials[i]))
            kept.push_back(i);
          else diagnostics.eliminated++;
        }
        active = std::move(kept);
      }
      // Change policy between complete batches only. The review shares this
      // decision's deadline, including when replanning a revealed continuation.
      if (diceSearch && diagnostics.worlds >= 2) {
        const double now = wc_now();
        const double cost = (now - batchStart) * active.size() / batch.size();
        if (now >= begin + allowance * .53 || now + cost >= begin + allowance * .72) {
          coverage[4] = diagnostics.worlds == 2;
          break;
        }
      }
    }
  }
  // Keep numerical bests for exploration and elimination. Only the final
  // choice may prefer a proven main-action prefix within half a mean point.
  // Every active trial must have the same committed paired-world evidence.
  if (diceSearch && cached.mainStartKnown && diagnostics.worlds > 0 &&
      !exactTerminalComparison && !active.empty()) {
    best = preferMainActionTrial(trials, active, best);
    if (diagnostics.worlds >= 2 && !budget.exhausted())
      best = linked::review(s, trials, best, budget, difficulty == 2 ? 24 : 16,admit);
  }
  diagnostics.active = int(active.size());
  diagnostics.selectedScoringCandidate = best >= ordinaryCount && best < baseCount;
  if (diceSearch) {
    auto &selected=linked::trace[best];
    selected.stage=4;
    linked::counters[linked::RescuedWin]=selected.rescued;
    linked::counters[linked::ChainWin]=selected.extra;
  }
  diagnostics.reason = trials.size() == 1 ? 1 : exactTerminalComparison ? 5
      : budget.exhausted() ? 3 : 2;
  remember(s, trials[best].plan.path, trials[best].salt);
  diagnostics.planLength = int(trials[best].plan.path.size());
  cached.spent += wc_now() - begin;
  if (cached.cursor < cached.actions.size())
    cached.cursor++;
  return deliver(trials[best].plan.root);
}

int count(int limit = 2048) {
  int n = get();
  if (n < 0 || n > limit) {
    invalid = true;
    return 0;
  }
  return n;
}
void readGlobals() {
  effects.clear();
  cards.clear();
  starts.clear();
  gardens.clear();
  yards.clear();
  int n = count(2048);
  for (int i = 0; i < n; i++)
    effects.push_back(readEffect());
  n = count(100);
  for (int i = 0; i < n; i++) {
    Card c;
    c.tier = get();
    c.lantern = get();
    c.rows = list();
    cards.push_back(c);
  }
  n = count(10);
  for (int i = 0; i < n; i++)
    starts.push_back({get(), get(), get(), get(), get()});
  n = count(6);
  for (int i = 0; i < n; i++)
    gardens.push_back({get(), get(), get(), get()});
  n = count(3);
  for (int i = 0; i < n; i++)
    yards.push_back({get(), get(), list()});
  for (auto &c : colors)
    c = list();
  favorEffects = list();
  well = list();
  for (auto &d : domain)
    d = list();
}
Die readDie() { return {get(), get(), get(), get()}; }
void writeDie(const Die &d) {
  put(d.value);
  put(d.color);
  put(d.pos);
  put(d.id);
}
State readState() {
  State s;
  s.rng = static_cast<uint32_t>(get());
  s.seed = static_cast<uint32_t>(get());
  s.round = get();
  s.phase = get();
  s.actor = get();
  s.turn = get();
  s.steps = get();
  s.clock = get();
  s.order = list();
  s.draft = list();
  s.starts = list();
  for (auto &p : s.players) {
    for (int &r : p.res)
      r = get();
    p.influence = get();
    p.arrival = get();
    p.card = get();
    p.start = get();
    p.turns = get();
    int n = count(5);
    for (int i = 0; i < n; i++)
      p.court.push_back({get(), get()});
    p.garden = list();
    p.warrior = list();
    p.lantern = list();
  }
  for (int &r : s.rooms)
    r = get();
  for (auto &d : s.decks)
    d = list();
  s.favors = list();
  for (auto &b : s.bridges) {
    int n = count(3);
    for (int i = 0; i < n; i++)
      b.push_back(readDie());
  }
  for (auto &d : s.occupied)
    d = readDie();
  int n = count(256);
  for (int i = 0; i < n; i++)
    s.pending.push_back(readEffect());
  s.used = list();
  return s;
}
void writeState(const State &s) {
  put(s.rng);
  put(s.seed);
  put(s.round);
  put(s.phase);
  put(s.actor);
  put(s.turn);
  put(s.steps);
  put(s.clock);
  putlist(s.order);
  putlist(s.draft);
  putlist(s.starts);
  for (const auto &p : s.players) {
    for (int r : p.res)
      put(r);
    put(p.influence);
    put(p.arrival);
    put(p.card);
    put(p.start);
    put(p.turns);
    put(p.court.size());
    for (auto c : p.court) {
      put(c.floor);
      put(c.room);
    }
    putlist(p.garden);
    putlist(p.warrior);
    putlist(p.lantern);
  }
  for (int r : s.rooms)
    put(r);
  for (const auto &d : s.decks)
    putlist(d);
  putlist(s.favors);
  for (const auto &b : s.bridges) {
    put(b.size());
    for (auto d : b)
      writeDie(d);
  }
  for (auto d : s.occupied)
    writeDie(d);
  put(s.pending.size());
  for (const auto &e : s.pending)
    writeEffect(e);
  putlist(s.used);
}
void writeAction(const Action &a) {
  put(a.t);
  put(a.a);
  put(a.b);
  put(a.c);
  put(a.d);
}
bool check(const State &s) {
  auto eff = [](int id) { return id >= 0 && id < int(effects.size()); };
  auto card = [](int id) { return id >= 0 && id < int(cards.size()); };
  auto task = [&](const Effect &e) {
    if (e.k < 0 || e.k > RefillRoom)
      return false;
    if (e.k == RefillRoom && (e.a < 0 || e.a >= 5))
      return false;
    for (int id : e.kids)
      if (!eff(id))
        return false;
    if (e.k == Gain && (e.a < 0 || e.a > 5 || e.b < 0 || e.b > 100))
      return false;
    if (e.k == Pay && (e.a < 0 || e.a > 5 || e.kids.size() != 1))
      return false;
    return true;
  };
  for (const auto &e : effects)
    if (!task(e))
      return false;
  for (const auto &c : cards) {
    if (c.rows.size() != (c.tier == 2 ? 2u : 3u) || !eff(c.lantern))
      return false;
    for (int id : c.rows)
      if (!eff(id))
        return false;
  }
  if (s.actor < 0 || s.actor > 1 || s.phase < 0 || s.phase > 4 || s.round < 1 ||
      s.round > 3 || s.order.size() != 2 || s.order[0] + s.order[1] != 1 ||
      s.turn < 0 || s.turn > 6)
    return false;
  if (gardens.size() != 6 || yards.size() != 3 || s.favors.size() != 3)
    return false;
  for (int i : s.order)
    if (i < 0 || i > 1)
      return false;
  for (int id : s.starts)
    if (id < 0 || id >= int(starts.size()))
      return false;
  for (const auto &x : starts)
    if (!eff(x.gain) || !eff(x.lantern) || !card(x.card))
      return false;
  for (const auto &g : gardens)
    if (!eff(g.effect) || g.bridge < 0 || g.bridge > 2)
      return false;
  for (const auto &y : yards)
    for (int id : y.effects)
      if (!eff(id))
        return false;
  for (int id : well)
    if (!eff(id))
      return false;
  for (int id : favorEffects)
    if (!eff(id))
      return false;
  for (const auto &d : domain) {
    if (d.size() != 6)
      return false;
    for (int id : d)
      if (!eff(id))
        return false;
  }
  for (int i = 0; i < 5; i++) {
    if (!card(s.rooms[i]) || colors[i].size() != cards[s.rooms[i]].rows.size())
      return false;
    for (int c : colors[i])
      if (c < 0 || c > 2)
        return false;
  }
  for (const auto &deck : s.decks)
    for (int id : deck)
      if (!card(id))
        return false;
  for (const auto &p : s.players) {
    if (!card(p.card) || p.court.size() > 5 || p.garden.size() > 5 ||
        p.warrior.size() > 5 || p.influence < 0 || p.influence > 20)
      return false;
    for (int r : p.res)
      if (r < 0 || r > 1000000)
        return false;
    for (const auto &c : p.court)
      if (c.floor < 0 || c.floor > 3)
        return false;
    for (int i : p.garden)
      if (i < 0 || i >= 6)
        return false;
    for (int i : p.warrior)
      if (i < 0 || i >= 3)
        return false;
    for (int id : p.lantern)
      if (!eff(id))
        return false;
  }
  for (const auto &e : s.pending)
    if (!task(e))
      return false;
  return true;
}
// UI collection policy. Return legal actions without changing normalization or
// archived action sequences. Choices and payments remain player decisions.
bool fixedReward(const Effect &e, int depth = 0) {
  if (depth > 32) return false;
  if (e.k == Gain) return e.a >= 0 && e.a < 6 && e.b >= 0;
  if (e.k != Group && !(e.k == Choice && e.kids.size() == 1)) return false;
  return std::all_of(e.kids.begin(), e.kids.end(),
                    [&](int id) { return fixedReward(effects[id], depth + 1); });
}
std::pair<vector<Action>, bool> rewardInteraction(const State &s) {
  if (s.phase != Resolve || s.pending.empty()) return {{}, true};
  const auto &t = s.pending.front();
  const auto &p = s.players[s.actor];
  const auto actions = legal(s, false);
  auto automatic = [&](Action a) -> std::pair<vector<Action>, bool> {
    if (std::find(actions.begin(), actions.end(), a) != actions.end())
      return {{a}, false};
    return {{}, true};
  };
  if (t.k == Group) {
    const bool allFixed = fixedReward(t);
    for (int i = 0; i < int(t.kids.size()); i++) {
      const auto &child = effects[t.kids[i]];
      if (fixedReward(child) && (allFixed || rewardHasRoom(child, p)))
        return automatic({ChooseA, i});
    }
  }
  if (t.k == Choice) {
    if (t.kids.size() == 1 && fixedReward(effects[t.kids[0]]))
      return automatic({ChooseA, 0});
    if (!t.kids.empty() && std::all_of(t.kids.begin(), t.kids.end(),
          [&](int id) { return fixedReward(effects[id]) || effects[id].k == Resource; }))
      return {{}, false};
  }
  if (t.k == Resource) {
    if (p.res[0] == 7 && p.res[1] == 7 && p.res[2] == 7 &&
        std::find(actions.begin(), actions.end(), Action{StopA}) != actions.end())
      return automatic({StopA});
    return {{}, false};
  }
  if (t.k == Pay && t.b == 0 && t.kids.size() == 1 && fixedReward(effects[t.kids[0]]))
    return automatic({PayA});
  if (t.k == Influence) {
    const int next = p.influence + 1;
    if (next != 6 && next != 11 && next != 15) return automatic({PayA});
  }
  if (t.k == Overflow) {
    // Keep the exchange opportunity before discarding excess seals.
    if (p.res[4] == 0) return automatic({PayA});
    return {{}, false};
  }
  return {{}, true};
}
extern "C" {
int abi_version() { return 1; }
double *input_ptr() { return input; }
double *output_ptr() { return output; }
int run(int op, int length, int difficulty) {
  invalid = false;
  record = false;
  ri = wi = 0;
  ilen = length;
  events.clear();
  if (length < 1 || length > CAP || op < 0 || op > 4 || difficulty < 0 ||
      difficulty > 2)
    return -1;
  int inputVersion = get();
  if (inputVersion != 1 && inputVersion != 2)
    return -2;
  readGlobals();
  State s = readState();
  if (inputVersion == 2) {
    s.confirmRewardsAfterStep = get();
    s.confirmRewardsMask = get();
    if (s.confirmRewardsAfterStep < 0 || s.confirmRewardsMask < 0 || s.confirmRewardsMask > 3)
      return -3;
  }
  if (invalid || !check(s))
    return -3;
  if (op == 0) {
    auto actions = legal(s);
    put(actions.size());
    for (const auto &a : actions)
      writeAction(a);
  } else if (op == 1) {
    Action a{get(), get(), get(), get(), get()};
    auto actions = legal(s);
    if (invalid ||
        std::find(actions.begin(), actions.end(), a) == actions.end())
      return -4;
    record = true;
    s = advance(std::move(s), a);
    record = false;
    writeState(s);
    put(events.size());
    for (const auto &e : events) {
      put(e.type);
      put(e.player);
      put(e.a);
      put(e.b);
      put(e.c);
      put(e.d);
    }
  } else if (op == 2) {
    for (int i = 0; i < 2; i++)
      for (int n : score(s, i))
        put(n);
  } else if (op == 4) {
    const auto [automatic, canSkip] = rewardInteraction(s);
    put(canSkip);
    put(automatic.size());
    for (const auto &a : automatic) writeAction(a);
  } else {
    int nodes = 0;
    double start = wc_now();
    Action a = search(s, difficulty, nodes);
    writeAction(a);
    put(nodes);
    put(wc_now() - start);
    put(diagnostics.candidates);
    put(diagnostics.worlds);
    put(diagnostics.active);
    put(diagnostics.reason);
    put(diagnostics.candidateWorlds);
    put(diagnostics.eliminated);
    put(diagnostics.replanning);
    put(diagnostics.remainingMs);
    put(diagnostics.allowanceMs);
    put(diagnostics.legalActions);
    put(diagnostics.generatedRoots);
    put(diagnostics.retainedRoots);
    put(diagnostics.comparedRoots);
    put(diagnostics.planLength);
    put(diagnostics.cacheHit);
    put(0x4c4e4b31); // LNK1, paired reply and follow-up diagnostics.
    put(diagnostics.linkedCandidates);
    put(diagnostics.linkedWorlds);
    put(diagnostics.linkedChanged);
    put(diagnostics.replyBranches);
    put(diagnostics.followBranches);
    put(0x43564e31); // CVN1, optional scoring-continuation diagnostics.
    put(diagnostics.scoringCandidates);
    put(diagnostics.selectedScoringCandidate);
  }
  return invalid ? -5 : wi;
}
}
#ifndef __EMSCRIPTEN__
#include <iomanip>
#include <iostream>
int main() {
  std::cout << std::setprecision(17);
  int op, length, difficulty;
  while (std::cin >> op >> length >> difficulty) {
    if (length < 0 || length > CAP)
      return 1;
    for (int i = 0; i < length; i++)
      std::cin >> input[i];
    int n = run(op, length, difficulty);
    std::cout << n;
    for (int i = 0; i < n; i++)
      std::cout << ' ' << output[i];
    std::cout << '\n';
  }
  return 0;
}
#endif
