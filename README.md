# MuseBot Fleet

Minecraft 机器人舰队系统：多个 mineflayer bot 协同建造、收集、战斗、守家，带规则/记忆文件、蓝图建造、玩家召唤和 Telegram 管理。

## 简易部署（三步）

1. 下载本仓库，解压。
2. Windows 双击 `install.bat`；Linux/macOS 运行 `./install.sh`。脚本自动检查 Node.js、安装依赖、生成配置模板和规则/记忆/共享池文件（已有文件不覆盖）。
3. 编辑 `mc-bot/config.json`（服务器地址、端口、bot 数量、AuthMe 开关、服主名单），把 bot 密码写进 `mc-bot-password.txt`（与 `mc-bot` 同级，不要提交到 Git），然后运行启动命令：
   - Windows：`mc-bot\start-fleet.bat`
   - Linux/macOS：`node mc-bot/fleet.js`

## 功能

- **舰队协同**：分片进程、错峰登录、内存守卫；做东西先制定每 bot 任务防冲突，再下发，统一启动；每 bot 3 个任务线程。
- **建造**：手工放置（不用 fill）、蛇形批量放置；蓝图支持 `.litematic` / `.schem` / `.schematic` / JSON / CSV，含材料清单、重叠检测、推荐坐标、进度与剩余时间。
- **战斗**：敌对生物主动攻击，弓箭优先远程；苦力怕打带跑（2.8 格打一下退到 7.5 格外等引信熄灭）；中立/友好生物不打，除非任务需要或自卫；不打玩家。
- **自动化**：跟随、自动钓鱼、自动农场、连锁挖矿脉、背包整理、自动穿护甲、寻路卡住自恢复、洞检测、自动吃东西、睡觉。
- **规则与记忆**：规则一个文件 `mc-bot/BOT-RULES.md`；每个 bot 一份记忆 `mc-bot/memory/<名字>.md`；全队共享池 `mc-bot/memory/SHARED.md`。新 bot 自动创建记忆，删除 bot 记忆归档可恢复。
- **玩家召唤**：普通玩家每人最多召唤 3 个 bot 工作，服主/管理员/特定用户不限；游戏内 `/bot` 指令派任务、暂停、取消、日志开关、数量、名称、聊天（需服务端插件转发，见 `mc-bot/player-commands.js`）。
- **Telegram 管理**（可选）：进度逐 bot 截图、新建/删除 bot、编辑规则/记忆/共享池、自然语言一句话指挥。Telegram bot 本体含个人电脑遥控功能，未随本仓库发布，命令格式见下。

## 常用命令

游戏内（玩家）：

```
/bot 召唤 3
/bot 任务 挖矿
/bot 暂停 | /bot 继续 | /bot 取消
/bot 日志 开 | /bot 日志 关
/bot 数量
/bot 名称 <bot> <新名>
/bot 聊天 <内容>
/bot 帮助
```

Telegram（管理者）：发 `bot帮助` 看一页简版，`bot菜单` 出快捷按钮；一句话如「让bot去挖矿」「删掉41号」「编辑记忆5」「进度」。

## 配置

`mc-bot/config.json`（安装脚本从 `config.example.json` 生成）：

| 字段 | 说明 |
| --- | --- |
| `server.host` / `server.port` | Minecraft 服务器地址与端口 |
| `bots.count` / `bots.namePrefix` | bot 数量与命名前缀 |
| `authme.enabled` | 是否启用 AuthMe 登录（密码读本地文件，不入库） |
| `owners` | 服主游戏名名单（不限召唤数量） |
| `specialUsers` | 特定用户名单（不限召唤数量，可在 Telegram 设置） |

密码、API key 等只放本地文件（`mc-bot-password.txt`、`secrets.json`、`glm_key.txt`），已在 `.gitignore` 排除，绝不要提交。

## 目录

- `mc-bot/bot.js` 单 bot 主逻辑；`fleet.js` 舰队分片；`observer.js` 观察者；`notify.js` 通知；`player-commands.js` 玩家命令；`glm-coordinator.js` 决策协调
- `mc-bot/blueprint_core.py` / `blueprint_build.py` 蓝图解析与建造；`bot_shots.py` 逐 bot 截图渲染
- `mc-bot/BOT-RULES.md` 规则；`BOT-QUICKSTART.md` 快速上手
- `examples/` 记忆与共享池模板

## 许可证与致谢

GPL-3.0。寻路与自动化思路参考 Baritone（LGPL-3.0）与 Wurst（GPL-3.0）的公开算法并用 JavaScript 重写，未复制其源码，未包含作弊客户端本体；飞行、穿墙、透视等作弊功能不在本项目内。
