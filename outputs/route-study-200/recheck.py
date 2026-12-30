from checkactual import *
picked=collections.defaultdict(set)
for x in M:
 for v,y in x['sim'].items():
  if v!=10 and x['k']in singles and x['k']!=v and y['net']-x['sim'][10]['net']>=2:
   picked[x['t'],x['id'],x['ply']].update({v,10})
with (base/'picked.in').open('w') as f:
 for real in ['', 'real']:
  for src in base.glob(real+'?.log'):
   for line in src.open():
    a=list(map(int,line.split(' ',27)[:27]))
    if a[6]!=10 or a[8]!=8:continue
    k=10 if real else (a[4] if a[4] in singles else 8)
    if k not in picked.get(tuple(a[:3]),set()):continue
    print(*a[:3],k,a[4],a[25],*line.split(' ')[27:27+5*a[25]],file=f)
s=(base/'probe.cpp').read_text()
s=s[:s.index('static void test(')]+'''
#include <map>
struct Branch {int cat, mask; Path path;};
static std::map<int,vector<Branch>> requests;
static void again(const State&base){
 auto it=requests.find((timeId*128+id)*16+ply);
 if(it==requests.end())return;
 for(int w=40;w<52;w++)for(int width:{32,64})
  for(auto&req:it->second)play(sampleHidden(base,salt(w)),req.path,w,width,req.mask,req.cat);
}
'''+s[s.index('int main('):]
s=s.replace('while(std::cin>>timeId','''std::ifstream f("picked.in"); int t,i,j,cat,k,n;
 while(f>>t>>i>>j>>cat>>k>>n){
   Path p;int a,b,c,d,e;
   for(int l=0;l<n;l++){f>>a>>b>>c>>d>>e;p.push_back({a,b,c,d,e});}
   requests[(t*128+i)*16+j].push_back({cat,k,p});
 }
 while(std::cin>>timeId''').replace('if(argc==2)test(a);','if(argc==2)again(a);').replace('width==8?1:2','width/8')
(base/'again.cpp').write_text(s)
