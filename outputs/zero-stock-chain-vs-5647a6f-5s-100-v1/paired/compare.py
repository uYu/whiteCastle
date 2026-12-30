from pathlib import Path
import json, csv, statistics as st, collections, re, math, itertools, sys
D=Path(__file__).resolve().parent
C=D.parent
T=C.parent/'stock-chain-vs-5647a6f-5s-100-v1'
def read(p):return json.loads(p.read_text())
n=int(sys.argv[1]) if len(sys.argv)>1 else 40
A,B=read(T/'protocol.json'),read(C/'protocol.json')
assert A['games']==B['games'] and A['hashes']['before']==B['hashes']['before'] and A['budgets']==B['budgets']=={'after':5000,'before':5000}
names=A['components']
assert names==B['components']
V=['73 胜版','前两轮零估值版']
G=[]
M=[]
S=[]
for j,p in enumerate([T,C]):
 g=[]
 m=[]
 s=[]
 for i in range(1,n+1):
  f=read(p/f'games/game-{i}.json')
  a=f['candidateSeat']
  opp=1-a
  assert f['id']==i and f['seed']==A['games'][i-1]['seed'] and a==A['games'][i-1]['candidateSeat'] and f['hashes']==[A,B][j]['hashes']
  replay=read(p/f['replayPath'])
  assert f['actionsVerified']==len(replay['actions'])
  if j:assert G[0][i-1]['config']==replay['config']
  assert [sum(sc)for sc in f['scores']]==f['totals'] and all(len(sc)==7 for sc in f['scores'])
  decisions={d['step']:d for d in f['decisions']}
  for seat in [a,opp]:
   l=[v for v in f['moves'] if v['seat']==seat]
   assert len(l)==9
   pure=[v['resource'] for v in l];main=[v['main'] for v in l]
   run=max([len(list(xs)) for y,xs in itertools.groupby(pure) if y]+[0])
   row=dict(id=i,seat=seat,seed=f['seed'],config=replay['config'],win=int(f['winner']==seat),score=f['totals'][seat],oppscore=f['totals'][1-seat],net=f['totals'][seat]-f['totals'][1-seat],pure=sum(pure),main=sum(main),other=9-sum(pure)-sum(main),adj=sum(x and y for x,y in zip(pure,pure[1:])),consec=int(run>=2),longest=run,has=sum(pure[:-1]),nextmain=sum(x and y for x,y in zip(pure,main[1:])),first=pure[0],last=pure[-1],two=int(sum(pure)>=2),nonpure=int(not any(pure)),**dict(zip(names,f['scores'][seat])))
   s.append([i,row['seed'],V[j],['实验方','基线'][seat!=a],seat,*f['scores'][seat],row['score'],['负','胜'][row['win']],row['pure'],row['main'],row['longest'],'../../'+p.name+'/'+f['replayPath']])
   if seat!=a:continue
   if run>=3:print('longrun',V[j],i,'win',row['win'],row['score'],row['oppscore'],[(k+1,' '.join(v['labels'])[:36])for k,v in enumerate(l) if v['resource']])
   g.append(row)
   for k,v in enumerate(l):
    diag=decisions[v['firstStep']]['diagnostics']
    m.append(dict(**v,id=i,ply=k+1,win=row['win'],net=row['net'],**diag['triple']))
 G.append(g);M.append(m);S.append(s)
def total(g,k):return sum(x[k] for x in g)
def mean(g,k):return st.mean(x[k] for x in g)
def delta(k):
 v=[b[k]-a[k] for a,b in zip(*G)]
 paired=[(x+y)/2 for x,y in zip(v[::2],v[1::2])]
 m=st.mean(paired);h=st.stdev(paired)/math.sqrt(len(paired))*{20:2.09302,30:2.04523,35:2.03225,40:2.02269,45:2.01537,50:2.00958}[len(paired)]
 return m,m-h,m+h
for j,g in enumerate(G):
 print(V[j],n,{k:total(g,k)for k in ['win','score','oppscore','net','pure','main','other','two','nonpure','adj','consec','nextmain','has','first','last',*names]})
 print('pure by ply',[total(M[j][k::9],'resource')for k in range(9)], 'hist',collections.Counter(x['pure'] for x in g))
 print('seat wins',[sum(x['win']for x in g if x['seat']==i)for i in [0,1]])
 print('batch',[(total(g[k:k+10],'win'),total(g[k:k+10],'pure'),total(g[k:k+10],'net')) for k in range(0,n,10)])
for k in ['win','net','pure','consec','main','score','oppscore']:
 print(k,tuple(round(a,3) for a in delta(k)),collections.Counter('+' if a[k]<b[k]else '-' if a[k]>b[k] else '=' for a,b in zip(*G)))
for k in ['chainWin','rescuedWin','rescued','reconsidered','extraChains','validationCuts','validatedRoots']:
 print(k,total(M[1],k),sum(x[k]>0 for x in M[1]),sum(x[k]>0 and x['resource']for x in M[1]),sum(x[k]>0 and x['main']for x in M[1]))
print('new validations',collections.Counter(x['validatedRoots']for x in M[1]))
