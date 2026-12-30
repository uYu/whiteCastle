// Compare verified starts by seat. Resolve card labels and initial stock
// from the C++-replayed opening reports, before either side plays a die.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as equal} from 'node:util';
import {join} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
const [five,ten]=process.argv.slice(2);
const load=d=>JSON.parse(readFileSync(join(d,'summary.json')));
const [a,b]=[five,ten].map(load);
assert(a.baselineDuel && b.baselineDuel && a.budgets.after===5000 && b.budgets.after===10000);
assert(a.hashes.before===b.hashes.before && a.hashes.after===b.hashes.after && a.hashes.die!==b.hashes.die);
const index=s=>new Map(s.opening.paired.flatMap(p=>p.games.map(g=>[g.id,{seed:p.seed,...g}])));
const [prev,now]=[a,b].map(index);
const rows=b.clockComparison.rows.map(r=>{
  const x=prev.get(r.id),y=now.get(r.id);
  assert(x.seed===r.seed && y.seed===r.seed && x.order===y.order);
  assert(x.won===r.win5 && y.won===r.win10 && x.net===r.net5 && y.net===r.net10);
  const i=x.order-1,j=1-i;
  const cards=k=>x.cards[k]===y.cards[k],stock=k=>equal(x.stock[k],y.stock[k]);
  const mine=cards(i)&&stock(i),other=cards(j)&&stock(j);
  const columns=k=>[x.cards[k],y.cards[k],x.stock[k].join('/'),y.stock[k].join('/')];
  return {...r,card:cards(i),mine,other,both:mine&&other,fields:[...columns(i),...columns(j)]};
});
const stats=group=>({n:group.length,wins5:group.filter(x=>x.win5).length,wins10:group.filter(x=>x.win10).length,
  change:group.length?group.reduce((s,r)=>s+r.change,0)/group.length:null});
for(const key of ['card','mine','other','both'])console.log(key,stats(rows.filter(x=>x[key])));
console.log('different',stats(rows.filter(x=>!x.both)));
const labels=['局','种子','新基线座位','新基线同牌','新基线同牌同资源','老基线同牌同资源','双方同牌同资源',
 ...['新基线','老基线'].flatMap(v=>['5 秒场牌','10 秒场牌','5 秒场资源','10 秒场资源'].map(k=>v+k)),
 '5 秒场胜负','10 秒场胜负','5 秒净分','10 秒净分','净分变化'];
const out=rows.map(r=>[r.id,r.seed,r.seat,...[r.card,r.mine,r.other,r.both].map(v=>v?'是':'否'),...r.fields,
 r.win5?'胜':'负',r.win10?'胜':'负',r.net5,r.net10,r.change]);
const escape=x=>'"'+String(x).replaceAll('"','""')+'"';
writeFileSync(join(ten,'starting-positions.csv'),'\uFEFF'+[labels,...out].map(r=>r.map(escape).join(',')).join('\r\n')+'\r\n');
