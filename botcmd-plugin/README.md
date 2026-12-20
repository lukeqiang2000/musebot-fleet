# BotCmd 插件（Paper / Bukkit）

服务端 `/bot` 玩家指令插件：把玩家输入写成 JSONL 队列文件，由 `mc-bot/observer.js` 消费、经 `mc-bot/player-commands.js` 执行并在游戏聊天回复。聊天前缀 `!bot ...` 仍可作兜底（无需插件）。

## 行为

- 指令：`/bot 召唤|任务|暂停|继续|取消|日志|数量|名称|聊天|数据|绑定|解绑|绑定状态|一键退出|帮助`（别名 `/bots`），带 Tab 补全，出现在 `/help`。
- 队列文件：`<服务器目录>/../muse_tools/mc-bot/player-cmd-queue.jsonl`，每行 `{"player","args","admin","ts"}`；`admin` 为 OP 或拥有 `botcmd.admin` 权限。
- 权限：`botcmd.use` 默认所有玩家可用；`botcmd.admin` 默认 OP（召唤不限、日志可见、一键退出所有 bot）。
- 普通玩家每人最多召唤 3 个 bot（按玩家分组分配，见 `player-commands.js`）；服主 / 管理员 / 特定用户不限。

## 构建（无 Maven/Gradle，javac 直编）

需要 JDK 与 Paper API jar（Paper 服务端 `libraries/io/papermc/paper/paper-api/` 下自带）：

```bash
mkdir -p classes
javac -encoding UTF-8 -cp '<paper-api.jar 及服务端 libraries 下全部 jar>' \
  -d classes src/main/java/cn/dolphin/botcmd/BotCmdPlugin.java
cp src/main/resources/plugin.yml classes/
jar --create --file BotCmd-1.0.1.jar -C classes .
```

把生成的 jar 放进服务端 `plugins/` 后重启服务器。jar 与 `classes/` 是构建产物，已在仓库 `.gitignore` 排除，不入库。

## 布局要求

插件按相对路径找队列目录：服务端目录的上一级须有 `muse_tools/mc-bot/`（observer.js 在其中运行）。目录不存在时插件会尝试创建。
