# MuseBot 规则（唯一规则文件）

> 用户 2026-12-20 13:37 定：以后规则和 bot 记忆以文件存储——规则一个文件（本文件），记忆每个 bot 分开一个文件（`memory/<BotName>.md`），另有一个共享记忆池（`memory/SHARED.md`）。
> 以后新规则只改本文件；bot.js 启动时读取本文件（含下方机读 JSON 块）、自己的记忆文件和共享记忆池。
> 本文件汇总截至 2026-12-20 的现行规则。冲突时以用户最新原话为准，并回写本文件。

## 机读参数（bot.js 解析此 JSON 块）

```json
{
  "version": "2026-12-20",
  "taskThreadsPerBot": 3,
  "planFlow": ["plan-per-bot-no-conflict", "dispatch", "unified-start"],
  "creeper": {
    "proactiveKill": true,
    "hitRange": 2.8,
    "retreatDistance": 7.5,
    "safeWaitDistance": 6.5,
    "detectRange": 16,
    "preferRanged": true,
    "neverExplodeNearBuildings": true,
    "lureAwayFromBuildingsFirst": true
  },
  "combat": {
    "proactiveHostile": true,
    "detectRange": 16,
    "bowFirst": true,
    "bowBand": [8, 24],
    "bowLeadPrediction": true,
    "strafeVsRanged": true,
    "fetchOrCraftBowArrows": true,
    "neutralAttack": "only-if-needed",
    "friendlyAttack": "only-if-needed",
    "endermanIsNeutral": true,
    "attackPlayers": false,
    "attackBots": false,
    "lowHealthRetreatEat": true
  },
  "selfDefense": { "fightBackWhenHurt": true, "attackPlayers": false, "attackBots": false, "lowHealthRetreatEat": true },
  "homeAreaNoDig": { "xMin": -852, "xMax": -818, "zMin": -678, "zMax": -632, "yMin": 58, "yMax": 86 },
  "lukeBedNoOccupy": { "xMin": -826, "xMax": -825, "y": 76, "zMin": -667, "zMax": -666 },
  "survivalNoGive": true,
  "giveExceptions": [],
  "chatReportThrottleSec": 30,
  "holeGuard": { "allowParkour": false, "maxDropDown": 2, "runtimeStopDrop": 4 },
  "login": { "staggered": true, "ramGuardReserveMB": 500 },
  "neverKillMcJava": true
}
```

## 做事流程

1. 先制定每个 bot 的任务并防冲突：格子唯一、站位唯一、站位不占目标格、按区域分工；不得边派边改、互相抢任务。
2. 再下发：给材料、走路寻路到各自站位、写命令文件。禁止传送（2026-12-20 18:05 用户令「以后禁止tp」）。
3. 最后统一启动：全部 bot 等同一个 startAt 同时开工。
4. 每个 bot 3 个任务线程并发处理；移动、装备、转头、放置、挖掘动作互斥，避免共用身体和手持物品互相干扰。
5. 未 tasked 的 bot 移出施工区，避免站在目标格上挡放置。

## 战斗

- 敌对生物主动攻击（2026-12-20 13:41 用户令）：遇到敌对生物（僵尸、骷髅、蜘蛛、苦力怕、女巫、掠夺者、溺尸、尸壳、流浪者、幻翼、史莱姆等）就攻击，不再等被打；打完回原任务。血低边退边吃；不攻击玩家，不打其他 bot。一只怪只由一个 bot 认领打，其他 bot 不围殴。
- 弓优先：背包有弓+箭时优先远程射击（8–24 格拉弓蓄力、预判移动、保持距离；对骷髅等远程怪射击间走位横移，没弓时走位靠近近战）；没箭/没弓才近战。需要时合成弓箭或从没上锁的公共箱取用（记账，生存规则不 give）；空闲且在基地附近时一人去备弓箭。
- 中立与友好不攻击：中立生物（末影人、狼、猪灵、铁傀儡、蜜蜂等）和友好生物（村民、动物等）不攻击，除非有需要——任务明确要求、收集材料任务指定、或被该中立生物攻击时自卫反击。末影人是中立，不是敌对。
- 苦力怕（2026-12-20 13:36 用户令）：遇到苦力怕主动打死，但保持“可以打到、炸不了”的距离——近战打一下立刻后退拉开到 6 格以上，等引信熄灭再靠近打（打带跑）；有弓箭优先远程。绝不站在苦力怕身边硬砍到爆炸；不在房子/建筑附近引爆，苦力怕靠近建筑时先引开再打。
- 不掠夺村民，不破坏他人建筑。

