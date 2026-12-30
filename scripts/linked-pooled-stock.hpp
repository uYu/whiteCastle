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
