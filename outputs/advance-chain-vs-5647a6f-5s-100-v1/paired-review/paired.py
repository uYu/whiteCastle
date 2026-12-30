from pathlib import Path
import csv, json, statistics as stats, math, collections, html
C=collections.Counter
P=[Path('../../pooled-stock-chain-vs-5647a6f-5s-100-v1'), Path('..')]
def read(path):return json.loads(path.read_text())
S=[read(p/'summary.json') for p in P];configs=[read(p/'protocol.json')for p in P]
assert configs[0]['games']==configs[1]['games'] and configs[0]['hashes']['before']==configs[1]['hashes']['before']
assert all(s['gamesVerified']==100 and s['verifiedScoreComponents']==1400 and s['budgets']=={'after':5000,'before':5000}for s in S)
G={}; M={}; D={}; T={}; K={}; R={}; byGame={}
for v,p in enumerate(P):
 for n in range(1,101):
  g=read(p/f'games/game-{n}.json');G[v,n]=g
  r=read(p/g['replayPath']); R[v,n]=r['actions']
  c=g['candidateSeat'];q=1-c
  assert g['totals']==[sum(x)for x in g['scores']]and g['hashes']==S[v]['hashes']
  raw={x['step']:x['diagnostics']for x in g['decisions']}
  moves=[m for m in g['moves']if m['seat']==c]
  assert len(moves)==9
  for i,m in enumerate(moves,1):
   k=v,n,i;M[k]=m;D[k]=raw[m['firstStep']]; T[k]=D[k]['triple']
   K[k]='拿'if m['resource']else '进'if m['main']else '其'
  byGame[v,n]=dict(win=int(g['winner']==c),margin=g['totals'][c]-g['totals'][q],score=g['totals'][c],opp=g['totals'][q],pure=sum(m['resource'] for m in moves),main=sum(m['main'] for m in moves),**{f's{j}':x for j,x in enumerate(g['scores'][c])})
def delta(n,key):return byGame[1,n][key]-byGame[0,n][key]
def ci(key):
 ds=[(delta(n,key)+delta(n+1,key))/2 for n in range(1,101,2)]
 avg=stats.mean(ds);half=2.009575*stats.stdev(ds)/math.sqrt(len(ds))
 return [round(z,4)for z in [avg,avg-half,avg+half]]
def select(v,r=None):return [k for k in M if k[0]==v and (r==None or M[k]['round']==r)]
def stat(k,name):return T[k].get(name,0)
def val(k):return stat(k,'validationBatches')
def inc(k):return stat(k,'protected')
def check(k):return stat(k,'stockProbe')
def has(k):return D[k]['linkedCandidates']>0
def numbers(L):
 return [len(L),sum(has(k)for k in L),sum(check(k)for k in L),sum(inc(k)for k in L),sum(stat(k,'matched')for k in L),sum(stat(k,'added')for k in L),sum(1<=val(k)<3 for k in L),sum(has(k)and val(k)<3 for k in L),stats.median(val(k)for k in L)if L else None,sum(stat(k,'changedByValidation')for k in L),sum(K[k]=='拿' for k in L),sum(stat(k,'protectedWin')for k in L)]
paired=[];diff={}
for n in range(1,101):
 assert all(G[0,n][k]==G[1,n][k] for k in ('seed','candidateSeat'))
 for i in range(1,10):
  a,b=[M[v,n,i]for v in (0,1)]
  if R[0,n][:a['firstStep']]!=R[1,n][:b['firstStep']]:break
  paired.append((n,i))
  if R[0,n][a['firstStep']:a['endStep']]!=R[1,n][b['firstStep']:b['endStep']]:
   diff[n]=i;break
def same(k):return k[1:]in paired
if __name__=='__main__':
 print({key:ci(key)for key in byGame[1,1]}); print(C(delta(n,'win')for n in range(1,101)))
 print('headers','n review probe protected match add 1-2 <3 med changed pure protectedWin')
 for v in [0,1]:
  for r in [None,1,2,3]:
   z=select(v,r)
   print(v,r,numbers(z))
   if v:print('dual',numbers([k for k in z if inc(k)]))
 print(len(paired),len(diff), C(K[0,n,i]+K[1,n,i]for n,i in diff.items()))
 for r in [None,1,2,3]:
  z=[k for k in select(1,r)if same(k)and inc(k)]
  if z:print('paired dual',r,numbers([(0,*k[1:])for k in z]),numbers(z),C(K[0,n,i]+K[1,n,i]for v,n,i in z))
 for v in [0,1]:
  print(v,C('tie' if not m else ('W'if m>0 else 'L')+str(1 if abs(m)<=3 else 2 if abs(m)<=10 else 3) for n in range(1,101)for m in [byGame[v,n]['margin']]))
 print('early paired', [(n,i,K[0,n,i]+K[1,n,i],val((0,n,i)),val((1,n,i)),byGame[0,n]['margin'],byGame[1,n]['margin'])for n,i in diff.items()if '拿'in (K[0,n,i]+K[1,n,i])and K[0,n,i]!=K[1,n,i]])
