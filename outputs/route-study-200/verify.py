from data import *
from html.parser import HTMLParser
class Audit(HTMLParser):
 def __init__(self):
  super().__init__();self.links=[];self.anchors=[];self.tables=[]
 def handle_starttag(self,k,attrs):
  at=dict(attrs)
  if 'id'in at:self.anchors.append(at['id'])
  if k=='a':self.links.append(at['href'])
  if k=='table':self.tables.append([])
  if k=='tr':self.tables[-1].append([])
  if k in ('th','td'):self.tables[-1][-1].append('')
 def handle_data(self,d):
  if self.lasttag in ('th','td','a','b')and self.tables:self.tables[-1][-1][-1]+=d
p=Audit();p.feed((base/'index.html').read_text());p.close()
for l in p.links:
 if l.startswith('#'):assert l[1:] in p.anchors
 else:assert (base/l).is_file(),l
assert len(set(s for s in p.links if s.endswith('.json')))==200
tables=[t for t in p.tables if t[0][0]=='局号']
assert len(tables)==20 and all(len(t)==21 for t in tables)
for b,t in zip(B,[m for tab in tables for m in tab[1:]]):
 assert t[:12]==['#'+str(b[1])]+list(map(str,b[2:13])),(t,b)
 assert t[12][0]==b[13]
 assert sum(map(int,t[4:11]))==int(t[11])
print('report links, 20 tables and 400 rows OK')
def csvread(p):return list(csv.reader((base/p).open(encoding='utf-8-sig')))[1:]
def check(p,n):
 a=csvread(p)
 assert len(a)==n
 assert all((base/p).parent.joinpath(x[-1]).is_file()for x in a)
 return a
check('trial-options.csv',6463);check('recheck.csv',142)
g=check('descriptive/games.csv',200)
for row,x in zip(g,G):
 assert list(map(int,row[7:14]))==x['sc'] and list(map(int,row[15:22]))==x['other']
print([sum(int(v[k])for v in g)for k in range(-6,-1)])
a=csvread('descriptive/moves.csv')
assert len(a)==1800
for r in a:
 x=idx[int(r[0]),int(r[1]),int(r[3])]
 assert int(r[12])==x['gain']and list(map(int,r[13:20]))==x['delta']
b=csvread('descriptive/round-reward.csv')
assert len(b)==400
a=[x for x in b if x[3]=='2'and int(x[4])]
print('round 2',len(a),avg(a,lambda x:sum(map(int,x[7:]))),sum(bool(sum(map(int,x[11:])))for x in a))
for h in [lambda x:x['t'],lambda x:x['seat']]:
 print([summary(a) for _,a in grouped(G,h)])
print('logs',sum(sum(1 for _ in f.open())for f in base.glob('*.log')))