## 床与睡觉

- 不占别人的床；luke 的床（约 -826..-825, 76, -667..-666）全体禁占。
- 晚上回真二楼睡自己的床、设重生点；不为睡觉强行改时间。
- 观察者不点已有床；机器人只睡自己床。

## 箱子与物品

- 没上锁、无 BlockLocker 锁牌的箱子是公共箱，可取用并记账；上锁箱不许动，取用前先查锁。
- 生存收集、不 give（竞技场 give 例外已随竞技场建完结束；以后 give 须用户另行批准）。
- 重要物品归属记入各自记忆文件（如 Bot5 持有 luke 的钻石镐待归还，不 give 新镐冒充）。

## 移动与站队

- 禁止传送（2026-12-20 18:05 用户令「以后禁止tp」）：MuseBot 与观察者一律禁止 tp（含 RCON tp、bot 内 tp 命令、派活脚本 tp 步骤），全部走路寻路或交通工具；重生回出生点也走路回家，路上防怪。此前「远距离允许传送」作废。
- 集合站队按数字顺序站好：MuseBot 第 1 位，间距约 1 格、朝向一致（走路到位）。
- 寻路改为 Baritone 式（2026-12-20 18:06 用户令）：A* 成本模型、挖/搭/跳/爬/游泳、避危害与洞、路径平滑、卡住重规划、长距离分段；JS 自行实现，不复制 Baritone 源码，不装作弊功能。
- 洞检测常开：不 parkour、计划落差最多 2 格、深洞/崖边罚分绕行；非寻路移动前方落差 ≥4 格立即停步加潜行。
- 寻路保护：不挖床、箱子、熔炉、门、木板、玻璃、火把等建筑/功能方块；家区（x -852…-818、z -678…-632、y 58…86）禁挖；不挖穿竞技场地面等已建建筑。

## 建造

- 手工建造，不用 fill/setblock 快速补完（用户 2026-12-20 明确拒绝 fill；房子补墙、竞技场均手工）。
- 占位方块只挖地形/脚手架占位，不挖建筑材料；材料按任务给满，下发前清过量建筑材料/杂物防背包满。
- 施工时静默关闭游戏内聊天汇报；coord-lock 锁定期内 idle/GLM 不抢任务。

## 登录、性能与红线

- 错峰登录、先查内存、内存守卫预留约 500MB；AuthMe 密码只存 PC 文件、绝不打印。
- 独立状态文件和日志轮转；聊天汇报 30 秒限流。
- 绝不强杀 MC 服务器 Java 进程；重启舰队只动 bot 的 Node 分片进程，隐藏运行、不闪现终端窗口。
- 协议全队 26.1，经 Via 翻译进 26.3 服。

## 记忆文件规矩（2026-12-20 13:37 用户令）

- 规则：本文件 `BOT-RULES.md`，一个文件。
- 个人记忆：`memory/<BotName>.md`，每个 bot 一个，存各自床位、装备、任务历史、死亡、重要物品；没有确证的写“未知”，不编造。
- 共享记忆池：`memory/SHARED.md`，全队共享事实（家、竞技场、设施、公共箱、当前目标），注明日期。
- bot.js 启动时读规则 + 自己记忆 + 共享池；运行中重要事件追加写回自己记忆/共享池（原子写；个人文件各 bot 独立，共享池加锁追加行，防并发覆盖）。
- 创建新 bot 时自动创建这些（2026-12-20 13:38 用户令）：新 bot 首次创建/首次启动自动生成 `memory/<BotName>.md` 模板；`BOT-RULES.md` 与 `memory/SHARED.md` 不存在时自动创建、存在不覆盖；启动器/start-fleet 增加 bot 数量时自动补齐新 bot 记忆文件。
- 支持删除 bot（2026-12-20 13:39 用户令）：按名字删除——停掉该 bot（不影响其他 bot/分片）、从 fleet-config 移除、记忆文件移入 `memory-archive/` 归档（不永久删、可恢复）、共享池记一行删除记录；名字不存在拒绝删除，删 MuseBot 本体需二次确认（`--yes`）。入口：`delete-bot.py <名字> [--yes]` / `delete-bot.ps1` / 启动器菜单选项 4。
