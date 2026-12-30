import csv,json,collections
L=list(csv.DictReader(open('pairs.csv')))
actual=json.load(open('actual.json'))
def pos(x):return x['id']+'-'+x['ply']
def count(L):return len({pos(x)for x in L})
def choose(x):
 a=actual[pos(x)][0]
 return '少' if a==x['lowPath'].strip() else '多' if a==x['highPath'].strip() else '其他'
pairs=list({(pos(x),x['lowPath'],x['highPath']):x for x in reversed(L)}.values())
bad=[x for x in pairs if float(x['delta'])<-.00001]
for i in [pairs,bad]:
 print(len(i),count(i),collections.Counter(x['r']for x in i),collections.Counter(x['sameRoot']for x in i),collections.Counter(choose(x) for x in i))
 for r in '123':
  a=[x for x in i if x['round']==r];print(r,len(a),count(a))
print(min(bad,key=lambda x:float(x['delta'])))
for x in bad:
 if choose(x)!='其他':print(pos(x),choose(x),x['delta'],actual[pos(x)][1])
print(collections.Counter(x[0].split()[0]for x in actual.values()))
print(collections.Counter((x['轮'],x['撤去正净增后'].split(' · ')[0])for x in csv.DictReader(open('../moves.csv',encoding='utf-8-sig')) if x['版本'].startswith('资源重估') and x['整动类型']=='纯拿资源'))
