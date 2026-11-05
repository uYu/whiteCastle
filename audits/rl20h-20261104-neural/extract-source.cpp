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
  EndRound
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
      auto &deck = s.decks[c.floor - 1];
      if (!deck.empty()) {
        p.lantern.push_back(cards[p.card].lantern);
        p.card = id;
        s.rooms[c.room] = deck[0];
        deck.erase(deck.begin());
        emit(16, s, id);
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
std::array<int, 7> score(const State &s, int index) {
  const auto &p = s.players[index];
  std::array<int, 7> v{};
  v[0] = p.res[5];
  v[1] = (p.res[3] + p.res[4]) / 5;
  for (int r = 0; r < 3; r++)
    v[2] += p.res[r] == 7 ? 2 : p.res[r] >= 3 ? 1 : 0;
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

std::array<float,LEARN_O> neuralPrediction(const State &,int){return {};}
double evaluate(const State &s,int index){if(s.phase==Over)return total(s,index);auto p=neuralPrediction(s,index);double result=0;for(float v:p)result+=v;return result;}
double positionValue(const State &s,int index){return evaluate(s,index)-evaluate(s,1-index);}
double value(const State &s,int index){return positionValue(s,index);}
vector<Action> useful(const State &s) {
  // Do not prune exchanges at resource 3: buying a fifth iron or fifth pearl
  // often unlocks the strongest action. All exchanges are finite and legal.
  return legal(s);
}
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
vector<Node> planTurn(const State &start, int width, int count,
                      SearchBudget &budget) {
  // planTurn is nonrecursive; completed plans own their states and paths, so
  // no reference to this scratch storage escapes a planning call.
  static SearchKeySet seen;
  int index = start.actor;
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
        if (!seen.insert(positionHash(next)))
          continue;
        double v = value(next, index);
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
  vector<Node> result;
  seen.clear();
  // Cover distinct first actions before spending spare slots on materially
  // different completed continuations. No location or profession is special.
  for (auto &n : finished) {
    if (int(result.size()) >= count)
      break;
    if (std::any_of(result.begin(), result.end(),
                    [&](const auto &r) { return r.root == n.root; }))
      continue;
    if (!seen.insert(positionHash(n.s))) continue;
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
      if (!seen.insert(positionHash(n.s))) continue;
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
struct CachedPlan {
  uint32_t seed = 0;
  int round = -1, turn = -1, actor = -1, difficulty = -1, lastStep = -1;
  double spent = 0;
  bool diceStarted = false;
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
bool rollout(State &s, SearchBudget &budget, int width) {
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
    auto plan = planTurn(s, width, 1, local);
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
struct Trial {
  Node plan;
  uint32_t salt = 0;
  double sum = 0;
  vector<double> outcomes;
  vector<uint64_t> keys{};
  double rank() const {
    return outcomes.empty() ? -1e99 : sum / outcomes.size();
  }
};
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
  int candidates = 0, worlds = 0, active = 0, reason = 0,
      candidateWorlds = 0, eliminated = 0;
  int replanning = 0;
  double remainingMs = 0, allowanceMs = 0;
  int legalActions = 0, generatedRoots = 0, retainedRoots = 0,
      comparedRoots = 0, planLength = 0, cacheHit = 0;
};
static SearchDiagnostics diagnostics;
Action search(const State &s, int difficulty, int &nodes) {
  diagnostics = {};
  const auto actions = useful(s);
  diagnostics.legalActions = int(actions.size());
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
  if (s.phase == Turn) cached.diceStarted = true;
  if (sameMacro && key == cached.lastKey && cached.lastStep == s.steps) {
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
  vector<uint32_t> salts;
  for (int world = 0; world < generationWorlds; world++) {
    uint32_t salt = world == 0 ? 0 : uint32_t(world) * 0xc2b2ae35u;
    SearchBudget initial{nodes,
        std::min(limit, nodes + (primary ? std::max(20000, int(actions.size()) * 1200) : 120000)),
        std::min(budget.deadline, begin + (replanning
            ? std::min(150.0, allowance * .2)
            : 500.0 * (world + 1) / generationWorlds))};
    generated.push_back(planTurn(sampleHidden(s, salt),
        difficulty == 2 ? 192 : 128, candidateCount, initial));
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
  // Across sampled worlds, reserve one trial per root before admitting
  // alternative small-choice paths. Fixed global caps must not silently drop
  // most dice/destination combinations before their first terminal trial.
  for (int pass = 0; pass < 2; pass++)
  for (size_t row = 0; row < size_t(candidateCount) && trials.size() < size_t(candidateCount); row++) {
    for (size_t world = 0; world < generated.size() && trials.size() < size_t(candidateCount); world++) {
      if (row >= generated[world].size()) continue;
      auto &n = generated[world][row];
      if (n.path.empty()) continue;
      if (pass == 0 && std::any_of(trials.begin(), trials.end(),
          [&](const auto &t) { return t.plan.root == n.root; })) continue;
      if (std::any_of(trials.begin(), trials.end(),
          [&](const auto &t) { return t.plan.path == n.path; })) continue;
      Trial trial;
      trial.plan = std::move(n);
      trial.salt = salts[world];
      State expected = sampleHidden(s, trial.salt);
      for (const auto &a : trial.plan.path) {
        trial.keys.push_back(publicHash(expected));
        expected = advance(std::move(expected), a);
      }
      trials.push_back(std::move(trial));
    }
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
      // Common random numbers: every candidate sees the same sampled decks and
      // future rolls in a batch. Commit a batch only when every trial finishes.
      vector<double> batch;
      bool complete = true;
      bool exactBatch = true;
      for (size_t i : active) {
        auto n = sampleHidden(s, uint32_t(world + 1) * 0x85ebca6bu);
        bool chanceFree = true;
        for (size_t j = 0; j < trials[i].plan.path.size(); j++) {
          if (publicHash(n) != trials[i].keys[j])
            break;
          uint32_t previousRng = n.rng;
          std::array<size_t, 2> deckSizes = {n.decks[0].size(), n.decks[1].size()};
          n = advance(std::move(n), trials[i].plan.path[j]);
          if (n.rng != previousRng || n.decks[0].size() != deckSizes[0] ||
              n.decks[1].size() != deckSizes[1]) chanceFree = false;
          nodes++;
        }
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
        double v = total(n, index) - total(n, 1 - index);
        // Equal scores follow the actual initiative tiebreak.
        if (v == 0) v = n.order[0] == index ? .25 : -.25;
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
    }
  }
  diagnostics.active = int(active.size());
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
    if (e.k < 0 || e.k > EndRound)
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
  if (length < 1 || length > CAP || op < 0 || op > 5 || difficulty < 0 ||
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
  } else if (op == 4) {
    put(LEARN_D);for(int p=0;p<2;p++){for(int v:score(s,p))put(v);auto e=PublicFeatureEncoder(s,p);for(float x:e.x)put(x);}
  } else if(op==5){for(int p=0;p<2;p++){auto v=neuralPrediction(s,p);for(float x:v)put(x);put(evaluate(s,p));}} else if (op == 2) {
    for (int i = 0; i < 2; i++)
      for (int n : score(s, i))
        put(n);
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
