from explore import *
def between(x,i):
 a=x['seq'][i-1]['e'];b=x['seq'][i]['s']
 c=int(a['n']<b['n'] or sum(a['c'])<sum(b['c']))
 w=int(a['w']<b['w'])
 g=int(a['g']<b['g'])
 return dict(i=i,gd=a['g'],cc=c,ww=w,gg=g,any=int(c+w+g>0),gain=sum(b['points'])-sum(a['points']),main=sum(b['points'][4:])-sum(a['points'][4:]),win=x['win'],score=x['score'],seed=x['seed'])
if __name__=='__main__':
 for i in (3,6):
  a=[between(x,i)for x in D]
  print(i)
  for key,v in sorted(gp(a,lambda x:x['gd']).items()):
   print(key,len(v),sum(x['any']for x in v),sum(x['win']for x in v),*[round(av(v,k),2)for k in ('cc','ww','gg','any','gain','main','score')])
  v=[x for x in a if x['gd']>0]
  print(len(v),sum(x['any']for x in v),*[round(av(v,k),2)for k in ('gain','main','score')])
