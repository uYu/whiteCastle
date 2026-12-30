import csv,json,statistics as st,collections as c,math
D=json.load(open('observed.json'))
def gp(data,func):
 groups=c.defaultdict(list)
 for x in data:groups[func(x)].append(x)
 return groups
def av(a,k):return st.mean(x[k] for x in a)
def state(x):
 p=sum(x['points']);o=sum(x['other'])
 return dict(pp=p,po=o,gap=p-o,inc=x['inside'],yard=x['yard'],gate=x['gate'],garden=x['g'],numC=x['n'],w=x['w'])
def stats(a):
 return [len(a),round(av(a,'win')*100,1),*[round(av(a,k),1)for k in ['score','margin','pp','gap','future','net','C','W','G']]]
def show(a,f,k=0):
 for g,v in sorted(gp(a,f).items(),key=lambda y:str(y[0])):
  if len(v)>=k:print(g,*stats(v))
def dom(ms,by='full'):
 su={k:sum((1/len(m['route'])if by=='frac' else 1)for m in ms if k in m['route'])for k in 'CWG'}
 return ''.join(k for k in 'CWG' if su[k]==max(su.values()) and su[k]) or '-'
def mask(ms):return ''.join(k for k in 'CWG'if any(k in m['route']for m in ms))or'-'
def total(x,ii):
 s=x['seq'];now=state(s[ii]['s'])
 out=dict(**{k:x[k]for k in ('seed','seat','t','id','score','win','opp')},**now,margin=x['score']-x['opp'],future=x['score']-now['pp'],net=x['score']-x['opp']-now['gap'],C=x['scores'][4],W=x['scores'][5],G=x['scores'][6])
 return out
def roundrows(ii):
 a=[]
 for x in D:
  s=x['seq'];prev=s[ii-3:ii];nxt=s[ii:ii+3]
  v=total(x,ii)
  v.update(dict(prev=dom(prev),nxt=dom(nxt),fp=dom(prev,'frac'),fn=dom(nxt,'frac'),p=mask(prev),n=mask(nxt),first=nxt[0]['route']or'-',last=prev[-1]['route']or'-',prevms=prev,nextms=nxt))
  a.append(v)
 return a
if __name__=='__main__':
 for i in [3,6]:
  a=roundrows(i);print('start',i,'pp = own projected, gap = against opp, future = own, net = future net gain')
  for p in ['prev','p','nxt','n']:print(p);show(a,lambda x:x[p])
  print('transitions');show(a,lambda x:x['prev']+'>>'+x['nxt'],k=5)
  print('mask');show(a,lambda x:x['p']+'>>'+x['n'],k=7)
