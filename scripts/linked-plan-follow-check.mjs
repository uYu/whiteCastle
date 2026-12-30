import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

const root=resolve(process.argv[2]||'outputs/triple-vs-5647a6f-5s-100-v1');
const dir=join(root,'plan-audit');
const rows=JSON.parse(readFileSync(join(dir,'follow.json')));
const pairs=new Map();
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const avg=xs=>sum(xs)/xs.length;
for(let i=0;i<2;i++) {
 const stream=gunzipSync(readFileSync(join(dir,'follow-'+i+'.jsonl.gz'))).toString().trim().split('\n');
 for(const l of stream) {
  const t=JSON.parse(l);
  const margin=r=>{
    assert.equal(r.scores.length,2);
    assert(r.scores.every(s=>s.length===7));
    return sum(r.scores[t.seat])-sum(r.scores[1-t.seat]);
  };
  const key=[t.id,t.ply,t.policy].join('-');
  if(!pairs.has(key))pairs.set(key,[]);
  const ds=pairs.get(key);
  assert.equal(t.world,ds.length);
  ds.push(margin(t.expected)-margin(t.actual));
 }
}
assert.equal(pairs.size,rows.length*2);
for(const r of rows)for(let k=0;k<2;k++) {
 const ds=pairs.get([r.id,r.ply,k].join('-')),suffix=k?'Alt':'';
 assert.equal(ds.length,32);assert.equal(avg(ds),r['delta'+suffix]);
 const se=Math.sqrt(sum(ds.map(v=>(v-avg(ds))**2))/31/32);
 assert(Math.abs(se-r['se'+suffix])<1e-8);
}
const manifest=JSON.parse(readFileSync(join(root,'long-build.json')));
writeFileSync(join(dir,'follow-protocol.json'),JSON.stringify({
  source:'../after.cpp',sourceSha256:manifest.builds.after.sourceSha256,
  run:'node --experimental-strip-types scripts/linked-plan-follow.mjs outputs/triple-vs-5647a6f-5s-100-v1',
  population:'仅纳入通过重建核对、同轮有下一动的纯拿情形。去除替代应手测试样本，按骰子及点位、完整行动路径、人员变化联合众数选取代表方案。并列选最先出现者。仅比较原方案可执行但实战改走的情形。',
  condition:'从该局该席位的第 ply+1 动开始前，以存档动作前缀重建公开状态。双方分支只执行至该动结束或首次揭示（含揭示动作），之后均以相同 C++ rolloutPolicy 推演到终局。搜索没有使用原存档后续回合或终分。',
  pairing:'每处固定 32 个全新 sampleHidden 情景，每个策略内两条分支共享起点、隐藏牌和随机数状态。记录分差为按预测走的己方净胜分减去按实战走的己方净胜分。结果只代表所用后续策略。固定后续回合或已无随机变化时，重复样本不提供额外证据。',
  streams:['follow-0.jsonl.gz','follow-1.jsonl.gz'],positions:rows.length,pairs:rows.length*64,
  fields:{id:'原始局号',ply:'原纯拿资源动作序号（1 起）',seat:'原三动版席位（0 起）',policy:'0 为宽16、候选2；1 为宽8、候选1',world:'情景序号（0 起）',salt:'重放时传入 sampleHidden 的 uint32_t',expected:'按预期行动前缀',actual:'按实战行动前缀',scores:'席位0与席位1的七项分',prefix:'固定前缀动作数',firstSeat:'终局第一席位',actions:'自情景起点至终局的所有动作，每五个整数为 C++ Action 的 t a b c d',delta:'32 个情景内的平均配对净胜分变化',se:'配对均值标准误',Alt:'字段后缀表示第二种策略',samePrefix:'两条公开前缀一致',truncated:'至少一方因新揭示截断原路径'},
  components:JSON.parse(readFileSync(join(root,'protocol.json'))).components,
},null,2)+'\n');
console.log('Verified follow-up pairs',rows.length*64);
