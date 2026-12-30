import csv,json,statistics as st,collections,math
from pathlib import Path
P={5:Path('../../pooled-stock-chain-vs-5647a6f-5s-100-v1'),10:Path('..')}
def jread(f):return json.loads(f.read_text())
def rows(p):return list(csv.DictReader(open(p,encoding='utf-8-sig')))
def mtype(m):return '拿' if m['resource'] else '进' if m['main'] else '其'
G={};M={};R={};F={};S={}
C=collections.Counter
for b,p in P.items():
 S[b]=jread(p/'summary.json')['summaries'][0]
 for x in rows(p/'moves.csv'):
  if '合并' in x['版本']:R[b,int(x['局']),int(x['自己的第几动'])]=x
 for n in range(1,101):
  g=jread(p/f'games/game-{n}.json'); s=g['candidateSeat'];g['net']=g['totals'][s]-g['totals'][1-s];g['win']=int(s==g['winner']);G[b,n]=g
  g['acts']=jread(p/g['replayPath'])['actions']
  for i,m in enumerate([m for m in g['moves'] if m['seat']==s],1):
   m['prefix']=g['acts'][:m['firstStep']];m['path']=g['acts'][m['firstStep']:m['endStep']];M[b,n,i]=m
for n in range(1,101):
 assert all(G[5,n][k]==G[10,n][k] for k in ['seed','candidateSeat'])
 for i in range(1,10):
  a,b=[M[t,n,i] for t in P]
  if a['prefix']==b['prefix'] and a['path']!=b['path']:
   F[n]=(i,mtype(a)+mtype(b));break
pure=[k for k,m in M.items() if m['resource']]
def diff(n,k):return G[10,n][k]-G[5,n][k]
def ci(V):
 v=[(a+b)/2 for a,b in zip(V[::2],V[1::2])]; avg=st.mean(v);z=2.01*st.stdev(v)/math.sqrt(50);return tuple(round(x,4)for x in (avg,avg-z,avg+z))
def label(m):return '→'.join(m['labels'])
def show(b,n,lo=1,hi=9,opp=False):
 g=G[b,n];s=g['candidateSeat']
 print(b,n,g['net'],g['scores'][s],g['scores'][1-s])
 cnt=0
 for z,m in enumerate(g['moves']):
  if m['seat']==s:cnt+=1
  elif not opp:continue
  if not lo<=cnt<=hi:continue
  print( ('  对' if m['seat']!=s else str(cnt)+mtype(m)),''.join(map(str,m['start']['resources'])),label(m),m['projection'])
if __name__=='__main__':
 print(len(F),C(F.values()),C(diff(n,'win')for n in range(1,101)))
 print({k:ci([diff(n,k) for n in range(1,101)]) for k in ['win','net']})
 print('opposite',[(n,i,t,G[5,n]['net'],G[10,n]['net'])for n,(i,t)in F.items()if '拿'in t and t!='拿拿'])
 for b in P:
  print(b,S[b]['perRound'],C(k[2]for k in pure if k[0]==b))
  print('next',C((R[k]['下一动派人或晋升'],R[k]['撤去正净增后'].split(' · ')[0])for k in pure if k[0]==b))
  print('wells',C(M[k]['labels'][0].split(' → ')[-1]for k in pure if k[0]==b).most_common(6))
  print('double',[(n,i,G[b,n]['net'])for t,n,i in pure if t==b and (b,n,i+1)in pure])
  print('last',[(n,G[b,n]['net'],label(M[b,n,9])) for t,n,i in pure if t==b and i==9])
