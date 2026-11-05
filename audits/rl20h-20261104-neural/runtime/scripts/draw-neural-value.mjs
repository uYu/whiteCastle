import {mkdirSync,writeFileSync} from 'node:fs';import {resolve} from 'node:path';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),sharp=require('/Users/franzyu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/sharp');
const root=resolve(process.argv[2]);mkdirSync(root,{recursive:true});
const text=(x,y,s,size=24,fill='#26354d',weight=400)=>`<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}">${s}</text>`;
const rect=(x,y,w,h,fill='#fff',stroke='#dbe2ec',r=20)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}"/>`;
const arrow=(x1,y1,x2,y2,c='#8291ab',dash='')=>`<path d="M ${x1} ${y1} L ${x2} ${y2}" fill="none" stroke="${c}" stroke-width="3" ${dash?'stroke-dasharray="'+dash+'"':''} marker-end="url(#arrow)"/>`;
let svg=`<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1490" viewBox="0 0 2400 1490"><defs><linearGradient id="bg" x2="1" y2="1"><stop stop-color="#f4f7ff"/><stop offset="1" stop-color="#f4fbf8"/></linearGradient><linearGradient id="net" x2="1" y2="1"><stop stop-color="#263158"/><stop offset="1" stop-color="#141e3b"/></linearGradient><filter id="shadow"><feDropShadow dx="0" dy="10" stdDeviation="18" flood-color="#24334a" flood-opacity=".08"/></filter><marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto-start-reverse"><path d="M0 1 L8 5 L0 9" fill="none" stroke="#8291ab" stroke-width="1.5"/></marker></defs><rect width="2400" height="1490" fill="url(#bg)"/><g font-family="PingFang SC,Hiragino Sans GB,Arial,sans-serif">`;
svg+=text(90,85,'姬路城 · 强化学习模型',24,'#687591',700)+text(90,153,'让 AI 学会评估每一个公开局面',54,'#18233e',700)+text(92,202,'纯神经网络估值 · 公开状态编码 · 搜索驱动的自我对弈',27,'#6d7990');
svg+=rect(1855,75,450,92,'#e8edff','#c7d0f5',18)+text(1890,113,'4096 → 16 → 7',31,'#4655a6',700)+text(1890,145,'65,671 个可学习参数',21,'#677395');
svg+=`<g filter="url(#shadow)">${rect(70,250,2260,775)}</g>`+text(108,300,'A',28,'#596cc1',700)+text(155,300,'价值网络与行动决策',23,'#53627d',700);
const banks=[{y:352,c:'#7866c6',bg:'#f0edfc',title:'公共版图',rows:['骰子：颜色、点数、骰桥位置','行动点位：所需点数与占用情况','房间卡牌、行颜色、完整效果树','庭园、演武场、井、大名奖励']},{y:565,c:'#258b86',bg:'#e8f6f1',title:'双方个人版图',rows:['全部资源、影响力、行动顺序','家臣所在楼层与房间、人物分布','灯笼序列、当前卡牌、领地轨道','当前按规则计算的七项得分']},{y:778,c:'#bd7b38',bg:'#fbf0e2',title:'当前行动与结算上下文',rows:['轮次、当前玩家、剩余行动','待结算效果树、已用领地颜色','可选起始组合、合法放骰位置','只读牌堆张数，不读取隐藏牌序']}];
for(const b of banks){svg+=rect(108,b.y,580,193,b.bg,b.bg,16)+`<rect x="108" y="${b.y}" width="6" height="193" rx="3" fill="${b.c}"/>`+text(132,b.y+35,b.title,21,b.c,700);b.rows.forEach((s,i)=>svg+=text(133,b.y+72+i*29,s,21,'#3d4b61'));}
svg+=arrow(690,450,755,450)+arrow(690,662,755,662)+arrow(690,868,755,868);
svg+=rect(765,350,310,620,'#f6f8fc','#d8dfea')+text(794,397,'公开信息编码器',21,'#536480',700)+text(794,433,'由 C++ 核心提取真实状态',20,'#6e7d94');
for(let r=0;r<10;r++)for(let c=0;c<8;c++){const colors=['#e0e7f3','#b7c7ec','#82a7c5','#8cb9b1','#d3d0ee'];const k=(r*7+c*11)%colors.length;svg+=`<rect x="${797+c*29}" y="${470+r*28}" width="23" height="22" rx="4" fill="${colors[k]}"/>`;}
svg+=text(793,798,'4,096 维有符号哈希特征',21,'#435677',700)+text(793,835,'不输入手写估值项',20,'#677995')+text(793,869,'分别编码己方与对方视角',20,'#677995')+text(793,903,'双方使用同一套编码规则',20,'#677995')+arrow(1080,657,1141,657);
svg+=rect(1150,350,460,620,'url(#net)','#243353')+text(1185,398,'共享参数的神经网络',25,'#d6e0ff',700)+text(1185,437,'h = ReLU(W₁x + b₁)',25,'#a6b9ea');
for(let i=0;i<16;i++){const y=478+i*24;svg+=`<circle cx="1282" cy="${y}" r="7" fill="${i%3===0?'#81d9cd':'#9baff4'}" opacity="${.55+(i%4)*.12}"/>`;for(let o=0;o<7;o++){if((i+o)%3===0)svg+=`<line x1="1291" y1="${y}" x2="1500" y2="${499+o*48}" stroke="#9eade2" stroke-width="1" opacity=".2"/>`;}}
for(let o=0;o<7;o++)svg+=`<circle cx="1507" cy="${499+o*48}" r="11" fill="#acdacf"/>`;
svg+=text(1185,904,'16 个隐藏单元',22,'#c9d4f2')+text(1185,940,'ŷ = 50 · (W₂h + b₂)',23,'#c9d4f2')+arrow(1615,657,1670,657);
svg+=rect(1680,350,270,620,'#eef7f4','#cfe4de')+text(1705,399,'七项终局得分预测',21,'#367f76',700);
['家族分','钱币与印章','剩余资源','岁时影响力','家臣得分','武士得分','园丁得分'].forEach((s,i)=>{svg+=rect(1702,438+i*59,226,44,'#fff','#d7e8e2',8)+text(1717,468+i*59,s,21,'#395d57');});
svg+=text(1705,904,'预测对局结束时的得分',20,'#4e7c72')+text(1705,940,'不设置职业路线专属奖励',18,'#6f8f88')+`<path d="M 1955 657 L 1980 657 L 1980 487 L 2003 487" fill="none" stroke="#8291ab" stroke-width="3" marker-end="url(#arrow)"/>`;
svg+=rect(2010,401,277,172,'#f1effc','#dcd7f4')+text(2035,445,'局面价值',22,'#6657a2',700)+text(2035,490,'己方总分 − 对方总分',21,'#655b8b')+text(2035,533,'终局使用 C++ 精确计分',17,'#7c7399');
svg+=arrow(2147,577,2147,630)+rect(2010,640,277,235,'#fff4e7','#f0d7b6')+text(2035,685,'通用完整行动链搜索',22,'#aa7235',700)+text(2035,731,'选骰 → 放置 →',21,'#866c4f')+text(2035,765,'支付 → 领取奖励',21,'#866c4f')+text(2035,813,'完整骰子行动共用 5 秒',20,'#866c4f')+text(2035,847,'连锁小选择沿用剩余预算',16,'#9b8267');
svg+=text(111,1001,'明确排除：隐藏牌序与牌堆内容、未来随机数、随机种子、临时编号和纯界面显示信息。',19,'#8b95a6');
svg+=`<g filter="url(#shadow)">${rect(70,1055,2260,310)}</g>`+text(108,1100,'B',28,'#596cc1',700)+text(155,1100,'持续训练与固定基线对战',23,'#53627d',700);
const blocks=[['自我对弈','持续生成新的完整对局','#ebeafb','#695bb0'],['经验回放数据','用 C++ 终局计分作学习目标','#e8f5f0','#3c8a7c'],['更新价值网络','终局结果预训练 + TD(λ) 更新','#eaf0fc','#5578b6'],['保存训练检查点','模型权重与可重放存档','#fbf0e2','#ac8249'],['与固定基线对战','每隔 2 小时，交换座位打 20 局','#f3eaf1','#aa6285']];
blocks.forEach((b,i)=>{const x=111+i*446;svg+=rect(x,1140,403,123,b[2],b[2],14)+text(x+22,1180,b[0],22,b[3],700)+text(x+22,1224,b[1],20,'#5f6c7f');if(i<4)svg+=arrow(x+408,1200,x+439,1200);});
svg+=text(112,1320,'评测对局不进入训练；启动时的基线保持冻结；全部对局保存七项得分明细和重放存档。',21,'#7a8598');
svg+=text(90,1425,'模型结构 v2｜公开字段覆盖已核查。特征哈希可能发生碰撞，因此编码不是无损状态序列化。',20,'#7e8ba0')+text(90,1460,'学习模型不使用手写资源价格、灯笼潜力、投资加分或待领奖励估值。',20,'#7e8ba0');
svg+='</g></svg>';writeFileSync(resolve(root,'neural-value-architecture.svg'),svg);await sharp(Buffer.from(svg)).resize(3600).png().toFile(resolve(root,'neural-value-architecture.png'));console.log(resolve(root,'neural-value-architecture.png'));
