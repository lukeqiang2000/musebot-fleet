package cn.dolphin.botcmd;

import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.plugin.java.JavaPlugin;

import java.io.File;
import java.io.FileWriter;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;

/**
 * /bot player command.
 * Writes {player,args,admin,ts} lines to
 * <server-dir>/../muse_tools/mc-bot/player-cmd-queue.jsonl ;
 * observer.js consumes and executes via player-commands.js,
 * replying in game chat. !bot chat prefix remains as fallback.
 */
public class BotCmdPlugin extends JavaPlugin {
    private File queueFile;

    @Override
    public void onEnable() {
        // mcserver dir -> ../muse_tools/mc-bot/
        File serverDir = getServer().getWorldContainer().getAbsoluteFile();
        File mcBot = new File(serverDir, "../muse_tools/mc-bot");
        try { mcBot.mkdirs(); } catch (Exception ignored) {}
        queueFile = new File(mcBot, "player-cmd-queue.jsonl");
        getLogger().info("BotCmd enabled, queue=" + queueFile.getAbsolutePath());
    }

    private static String esc(String s) {
        return s.replace("\\", "\\\\").replace("\"", "\\\"")
                .replace("\n", " ").replace("\r", " ");
    }

    @Override
    public boolean onCommand(CommandSender sender, Command cmd, String label, String[] args) {
        if (!cmd.getName().equalsIgnoreCase("bot")) return false;
        if (!(sender instanceof Player)) {
            sender.sendMessage("只有玩家可用 /bot");
            return true;
        }
        Player p = (Player) sender;
        String argText = String.join(" ", args).trim();
        if (argText.isEmpty()) argText = "帮助";
        String line = "{\"player\":\"" + esc(p.getName()) + "\",\"args\":\""
                + esc(argText) + "\",\"admin\":" + (p.isOp() || p.hasPermission("botcmd.admin"))
                + ",\"ts\":\"" + Instant.now() + "\"}\n";
        synchronized (this) {
            try (FileWriter w = new FileWriter(queueFile, StandardCharsets.UTF_8, true)) {
                w.write(line);
            } catch (Exception e) {
                p.sendMessage("bot 指令队列写入失败：" + e.getMessage());
                getLogger().warning("queue write fail " + e.getMessage());
                return true;
            }
        }
        return true; // observer replies in chat with the result
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command cmd, String label, String[] args) {
        if (args.length <= 1) {
            return List.of("召唤", "任务", "暂停", "继续", "取消", "日志",
                    "数量", "名称", "聊天", "数据", "一键退出", "帮助");
        }
        return List.of();
    }
}
