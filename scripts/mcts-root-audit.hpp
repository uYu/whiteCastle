// Read-only inspection of evaluated paths. An edge in a shared graph is not
// proof of an end-to-end visit, so export the contiguous trail count as well.
static int snapshotNode=-1,snapshotTrail=0;
extern "C" void audit_snapshot(int id,int trail){snapshotNode=id;snapshotTrail=trail;}
void writeReplySnapshot(const State &s) {
  const int id=snapshotNode<0?uniformTrace.root:snapshotNode;
  if(id<0||id>=int(replySearch.graph.size())||snapshotTrail>=int(replySearch.trail.size())){invalid=true;return;}
  const auto &node=uniformTree.nodes[id];
  const auto &graph=replySearch.graph[id];
  replySearch.cardKeys.clear();
  const auto found=replySearch.publicStates.find(replySearch.observation(s));
  if(found==replySearch.publicStates.end()||found->second!=id){invalid=true;return;}
  const int selected=replySearch.choose(id,false);
  put(id);put(node.visits);put(selected<0?graph.estimate:replySearch.decisionValue(id,selected));put(selected);put(node.edges.size());
  for(int i=0;i<int(node.edges.size());i++) {
    const auto &e=node.edges[i];
    put(e.group);put(e.visits);put(e.sum);put(e.prepared);put(e.boundary);
    put(e.visits?replySearch.decisionValue(id,i):0);
    put(e.path.size());for(const auto &a:e.path)writeAction(a);
    int child=-1,count=0,trail=-1,continuous=0;
    if(e.prepared&&e.visits) {
      State next=s;
      for(const auto &action:e.path) {
        auto choices=legal(next);
        if(std::find(choices.begin(),choices.end(),action)==choices.end()){invalid=true;return;}
        next=advance(std::move(next),action);
      }
      const auto key=replySearch.observation(next);
      for(const auto &o:e.children)if(o.first==key){child=o.second;break;}
      if(child>=0) {
        for(const auto &o:graph.branches[i].outcomes)if(o.child==child){count=o.count;break;}
        if(snapshotTrail>=0) {
          const auto &nexts=replySearch.trail[snapshotTrail].next;
          const auto it=nexts.find(replySearch.trailKey(i,child));
          if(it!=nexts.end()){trail=it->second;continuous=replySearch.trail[trail].count;}
        }
      }
    }
    put(child);put(count);put(trail);put(continuous);
  }
}
void writeRaceTrace(){
  put(1);put(replySearch.raceRoot);put(replySearch.reference);put(replySearch.racingPairs);
  put(replySearch.differences.size());
  for(const auto &d:replySearch.differences){put(d.pairs);put(d.mean);put(d.error());}
}
