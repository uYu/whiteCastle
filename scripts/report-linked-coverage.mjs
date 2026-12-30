// Offline chain probes, never substitute the old game's final result for a new line.
import { existsSync,readFileSync,writeFileSync } from 'node:fs';
import { join,resolve,relative,sep } from 'node:path';
import assert from 'node:assert/strict';
const [root,reference]=process.argv.slice(2).map(x=>resolve(x));
const data=JSON.parse(readFileSync(join(root,'paired-positions.json'),'utf8'));
const path=relative(root,reference).split(sep).join('/');
const review=existsSync(join(reference,'chains.html'))?'chains.html':'index.html';
const sum=a=>a.reduce((x,y)=>x+y,0);
const count=f=>data.filter(f).length;
const changed=g=>JSON.stringify(g.before.actions)!==JSON.stringify(g.after.actions);
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const tr=cells=>'<tr>'+cells.map(x=>'<td>'+x+'</td>').join('')+'</tr>';
const table=(head,body)=>'<div><table><thead><tr>'+head.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+body.join('')+'</tbody></table></div>';
const directions=['before','after'];
const names=['原版重算','衔接实验'];
const cards=[];
for (let i=0;i<data.length;i++) {
  const g=data[i];
  if (i%10===0) cards.push('<h2>样本 '+(i+1)+'–'+Math.min(i+10,data.length)+'</h2>');
  const ref=JSON.parse(readFileSync(join(reference,'games','game-'+g.id+'.json')));
  assert.equal(g.seed,ref.seed);
  assert.deepEqual(ref.scores,g.scores);
  assert.deepEqual(g.before.start,g.after.start);
  const rows=[...g.scores.map((s,j)=>tr(['原局终分 · '+(j===g.seat?'72 胜版':'进阶基线'),...s,sum(s)])),
    tr(['本次起点 · 72 胜版',...g.before.start,sum(g.before.start)])];
  for (const [k,key] of directions.entries()){
    const a=g[key];
    assert.equal(a.delta,sum(a.end)-sum(a.start));
    rows.push(tr([names[k]+' · 行动后',...a.end,sum(a.end)]));
  }
  const a=g.after.metrics;
  cards.push('<article><h3>第 '+g.id+' 局 · 己方第 '+g.number+' 动 · '+(changed(g)?'行动链有变化':'两版选择一致')+'</h3>'+
   '<p>种子 '+g.seed+'　原局第 '+g.step+' 步前　<a href="'+path+'/'+g.source+'" download>回放原局</a></p>'+
   table(['实分',...labels,'合计'],rows)+
   '<p>原局记录　'+esc(g.recorded.join(' → '))+'</p>'+
   directions.map((key,k)=>{
    const r=g[key],d=r.first;
    return '<p><b>'+names[k]+'　'+(r.pure?'纯拿资源':'其他行动')+'</b>　'+esc(r.labels.join(' → '))+
      '<br><small>本动实分变化 '+r.delta+'　初筛 '+d.worlds+' 批　复评 '+d.linkedWorlds+' 批　首动作覆盖 '+d.comparedRoots+'/'+d.legalActions+'　整动 '+r.elapsed.toFixed(1)+' 毫秒</small></p>';
   }).join('')+
   '<small>实验版首决策中，'+a.menus+' 次应手或后续提案里有 '+a.extraMenus+' 次补入了原先五条以外的链。'+
   (a.extraSlot?'根候选中为实分更高的方案预留了位置，'+(a.selected?'最终选中。':'最终未选中。'):'没有单独占用根候选位置。')+'</small></article>');
}
const roots=JSON.parse(readFileSync(join(root,'root-coverage.json'),'utf8'));
const legal=sum(roots.map(r=>r.labels.length));
const nodeCount=k=>sum(roots.map(r=>r[k].nodes));
const missed=k=>sum(roots.map(r=>r[k].miss.length));
const missedRows=roots.filter(r=>r.before.miss.length || r.after.miss.length);
const rootDetails='<article><h2>首动作能否形成完整候选链</h2>'+
  '<p>逐一重放全部 '+roots.length+' 个标准档行动起点，在相同的三个采样情景下执行候选生成。只复现计划搜索的内部节点预算，排除墙钟负载影响。此处统计的是形成完整链的首动作数，不衡量胜率。</p>'+
  table(['版本','合法首动作','有完整候选链','未覆盖','候选生成节点'],directions.map((k,i)=>
    tr([names[i],legal,legal-missed(k),missed(k),nodeCount(k)])))+
  '<p>实验版候选生成节点变化 '+((nodeCount('after')/nodeCount('before')-1)*100).toFixed(2)+'%。两条链可能走到相同局面，保留不同起手不一定代表更多不同终局。</p>'+
  '<details><summary>查看存在遗漏的 '+missedRows.length+' 个起点</summary>'+
  table(['局','第几动','存档步','原版未覆盖','实验版未覆盖'],missedRows.map(r=>tr([r.id,r.ply,r.step,...directions.map(k=>esc(r[k].miss.map(j=>r.labels[j]).join('、')||'无'))])))+
  '</details><p><a href="root-coverage.json">全部首动作检查记录</a></p></article>';
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
 '<title>衔接搜索 · 同局面复算</title><style>body{font:16px/1.65 system-ui;margin:auto;max-width:1100px;padding:20px;color:#183f37;background:#f5f5ee}header,article{background:white;border-radius:12px;padding:14px 20px;margin:15px 0}h1{font-size:26px}small{color:#50675e}a{color:#007563}div{overflow:auto}table{width:100%;white-space:nowrap;border-collapse:collapse;text-align:right;font-variant-numeric:tabular-nums}td,th{padding:6px 10px;border-bottom:1px solid #d5e0d8}th{background:#e7f3ef}td:first-child,th:first-child{text-align:left}tr:nth-child(3){background:#faf3e4}</style>'+
 '<header><h1>连续拿资源前，换一种搜索会怎么走？</h1><p>从标准档 5 秒对进阶 5 秒的存档，抽取每局第一段连续纯拿资源的起点。双方算法各用同一标准档，独立重算一整动，预算 5 秒，所有支付、领取和奖励共用该预算。</p>'+
 '<p>原版重算仍纯拿资源 '+count(g=>g.before.pure)+' / '+data.length+'，衔接实验 '+count(g=>g.after.pure)+' / '+data.length+'。共有 '+count(changed)+' 个局面的行动链不同。实时时钟会使原版重算偏离原记录。</p>'+
 '<p>样本按原局行为筛选。表中重算后的七项实分只表示此刻结算的分数，不能代表另一条路线的终分或胜率。原局终分仅作存档参照。</p>'+
 '<a href="'+path+'/'+review+'">原局得分与走查</a>　<a href="paired-positions.json">决策数据</a></header>'+rootDetails+cards.join('')+'</html>';
writeFileSync(join(root,'positions.html'),html);
