# Baritone 式纯算法寻路与自动化说明

## 禁止传送（tp）

MuseBot 与观察者一律禁止 tp（含 RCON tp、bot 内 tp 命令、派活脚本 tp 步骤），全部走路寻路或交通工具；重生回出生点也走路回家。规则原文见 `mc-bot/BOT-RULES.md`「移动与站队」。

## 寻路设计（纯算法，JS 自行实现）

- A* 成本模型：挖掘 / 放置（搭桥脚手架）/ 液体 / 危害各有成本，爬梯、游泳、跳跃、下落纳入移动图；禁挖建筑与功能方块、禁挖家区。
- 洞检测：不 parkour、计划落差最多 2 格，深洞 / 崖边罚分绕行；非寻路移动前方落差 ≥4 格立即停步加潜行。
- 长距离分段：超过 64 格的路程拆成约 48 格一段逐段重规划（每段从实时位置出发，段间可进食），避免单次 A* 超时；实现见 `mc-bot/bot.js` 的 `gotoNear` 长距离分段。
- 卡住自恢复：寻路 5 秒无进展时跳 + 侧移触发重规划（backtrack / replan 思路）。
- 路径平滑与站位选择：建造 / 挖掘先选可达站位再动手，移动与挖掘共用一把移动锁，避免另一任务线程移动身体打断挖掘。

## 参考来源（只读研究，未复制源码）

- Wurst7：github.com/Wurst-Imperium/Wurst7，commit 3fc9e15（2026-12-16），GPL-3.0
- Baritone：github.com/cabaletta/baritone，branch 1.21.4，commit eb8894d（2026-12-02），LGPL-3.0
未复制任何源码；算法思路用 JS 重写进 bot.js（automation pack v1）。不装作弊客户端本体，飞行 / 穿墙 / 透视等作弊功能不在本项目内。

研究模块：Baritone AStarPathFinder / Movement*（Traverse/Ascend/Descend/Diagonal/Pillar/Parkour/Fall）/ MovementHelper 成本 / MineProcess / BuilderProcess / FarmProcess / FollowProcess / ExploreProcess / Settings（超时、backtrack 系数）；Wurst Killaura/FightBot/BowAimbot/AutoMine/TreeBot/VeinMiner/AutoFarm/AutoFish/AutoArmor/AutoTool/AutoEat/ScaffoldWalk/AutoBuild/Follow/SafeWalk/AntiAfk/AutoReconnect 等 130+ hacks 清单。

## 已实现（此前已有）
寻路成本调优（dig/place/liquid cost、搭桥脚手架、爬梯、避危害、禁挖建筑/家区、洞检测 maxDrop2）、敌对主动攻击+弓+creeper 打带跑、自动吃（低食/低血）、自动选武器/工具、砍树、挖矿 mineblock、合成/熔炼、睡觉、拾取 collect、箱子存取、建造 buildcells/蓝图、跟随（Telegram 集合近似）。

## 新加入（本批，bot.js automation pack v1）
- follow：GoalFollow 跟随玩家/bot（Baritone FollowProcess / Wurst Follow 思路）
- autofish：找水、抛竿、超时重抛、拾取（Wurst AutoFish）
- autofarm：成熟作物收获+补种+拾取（Baritone FarmProcess / Wurst AutoFarm）
- veinmine：同名矿/木 BFS 连锁挖掘，上限 32，家区不挖（Wurst VeinMiner/TreeBot）
- tidy：非必需物品存入公共箱整理背包（Wurst Restock/AutoSteal 的整理思路，只存公共箱）
- idle AutoArmor：空闲自动穿最好护甲（Wurst AutoArmor）
- STUCK recover：寻路 5 秒无进展跳+侧移触发重规划（Baritone backtrack/replan 思路）
- status.json 增加 automation 计数

## 不适合 / 不做
飞行/穿墙/速度/无摔伤/透视 ESP/XRay/Reach/Killaura 无冷却等作弊类：违反生存规则，不加入。AutoLibrarian、CrystalAura、ElytraProcess：当前无对应设施/装备，暂不做。自动合成全配方、自动整理箱子分类：已有 craft/smelt/putchest，分类整理收益低排后。
