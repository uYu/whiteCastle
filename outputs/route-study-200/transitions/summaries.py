# Run 'node --experimental-strip-types extract.mjs' then 'python3 summaries.py'
from explore import *
from garden import between
def first(x,role,end):
 for di,m in enumerate(x['nextms'][:end]):
  if role in m['route']:
   return 'mixed' if len(m['route'])>1 else 'solo'
 return 'none'
def summarize(data,by):
 rows=[]
 for group,z in sorted(gp(data,by).items()):
  for budget,y in [(0,z)]+sorted(gp(z,lambda x:x['t']).items()):
   wins=sum(i['win']for i in y)
   vals={key:round(av(y,key),3)for key in ('score','margin','pp','gap','future','net','C','W','G')}
   rows.append(dict(group=group,time=budget,n=len(y),wins=wins,pct=round(100*wins/len(y),1),**vals))
 return rows
def pairs(data,f):
 p=[]
 for g,z in gp(data,lambda x:x['id']).items():
  if len(z)!=2 or f(z[0])==f(z[1]):continue
  low,high=sorted(z,key=f)
  assert low['seed']==high['seed'] and low['seat']==high['seat']
  p.append({k:high[k]-low[k]for k in ('win','score','margin','gap','net','future')})
 if p:return dict(n=len(p),more_wins=sum(i['win']for i in p),**{k:round(av(p,k),3)for k in p[0]})
def compare(title,data,role,end):
 f=(lambda x:first(x,role,end)) if role else (lambda x:'mixed' if x['n']=='CWG' else 'none')
 rows=summarize(data,f);activated=lambda x:f(x)!='none'
 mixedonly=lambda x:f(x)=='mixed'
 combos=summarize(data,activated)
 print(title)
 for r in rows+combos:
  if not r['time']:print(*r.values())
 return dict(groups=rows,combined=combos,paired=pairs(data,activated),mixed_paired=pairs([v for v in data if f(v)!='solo'],mixedonly))
if __name__=='__main__':
 a,b=map(roundrows,[3,6])
 output={}
 for title,data,role,end in [
 ('4+5 first warrior when inside', [x for x in a if x['inc']>=1 and x['w']==0],'W',2),
 ('4-6 first gardener', [x for x in a if x['garden']==0],'G',3),
 ('4 first gardener', [x for x in a if x['garden']==0],'G',1),
 ('4-6 all three',a,'',3),
 ('7+8 any warrior, inside>=2',[x for x in b if x['inc']>=2],'W',2),
 ('7+8 any warrior, inside<2',[x for x in b if x['inc']<2],'W',2)]:
  output[title]=compare(title,data,role,end)
 for key in ('route-coverage','route-coverage-by-action'):
  def coverage(x):
   moves=x['nextms']
   total=sum(len(i['route']) for i in moves)
   actions=sum(bool(i['route']) for i in moves)
   allthree=x['n']=='CWG'
   return (total,allthree) if key=='route-coverage' else (actions,total,allthree)
  output[key]=summarize(a,coverage)
 for i in (3,6):
  a=[between(x,i)for x in D]
  output['between_after_'+str(i)]=[dict(has_gardener=k,n=len(z),extra_deployment=sum(v['any']for v in z),**{j:round(av(z,j),3)for j in ('gain','main','win','score')})for k,z in sorted(gp(a,lambda v:v['gd']>0).items())]
 with open('conditions.json','w')as f:json.dump(output,f,indent=2)
