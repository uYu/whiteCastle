from stats import *
s=Path('../after.cpp').read_text()
start=s.index('extern "C" double wc_now() {')
s=s[:start]+'extern "C" double wc_now() {return 0;}\n'+s[s.index('#endif',start):]
a=s.index('Action search(const State &s, int difficulty')
s=s[:a]+'''static int targetRounds=0;
static vector<Action> direct,actual;
static int di,ai,rankD,rankA;
static bool startsWith(const Trial &t,const vector<Action> &p){
 return !p.empty() && t.plan.path.size()>=p.size() && std::equal(p.begin(),p.end(),t.plan.path.begin());
}
'''+s[a:]
a=s.index('  const auto order',a) if False else s.index('  bool exactTerminalComparison',a)
s=s[:a]+'''  for(int j=0;j<int(trials.size());j++){
   if(di<0&&startsWith(trials[j],direct))di=j;
   if(ai<0&&startsWith(trials[j],actual))ai=j;
  }
  if(!targetRounds||di<0||ai<0)return {};
'''+s[a:]
a=s.index('  // Keep numerical bests',a)
s=s[:a]+'''  diagnostics.active=int(active.size());rankA=rankD=0;
  for(int j=0;j<int(active.size());j++){
   if(active[j]==di)rankD=j+1;
   if(active[j]==ai)rankA=j+1;
  }
  return {};
'''+s[a:]
s=s.replace('for (int world = 0; (diceSearch || world < worlds) && !budget.exhausted(); world++)','for (int world = 0; world < targetRounds && !budget.exhausted(); world++)')
assert 'world < targetRounds' in s
Path('menu-core.cpp').write_text(s)
with open('goals','w')as f:
 for k in sorted(D,key=lambda k:(k[1],k[0],k[2])):
  b,n,i=k;m=M[k];d=next(a['diagnostics']for a in G[b,n]['decisions'] if a['step']==m['firstStep'])
  x=D[k];print(*k,d['candidates'],d['worlds'],d['active'],int(group(k)=='推'),len(x['path'])//5,*x['path'],file=f)
