姬路城 默认优化版 self-play 20 局

Games: 每局1行（20）
Players: 每局每玩家1行（40）
Turns: 每次完整骰子行动1行（360）
Decisions: 每次AI choose调用1行（4153），含起始选择和轮末结算，不含自动next

完整JSON data.json；机器可读字段、单位与定义 schema.json。
玩家0=青岚家，玩家1=赤松家；双方均为AI。
score_tied为分数相等，winner_player仍按引擎最终行动顺序裁定。
step/player/turn_index从0开始；round/game_number从1开始。
macro_id连接Turns与Decisions，空值表示起始/轮末决策。
所有时间单位为毫秒。core_ms是核心报告的选择耗时；wall_ms是choose调用墙钟耗时；process_cpu_ms为进程user+system耗时，不是隔离的AI线程CPU时间。
整次行动合并连锁小选择，预算不重置。正常生产预算上限5000ms，保留提前结束。
before/after为该玩家完整骰子行动前后的盘面字段；projected_final_score是在当前盘面应用终局计分公式，不代表行动直接所得分。
20局为采样单位，同局双方记录不是独立样本。
原始游戏JSON保留历史below40描述字段，但本批不设40分验收门槛。
所有原始结果在../games，重放存档在../replays；终局截图及TSV在../screenshots。
