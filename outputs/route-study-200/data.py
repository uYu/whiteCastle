from pathlib import Path
import csv,math,json,html,collections,itertools,statistics as st
base=Path(__file__).resolve().parent
read=lambda p:json.loads(p.read_text())
fields=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁']
bits={1:'家臣',2:'武士',4:'园丁'}
singles=[1,2,4]
names={i:'＋'.join(v for k,v in bits.items()if k&i)or '未派人或晋升'for i in range(8)}
names.update({8:'同动多路',9:'并列'})
def grouped(a,fn):
 d=collections.defaultdict(list)
 for x in a:d[fn(x)].append(x)
 return sorted(d.items())
def avg(a,k):return st.mean([x[k]if type(k)!=type(avg)else k(x)for x in a])
def summary(a):
 return len(a),sum(x['win']for x in a),*[round(avg(a,k),2)for k in ('score','net')]
def cluster(a,fn):
 vals=[fn(v)for v in a]; m=st.mean(vals)
 z=collections.Counter()
 for x,v in zip(a,vals):z[x['seed']]+=v-m
 n=len(z)
 if n<3:return (m,None,None)
 half=2.01*math.sqrt(n/(n-1)*sum(v*v for v in z.values()))/len(a)
 return m,m-half,m+half
def who(moves):
 n=[sum(bool(x['k']&r) for x in moves)for r in singles]
 return singles[n.index(max(n))]if n.count(max(n))==1 else 9
table={}
for l in (base/'moves.txt').read_text().splitlines():
 a=list(map(int,l.split()))
 assert len(a)==25
 table[tuple(a[:4])]=a[4:]
assert len(table)==3600
G=[];M=[];B=[];idx={}
for t,s in [(5,'5s'),(10,'10s-vs-5s')]:
 d=base.parent/f'baseline-opening-vs-5647a6f-{s}-100-v1'
 for i in range(1,101):
  g=read(d/f'games/game-{i}.json')
  assert (d/g['replayPath']).exists()
  k=g['candidateSeat']
  meta=dict(t=t,id=i,seed=g['seed'],seat=k,win=int(g['winner']==k),score=g['totals'][k],net=g['totals'][k]-g['totals'][1-k],link='../'+d.name+'/'+g['replayPath'])
  seq=[];prev=0
  for j,m in enumerate([m for m in g['moves']if m['seat']==k],1):
   vals=table[t,i,k,m['firstStep']]
   route=vals[0]; a,b=vals[1:11],vals[11:]
   assert sum(b[2:9])==m['projection']
   p,q=m['start']['personnel'],m['end']['personnel']
   dc,df,dw,dg=[y-x for x,y in zip(p,q)]
   assert route==int(dc+df>0)+2*(dw>0)+4*(dg>0)
   v=dict(**meta,ply=j,r=m['round'],k=route,prev=prev,inside=a[0],yard=a[1],courts=p[0],gate=p[0]-a[0],w=p[2],g=p[3],afterInside=b[0],afterYard=b[1],dc=dc,df=df,dw=dw,dg=dg,first=m['firstStep'],label=' → '.join(m['labels']),pure=m['resource'],before=a[2:9],after=b[2:9],gap=sum(a[2:9])-a[9],delta=[y-x for x,y in zip(a[2:9],b[2:9])],gain=sum(b[2:9])-sum(a[2:9]),stock=m['start']['resources'],sim={})
   seq.append(v);M.append(v);idx[t,i,j]=v
   if route:prev=route
  v=dict(**meta,m=seq,lead=who(seq),sc=g['scores'][k],other=g['scores'][1-k],multi=sum(m['k']not in (0,1,2,4)for m in seq),pure=sum(m['pure']for m in seq),lead1=who(seq[:3]))
  G.append(v)
  for h in (k,1-k):
   B.append([t,i,meta['seed'],h,'新基线'if h==k else'老基线',*g['scores'][h],g['totals'][h],'胜' if g['winner']==h else'负',meta['link']])
def loadsim():
 data=collections.defaultdict(list);n=0;nc=0
 for f in sorted(base.glob('?.log')):
  for line in f.open():
   q=line.split(' ',27)
   if len(q)!=28:continue
   a=list(map(int,q[:27]))
   t,i,j,s,k,no,w,salt,width,real,first=a[:11]
   if w<10:nc+=1;continue
   v=idx[t,i,j];assert s==v['seat'];n+=1
   sums=[sum(a[11:18]),sum(a[18:25])]
   net=sums[s]-sums[1-s]
   data[t,i,j,k if k in singles else 8].append([width,net,int(net>0 or(net==0 and first==s)),real,k,sums[s]])
 for (t,i,j,k),samples in data.items():
  if len(samples)!=12:continue
  ma=lambda q:st.mean(x[1]for x in samples if x[0]==q)
  idx[t,i,j]['sim'][k]=dict(net=avg(samples,1),win=avg(samples,2),score=avg(samples,5),n8=ma(8),n16=ma(16),kind=samples[0][4],same=sum(x[3]==x[4]for x in samples))
 return n,nc
def compare(rows,u,v):
 a=[x for x in rows if u in x['sim']and v in x['sim']]
 if not a:return [0]
 def diff(x,k='net'):return x['sim'][u][k]-x['sim'][v][k]
 return [len(a),len(set(x['seed']for x in a)),*[round(z,2)if z!=None else None for z in cluster(a,diff)],*[round(st.mean(diff(x,k)for x in a),2)for k in ['n8','n16','win']],sum(diff(x)>0 for x in a)]
if __name__=='__main__':
 print(loadsim())
 print(collections.Counter(tuple(x['sim'])for x in M))
 for u,v in [(2,1),(4,1),(4,2),(8,1),(8,4),(8,2)]:
  print('---',u,v,compare(M,u,v))
  for r,a in grouped(M,lambda x:x['r']):print(r,compare(a,u,v))
 print('C vs W by inside')
 for k,a in grouped(M,lambda x:(x['r'],min(3,x['inside']))):print(k,compare(a,2,1))
 print('C vs W by yard')
 for k,a in grouped(M,lambda x:(x['r'],min(3,x['yard']))):print(k,compare(a,2,1))
