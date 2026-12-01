// Nonrecursive planner scratch. Slots retain State/vector capacities between
// expansions and planning calls; every acquired state is overwritten from its
// actual parent before applying the ordinary C++ rule transition.
struct PlannerSlot {
  Node node;
  bool emitted=false;
};
struct PlannerArena {
  vector<std::unique_ptr<PlannerSlot>> storage;
  vector<PlannerSlot*> free,beam,children,kept,finished;
  vector<std::pair<Action,int>> roots;
  uint64_t acquired=0,recycled=0;
  size_t live=0,peakLive=0;
  PlannerSlot *take() {
    PlannerSlot *slot;
    if(free.empty()) {
      storage.push_back(std::make_unique<PlannerSlot>());
      slot=storage.back().get();
    } else {slot=free.back();free.pop_back();recycled++;}
    slot->emitted=false;acquired++;live++;peakLive=std::max(peakLive,live);
    return slot;
  }
  void release(PlannerSlot *slot) {
    if(!live){invalid=true;return;}
    live--;free.push_back(slot);
  }
  void reset() {
    if(live){invalid=true;return;}
    beam.clear();children.clear();kept.clear();finished.clear();roots.clear();
  }
  static void rank(vector<PlannerSlot*> &items) {
    std::stable_sort(items.begin(),items.end(),[](const auto *a,const auto *b){return a->node.v>b->node.v;});
  }
};
static PlannerArena plannerArena;

vector<Node> planTurn(const State &start,int width,int count,SearchBudget &budget) {
  static SearchKeySet seen;
  auto &pool=plannerArena;pool.reset();
  const int index=start.actor;
  auto actions=useful(start);
  for(const auto &a:actions) {
    auto *slot=pool.take();auto &n=slot->node;
    n.s=start;advanceInPlace(n.s,a);n.v=value(n.s,index);n.root=a;
    n.path.clear();n.path.push_back(a);pool.beam.push_back(slot);budget.nodes++;
  }
  PlannerArena::rank(pool.beam);
  const Action fallback=pool.beam.empty()?Action{}:pool.beam[0]->node.root;
  for(int depth=0;depth<80&&!pool.beam.empty();depth++) {
    pool.children.clear();seen.clear();
    for(auto *parent:pool.beam) {
      auto &node=parent->node;
      if(turnDone(node.s,start)) {
        node.v=positionValue(node.s,index);pool.finished.push_back(parent);continue;
      }
      if(budget.exhausted()){pool.release(parent);continue;}
      for(const auto &a:useful(node.s)) {
        auto *child=pool.take();auto &next=child->node;
        next.s=node.s;advanceInPlace(next.s,a);budget.nodes++;
        if(!seen.insert(positionHash(next.s))){pool.release(child);continue;}
        next.v=value(next.s,index)-(depth+1)*.002;next.root=node.root;
        next.path=node.path;next.path.push_back(a);pool.children.push_back(child);
      }
      pool.release(parent);
    }
    // Old beam entries are borrowed pointers; released parents may already
    // have become later children. Clearing pointers never destroys a State.
    pool.beam.clear();PlannerArena::rank(pool.children);
    pool.kept.clear();pool.roots.clear();size_t cursor=0;
    for(;cursor<pool.children.size();cursor++) {
      auto *slot=pool.children[cursor];auto &n=slot->node;
      auto it=std::find_if(pool.roots.begin(),pool.roots.end(),[&](const auto &r){return r.first==n.root;});
      if(it==pool.roots.end()){pool.roots.push_back({n.root,0});it=pool.roots.end()-1;}
      if(it->second++>=std::max(3,width/4)){pool.release(slot);continue;}
      pool.kept.push_back(slot);
      if(int(pool.kept.size())>=width){cursor++;break;}
    }
    for(;cursor<pool.children.size();cursor++)pool.release(pool.children[cursor]);
    pool.children.clear();pool.beam.swap(pool.kept);
    if(budget.exhausted())break;
  }
  // A deadline/depth break can leave unexpanded beam slots alive.
  for(auto *slot:pool.beam)pool.release(slot);
  pool.beam.clear();PlannerArena::rank(pool.finished);
  vector<Node> result;seen.clear();
  for(auto *slot:pool.finished) {
    auto &n=slot->node;
    if(int(result.size())>=count-(count>=4?count/4:0))break;
    if(std::any_of(result.begin(),result.end(),[&](const auto &r){return r.root==n.root;}))continue;
    if(!seen.insert(positionHash(n.s)))continue;
    // Results own independent State/path copies. No pool reference escapes.
    result.push_back(n);slot->emitted=true;
    if(int(result.size())>=count)break;
  }
  for(auto *slot:pool.finished) {
    auto &n=slot->node;
    if(int(result.size())>=count)break;
    if(slot->emitted||n.path.empty())continue;
    const int copies=int(std::count_if(result.begin(),result.end(),[&](const auto &r){return r.root==n.root;}));
    if(copies>=2||!seen.insert(positionHash(n.s)))continue;
    result.push_back(n);slot->emitted=true;
  }
  for(auto *slot:pool.finished)pool.release(slot);
  pool.finished.clear();
  if(result.empty())result.push_back({start,fallback,value(start,index),{fallback}});
  if(pool.live||pool.free.size()!=pool.storage.size())invalid=true;
  return result;
}
