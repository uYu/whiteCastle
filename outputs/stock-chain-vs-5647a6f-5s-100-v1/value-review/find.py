from pathlib import Path
import csv,json,collections,statistics as st,math
D=Path(__file__).resolve().parent
def rows(name):
 with open(D/name) as f:return [{k:float(v) for k,v in x.items()}for x in csv.DictReader(f)]
states=rows('states.csv');extra=rows('extra-unit.csv')
def mean(xs,k):return st.mean(x[k] for x in xs)
def per(xs,k):return len(set((x['id'],x['ply'])for x in xs if k(x)))
neg=[x for x in extra if x['delta']<-.00001]
def at(v,j):return [x for x in states if x['v']==v and x['ply']==j and x['id']<=40]
print(len(neg),per(neg,lambda x:1),len({x['id']for x in neg}),len([x for x in neg if x['delta']<=-1]),collections.Counter((int(x['r']),int(x['prior'])) for x in neg))
print('down reasons',collections.Counter((x['lightDelta']<-.001,x['gardenDelta']<-.001)for x in neg))
for r in [1,2,3]:
 sub=[x for x in neg if x['round']==r];print(r,len(sub),per(sub,lambda x:1))
for q in sorted(neg,key=lambda x:x['delta'])[:4]:print(q)
for j in (1,4,7,10):
 for v in (0,1):
  L=at(v,j)
  print(j,v,*[round(mean(L,k),3)for k in ['warriors','training','inside','warriorPts','iron','pearl','bank','premium','lantern','garden','expectedTriggers','actualTriggers']])
A=at(0,10);B=at(1,10)
print('training/count contributions',*[sum((x[k]-y[k])*(x[l]+y[l])*.5 for x,y in zip(A,B))/40 for k,l in [('training','inside'),('inside','training')]])
for j in range(1,10):
 L=[x for x in states if x['v']==0 and x['ply']==j]
 print(j,*[round(mean(L,k),3)for k in ('expectedTriggers','actualTriggers','premium','lantern','garden')])
