// MuseBot: survival + PVP self-defense bot (Mineflayer)
// Runs on PC, connects 127.0.0.1:25565 (wake proxy). AuthMe password read from
// muse_tools\mc-bot-password.txt (never printed).
const fs = require('fs')
const path = require('path')
const mineflayer = require('mineflayer')
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder')
const { plugin: pvp } = require('mineflayer-pvp')
const Vec3 = require('vec3')

const PW_FILE = process.env.MC_PW_FILE || path.join(__dirname, '..', 'mc-bot-password.txt')
const password = fs.readFileSync(PW_FILE, 'utf8').trim()
const VERSION = process.env.MC_VERSION || '1.21.1'

// RULES-MEMORY-BEGIN (user 2026-12-20 13:37/13:38: rules in ONE file
// BOT-RULES.md, per-bot memory memory/<name>.md, one shared pool
// memory/SHARED.md; a NEW bot auto-creates its memory file on first
// start, rules/shared auto-created if missing, never overwritten).
// Fleet transform replaces the literal name below per worker.
const BOT_NAME = 'MuseBot'
const RULES_FILE = path.join(__dirname, 'BOT-RULES.md')
const MEMORY_DIR = path.join(__dirname, 'memory')
const OWN_MEMORY_FILE = path.join(MEMORY_DIR, BOT_NAME + '.md')
const SHARED_MEMORY_FILE = path.join(MEMORY_DIR, 'SHARED.md')
const RULE_DEFAULTS = {
  version: 'builtin-default', taskThreadsPerBot: 3,
  creeper: { proactiveKill: true, hitRange: 2.8, retreatDistance: 7.5, safeWaitDistance: 6.5, detectRange: 16 },
  homeAreaNoDig: { xMin: -852, xMax: -818, zMin: -678, zMax: -632, yMin: 58, yMax: 86 },
  chatReportThrottleSec: 30
}
function ownMemoryTemplate (name) {
  return '# ' + name + ' 个人记忆\n\n> 自动创建于 ' + new Date().toISOString().slice(0, 10) +
    '（新 bot 首次启动）。规则见 `../BOT-RULES.md`，共享事实见 `SHARED.md`。无确证写未知，不编造。\n\n' +
    '- 编号：未知（按名字数字站队）\n- 床位：未知（禁占 luke 床）\n- 装备：未知（现况现查）\n' +
    '- 重要物品：无已知\n- 任务历史：无（新建 bot）\n- 死亡：无记录\n\n## 事件追加（bot.js 自动追加）\n'
}
function rulesTemplate () {
  return '# MuseBot 规则（唯一规则文件）\n\n> 自动创建：新规则只改本文件。机读参数在下方 JSON 块。\n\n```json\n' +
    JSON.stringify(RULE_DEFAULTS, null, 2) + '\n```\n\n' +
    '- 做东西：先定每 bot 任务防冲突 -> 下发 -> 统一启动；每 bot 3 线程。\n' +
    '- 苦力怕主动打死：打一下退到炸不了的距离（打带跑/远程），不在建筑边引爆。\n' +
    '- 自卫反击，不打玩家/bot，不占别人床，公共箱没上锁可取、上锁不动，生存不 give。\n'
}
function sharedTemplate () {
  return '# MuseBot 共享记忆池\n\n> 自动创建于 ' + new Date().toISOString().slice(0, 10) +
    '。全队共享事实，只写确证并注明日期。\n\n## 事件追加（bot.js 自动追加）\n'
}
function ensureFileNoOverwrite (file, content) {
  try { fs.writeFileSync(file, content, { flag: 'wx' }); return true } catch { return false }
}
function ensureRulesMemoryFiles () {
  const created = []
  try { fs.mkdirSync(MEMORY_DIR, { recursive: true }) } catch {}
  if (ensureFileNoOverwrite(RULES_FILE, rulesTemplate())) created.push('BOT-RULES.md')
  if (ensureFileNoOverwrite(SHARED_MEMORY_FILE, sharedTemplate())) created.push('memory/SHARED.md')
  if (ensureFileNoOverwrite(OWN_MEMORY_FILE, ownMemoryTemplate(BOT_NAME))) created.push('memory/' + BOT_NAME + '.md')
  return created
}
let RULES = RULE_DEFAULTS
let rulesText = ''; let ownMemoryText = ''; let sharedMemoryText = ''
let memoryLoaded = false
function loadRulesMemory () {
  const created = ensureRulesMemoryFiles()
  try { rulesText = fs.readFileSync(RULES_FILE, 'utf8') } catch {}
  try { ownMemoryText = fs.readFileSync(OWN_MEMORY_FILE, 'utf8') } catch {}
  try { sharedMemoryText = fs.readFileSync(SHARED_MEMORY_FILE, 'utf8') } catch {}
  const m = rulesText.match(/```json\s*([\s\S]*?)```/)
  if (m) {
    try {
      const parsed = JSON.parse(m[1])
      RULES = { ...RULE_DEFAULTS, ...parsed, creeper: { ...RULE_DEFAULTS.creeper, ...(parsed.creeper || {}) }, homeAreaNoDig: { ...RULE_DEFAULTS.homeAreaNoDig, ...(parsed.homeAreaNoDig || {}) } }
    } catch (e) { console.log(new Date().toISOString(), 'RULES-MEMORY json parse fail, using defaults', e.message) }
  }
  memoryLoaded = !!(rulesText && ownMemoryText && sharedMemoryText)
  console.log(new Date().toISOString(), 'RULES-MEMORY loaded', BOT_NAME,
    'created', created.join(',') || 'none', 'rulesBytes', rulesText.length,
    'ownBytes', ownMemoryText.length, 'sharedBytes', sharedMemoryText.length,
    'rulesVersion', RULES.version)
  return created
}
loadRulesMemory()
// Append one event line. Personal file: only this bot writes it.
// Shared pool: lock dir (mkdir is atomic) + single appendFileSync line,
// stale lock >10s broken; never read-modify-write, so no lost updates.
function appendMemory (scope, text) {
  const line = '- ' + new Date().toISOString() + ' [' + BOT_NAME + '] ' + String(text).replace(/\s+/g, ' ').slice(0, 300) + '\n'
  try {
    ensureRulesMemoryFiles()
    if (scope !== 'shared') { fs.appendFileSync(OWN_MEMORY_FILE, line); return true }
    const lock = SHARED_MEMORY_FILE + '.lock'
    for (let i = 0; i < 50; i++) {
      try { fs.mkdirSync(lock); break } catch {
        try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) fs.rmdirSync(lock) } catch {}
        const until = Date.now() + 20; while (Date.now() < until) {}
        if (i === 49) return false
      }
    }
    try { fs.appendFileSync(SHARED_MEMORY_FILE, line) } finally { try { fs.rmdirSync(lock) } catch {} }
    return true
  } catch { return false }
}
function rulesMemoryPrompt () {
  return ('Rules file BOT-RULES.md:\n' + rulesText.slice(0, 2500) +
    '\nOwn memory:\n' + ownMemoryText.slice(0, 800) +
    '\nShared memory pool:\n' + sharedMemoryText.slice(0, 1200)).slice(0, 4500)
}
// RULES-MEMORY-END

function log (...a) { console.log(new Date().toISOString(), ...a) }
// Progress events for Telegram forwarding (telegram_bot polls progress.jsonl).
let lastProgressAt = 0
function progress (text) {
  lastProgressAt = Date.now()
  const line = JSON.stringify({ ts: new Date().toISOString(), text }) + '\n'
  try { fs.appendFileSync(path.join(__dirname, 'progress.jsonl'), line) } catch {}
  log('PROGRESS', text)
}
// In-game chat reporting (2026-12-20 user order): short real status reports,
// throttled >=30s per bot, staggered by bot number. Direct replies to luke
// naming this bot bypass the report throttle (10s floor).
let lastChatReportAt = Date.now() - 30000 + ((parseInt(('MuseBot'.match(/\d+/) || ['1'])[0]) % 10) * 3000)
let lastChatReplyAt = 0
let currentTaskText = '待命'
// HOLE-GUARD-BEGIN (2026-12-20 user order: hole detection, prevent mis-falls)
// columnDrop: how far feet would fall in column (x,z) from feetY before
// landing on support. 0 = supported, 99 = no support within scan (deep
// hole/cliff), -1 = unknown (unloaded chunk, never penalise).
let holeGuardStops = 0
const holePenaltyCache = new Map()
function isSupportBlock (b) {
  return !!b && (b.boundingBox === 'block' ||
    /^(water|ladder|vine|cave_vines|cave_vines_plant|twisting_vines|twisting_vines_plant|weeping_vines|weeping_vines_plant|scaffolding|cobweb)$/.test(b.name))
}
function columnDrop (blockAtFn, x, feetY, z, maxScan = 10) {
  for (let dy = 0; dy <= maxScan; dy++) {
    const b = blockAtFn(x, feetY - dy, z)
    if (!b) return -1
    if (isSupportBlock(b)) return Math.max(0, dy - 1)
  }
  return 99
}
function holeStepPenalty (block) {
  if (!block || !block.position) return 0
  const p = block.position
  const key = p.x + ',' + p.y + ',' + p.z
  const now = Date.now()
  const hit = holePenaltyCache.get(key)
  if (hit && now - hit.at < 4000) return hit.v
  const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z))
  let v = 0
  const own = columnDrop(at, p.x, p.y, p.z)
  // stepping/bridging over a deep hole: strong detour pressure, not a hard
  // ban (total move cost stays <100 so a bridge is still possible if it is
  // the only way); a 3-drop pit is penalised, a 2-drop mildly.
  if (own >= 4) v += 25
  else if (own === 3) v += 14
  else if (own === 2) v += 4
  // cliff/hole rim: supported cell next to a deep drop keeps path away
  // from the edge when a safer line exists; still allowed for rim work.
  if (own >= 0 && own <= 1) {
    for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nd = columnDrop(at, p.x + d[0], p.y, p.z + d[1])
      if (nd >= 5) v += 7
      else if (nd === 4) v += 3
    }
  }
  if (holePenaltyCache.size > 6000) holePenaltyCache.clear()
  holePenaltyCache.set(key, { v, at: now })
  return v
}
function holeAheadDrop (dirX, dirZ, dist = 0.95) {
  const p = bot.entity.position
  const x = Math.floor(p.x + dirX * dist)
  const z = Math.floor(p.z + dirZ * dist)
  return columnDrop((a, b, c) => bot.blockAt(new Vec3(a, b, c)), x, Math.floor(p.y), z)
}
// HOLE-GUARD-END
let fastBuilding = false
let chatQuiet = false
function reportChat (text) {
  if (fastBuilding || chatQuiet) return
  if (!authed || !bot.entity) return
  if (Date.now() - lastChatReportAt < (RULES.chatReportThrottleSec || 30) * 1000) return
  lastChatReportAt = Date.now()
  try { bot.chat(`MuseBot ${text}`.slice(0, 120)) } catch {}
}
function replyChat (text) {
  if (Date.now() - lastChatReplyAt < 10000) return
  lastChatReplyAt = Date.now()
  try { bot.chat(`MuseBot ${text}`.slice(0, 160)) } catch {}
}
function posText () {
  if (!bot.entity) return '未知'
  const p = bot.entity.position
  return `${p.x.toFixed(0)}, ${p.y.toFixed(0)}, ${p.z.toFixed(0)}`
}
function keyInv () {
  const want = /_bed$|cobblestone|oak_log|oak_planks|iron|bucket|water_bucket|lava_bucket|cooked_|bread|apple|mutton|porkchop|rabbit$|white_wool|stone_pickaxe|stone_sword|furnace|crafting_table|villager/
  const items = bot.inventory.items().filter(i => want.test(i.name)).map(i => `${i.name}×${i.count}`)
  return items.join('、') || '无关键材料'
}
// BOT-DATA v1 (2026-12-20 user order: view all bot data incl. backpack,
// hotbar, skin, progress, deaths, kills). Counters are per-process
// (reset on shard restart; memory file keeps death/task history).
let botDeaths = 0
let killsByType = {}
let taskProgress = { task: '待命', done: 0, total: 0, remaining: 0, etaSec: null, startedAt: null, updatedAt: null }
function noteKill (name) { killsByType[name] = (killsByType[name] || 0) + 1 }
function setTaskProgress (task, done, total, startedAt) {
  const elapsed = startedAt ? Math.max(1, (Date.now() - startedAt) / 1000) : 0
  const remaining = Math.max(0, (total || 0) - (done || 0))
  const rate = elapsed && done > 0 ? done / elapsed : 0
  taskProgress = { task, done: done || 0, total: total || 0, remaining,
    etaSec: remaining === 0 ? 0 : (rate > 0 ? Math.ceil(remaining / rate) : null),
    startedAt: startedAt ? new Date(startedAt).toISOString() : null,
    updatedAt: new Date().toISOString() }
}
function slotItem (s) {
  return s ? { name: s.name, count: s.count,
    durability: (s.maxDurability && s.durabilityUsed !== undefined)
      ? (s.maxDurability - s.durabilityUsed) + '/' + s.maxDurability : null } : null
}
function botDataSnapshot () {
  const slots = bot.inventory ? bot.inventory.slots : []
  const agg = {}
  for (const s of slots) if (s) agg[s.name] = (agg[s.name] || 0) + s.count
  let desiredSkin = null
  try { desiredSkin = JSON.parse(fs.readFileSync(path.join(__dirname, 'skin-' + BOT_NAME + '.json'), 'utf8')) } catch {}
  const bedLine = (ownMemoryText.match(/^- 床位：(.+)$/m) || [])[1] || null
  return {
    dataVersion: 'bot-data-v1',
    xpLevel: bot.experience ? bot.experience.level : null,
    xpPoints: bot.experience ? bot.experience.points : null,
    xpProgress: bot.experience ? Math.round(bot.experience.progress * 100) / 100 : null,
    gameMode: bot.game ? bot.game.gameMode : null,
    dimension: bot.game ? bot.game.dimension : null,
    deaths: botDeaths,
    kills: (typeof hostileKills !== 'undefined' ? hostileKills : 0) +
      (typeof creeperKills !== 'undefined' ? creeperKills : 0),
    killsByType,
    task: (typeof currentTaskText !== 'undefined' ? currentTaskText : null),
    taskProgress,
    backpack: Object.entries(agg).sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count })),
    mainInventory: slots.slice(9, 36).map((s, i) => s ? { slot: i + 9, ...slotItem(s) } : null).filter(Boolean),
    hotbar: slots.slice(36, 45).map((s, i) => ({ slot: i + 1, ...(slotItem(s) || { name: null, count: 0 }) })),
    quickBarSlot: (bot.quickBarSlot !== undefined ? bot.quickBarSlot + 1 : null),
    equipment: { head: slotItem(slots[5]), torso: slotItem(slots[6]),
      legs: slotItem(slots[7]), feet: slotItem(slots[8]),
      mainHand: slotItem(bot.heldItem), offHand: slotItem(slots[45]) },
    bed: bedLine,
    spawnPoint: bot.spawnPoint ? { x: bot.spawnPoint.x, y: bot.spawnPoint.y, z: bot.spawnPoint.z } : null,
    skin: { accountType: 'offline', auth: 'AuthMe', username: BOT_NAME,
      source: desiredSkin ? 'desired:' + (desiredSkin.target || 'default') : 'default (offline UUID Steve/Alex)',
      desired: desiredSkin }
  }
}
setInterval(() => {
  if (!bot.entity) return
  let goal = ''
  try { goal = JSON.parse(fs.readFileSync(path.join(__dirname, 'goal.json'), 'utf8')).goal || '' } catch {}
  const st = {
    ts: new Date().toISOString(), online: true, authed,
    pos: { x: Math.round(bot.entity.position.x), y: Math.round(bot.entity.position.y), z: Math.round(bot.entity.position.z) },
    health: Math.round(bot.health * 10) / 10, food: bot.food, timeOfDay: bot.time.timeOfDay,
    busy: busyTask, goal, holeGuardStops, taskThreads: RULES.taskThreadsPerBot || 3, rulesVersion: RULES.version, memoryLoaded,
    creeperRule: 'hit-run-v1', creeperKills, creeperHits,
    combatRule: 'proactive-hostile-v2', hostileKills, bowReady: hasBowArrows(),
    houseRebuild: 'digcells-v2',
    automation: (typeof autoStats !== 'undefined' ? autoStats : null),
    inventory: invSummary(), keyInventory: keyInv(),
    held: bot.heldItem?.name || null,
    slots: bot.inventory.slots.map((s, i) => s ? `${i}:${s.name}x${s.count}` : null).filter(Boolean).join(' '),
    ...botDataSnapshot()
  }
  try { fs.writeFileSync(path.join(__dirname, 'status.json'), JSON.stringify(st)) } catch {}
}, 10000)

const bot = mineflayer.createBot({
  host: process.env.MC_HOST || '127.0.0.1', port: parseInt(process.env.MC_PORT || '25565'), username: 'MuseBot',
  version: VERSION, auth: 'offline', hideErrors: false
})
bot.loadPlugin(pathfinder)
// mineflayer-pvp not loaded: its residual target kept resetting pathfinder
// goals ("goal changed"); self-defense is manual (fightNearby).

let authed = false
let stage = 'connect'

bot.on('login', () => log('LOGIN ok, version', bot.version))
bot.on('spawn', () => {
  log('SPAWN pos', bot.entity.position, 'health', bot.health, 'food', bot.food)
  const mcData = require('minecraft-data')(bot.version)
  const mv = new Movements(bot, mcData)
  // Baritone-like tuning (2026-12-20 user order): scaffold, dig through
  // obstacles (never player builds), parkour, sprint, doors, climb,
  // avoid hazards, limited drops. Survival only, no cheats.
  mv.canDig = true; mv.digCost = 8; mv.placeCost = 2
  mv.liquidCost = 20; mv.entityCost = 2
  mv.allow1by1towers = true; mv.allowParkour = false
  mv.allowSprinting = true; mv.canOpenDoors = true
  // hole guard: planned drops max 2 (no pit/cliff drops, no parkour over
  // gaps); deeper descents must detour, stair, scaffold or bridge.
  mv.maxDropDown = 2; mv.infiniteLiquidDropdownDistance = false
  mv.dontCreateFlow = true; mv.dontMineUnderFallingBlock = true
  try {
    // NOTE: pathfinder property is spelled scafoldingBlocks (one f)
    mv.scafoldingBlocks = ['cobblestone', 'dirt', 'grass_block', 'stone', 'oak_planks', 'spruce_planks']
      .map(n => mcData.blocksByName[n]?.id).filter(id => id !== undefined)
    const avoid = ['fire', 'soul_fire', 'lava', 'cactus', 'magma_block', 'sweet_berry_bush',
      'wither_rose', 'powder_snow', 'campfire', 'soul_campfire', 'cobweb']
    for (const n of avoid) if (mcData.blocksByName[n]) mv.blocksToAvoid.add(mcData.blocksByName[n].id)
    const climb = ['ladder', 'vine', 'cave_vines', 'cave_vines_plant', 'twisting_vines',
      'twisting_vines_plant', 'weeping_vines', 'weeping_vines_plant', 'scaffolding']
    for (const n of climb) if (mcData.blocksByName[n]) mv.climbables.add(mcData.blocksByName[n].id)
    // never dig player builds / functional blocks
    const protect = /(_bed|chest|barrel|shulker_box|furnace|smoker|blast_furnace|crafting_table|enchanting_table|anvil|brewing_stand|cauldron|hopper|dropper|dispenser|beacon|respawn_anchor|_door|_trapdoor|_fence_gate|_sign|_planks|glass|_glass_pane|torch|lantern|ladder|bedrock|obsidian|bookshelf|lectern|composter|grindstone|stonecutter|smithing_table|cartography_table|fletching_table|loom|bell|conduit|lodestone|note_block|jukebox|daylight_detector|_button|_pressure_plate|lever|tripwire|redstone|piston|observer|target|_wool|_carpet|_concrete|_terracotta|_bricks|_slab|_stairs|_fence|_wall|sandstone)$/
    for (const b of Object.values(mcData.blocksByName)) if (protect.test(b.name)) mv.blocksCantBreak.add(b.id)
    // home area: no digging through the house / bedhouse at all
    mv.exclusionAreasBreak.push(block => {
      const p = block.position
      const h = RULES.homeAreaNoDig
      return (p.x >= h.xMin && p.x <= h.xMax && p.z >= h.zMin && p.z <= h.zMax && p.y >= h.yMin && p.y <= h.yMax) ? 100 : 0
    })
    mv.exclusionAreasStep.push(holeStepPenalty)
  } catch (e) { log('MOVEMENTS tune err', e.message) }
  bot.pathfinder.setMovements(mv)
  try { bot.pathfinder.thinkTimeout = 2500 } catch {}
  log('MOVEMENTS hole-guard v1 parkour-off maxDrop2 edge-penalty runtime-stop canDig scaffold climb avoid-hazards')
  if (!authed) setTimeout(tryAuth, 1500)
})
bot.on('death', () => { botDeaths++; log('DEATH, respawning, totalDeaths', botDeaths); appendMemory('own', '死亡于 ' + posText() + '，背包保留'); reportChat('我死了，正在重生'); progress(`MuseBot 已死亡，正在重生。死亡位置：${posText()}；背包保留。`); setTimeout(() => bot.respawn(), 1000) })
bot.on('kicked', r => { log('KICKED', JSON.stringify(r)); setTimeout(() => process.exit(0), 500) })
bot.on('error', e => log('ERROR', e.message))
bot.on('end', r => { log('END', r); process.exit(0) })
let lastHealthLog = 0
bot.on('health', () => {
  if (Date.now() - lastHealthLog < 30000) return
  lastHealthLog = Date.now(); log('HEALTH', bot.health, 'FOOD', bot.food)
})

function tryAuth () {
  if (authed) return
  // AuthMe: try login first; if not registered server will prompt register.
  bot.chat(`/login ${password}`)
  log('AUTH sent login')
  setTimeout(() => {
    if (!authed) { bot.chat(`/register ${password} ${password}`); log('AUTH sent register') }
  }, 3000)
}

bot.on('message', (msg) => {
  const t = msg.toString()
  // luke naming this bot: reply current task/pos/gear; unnamed bots stay quiet
  try {
    const num = ('MuseBot'.match(/\d+/) || ['1'])[0]
    const named = new RegExp(`(musebot${num}(?!\\d)|bot\\s*${num}(?!\\d)|${num}\\s*号)`, 'i').test(t)
    if (authed && named && /luke/i.test(t) && !/MuseBot/.test(t.split('>')[0] || '')) {
      const armor = bot.inventory.items().filter(i => /_helmet$|_chestplate$|_leggings$|_boots$/.test(i.name)).length
      replyChat(`我在 ${posText()}，任务 ${currentTaskText}，生命 ${Math.round(bot.health)}，护甲 ${armor} 件，手持 ${bot.heldItem ? bot.heldItem.name : '无'}`)
    }
  } catch {}
  if (/login|register|password|登录|注册/i.test(t)) log('CHAT-AUTH>', t.slice(0, 200))
  if (/successful login|successfully (logged|registered)|logged in!|you are now logged|登录成功|注册成功/i.test(t) && !authed) {
    authed = true; log('AUTHED'); progress(`MuseBot 已进入服务器。位置：${posText()}；生命：${bot.health}；饥饿：${bot.food}。`); setTimeout(main, 2000)
  }
})
// Fallback: if no auth prompt seen in 20s, proceed anyway (maybe already logged in session)
setTimeout(() => { if (!authed && bot.entity) { authed = true; log('AUTH fallback proceed'); main() } }, 25000)

// Skin apply watcher: mineflayer (offline/AuthMe) cannot set its own
// skin; only a server skin plugin (e.g. SkinsRestorer /skin) can.
// Telegram writes skin-<name>.json; applyViaCommand is set only when
// such a plugin jar is present, otherwise desired skin is just recorded.
let lastSkinApplyAt = ''
setInterval(() => {
  if (!authed || !bot.entity) return
  try {
    const d = JSON.parse(fs.readFileSync(path.join(__dirname, 'skin-' + BOT_NAME + '.json'), 'utf8'))
    if (!d.applyViaCommand || !d.requestedAt || d.requestedAt === lastSkinApplyAt) return
    lastSkinApplyAt = d.requestedAt
    if (!d.target || d.target === 'default') bot.chat('/skin clear')
    else if (/^[A-Za-z0-9_]{3,16}$/.test(d.target)) bot.chat('/skin set ' + d.target)
    log('SKIN apply via command target', d.target || 'default')
  } catch {}
}, 15000)

// ---------- PVP self-defense ----------
// CREEPER-RULE-BEGIN (user 2026-12-20 13:36: encounter a creeper -> kill it
// from a distance where we can hit it but it cannot blow us up. Melee is
// hit-and-run only: sprint in, ONE hit at <=2.8, immediately sprint out to
// >=7.5, wait out the fuse at >=6.5, repeat. Bow+arrows: shoot from 8-24,
// never let it close inside 8. Near buildings: lure it clear of the
// protected zone first, never fight it next to a wall. One bot claims a
// creeper (claim file); other bots inside 7 blocks back off instead of
// crowding it. Other hostiles keep the old self-defense rule below.)
const CREEPER = {
  detect: RULES.creeper.detectRange || 16, strike: RULES.creeper.hitRange || 2.8,
  retreat: RULES.creeper.retreatDistance || 7.5, safeWait: RULES.creeper.safeWaitDistance || 6.5, fuseWaitMs: 1700,
  bowMin: 8, bowMax: 24, bowRetreat: 10.5, evade: 7, giveUp: 24,
  claimTtlMs: 20000, fightTimeoutMs: 90000
}
const PROTECTED_ZONES = [
  { label: 'home', x1: -856, x2: -814, z1: -682, z2: -628, cx: -835, cz: -655 },
  { label: 'arena', cx: -815, cz: -600, r: 30 },
  { label: 'iron-farm', cx: -790, cz: -625, r: 16 },
  { label: 'cobble-gen', x1: -829, x2: -809, z1: -640, z2: -628, cx: -819, cz: -634 }
]
function protectedZoneAt (p) {
  return PROTECTED_ZONES.find(z => z.r !== undefined
    ? Math.hypot(p.x - z.cx, p.z - z.cz) <= z.r
    : (p.x >= z.x1 && p.x <= z.x2 && p.z >= z.z1 && p.z <= z.z2)) || null
}
function creeperStrikeReady (dist) { return dist <= CREEPER.strike }
function creeperSafeDist (dist) { return dist >= CREEPER.safeWait }
function creeperRetreatTarget (hasBow) { return hasBow ? CREEPER.bowRetreat : CREEPER.retreat }
// CREEPER-RULE-END
// COMBAT-RULE-BEGIN (user 2026-12-20 13:41: attack hostile mobs on sight,
// bow first when bow+arrows are in inventory; neutral and friendly mobs
// are NOT attacked unless needed: explicit task order, material hunt
// order, or self-defense after that neutral mob hurt this bot. Players
// and bots are never attacked. Unknown mob names default to neutral.)
const HOSTILE_PROACTIVE = ['zombie', 'skeleton', 'spider', 'cave_spider', 'creeper',
  'witch', 'drowned', 'husk', 'stray', 'bogged', 'pillager', 'vindicator', 'evoker',
  'illusioner', 'ravager', 'vex', 'slime', 'magma_cube', 'phantom', 'zombie_villager',
  'guardian', 'elder_guardian', 'blaze', 'ghast', 'wither_skeleton', 'piglin_brute',
  'zoglin', 'silverfish', 'endermite', 'shulker', 'breeze', 'warden', 'wither',
  'ender_dragon', 'creaking']
const NEUTRAL_MOBS = ['enderman', 'wolf', 'piglin', 'zombified_piglin', 'iron_golem',
  'snow_golem', 'bee', 'polar_bear', 'llama', 'trader_llama', 'dolphin', 'fox',
  'goat', 'panda', 'hoglin', 'pufferfish', 'spider_jockey']
const FRIENDLY_MOBS = ['villager', 'wandering_trader', 'cow', 'mooshroom', 'pig',
  'sheep', 'chicken', 'horse', 'donkey', 'mule', 'cat', 'ocelot', 'rabbit',
  'turtle', 'squid', 'glow_squid', 'cod', 'salmon', 'tropical_fish', 'axolotl',
  'frog', 'tadpole', 'allay', 'camel', 'sniffer', 'armadillo', 'bat', 'parrot']
const RANGED_MOBS = ['skeleton', 'stray', 'bogged', 'pillager', 'witch', 'blaze',
  'ghast', 'guardian', 'elder_guardian', 'shulker', 'breeze', 'evoker', 'illusioner']
const FLYING_MOBS = ['phantom', 'ghast', 'blaze', 'vex', 'bee', 'ender_dragon', 'wither']
function classifyMob (name) {
  if (HOSTILE_PROACTIVE.includes(name)) return 'hostile'
  if (NEUTRAL_MOBS.includes(name)) return 'neutral'
  if (FRIENDLY_MOBS.includes(name)) return 'friendly'
  return 'unknown'
}
function shouldProactiveAttack (name) { return classifyMob(name) === 'hostile' }
// Bow band: shoot at 8-24, retreat inside 8, close beyond 24.
function bowDecision (dist, hasBow) {
  if (!hasBow) return 'melee'
  if (dist < 8) return 'retreat'
  if (dist <= 24) return 'shoot'
  return 'close'
}
// COMBAT-RULE-END
const HOSTILE = HOSTILE_PROACTIVE
let fighting = null
let busyTask = false
let cmdRunning = false
let creeperKills = 0
let creeperHits = 0
let hostileKills = 0
let lastCreeperEvadeAt = 0
let lastBowFetchAt = 0
let lastHpSeen = 20
let lastAttacker = null // {id, name, at} neutral mob that hurt this bot
bot.on('health', () => {
  try {
    if (bot.entity && bot.health < lastHpSeen - 0.1) {
      const near = bot.nearestEntity(e => e.type === 'mob' &&
        classifyMob(e.name) === 'neutral' &&
        e.position.distanceTo(bot.entity.position) < 3.5)
      if (near) {
        lastAttacker = { id: near.id, name: near.name, at: Date.now() }
        log('COMBAT neutral attacker', near.name, 'hp', bot.health)
      }
    }
    lastHpSeen = bot.health
  } catch {}
})
// Combat rule (user 2026-12-20 13:41): hostile mobs are attacked on
// sight (bow first, creeper hit-and-run); neutral/friendly are left
// alone unless explicit order or that neutral hurt this bot. Never
// attack players/bots; never chase flying mobs into the air without a
// bow (phantom chase caused flying kicks); low health: retreat + eat.
// Never steal the body from a running build (busyTask: the 3 build
// threads own movement/action mutexes; an idle bot claims the mob).
setInterval(() => {
  if (!authed || !bot.entity || busyTask) return
  if ((bot.food < 14 || bot.health < 14) && bot.food < 20 && !cmdRunning) eatFood().catch(() => {})
  const creeper = bot.nearestEntity(e =>
    e.type === 'mob' && e.name === 'creeper' &&
    e.position.distanceTo(bot.entity.position) < CREEPER.detect &&
    Math.abs(e.position.y - bot.entity.position.y) < 4)
  if (creeper) {
    const cDist = creeper.position.distanceTo(bot.entity.position)
    if (bot.health <= 6 && !cmdRunning) {
      if (fighting) { fighting = null; log('CREEPER flee low health', bot.health) }
      const away = bot.entity.position.plus(bot.entity.position.minus(creeper.position).normalize().scaled(14))
      away.y = bot.entity.position.y
      bot.pathfinder.setGoal(new goals.GoalNear(away.x, away.y, away.z, 2), true)
      eatFood().catch(() => {})
      return
    }
    if (bot.health > 6 && (!cmdRunning || cDist < 6) && !creeperClaimedByOther(creeper)) {
      if (fighting !== creeper.id) {
        fighting = creeper.id
        log('CREEPER engage hit-run dist', cDist.toFixed(1), 'hp', bot.health)
        busyTask = true
        fightCreeper(creeper).catch(e => log('CREEPER err', e.message))
          .finally(() => { busyTask = false; fighting = null })
      }
      return
    }
    // Another bot claimed it (or a cmd owns this bot): do not crowd a
    // creeper that someone else is kiting; back out of blast range.
    if (!cmdRunning && cDist < CREEPER.evade) evadeCreeper(creeper)
    if (cDist < CREEPER.evade) return
  }
  // Proactive hostile engage (creeper handled above). Flying mobs only
  // with a bow, or point-blank when they swoop in.
  const mob = bot.nearestEntity(e => {
    if (e.type !== 'mob' || e.name === 'creeper' || !shouldProactiveAttack(e.name)) return false
    const d = e.position.distanceTo(bot.entity.position)
    if (d >= 16) return false
    if (FLYING_MOBS.includes(e.name)) return hasBowArrows() || d < 5
    return Math.abs(e.position.y - bot.entity.position.y) < 5
  })
  if (mob && bot.health > 6) {
    const mDist = mob.position.distanceTo(bot.entity.position)
    if ((!cmdRunning || mDist < 6) && (!creeperClaimedByOther(mob) || mDist < 5)) {
      if (fighting !== mob.id) {
        fighting = mob.id
        log('COMBAT proactive engage', mob.name, 'dist', mDist.toFixed(1), 'bow', hasBowArrows())
        reportChat(`攻击敌对生物 ${mob.name}`)
        busyTask = true
        fightMob(mob).catch(e => log('COMBAT err', e.message))
          .finally(() => { busyTask = false; fighting = null })
      }
      return
    }
  } else if (mob && bot.health <= 6 && !cmdRunning &&
      mob.position.distanceTo(bot.entity.position) < 8) {
    if (fighting) { fighting = null; log('COMBAT flee low health', bot.health) }
    const away = bot.entity.position.plus(bot.entity.position.minus(mob.position).normalize().scaled(14))
    away.y = bot.entity.position.y
    bot.pathfinder.setGoal(new goals.GoalNear(away.x, away.y, away.z, 2), true)
    eatFood().catch(() => {})
    return
  }
  // Neutral self-defense: only the neutral mob that just hurt this bot.
  if (lastAttacker && Date.now() - lastAttacker.at < 15000 && bot.health > 6 && !cmdRunning) {
    const atk = bot.entities[lastAttacker.id]
    if (atk && atk.position.distanceTo(bot.entity.position) < 16 && fighting !== atk.id) {
      fighting = atk.id
      log('COMBAT neutral self-defense engage', atk.name)
      busyTask = true
      fightMob(atk, { selfDefense: true }).catch(e => log('COMBAT err', e.message))
        .finally(() => { busyTask = false; fighting = null; lastAttacker = null })
      return
    }
    if (!atk) lastAttacker = null
  }
  if (fighting && !busyTask) {
    fighting = null; log('COMBAT target gone/dead, resume task')
  }
  // Idle + no bow/arrows + near home: one bot at a time fetches/crafts
  // bow+arrows (public chest / survival craft, never give), throttled.
  if (!cmdRunning && !hasBowArrows() && Date.now() - lastBowFetchAt > 10 * 60 * 1000 &&
      bot.entity.position.distanceTo({ x: -835, y: bot.entity.position.y, z: -655 }) < 64) {
    lastBowFetchAt = Date.now()
    busyTask = true
    ensureBowArrows().catch(e => log('BOW fetch err', e.message))
      .finally(() => { busyTask = false })
  }
}, 1000)

// Hole guard runtime stop: covers movement the pathfinder did not plan
// (manual push, knockback slide, being pushed while idle). Planned paths
// are trusted (maxDropDown=2 + edge penalty above); when not pathfinding
// and a deep drop (>=4) is right ahead in the velocity direction, stop
// and sneak (sneak edge-protection in physics) instead of walking off.
let lastHoleGuardLog = 0
setInterval(() => {
  try {
    if (!authed || !bot.entity) return
    const v = bot.entity.velocity
    const sp = Math.hypot(v.x, v.z)
    if (sp < 0.04) return
    if (bot.pathfinder && bot.pathfinder.isMoving()) return
    if (!bot.entity.onGround && v.y < -0.35) return
    const feet = bot.blockAt(bot.entity.position)
    if (feet && /water|ladder|vine|scaffolding/.test(feet.name)) return
    const d = holeAheadDrop(v.x / sp, v.z / sp, 0.95)
    if (d >= 4) {
      holeGuardStops++
      bot.clearControlStates()
      bot.setControlState('sneak', true)
      setTimeout(() => { try { bot.setControlState('sneak', false) } catch {} }, 700)
      if (Date.now() - lastHoleGuardLog > 10000) {
        lastHoleGuardLog = Date.now()
        log('HOLE-GUARD stop aheadDrop', d, 'pos', bot.entity.position, 'vel', v.x.toFixed(2), v.z.toFixed(2), 'stops', holeGuardStops)
      }
    }
  } catch {}
}, 150)

async function equipBestWeapon () {
  const mat = n => /netherite/.test(n) ? 6 : /diamond/.test(n) ? 5 : /iron/.test(n) ? 4
    : /stone/.test(n) ? 3 : /golden/.test(n) ? 2 : /wooden/.test(n) ? 1 : 0
  const weapons = bot.inventory.items().filter(i => /_sword$|_axe$/.test(i.name))
    .sort((a, b) => (mat(b.name) - mat(a.name)) ||
      ((/_sword$/.test(b.name) ? 1 : 0) - (/_sword$/.test(a.name) ? 1 : 0)))
  if (weapons[0] && (!bot.heldItem || bot.heldItem.name !== weapons[0].name)) {
    await bot.equip(weapons[0], 'hand')
  }
  return weapons[0] || null
}
async function eatFood () {
  let food = bot.inventory.items().find(i =>
    /bread|apple|cooked_|carrot|baked_potato|berries|melon|cookie|stew|dried_kelp|honey/.test(i.name) &&
    !/rotten|poisonous|pufferfish|golden/.test(i.name))
  if (!food && bot.food < 16) food = bot.inventory.items().find(i => /^(beef|porkchop|chicken|mutton|rabbit|cod|salmon)$/.test(i.name))
  if (food) { await bot.equip(food, 'hand'); await bot.consume(); log('ATE', food.name, 'food now', bot.food) }
  return !!food
}
async function eatUp (target = 16) {
  for (let i = 0; i < 8 && bot.food < target; i++) { if (!await eatFood().catch(() => false)) break }
}

// ---------- survival helpers ----------
const sleep = ms => new Promise(r => setTimeout(r, ms))
// Pathfinding concurrency gate (2026-12-20 architecture): A* in
// mineflayer-pathfinder runs on the bot main thread against live world
// chunks, so it cannot move to worker_threads without serialising the
// world. Equivalent: per-shard semaphore (fleet.js injects the shared
// gate) limits simultaneous goto/A* recompute so tick/keepalive are not
// starved. Queue wait is capped; on timeout proceed anyway (no deadlock).
const pfGate = (typeof global !== 'undefined' && global.__FLEET_PF_GATE) || null
async function rawGoto (pos, range = 2, timeoutMs = 45000) {
  for (let i = 0; i < 8; i++) {
    // Baritone-style stuck detection: no progress for 5s while a path is
    // active -> jump + sidestep once, pathfinder replans from new cell.
    let lastPos = bot.entity.position.clone(); let lastMoveAt = Date.now()
    const watchdog = setInterval(() => {
      try {
        const p = bot.entity.position
        if (p.distanceTo(lastPos) > 0.6) { lastPos = p.clone(); lastMoveAt = Date.now(); return }
        if (Date.now() - lastMoveAt > 5000 && bot.pathfinder.isMoving()) {
          lastMoveAt = Date.now()
          if (typeof autoStats !== 'undefined') autoStats.stuckRecover++
          log('STUCK recover jump+strafe at', posText())
          bot.setControlState('jump', true)
          bot.setControlState(Math.random() < 0.5 ? 'left' : 'right', true)
          setTimeout(() => { try { bot.clearControlStates() } catch {} }, 450)
        }
      } catch {}
    }, 1000)
    try {
      await Promise.race([
        bot.pathfinder.goto(new goals.GoalNear(pos.x, pos.y, pos.z, range)),
        sleep(timeoutMs).then(() => { try { bot.pathfinder.setGoal(null) } catch {} ; throw new Error('goto timeout ' + Math.round(timeoutMs / 1000) + 's') })
      ])
      clearInterval(watchdog)
      return
    } catch (e) {
      clearInterval(watchdog)
      if (!/goal was changed/i.test(e.message) || i === 7) throw e
      await sleep(700)
    }
  }
}
// Indoor routing (2026-12-20 survey): house has no doors; stairs at
// x=-825, z=-664(y76)->-665(y77)->-666(y78)->-667(y79), top exit
// (-825,80,-667); south entrance around (-833,76,-656). Direct GoalNear
// across floors/walls timed out repeatedly, so segment via waypoints.
const HOME_WP = {
  outS: { x: -833, y: 76, z: -655 },
  inS: { x: -831, y: 76, z: -661 },
  mid: { x: -828, y: 76, z: -662 },
  stairBot: { x: -826, y: 76, z: -662 },
  stairTop: { x: -825, y: 80, z: -667 },
  upMid: { x: -829, y: 80, z: -663 }
}
function inHome (p) { return p.x >= -838 && p.x <= -820 && p.z >= -672 && p.z <= -650 && p.y >= 70 && p.y <= 86 }
async function gotoNear (pos, range = 2) {
  let release = null
  if (pfGate) { try { release = await pfGate.acquire(90000) } catch {} }
  try {
    const cur = bot.entity.position
    const dist = Math.hypot(pos.x - cur.x, pos.y - cur.y, pos.z - cur.z)
    if (dist <= range + 0.5) return
    const route = []
    // near same-floor targets (chest/table interaction) go direct; waypoint
    // routing only for floor changes or longer indoor crossings
    if (inHome(cur) && inHome(pos) && (dist > 14 || (cur.y >= 79) !== (pos.y >= 79))) {
      const curUp = cur.y >= 79; const tgtUp = pos.y >= 79
      const curOut = cur.x < -834 || cur.z > -657
      const tgtOut = pos.x < -834 || pos.z > -657
      if (curUp && !tgtUp) route.push(HOME_WP.stairTop, HOME_WP.stairBot, HOME_WP.mid)
      else if (!curUp && tgtUp) {
        if (curOut) route.push(HOME_WP.outS, HOME_WP.inS)
        route.push(HOME_WP.mid, HOME_WP.stairBot, HOME_WP.stairTop, HOME_WP.upMid)
      } else if (!curUp && curOut !== tgtOut) {
        if (curOut) route.push(HOME_WP.outS, HOME_WP.inS, HOME_WP.mid)
        else route.push(HOME_WP.mid, HOME_WP.inS, HOME_WP.outS)
      } else if (curUp && tgtUp && dist > 10) route.push(HOME_WP.upMid)
      // drop waypoints already passed / too close
      const wps = route.filter(w => Math.hypot(w.x - cur.x, w.y - cur.y, w.z - cur.z) > 2.5 &&
        Math.hypot(w.x - pos.x, w.y - pos.y, w.z - pos.z) > range)
      for (const w of wps) {
        log('GOTO waypoint', w.x, w.y, w.z, '->', pos.x, pos.y, pos.z)
        try { await rawGoto(w, 1, 30000) } catch (e) { log('GOTO waypoint err', e.message, 'continue') }
      }
    }
    // Baritone-style long-distance segmentation (2026-12-20): split >64
    // block trips into ~48-block legs (A* thinkTimeout stays bounded,
    // replan each leg from live position), eat between legs.
    if (dist > 64) {
      const legs = Math.ceil(dist / 48)
      for (let i = 1; i < legs; i++) {
        const p0 = bot.entity.position
        const t = 48 / Math.max(1, Math.hypot(pos.x - p0.x, pos.z - p0.z))
        const wp = { x: Math.round(p0.x + (pos.x - p0.x) * t), y: Math.round(p0.y + (pos.y - p0.y) * t), z: Math.round(p0.z + (pos.z - p0.z) * t) }
        log('GOTO leg', i, '/', legs, 'wp', wp.x, wp.y, wp.z, '->', pos.x, pos.y, pos.z)
        try { await rawGoto(wp, 3, 120000) } catch (e) { log('GOTO leg err', e.message, 'continue') }
        await eatUp(16).catch(() => {})
      }
    }
    try {
      await rawGoto(pos, range, dist < 20 ? 30000 : dist > 64 ? 120000 : 45000)
    } catch (e) {
      // one retry with looser range after a short settle (door/stair lip)
      if (/timeout|no path/i.test(e.message)) {
        log('GOTO retry looser', e.message, 'pos', bot.entity.position)
        await sleep(800)
        await rawGoto(pos, range + 1, 30000)
      } else throw e
    }
  } finally { if (release) release() }
}
function invSummary () {
  return bot.inventory.items().map(i => `${i.name}x${i.count}`).join(' ') || '(empty)'
}
async function equipGear () {
  const rank = n => n.startsWith('netherite') ? 5 : n.startsWith('diamond') ? 4 : n.startsWith('iron') ? 3 : n.startsWith('chainmail') ? 2 : n.startsWith('golden') ? 1 : 0
  const slots = [['head', /_helmet$/], ['torso', /_chestplate$/], ['legs', /_leggings$/], ['feet', /_boots$/]]
  const worn = []
  for (const [dest, re] of slots) {
    const item = bot.inventory.items().filter(i => re.test(i.name)).sort((a, b) => rank(b.name) - rank(a.name))[0]
    if (item) { try { await bot.equip(item, dest); worn.push(item.name) } catch (e) { log('GEAR equip err', item.name, e.message) } }
  }
  const shield = bot.inventory.items().find(i => i.name === 'shield')
  if (shield) { try { await bot.equip(shield, 'off-hand'); worn.push('shield') } catch {} }
  await equipBestWeapon().catch(() => {})
  const held = bot.heldItem ? bot.heldItem.name : 'none'
  log('GEAR worn', worn.join(',') || 'none', 'armorPieces', worn.filter(w => w !== 'shield').length, 'shield', !!shield, 'weapon', held, 'inv:', invSummary())
  return worn
}
async function tossItem (itemName) {
  const item = bot.inventory.items().find(i => i.name === itemName)
  if (!item) { log('TOSS no', itemName, 'inv:', invSummary()); return }
  try { await bot.equip(item, 'hand') } catch {}
  await bot.tossStack(item)
  log('TOSS done', itemName, 'x', item.count, 'pos', bot.entity.position)
}
// Public chest rule (2026-12-20 user): unlocked chest (no BlockLocker lock
// sign adjacent) is public; locked chest never touched. Takes are logged.
function chestLocked (pos) {
  for (const d of [[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[0,1,0]]) {
    const b = bot.blockAt(pos.offset(d[0], d[1], d[2]))
    if (b && /sign/.test(b.name)) {
      const txt = JSON.stringify(b.entity || b).toLowerCase()
      if (/lock|private|locked/.test(txt)) return true
    }
  }
  return false
}
// Perf (2026-12-20 diag): openChest on a locked chest blocks 20s
// (windowOpen timeout); 117 such timeouts in 74min = ~39 bot-minutes.
// Cache chest verdicts, race open with 3s, try known-public first.
const chestCache = new Map() // key -> {locked, at}
function chestKey (pos) { return pos.x + ',' + pos.y + ',' + pos.z }
async function openChestFast (pos) {
  const win = await Promise.race([
    bot.openChest(bot.blockAt(pos)),
    sleep(3000).then(() => { throw new Error('openChest timeout 3s (locked?)') })
  ])
  chestCache.set(chestKey(pos), { locked: false, at: Date.now() })
  return win
}
function chestCandidates () {
  const chests = bot.findBlocks({ matching: b => /^(chest|barrel)$/.test(b.name), maxDistance: 32, count: 20 })
  const now = Date.now()
  return chests
    .filter(pos => {
      const c = chestCache.get(chestKey(pos))
      if (c && c.locked && now - c.at < 10 * 60 * 1000) return false
      return true
    })
    .sort((a, b) => {
      const ca = chestCache.get(chestKey(a)); const cb = chestCache.get(chestKey(b))
      const pa = ca && !ca.locked ? 0 : 1; const pb = cb && !cb.locked ? 0 : 1
      if (pa !== pb) return pa - pb
      return a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position)
    })
}
function markChestLocked (pos) { chestCache.set(chestKey(pos), { locked: true, at: Date.now() }) }
async function scanChests () {
  const chests = chestCandidates()
  for (const pos of chests) {
    const locked = chestLocked(pos)
    let contents = 'locked-skip'
    if (!locked) {
      try {
        await gotoNear(pos, 2)
        const win = await openChestFast(pos)
        contents = win.containerItems().map(i => `${i.name}x${i.count}`).join(' ') || '(empty)'
        win.close()
      } catch (e) { markChestLocked(pos); contents = 'err ' + e.message }
    } else markChestLocked(pos)
    log('CHESTSCAN', pos.x, pos.y, pos.z, 'locked', locked, contents)
    progress(`MuseBot 公共箱清点 ${pos.x},${pos.y},${pos.z} 上锁=${locked} 内容：${contents}`)
  }
  log('CHESTSCAN done', chests.length)
}
async function takeChest (itemName, count) {
  const chests = chestCandidates()
  let taken = 0
  for (const pos of chests) {
    if (taken >= count) break
    if (chestLocked(pos)) { markChestLocked(pos); log('TAKECHEST skip locked', pos); continue }
    try {
      await gotoNear(pos, 2)
      const win = await openChestFast(pos)
      const item = win.containerItems().find(i => i.name === itemName)
      if (item) {
        const n = Math.min(count - taken, item.count)
        await win.withdraw(item.type, null, n)
        taken += n
        log('TAKECHEST', itemName, 'x', n, 'from', pos.x, pos.y, pos.z)
        progress(`MuseBot 从公共箱 ${pos.x},${pos.y},${pos.z} 取 ${itemName} x${n}（记账）`)
      }
      win.close()
    } catch (e) { markChestLocked(pos); log('TAKECHEST err', e.message) }
  }
  log('TAKECHEST done', itemName, taken, '/', count)
  return taken
}
// Deposit into an unlocked public chest (gear factory: home bots craft
// diamond sets for returning bots, 2026-12-20 user order).
async function putChest (itemName, count) {
  const chests = chestCandidates()
  let put = 0
  for (const pos of chests) {
    if (put >= count) break
    if (chestLocked(pos)) { markChestLocked(pos); log('PUTCHEST skip locked', pos); continue }
    try {
      await gotoNear(pos, 2)
      const win = await openChestFast(pos)
      const item = bot.inventory.items().find(i => i.name === itemName)
      if (item) {
        const n = Math.min(count - put, item.count)
        await win.deposit(item.type, null, n)
        put += n
        log('PUTCHEST', itemName, 'x', n, 'to', pos.x, pos.y, pos.z)
        progress(`MuseBot 向公共箱 ${pos.x},${pos.y},${pos.z} 放 ${itemName} x${n}（记账）`)
      }
      win.close()
    } catch (e) { markChestLocked(pos); log('PUTCHEST err', e.message) }
  }
  log('PUTCHEST done', itemName, put, '/', count)
  return put
}
async function chopLogs (want = 8) {
  let got = 0
  for (let tries = 0; tries < 30 && got < want; tries++) {
    const logBlock = bot.findBlock({
      matching: b => /_log$/.test(b.name), maxDistance: 64
    })
    if (!logBlock) { log('CHOP no tree in 64'); break }
    try {
      await gotoNear(logBlock.position, 2)
      await equipBestToolFor(logBlock.name)
      // dig column upward
      let p = logBlock.position
      for (let i = 0; i < 6; i++) {
        const b = bot.blockAt(p)
        if (b && /_log$/.test(b.name)) {
          if (bot.canDigBlock(b)) { await bot.dig(b); got++; log('CHOP log total', got) } else log('CHOP log out of reach', p.x, p.y, p.z, 'bot', posText())
        }
        p = p.offset(0, 1, 0)
      }
      await sleep(600) // pick up drops
      const drops = Object.values(bot.entities).filter(e =>
        e.name === 'item' && e.position.distanceTo(bot.entity.position) < 8)
      for (const d of drops) { try { await gotoNear(d.position, 1) } catch {} }
    } catch (e) { log('CHOP err', e.message); await sleep(1000) }
  }
  log('CHOP done, inv:', invSummary())
  return got
}
async function craft (itemName, count = 1) {
  const mcData = require('minecraft-data')(bot.version)
  const item = mcData.itemsByName[itemName]
  if (!item) throw new Error('unknown item ' + itemName)
  // Perf diag: 127 'no recipe' retries, mostly missing sticks / table
  // out of 4-block range. Auto-craft sticks from planks/logs, walk to table.
  if (/_(pickaxe|sword|axe|shovel|hoe)$/.test(itemName) &&
      !bot.inventory.items().some(i => i.name === 'stick' && i.count >= 2)) {
    const plank = bot.inventory.items().find(i => /_planks$/.test(i.name))
    const logItem = bot.inventory.items().find(i => /_log$/.test(i.name))
    if (!plank && logItem) await craft(logItem.name.replace('_log', '_planks'), 1).catch(() => {})
    if (bot.inventory.items().some(i => /_planks$/.test(i.name))) { await craft('stick', 1).catch(() => {}); await sleep(600) }
  }
  let table = bot.findBlock({ matching: mcData.blocksByName.crafting_table.id, maxDistance: 4 })
  if (!table) {
    const far = bot.findBlock({ matching: mcData.blocksByName.crafting_table.id, maxDistance: 24 })
    if (far) { try { await gotoNear(far.position, 2); table = bot.blockAt(far.position) } catch {} }
  }
  const recipes = bot.recipesFor(item.id, null, 1, table)
  log('CRAFT-DEBUG', itemName, 'id', item.id, 'recipes', recipes.length,
    recipes.map(r => JSON.stringify(r.result)).join(';'))
  if (!recipes.length) throw new Error('no recipe for ' + itemName)
  await bot.craft(recipes[0], count, table)
  log('CRAFT', itemName, 'x', count, 'inv:', invSummary())
}
async function placeBlockNear (itemName) {
  const item = bot.inventory.items().find(i => i.name === itemName)
  if (!item) throw new Error('no ' + itemName)
  await bot.equip(item, 'hand')
  const ref = bot.blockAt(bot.entity.position.offset(1, -1, 0))
  await bot.placeBlock(ref, require('vec3')(0, 1, 0))
  log('PLACED', itemName)
}

async function main () {
  if (stage !== 'connect') return
  stage = 'main'
  log('MAIN start pos', bot.entity.position, 'inv:', invSummary())
  if (bot.inventory.items().length > 0) { log('MAIN skip stage1, guard mode'); watchCmdFile(); return }
  try {
    // Stage 1: movement test - walk 5 blocks
    const p0 = bot.entity.position.clone()
    await gotoNear(p0.offset(5, 0, 0), 1)
    log('MOVE ok, now', bot.entity.position)
    // Stage 2: chop wood
    const logs = await chopLogs(10)
    if (logs > 0) {
      const logItem = bot.inventory.items().find(i => /_log$/.test(i.name))
      const plankName = logItem.name.replace('_log', '_planks')
      await craft(plankName, 4)
      await craft('stick', 2)
      await craft('crafting_table', 1)
      await placeBlockNear('crafting_table')
      await craft('wooden_pickaxe', 1)
      await craft('wooden_sword', 1)
      log('TOOLS done, inv:', invSummary())
    }
    log('STAGE1 complete pos', bot.entity.position, 'health', bot.health, 'food', bot.food)
    log('IDLE guard mode: PVP self-defense active, awaiting further orders via file cmd.json')
    watchCmdFile()
  } catch (e) {
    log('MAIN err', e.message)
    watchCmdFile()
  }
}

// ---------- automation pack v1 (2026-12-20 user order) ----------
// Ideas studied on the VM from Wurst7 (GPL-3.0, Wurst-Imperium) and
// Baritone (LGPL-3.0, cabaletta) official repos; NO code copied, the
// cheat clients themselves are never installed on the user PC. Logic
// rewritten in JS for mineflayer: Baritone-style cost movement +
// stuck replan, Wurst-style AutoTool/AutoArmor/AutoEat/AutoFish/
// AutoFarm/VeinMiner/Follow equivalents, survival rules unchanged.
let autoStats = { fish: 0, farm: 0, vein: 0, follow: 0, stuckRecover: 0 }
async function followEntity (name, seconds = 120) {
  const target = Object.values(bot.entities).find(e => e.username === name || e.name === name)
  if (!target) { log('FOLLOW no entity', name); return false }
  log('FOLLOW', name, seconds, 's')
  try { bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true) } catch (e) { log('FOLLOW err', e.message); return false }
  const until = Date.now() + seconds * 1000
  while (Date.now() < until && bot.entities[target.id]) await sleep(1000)
  try { bot.pathfinder.setGoal(null) } catch {}
  autoStats.follow++
  log('FOLLOW done', name, posText())
  return true
}
async function autoFish (seconds = 180) {
  const rod = bot.inventory.items().find(i => i.name === 'fishing_rod')
  if (!rod) { log('AUTOFISH no fishing_rod'); return 0 }
  const water = bot.findBlock({ matching: b => b.name === 'water', maxDistance: 16 })
  if (!water) { log('AUTOFISH no water near'); return 0 }
  await gotoNear(water.position, 3).catch(() => {})
  await bot.equip(rod, 'hand')
  await bot.lookAt(water.position.offset(0.5, 0.5, 0.5))
  const until = Date.now() + seconds * 1000
  let caught = 0
  while (Date.now() < until) {
    try {
      await Promise.race([bot.fish(), sleep(45000).then(() => { throw new Error('fish timeout') })])
      caught++; autoStats.fish++
      log('AUTOFISH caught', caught)
      await collectDrops(6).catch(() => {})
      const r2 = bot.inventory.items().find(i => i.name === 'fishing_rod')
      if (!r2) break
      await bot.equip(r2, 'hand')
    } catch (e) { log('AUTOFISH cycle err', e.message); await sleep(1500) }
  }
  log('AUTOFISH done caught', caught)
  return caught
}
const CROP_SEED = { wheat: 'wheat_seeds', carrots: 'carrot', potatoes: 'potato', beetroots: 'beetroot_seeds', nether_wart: 'nether_wart' }
async function autoFarm (radius = 16) {
  const crops = bot.findBlocks({
    matching: b => CROP_SEED[b.name] && b._properties && Number(b._properties.age) >= (b.name === 'beetroots' || b.name === 'nether_wart' ? 3 : 7),
    maxDistance: radius, count: 64
  })
  let done = 0
  for (const pos of crops) {
    try {
      if (!await digBlockVerified(pos, 'AUTOFARM')) continue
      done++; autoStats.farm++
      const seedName = CROP_SEED[bot.blockAt(pos)?.name] || null
      const seed = bot.inventory.items().find(i => Object.values(CROP_SEED).includes(i.name))
      const below = bot.blockAt(pos.offset(0, -1, 0))
      if (seed && below && /farmland|soul_sand/.test(below.name)) {
        await bot.equip(seed, 'hand')
        await bot.placeBlock(below, { x: 0, y: 1, z: 0 }).catch(() => {})
      }
    } catch (e) { log('AUTOFARM err', e.message) }
  }
  await collectDrops(10).catch(() => {})
  log('AUTOFARM done harvested', done, 'of', crops.length)
  return done
}
async function veinMine (name, cap = 32) {
  const start = bot.findBlock({ matching: b => b.name === name, maxDistance: 32 })
  if (!start) { log('VEIN none', name); return 0 }
  const Vec3 = require('vec3')
  const seen = new Set(); const queue = [start.position]; const vein = []
  while (queue.length && vein.length < cap) {
    const p = queue.shift(); const k = `${p.x},${p.y},${p.z}`
    if (seen.has(k)) continue; seen.add(k)
    const b = bot.blockAt(p)
    if (!b || b.name !== name) continue
    vein.push(p)
    for (const d of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1],[1,1,0],[-1,1,0],[1,-1,0],[-1,-1,0],[0,1,1],[0,1,-1],[0,-1,1],[0,-1,-1]])
      queue.push(new Vec3(p.x + d[0], p.y + d[1], p.z + d[2]))
  }
  let got = 0
  for (const p of vein) {
    const h = RULES.homeAreaNoDig
    if (p.x >= h.xMin && p.x <= h.xMax && p.z >= h.zMin && p.z <= h.zMax) continue
    try { if (await digBlockVerified(p, 'VEIN')) { got++; autoStats.vein++ } } catch (e) { log('VEIN err', e.message) }
  }
  await collectDrops(8).catch(() => {})
  log('VEIN done', name, got, '/', vein.length)
  return got
}
async function tidyToChest () {
  const keep = /_sword$|_pickaxe$|_axe$|_shovel$|bow|arrow|_helmet$|_chestplate$|_leggings$|_boots$|shield|bread|cooked_|apple|bucket|_bed$|fishing_rod|torch/
  const names = [...new Set(bot.inventory.items().filter(i => !keep.test(i.name)).map(i => i.name))]
  let moved = 0
  for (const n of names) {
    const it = bot.inventory.items().find(i => i.name === n)
    if (it) { await putChest(n, it.count).catch(() => {}); moved++ }
  }
  log('TIDY deposited kinds', moved)
  return moved
}
// idle AutoArmor: equip best armor found in inventory (Wurst idea)
setInterval(() => {
  if (!authed || !bot.entity || busyTask || cmdRunning) return
  const worn = new Set(bot.inventory.slots.slice(5, 9).filter(Boolean).map(i => i.name))
  const better = bot.inventory.items().some(i => /_helmet$|_chestplate$|_leggings$|_boots$/.test(i.name) && !worn.has(i.name))
  if (better) equipGear().catch(() => {})
}, 30000)

// command file interface: write {"cmd":"goto","x":..,"y":..,"z":..} etc.
let pendingCmd = null
const cmdQueue = [] // perf diag: single pending slot overwrote queued cmds (103 queued)
async function execStep (c) {
  if (c.cmd === 'goto') { await gotoNear({ x: c.x, y: c.y, z: c.z }, c.range !== undefined ? c.range : 2); log('CMD goto done', bot.entity.position) }
  else if (c.cmd === 'placeat') await placeAt(c.item, c.x, c.y, c.z, c.stand)
  else if (c.cmd === 'buildcells') await buildCells(c.item, c.cells)
  else if (c.cmd === 'digcells') await digCells(c.cells)
  else if (c.cmd === 'sleep') await sleepBed(c.x, c.y, c.z)
  else if (c.cmd === 'craft') await craft(c.item, c.count || 1)
  else if (c.cmd === 'craftbed') await craftBedManual()
  else if (c.cmd === 'chop') await chopLogs(c.count || 10)
  else if (c.cmd === 'hunt') await hunt(c.animal || 'sheep', c.count || 3)
  else if (c.cmd === 'attack') await attackNamedMob(c.name)
  else if (c.cmd === 'ensurebow') await ensureBowArrows()
  else if (c.cmd === 'eat') await eatFood()
  else if (c.cmd === 'equipgear') await equipGear()
  else if (c.cmd === 'tossitem') await tossItem(c.item)
  else if (c.cmd === 'scanchests') await scanChests()
  else if (c.cmd === 'takechest') await takeChest(c.item, c.count || 1)
  else if (c.cmd === 'putchest') await putChest(c.item, c.count || 1)
  else if (c.cmd === 'collect') await collectDrops(c.radius || 12)
  else if (c.cmd === 'smelt') await smelt(c.item, c.count || 1)
  else if (c.cmd === 'mineblock') await mineBlockCmd(c.name, c.count || 8)
  else if (c.cmd === 'digat') await digAt(c.x, c.y, c.z)
  else if (c.cmd === 'craftmanual') await craftManual(c.item)
  else if (c.cmd === 'status') log('STATUS pos', bot.entity.position, 'health', bot.health, 'food', bot.food, 'inv:', invSummary())
  else if (c.cmd === 'travel') { busyTask = true; try { await travelTo(c.x, c.z, c.label || '') } finally { busyTask = false } }
  else if (c.cmd === 'fillbucket') await fillBucket(c.fluid || 'water')
  else if (c.cmd === 'pourbucket') await pourBucket(c.x, c.y, c.z)
  else if (c.cmd === 'findblock') findBlocksCmd(c.names || [], c.radius || 48)
  else if (c.cmd === 'follow') await followEntity(c.name, c.seconds || 120)
  else if (c.cmd === 'autofish') await autoFish(c.seconds || 180)
  else if (c.cmd === 'autofarm') await autoFarm(c.radius || 16)
  else if (c.cmd === 'veinmine') await veinMine(c.name, c.count || 32)
  else if (c.cmd === 'tidy') await tidyToChest()
  else throw new Error('seq step unsupported ' + c.cmd)
  log('SEQ step done', c.cmd, bot.entity.position)
}
function watchCmdFile () {
  const cmdFile = path.join(__dirname, 'cmd.json')
  setInterval(async () => {
    let c = null
    if (cmdQueue.length && !cmdRunning) { c = cmdQueue.shift() } else {
      let raw
      try { raw = fs.readFileSync(cmdFile, 'utf8') } catch { return }
      if (!raw.trim()) return
      fs.writeFileSync(cmdFile, '')
      try { c = JSON.parse(raw) } catch { return }
      if (cmdRunning) {
        // seq (coordinator) jumps queue; cap 5, drop oldest non-seq
        if (c.cmd === 'seq') cmdQueue.unshift(c); else cmdQueue.push(c)
        while (cmdQueue.length > 5) cmdQueue.splice(cmdQueue.findIndex(q => q.cmd !== 'seq'), 1)
        log('CMD queued while busy depth', cmdQueue.length, JSON.stringify(c).slice(0, 120)); return
      }
    }
    log('CMD', JSON.stringify(c))
    cmdRunning = true
    try {
      if (c.cmd === 'seq') { chatQuiet = !!c.quiet; if (c.startAt && c.startAt > Date.now()) { log('PLANSTART wait until', c.startAt); await sleep(Math.min(120000, c.startAt - Date.now())); log('PLANSTART go') } currentTaskText = (c.steps || []).map(s => s.cmd).join('>'); reportChat(`开始任务 ${currentTaskText}`); for (const step of (c.steps || [])) { try { await execStep(step) } catch (e) { log('SEQ step err continue', step.cmd, e.message); reportChat(`卡住 ${step.cmd}: ${e.message}`.slice(0, 80)) } } log('SEQ all done', bot.entity.position); appendMemory('own', '任务完成 ' + currentTaskText + ' @ ' + posText()); currentTaskText = '待命'; reportChat(`任务完成，位置 ${posText()}`); chatQuiet = false }
      else if (c.cmd === 'goto') { await gotoNear({ x: c.x, y: c.y, z: c.z }, c.range !== undefined ? c.range : 2); log('CMD goto done', bot.entity.position) }
      else if (c.cmd === 'chop') await chopLogs(c.count || 10)
      else if (c.cmd === 'craft') await craft(c.item, c.count || 1)
      else if (c.cmd === 'status') log('STATUS pos', bot.entity.position, 'health', bot.health, 'food', bot.food, 'inv:', invSummary())
      else if (c.cmd === 'place') await placeBlockNear(c.item)
      else if (c.cmd === 'tools') {
        if (!c.skipChop) await chopLogs(16)
        const logItem = bot.inventory.items().find(i => /_log$/.test(i.name))
        if (logItem) await craft(logItem.name.replace('_log', '_planks'), 8)
        await sleep(1500)
        await craft('stick', 4); await sleep(1500)
        await craft('crafting_table', 1); await sleep(1500)
        await placeBlockNear('crafting_table'); await sleep(1000)
        await craft('wooden_pickaxe', 1); await sleep(1500)
        await craft('wooden_sword', 1); await sleep(1500)
        log('TOOLS done inv:', invSummary(), 'pos', bot.entity.position)
      }
      else if (c.cmd === 'scan') {
        const p = bot.entity.position
        for (let dy = -2; dy <= 2; dy++) {
          const row = []
          for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
            const b = bot.blockAt(p.offset(dx, dy, dz))
            if (b && b.name !== 'air') row.push(`${dx},${dy},${dz}:${b.name}`)
          }
          log('SCAN dy', dy, row.join(' '))
        }
        log('SCAN entities', Object.values(bot.entities).map(e => `${e.name}@${e.position.distanceTo(p).toFixed(1)}`).join(' '))
      }
      else if (c.cmd === 'mine') {
        const pick = bot.inventory.items().find(i => /pickaxe/.test(i.name))
        if (pick) await bot.equip(pick, 'hand')
        let got = 0
        const failedMine = new Set()
        for (let t = 0; t < 40 && got < (c.count || 20); t++) {
          const found = bot.findBlocks({ matching: x => ['stone', 'cobblestone', 'andesite', 'diorite', 'granite'].includes(x.name), maxDistance: 32, count: 16 })
            .filter(p => !failedMine.has(`${p.x},${p.y},${p.z}`))
          if (!found.length) { log('MINE no stone reachable'); break }
          found.sort((a, b2) => a.distanceTo(bot.entity.position) - b2.distanceTo(bot.entity.position))
          try { if (await digBlockVerified(found[0], 'MINE')) { got++; log('MINE total', got) } else failedMine.add(`${found[0].x},${found[0].y},${found[0].z}`) } catch (e) { log('MINE err', e.message); failedMine.add(`${found[0].x},${found[0].y},${found[0].z}`) }
        }
        await sleep(800); log('MINE done inv:', invSummary())
      }
      else if (c.cmd === 'hunt') await hunt(c.animal || 'sheep', c.count || 3)
      else if (c.cmd === 'attack') await attackNamedMob(c.name)
      else if (c.cmd === 'ensurebow') await ensureBowArrows()
      else if (c.cmd === 'scanwide') scanWide(c.radius || 16)
      else if (c.cmd === 'placeat') await placeAt(c.item, c.x, c.y, c.z, c.stand)
      else if (c.cmd === 'buildcells') await buildCells(c.item, c.cells)
      else if (c.cmd === 'digcells') await digCells(c.cells)
      else if (c.cmd === 'craftbed') await craftBedManual()
      else if (c.cmd === 'craftmanual') await craftManual(c.item)
      else if (c.cmd === 'sleep') await sleepBed(c.x, c.y, c.z)
      else if (c.cmd === 'eat') await eatFood()
      else if (c.cmd === 'collect') await collectDrops(c.radius || 12)
      else if (c.cmd === 'goal') { fs.writeFileSync(path.join(__dirname, 'goal.json'), JSON.stringify({ goal: c.goal, id: Date.now() })); log('GOAL set', c.goal) }
      else if (c.cmd === 'travel') { busyTask = true; try { await travelTo(c.x, c.z, c.label || '') } finally { busyTask = false } }
      else if (c.cmd === 'takebed') { busyTask = true; try { await takeBed() } finally { busyTask = false } }
      else if (c.cmd === 'villagescan') villageScan()
      else if (c.cmd === 'digat') await digAt(c.x, c.y, c.z)
      else if (c.cmd === 'getstone') { busyTask = true; try { await getStone(c.count || 32) } finally { busyTask = false } }
      else if (c.cmd === 'ensuretable') await ensureTable()
      else if (c.cmd === 'smelt') { busyTask = true; try { await smelt(c.item, c.count || 1) } finally { busyTask = false } }
      else if (c.cmd === 'fillbucket') { busyTask = true; try { await fillBucket(c.fluid || 'water') } finally { busyTask = false } }
      else if (c.cmd === 'pourbucket') await pourBucket(c.x, c.y, c.z)
      else if (c.cmd === 'buildgen') { busyTask = true; try { await buildGen(c.x, c.y, c.z) } finally { busyTask = false } }
      else if (c.cmd === 'minegen') { busyTask = true; try { await mineGen(c.x, c.y, c.z, c.count || 16) } finally { busyTask = false } }
      else if (c.cmd === 'pillar') { busyTask = true; try { await pillarUp(c.count || 10) } finally { busyTask = false } }
      else if (c.cmd === 'findblock') findBlocksCmd(c.names || [], c.radius || 48)
      else if (c.cmd === 'mineblock') { busyTask = true; try { await mineBlockCmd(c.name, c.count || 8) } finally { busyTask = false } }
      else if (c.cmd === 'follow') { busyTask = true; try { await followEntity(c.name, c.seconds || 120) } finally { busyTask = false } }
      else if (c.cmd === 'autofish') { busyTask = true; try { await autoFish(c.seconds || 180) } finally { busyTask = false } }
      else if (c.cmd === 'autofarm') { busyTask = true; try { await autoFarm(c.radius || 16) } finally { busyTask = false } }
      else if (c.cmd === 'veinmine') { busyTask = true; try { await veinMine(c.name, c.count || 32) } finally { busyTask = false } }
      else if (c.cmd === 'tidy') { busyTask = true; try { await tidyToChest() } finally { busyTask = false } }
      else if (c.cmd === 'chat') bot.chat(c.text)
      else if (c.cmd === 'quit') { appendMemory('own', '收到 quit，下线 @ ' + posText()); bot.quit(); }
    } catch (e) { log('CMD err', e.message) }
    cmdRunning = false
  }, 500)
}

// ---------- hunt / bed / scan ----------
async function collectDrops (radius = 12) {
  const drops = Object.values(bot.entities).filter(e => e.name === 'item' && e.position.distanceTo(bot.entity.position) < radius)
  for (const d of drops) { try { await gotoNear(d.position, 0) } catch {} await sleep(300) }
  log('COLLECT inv:', invSummary())
}
async function hunt (animal = 'sheep', want = 3) {
  let killed = 0
  for (let t = 0; t < 14 && killed < want; t++) {
    if (bot.time.timeOfDay > 12000 && bot.time.timeOfDay < 23500) { log('HUNT abort night'); await sleep(5000); break }
    const targets = animal === 'food' ? ['cow', 'pig', 'chicken', 'sheep', 'rabbit'] : [animal]
    const mob = bot.nearestEntity(e => targets.includes(e.name) && e.position.distanceTo(bot.entity.position) < 64)
    if (!mob) { log('HUNT no', animal, 'in 64, wandering'); const p = bot.entity.position; bot.pathfinder.setGoal(new goals.GoalNear(p.x + ((Math.random() * 80 - 40) | 0), p.y, p.z + ((Math.random() * 80 - 40) | 0), 2)); await sleep(9000); bot.pathfinder.setGoal(null); continue }
    log('HUNT target', mob.name, 'dist', mob.position.distanceTo(bot.entity.position).toFixed(1))
    await equipBestWeapon()
    try {
      await gotoNear(mob.position, 2)
      for (let i = 0; i < 12 && bot.entities[mob.id]; i++) {
        const m = bot.entities[mob.id]; if (!m) break
        await bot.lookAt(m.position.offset(0, m.height * 0.8, 0))
        bot.attack(m); await sleep(650)
        if (m.position.distanceTo(bot.entity.position) > 3) { try { await gotoNear(m.position, 2) } catch {} }
      }
      if (!bot.entities[mob.id]) { killed++; log('HUNT killed', killed) }
    } catch (e) { log('HUNT err', e.message) }
    await sleep(800); await collectDrops(10)
  }
  log('HUNT done killed', killed, 'inv:', invSummary(), 'pos', bot.entity.position)
  return killed
}
function scanWide (radius = 16) {
  const p = bot.entity.position
  const ents = Object.values(bot.entities).filter(e => e !== bot.entity && e.position.distanceTo(p) < radius)
    .map(e => `${e.name}@${e.position.x.toFixed(0)},${e.position.y.toFixed(0)},${e.position.z.toFixed(0)} d${e.position.distanceTo(p).toFixed(1)}`)
  log('SCANWIDE pos', p, 'health', bot.health, 'food', bot.food, 'time', bot.time.timeOfDay, 'entities:', ents.join(' | ') || '(none)')
  const hazards = []
  for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) for (let dy = -3; dy <= 3; dy++) {
    const b = bot.blockAt(p.offset(dx, dy, dz))
    if (b && /lava|fire|magma|cactus|powder_snow|bed|door|chest|crafting_table|furnace/.test(b.name)) hazards.push(`${b.name}@${p.x + dx | 0},${p.y + dy | 0},${p.z + dz | 0}`)
  }
  log('SCANWIDE blocks:', hazards.slice(0, 60).join(' ') || '(none)')
  // ground height under bot
  let gy = null
  for (let y = Math.floor(p.y); y > p.y - 20; y--) { const b = bot.blockAt(p.offset(0, y - p.y, 0)); if (b && b.name !== 'air' && b.name !== 'water') { gy = `${b.name}@y${y}`; break } }
  log('SCANWIDE ground', gy)
}
async function pillarUp (count = 10) {
  for (let i = 0; i < count; i++) {
    const item = bot.inventory.items().find(x => /dirt|cobblestone|granite|diorite|andesite/.test(x.name))
    if (!item) { log('PILLAR no blocks'); return }
    await bot.equip(item, 'hand')
    const below = bot.blockAt(bot.entity.position.offset(0, -1, 0))
    bot.setControlState('jump', true)
    await sleep(280)
    try { await bot.placeBlock(below, new Vec3(0, 1, 0)) } catch (e) { log('PILLAR err', e.message) }
    bot.setControlState('jump', false)
    await sleep(350)
    log('PILLAR', i, bot.entity.position)
  }
  progress(`MuseBot 已垫高脱困。位置：${posText()}。`)
}
function findBlocksCmd (names, radius = 48) {
  for (const name of names) {
    const found = bot.findBlocks({ matching: b => b.name === name, maxDistance: radius, count: 8 })
    log('FINDBLOCK', name, found.map(p => `${p.x},${p.y},${p.z}`).join(' | ') || '(none)')
  }
}
// Dig fix (2026-12-20): digAt used to blockAt() BEFORE walking, so any
// target outside the tiny view distance read as air and was refused;
// mineBlock/chop stopped at range 3 and silently skipped when the eye
// distance exceeded canDigBlock's 5.1. Always walk close first, equip
// the best tool for the material, try adjacent stands, verify air.
function toolRank (n) { return n.startsWith('netherite') ? 5 : n.startsWith('diamond') ? 4 : n.startsWith('iron') ? 3 : n.startsWith('stone') ? 2 : n.startsWith('golden') ? 1 : 0 }
async function equipBestToolFor (blockName) {
  let re = /pickaxe$/
  if (/_log$|_planks$|_wood$|_stem$|_hyphae$/.test(blockName)) re = /(?<!pick)axe$/
  else if (/dirt|grass|sand|gravel|clay|snow|mud|soul_soil|farmland|mycelium|podzol/.test(blockName)) re = /shovel$/
  const tool = bot.inventory.items().filter(i => re.test(i.name))
    .sort((a, b) => toolRank(b.name) - toolRank(a.name))[0] ||
    bot.inventory.items().filter(i => /pickaxe$/.test(i.name))
      .sort((a, b) => toolRank(b.name) - toolRank(a.name))[0]
  if (tool && bot.heldItem?.name !== tool.name) await bot.equip(tool, 'hand')
  return tool?.name || 'hand'
}
async function digBlockVerified (pos, label = 'DIG') {
  const Vec3 = require('vec3')
  const target = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z))
  // walk close BEFORE judging the block (unloaded chunks read as air)
  try { await gotoNear(target, 2) } catch (e) { log(label, 'goto err', e.message, 'trying anyway') }
  let b = bot.blockAt(target)
  if (!b || b.name === 'air' || b.name === 'cave_air' || b.name === 'void_air') {
    log(label, 'air after arrival at', target.x, target.y, target.z, 'bot', posText())
    return false
  }
  if (/bedrock|_bed$|chest|barrel|shulker_box|enchanting_table|beacon|respawn_anchor/.test(b.name)) {
    throw new Error(`${label} refused protected ${b.name} at ${target.x},${target.y},${target.z}`)
  }
  const tool = await equipBestToolFor(b.name)
  if (!bot.canDigBlock(b)) {
    // try adjacent stands (same level, then one up/down) until in reach
    const stands = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1], [1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1]]
    for (const [dx, dy, dz] of stands) {
      try { await gotoNear(target.offset(dx, dy, dz), 0) } catch { continue }
      b = bot.blockAt(target)
      if (b && bot.canDigBlock(b)) break
    }
  }
  b = bot.blockAt(target)
  if (!b || b.name === 'air') return false
  if (!bot.canDigBlock(b)) {
    const dist = b.position.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position.offset(0, 1.65, 0))
    throw new Error(`${label} cannot reach ${b.name} at ${target.x},${target.y},${target.z} eyeDist=${dist.toFixed(1)} diggable=${b.diggable} bot=${posText()}`)
  }
  log(label, 'digging', b.name, 'at', target.x, target.y, target.z, 'tool', tool)
  await Promise.race([
    bot.dig(b),
    sleep(20000).then(() => { try { bot.stopDigging() } catch {}; throw new Error(label + ' dig timeout 20s ' + b.name) })
  ])
  await sleep(350)
  const after = bot.blockAt(target)
  if (after && after.name !== 'air' && after.name !== 'cave_air') {
    // one retry (server lag / dig cancelled by goal change)
    const b3 = bot.blockAt(target)
    if (b3 && bot.canDigBlock(b3)) { await bot.dig(b3); await sleep(350) }
  }
  const final = bot.blockAt(target)
  log(label, 'done', target.x, target.y, target.z, 'now', final?.name)
  if (final && final.name !== 'air' && final.name !== 'cave_air') throw new Error(`${label} block still ${final.name} at ${target.x},${target.y},${target.z}`)
  return true
}
async function mineBlockCmd (name, count = 8) {
  let got = 0
  const failed = new Set()
  for (let t = 0; t < count * 4 && got < count; t++) {
    const found = bot.findBlocks({ matching: x => x.name === name, maxDistance: 32, count: 16 })
      .filter(p => !failed.has(`${p.x},${p.y},${p.z}`))
    if (!found.length) { log('MINEBLOCK none reachable', name, 'failed', failed.size); break }
    found.sort((a, b2) => a.distanceTo(bot.entity.position) - b2.distanceTo(bot.entity.position))
    const pos = found[0]
    try {
      if (await digBlockVerified(pos, 'MINEBLOCK')) got++
      else failed.add(`${pos.x},${pos.y},${pos.z}`)
    } catch (e) {
      log('MINEBLOCK err', e.message)
      failed.add(`${pos.x},${pos.y},${pos.z}`)
      await sleep(500)
    }
    await collectDrops(6)
  }
  log('MINEBLOCK done', name, got, invSummary())
  progress(`MuseBot 挖矿阶段完成：${name} 已挖 ${got} 个。位置：${posText()}；关键材料：${keyInv()}。`)
  return got
}
async function placeAt (itemName, x, y, z, stand) {
  const item = bot.inventory.items().find(i => i.name === itemName || i.name.endsWith(itemName))
  if (!item) throw new Error('no item ' + itemName + ' inv ' + invSummary())
  const Vec3 = require('vec3')
  const target = new Vec3(x, y, z)
  // Stand south of the target looking north by default: bed head extends
  // north (-z), and the bot is never standing on the target cell.
  // Occupied check AFTER walking close: far-away blockAt is stale/unloaded.
  const sx = stand && stand.x !== undefined ? stand.x : x
  const sy = stand && stand.y !== undefined ? stand.y : y
  const sz = stand && stand.z !== undefined ? stand.z : z + 2
  await gotoNear({ x: sx, y: sy, z: sz }, 0)
  await sleep(600)
  const existing = bot.blockAt(target)
  if (existing && existing.name !== 'air' && !/water/.test(existing.name)) {
    log('PLACEAT skip occupied', itemName, 'at', x, y, z, 'block', existing.name); return
  }
  await bot.equip(item, 'hand')
  const ref = bot.blockAt(target.offset(0, -1, 0))
  if (!ref || ref.boundingBox !== 'block') throw new Error('no solid ref below ' + x + ',' + y + ',' + z + ' ref=' + (ref && ref.name))
  await bot.lookAt(target.offset(0.5, 0.2, 0.5))
  await sleep(250)
  await bot.placeBlock(ref, new Vec3(0, 1, 0))
  await sleep(400)
  log('PLACEAT', item.name, 'at', x, y, z, 'now block', bot.blockAt(target)?.name)
  if (!bot.blockAt(target) || bot.blockAt(target).name === 'air') throw new Error('place refused at ' + x + ',' + y + ',' + z)
}
// HOUSE REBUILD digcells (2026-12-20): batch demolition, top-down by y layer,
// 3 lanes, keepout hardcoded (19 chests + lock signs + portal/obsidian +
// luke bed + kept kitchen/storage facilities). Manual digging, salvage drops.
const HOUSE_KEEPOUT = new Set([
  '-833,76,-666','-833,77,-666','-833,76,-665','-833,77,-665','-833,76,-664','-833,77,-664','-833,78,-664',
  '-833,76,-663','-833,77,-663','-833,76,-659','-833,77,-659','-832,76,-659','-832,77,-659',
  '-831,76,-659','-831,77,-659','-830,76,-659','-830,77,-659','-829,74,-652','-829,78,-652',
  '-832,76,-665','-832,76,-663','-832,76,-660','-832,77,-660','-831,76,-660','-830,77,-660',
  '-823,75,-654','-823,75,-653','-823,76,-655','-823,76,-652','-823,77,-655','-823,77,-652',
  '-823,78,-655','-823,78,-652','-823,79,-654','-823,79,-653',
  '-823,76,-654','-823,76,-653','-823,77,-654','-823,77,-653','-823,78,-654','-823,78,-653',
  '-826,76,-667','-826,76,-666','-825,76,-667','-825,76,-666',
  '-829,76,-652','-828,76,-652','-826,76,-652','-829,75,-652','-829,77,-651',
  '-833,76,-667','-833,77,-667','-833,78,-667','-833,76,-660',
  '-823,75,-655','-823,75,-652','-823,79,-655','-823,79,-652'
])
async function digCells (cells) {
  const Vec3 = require('vec3')
  const t0 = Date.now()
  let done = 0; let skipped = 0; let refused = 0
  const race = (p, ms) => Promise.race([
    Promise.resolve(p).then(() => true).catch(() => false),
    sleep(ms).then(() => false)])
  let moveChain = Promise.resolve()
  const withMoveLock = fn => { const run = moveChain.then(fn, fn); moveChain = run.catch(() => {}); return run }
  let actionChain = Promise.resolve()
  const withActionLock = fn => { const run = actionChain.then(fn, fn); actionChain = run.catch(() => {}); return run }
  async function moveIntoReach (x, y, z) {
    const target = new Vec3(x, y, z)
    const p = bot.entity.position
    if (p.distanceTo(target.offset(0.5, 0.5, 0.5)) <= 4.2) return true
    const stands = []
    for (const dy of [1, 0, 2, -1]) {
      for (const d of [[1,0],[-1,0],[0,1],[0,-1],[2,0],[-2,0],[0,2],[0,-2],[1,1],[-1,-1],[1,-1],[-1,1]]) {
        const s = [x + d[0], y + dy, z + d[1]]
        const below = bot.blockAt(new Vec3(s[0], s[1] - 1, s[2]))
        const at = bot.blockAt(new Vec3(s[0], s[1], s[2]))
        const score = (below && below.boundingBox === 'block' ? 0 : 4) +
          (at && at.name === 'air' ? 0 : 5) + Math.hypot(s[0] - p.x, s[2] - p.z) / 10 + Math.abs(dy)
        stands.push({ s, score })
      }
    }
    stands.sort((a, b) => a.score - b.score)
    for (const cand of stands.slice(0, 3)) {
      try {
        const ok = await race(gotoNear({ x: cand.s[0], y: cand.s[1], z: cand.s[2] }, 1), 6000)
        if (!ok) { try { bot.pathfinder.stop() } catch {} }
        if (bot.entity.position.distanceTo(target.offset(0.5, 0.5, 0.5)) <= 4.5) return true
      } catch (e) { log('FASTDIG stand err', cand.s.join(','), e.message) }
    }
    return bot.entity.position.distanceTo(target.offset(0.5, 0.5, 0.5)) <= 4.5
  }
  async function tryDig (cell) {
    const [x, y, z] = cell
    const key = x + ',' + y + ',' + z
    if (HOUSE_KEEPOUT.has(key)) { refused++; log('FASTDIG keepout refuse', key); return true }
    const target = new Vec3(x, y, z)
    let cur = bot.blockAt(target)
    if (!cur || /^(air|cave_air|void_air|water)$/.test(cur.name)) { skipped++; return true }
    if (/^(chest|trapped_chest|barrel|obsidian|nether_portal|bedrock)$/.test(cur.name) || /_sign$/.test(cur.name)) {
      refused++; log('FASTDIG protected refuse', cur.name, key); return true
    }
    // move+dig under one lock: another lane moving the body cancels digging
    return withMoveLock(async () => {
      if (!await moveIntoReach(x, y, z)) return false
      cur = bot.blockAt(target)
      if (!cur || /^(air|cave_air|void_air|water)$/.test(cur.name)) { skipped++; return true }
      if (/^(chest|trapped_chest|barrel|obsidian|nether_portal|bedrock)$/.test(cur.name) || /_sign$/.test(cur.name)) {
        refused++; return true
      }
      await equipBestToolFor(cur.name).catch(() => {})
      await race(bot.lookAt(target.offset(0.5, 0.5, 0.5), true), 400)
      if (!bot.canDigBlock(cur)) { log('FASTDIG cannot reach', cur.name, key, 'pos', bot.entity.position); return false }
      await race(bot.dig(cur, true), 8000)
      await sleep(100)
      const now = bot.blockAt(target)
      if (!now || /^(air|cave_air|void_air)$/.test(now.name)) { done++; return true }
      log('FASTDIG still', now.name, key)
      return false
    })
  }
  fastBuilding = true; busyTask = true
  try {
    const ordered = [...(cells || [])].sort((a, b) => b[1] - a[1] || a[2] - b[2] || a[0] - b[0])
    log('FASTDIG start cells', ordered.length, 'threads 3')
    // group by y layer, top-down; 3 lanes within a layer
    const layers = new Map()
    for (const cell of ordered) {
      if (!layers.has(cell[1])) layers.set(cell[1], [])
      layers.get(cell[1]).push(cell)
    }
    let failedCells = []
    for (const y of [...layers.keys()].sort((a, b) => b - a)) {
      let pending = layers.get(y)
      for (let pass = 0; pass < 2 && pending.length; pass++) {
        const lanes = [[], [], []]
        pending.forEach((cell, i) => lanes[i % 3].push(cell))
        const failed = []
        await Promise.all(lanes.map(async lane => {
          for (const cell of lane) {
            try { if (!await tryDig(cell)) failed.push(cell) } catch (e) { failed.push(cell) }
          }
        }))
        pending = failed
      }
      failedCells.push(...pending)
      if (bot.food < 14) await eatFood().catch(() => {})
      log('FASTDIG layer y', y, 'done', done, 'skip', skipped, 'refused', refused, 'failed', failedCells.length)
    }
    await collectDrops(6).catch(() => {})
    const secs = Math.max(1, Math.round((Date.now() - t0) / 1000))
    log('FASTDIG done dug', done, 'skip', skipped, 'refused', refused,
      'fail', failedCells.length, 'total', ordered.length, 'secs', secs, 'inv:', invSummary())
    progress(`拆除完成 ${done} 格，跳过 ${skipped}，禁挖拒绝 ${refused}，失败 ${failedCells.length}，用时 ${secs} 秒`)
    return { done, skipped, refused, failed: failedCells.length }
  } finally { fastBuilding = false; busyTask = false }
}
// FASTBUILD v1 (2026-12-20 user-approved speed-up): snake-order batch
// placement. No per-cell pathfinding while target in reach, no 150/250ms
// sleeps, placeBlock confirmation raced at 900ms (was up to 5s timeout),
// wrong occupying blocks dug in place, chat suppressed while building,
// one fast retry pass over unverified cells. Still manual bot placement.
async function buildCells (itemName, cells) {
  const Vec3 = require('vec3')
  const t0 = Date.now()
  let done = 0; let skipped = 0; let dug = 0
  const ordered = [...(cells || [])].sort((a, b) =>
    a[1] - b[1] || a[2] - b[2] || (((a[2] & 1) === 0) ? a[0] - b[0] : b[0] - a[0]))
  const race = (p, ms) => Promise.race([
    Promise.resolve(p).then(() => true).catch(() => false),
    sleep(ms).then(() => false)])
  const findItem = () => bot.inventory.items().find(i => i.name === itemName)
  // 3 task threads per bot (2026-12-20 user rule): 3 lanes run cells
  // concurrently; movement is mutex-locked (one body, one pathfinder goal)
  // so lanes never fight over position, placement in reach overlaps waits.
  const THREADS = 3
  let moveChain = Promise.resolve()
  const withMoveLock = fn => {
    const run = moveChain.then(fn, fn)
    moveChain = run.catch(() => {})
    return run
  }
  // action mutex: 3 threads share one head/held item, so equip+look+place
  // and dig must not interleave (concurrent lookAt made placements fail)
  let actionChain = Promise.resolve()
  const withActionLock = fn => {
    const run = actionChain.then(fn, fn)
    actionChain = run.catch(() => {})
    return run
  }
  async function ensureEquipped () {
    if (bot.heldItem && bot.heldItem.name === itemName) return true
    const item = findItem()
    if (!item) return false
    await race(bot.equip(item, 'hand'), 800)
    return true
  }
  async function moveIntoReach (x, y, z) {
    const target = new Vec3(x, y, z)
    const p = bot.entity.position
    const standingIn = Math.floor(p.x) === x && Math.floor(p.y) === y && Math.floor(p.z) === z
    if (!standingIn && p.distanceTo(target.offset(0.5, 0.5, 0.5)) <= 4.2) return true
    const stands = []
    for (const dy of [1, 0, 2]) {
      for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const s = [x + d[0], y + dy, z + d[1]]
        const below = bot.blockAt(new Vec3(s[0], s[1] - 1, s[2]))
        const at = bot.blockAt(new Vec3(s[0], s[1], s[2]))
        const head = bot.blockAt(new Vec3(s[0], s[1] + 1, s[2]))
        const score = (below && below.boundingBox === 'block' ? 0 : 4) +
          (at && at.name === 'air' ? 0 : 5) + (head && head.name === 'air' ? 0 : 5) +
          Math.hypot(s[0] - p.x, s[2] - p.z) / 10 + dy
        stands.push({ s, score })
      }
    }
    stands.sort((a, b) => a.score - b.score)
    for (const cand of stands.slice(0, 3)) {
      try {
        const ok = await race(gotoNear({ x: cand.s[0], y: cand.s[1], z: cand.s[2] }, 1), 6000)
        if (!ok) { try { bot.pathfinder.stop() } catch {} }
        if (bot.entity.position.distanceTo(target.offset(0.5, 0.5, 0.5)) <= 4.5) return true
      } catch (e) { log('FASTBUILD stand err', cand.s.join(','), e.message) }
    }
    return bot.entity.position.distanceTo(target.offset(0.5, 0.5, 0.5)) <= 4.5
  }
  async function digWrong (target, cur) {
    // only dig terrain/scaffold occupants, never arena/build materials;
    // misplaced bed inside arena floor area may be removed
    const arenaBed = /_bed$/.test(cur.name) && target.y === 64 &&
      target.x >= -836 && target.x <= -794 && target.z >= -621 && target.z <= -579
    if (!arenaBed && !/^(cobblestone|dirt|grass_block|stone|sand|gravel|andesite|diorite|granite|tuff|deepslate|cobbled_deepslate|netherrack|soul_sand|clay|mud|podzol|coarse_dirt|rooted_dirt|moss_block|snow_block|ice|packed_ice|oak_log|spruce_log|birch_log|jungle_log|acacia_log|dark_oak_log|mangrove_log|cherry_log|bamboo_block|bamboo|scaffolding|grass|fern|dead_bush|seagrass|kelp|sugar_cane|vine|glow_lichen|sculk_vein|pointed_dripstone|hanging_roots|spore_blossom|azalea|flowering_azalea|big_dripleaf|small_dripleaf|cave_vines|cave_vines_plant|spruce_planks|oak_planks|birch_planks|glass|glass_pane|stone_bricks|spruce_stairs|oak_stairs|birch_stairs|stone_brick_stairs|spruce_slab|oak_slab|stone_brick_slab|torch|wall_torch|spruce_fence|oak_fence|cobblestone_wall|stone_brick_wall|white_carpet|blue_carpet|red_carpet)$/.test(cur.name)) {
      log('FASTBUILD digWrong refused', cur.name, 'at', target)
      return false
    }
    const toolRe = /dirt|grass|sand|gravel/.test(cur.name) ? /shovel/
      : /log|planks|wood/.test(cur.name) ? /_axe/ : /pickaxe/
    const tool = bot.inventory.items().find(i => toolRe.test(i.name))
    if (tool) await race(bot.equip(tool, 'hand'), 600)
    await race(bot.lookAt(target.offset(0.5, 0.5, 0.5), true), 300)
    await race(bot.dig(cur, true), 5000)
    await sleep(80)
    const now = bot.blockAt(target)
    return !now || now.name === 'air' || /water/.test(now.name)
  }
  const nameMatches = nm => nm === itemName || (itemName === 'torch' && nm === 'wall_torch')
  async function tryCell (cell) {
    const [x, y, z, facing, half] = cell
    const target = new Vec3(x, y, z)
    let cur = bot.blockAt(target)
    if (cur && nameMatches(cur.name)) { skipped++; return true }
    return withMoveLock(async () => {
      if (!await moveIntoReach(x, y, z)) return false
      cur = bot.blockAt(target)
      if (cur && nameMatches(cur.name)) { skipped++; return true }
      if (cur && cur.name !== 'air' && !/water/.test(cur.name)) {
        if (!await digWrong(target, cur)) return false
        dug++
      }
      if (!await ensureEquipped()) { log('FASTBUILD no item', itemName); return false }
      const dirs = /_slab$/.test(itemName)
        ? [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, 1, 0]]
        : [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]
      try { bot.setControlState('sneak', true) } catch {}
      for (const d of dirs) {
        const ref = bot.blockAt(target.offset(d[0], d[1], d[2]))
        if (!ref || ref.boundingBox !== 'block') continue
        // facing-aware look (stairs/doors/ladder): look toward facing dir
        const fdir = { east: [2, 0], west: [-2, 0], south: [0, 2], north: [0, -2] }[facing]
        const lookY = /_slab$/.test(itemName) ? (half === 'bottom' ? 0.25 : 0.75) : 0.5
        if (fdir) await race(bot.lookAt(target.offset(0.5 + fdir[0], lookY, 0.5 + fdir[1]), true), 600)
        else await race(bot.lookAt(target.offset(0.5, lookY, 0.5), true), 600)
        await sleep(120)
        await race(bot.placeBlock(ref, new Vec3(-d[0], -d[1], -d[2])), 2500)
        await sleep(150)
        const now = bot.blockAt(target)
        if (now && nameMatches(now.name)) {
          try { bot.setControlState('sneak', false) } catch {}
          done++; return true
        }
      }
      try { bot.setControlState('sneak', false) } catch {}
      log('FASTBUILD place failed', itemName, x, y, z, 'now', bot.blockAt(target)?.name,
        'pos', bot.entity.position, 'held', bot.heldItem?.name)
      return false
    })
  }
  fastBuilding = true; busyTask = true
  setTaskProgress('建造 ' + itemName, 0, ordered.length, t0)
  const progTimer = setInterval(() => setTaskProgress('建造 ' + itemName, done + skipped, ordered.length, t0), 5000)
  try {
    log('FASTBUILD v1 start', itemName, 'cells', ordered.length, 'threads', THREADS)
    async function runLanes (cells) {
      const lanes = Array.from({ length: THREADS }, () => [])
      cells.forEach((cell, i) => lanes[i % THREADS].push(cell))
      const failedCells = []
      await Promise.all(lanes.map(async lane => {
        for (const cell of lane) {
          try { if (!await tryCell(cell)) failedCells.push(cell) } catch (e) { failedCells.push(cell) }
        }
      }))
      return failedCells
    }
    let pending = await runLanes(ordered)
    if (pending.length) pending = await runLanes(pending)
    const failed = pending.length
    const secs = Math.max(1, Math.round((Date.now() - t0) / 1000))
    log('FASTBUILD v1 done', itemName, 'placed', done, 'skip', skipped, 'dug', dug,
      'fail', failed, 'total', ordered.length, 'secs', secs,
      'rate', (done / secs).toFixed(2), 'cells/s pos', bot.entity.position)
    const remaining = failed
    const rate = (done + skipped) / secs
    const etaSecs = remaining === 0 ? 0 : (rate > 0 ? Math.ceil(remaining / rate) : null)
    const etaText = etaSecs === null ? '未知' : etaSecs < 60 ? `${etaSecs} 秒` : `${Math.floor(etaSecs / 60)} 分 ${etaSecs % 60} 秒`
    progress(`建造 ${itemName} 完成 ${done} 格，跳过 ${skipped}，挖占位 ${dug}，失败 ${failed}，用时 ${secs} 秒，剩余方块 ${remaining} 格，预计剩余时间 ${etaText}`)
    setTaskProgress('建造 ' + itemName, done + skipped, ordered.length, t0)
    return { done, skipped, failed, dug }
  } finally { clearInterval(progTimer); fastBuilding = false; busyTask = false }
}
async function sleepBed (bx, by, bz) {
  let bed = null
  if (bx !== undefined) {
    await gotoNear({ x: bx, y: by, z: bz + 2 }, 1)
    await sleep(600)
    const Vec3 = require('vec3')
    bed = bot.blockAt(new Vec3(bx, by, bz))
    if (!bed || !/_bed$/.test(bed.name)) {
      const near = bot.findBlock({ matching: b => /_bed$/.test(b.name), maxDistance: 6 })
      log('SLEEP own bed blockAt', bed && bed.name, 'at', bx, by, bz, 'nearby bed', near && near.position)
      if (near && Math.abs(near.position.x - bx) <= 1 && Math.abs(near.position.z - bz) <= 1) bed = near
      else throw new Error('own bed not found at ' + bx + ',' + by + ',' + bz + ' block=' + (bed && bed.name))
    }
  } else {
    bed = bot.findBlock({ matching: b => /_bed$/.test(b.name), maxDistance: 16 })
    if (!bed) throw new Error('no bed nearby')
    await gotoNear({ x: bed.position.x, y: bed.position.y, z: bed.position.z + 2 }, 1)
  }
  log('SLEEP trying bed at', bed.position, 'time', bot.time.timeOfDay)
  try { await bot.sleep(bed); log('SLEEP ok, respawn set, time', bot.time.timeOfDay); appendMemory('own', '睡床设重生点 ' + bed.position.x + ',' + bed.position.y + ',' + bed.position.z); reportChat('睡好了，重生点已设'); progress(`MuseBot 已在床上休息，重生点已设置。床位置：${bed.position.x}, ${bed.position.y}, ${bed.position.z}。`) } catch (e) {
    log('SLEEP err', e.message)
    // daytime click still sets respawn on vanilla: activate block
    try { await bot.activateBlock(bed); log('SLEEP activateBlock done (respawn point attempt)'); progress(`MuseBot 已点击床设置重生点。床位置：${bed.position.x}, ${bed.position.y}, ${bed.position.z}；最终以死亡重生位置验证。`) } catch (e2) { log('SLEEP activate err', e2.message); progress(`MuseBot 设置重生点失败：${e2.message}。床位置：${bed.position.x}, ${bed.position.y}, ${bed.position.z}。`) }
  }
}

// ---------- Groq decision layer ----------
// Muse writes goal.json {"goal":"...","id":123}; Groq picks ONE whitelisted
// tool call per round from current state; local validation executes it.
// Rate limit >=20s between API calls; on failure fall back to local rules.
const GROQ_SECRETS = process.env.GROQ_SECRETS_FILE || path.join(__dirname, '..', 'secrets.json')
let groqKey = null
try { groqKey = JSON.parse(fs.readFileSync(GROQ_SECRETS, 'utf8')).groqApiKey } catch (e) { log('GROQ key load fail', e.message) }
const TOOLS = {
  status: { desc: 'report position/health/inventory', args: {} },
  scanwide: { desc: 'scan entities and hazard blocks around bot', args: { radius: 'number<=24' } },
  goto: { desc: 'walk to x,y,z', args: { x: 'number', y: 'number', z: 'number' } },
  chop: { desc: 'chop logs', args: { count: 'number<=32' } },
  hunt: { desc: 'hunt animal: sheep|cow|pig|chicken|food', args: { animal: 'string', count: 'number<=10' } },
  mine: { desc: 'mine stone/cobblestone', args: { count: 'number<=64' } },
  craft: { desc: 'craft item by minecraft name', args: { item: 'string', count: 'number<=16' } },
  place: { desc: 'place item next to bot', args: { item: 'string' } },
  placeat: { desc: 'place item at x,y,z', args: { item: 'string', x: 'number', y: 'number', z: 'number' } },
  sleep: { desc: 'sleep in nearby bed / set respawn', args: {} },
  eat: { desc: 'eat food from inventory', args: {} },
  collect: { desc: 'collect nearby item drops', args: {} },
  chat: { desc: 'say in game chat', args: { text: 'string<=100' } },
  done: { desc: 'goal achieved, stop deciding', args: { reason: 'string' } }
}
function validateCall (c) {
  if (!c || !TOOLS[c.tool]) return null
  const a = c.args || {}
  const num = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0))
  switch (c.tool) {
    case 'goto': return { cmd: 'goto', x: num(a.x, -30000, 30000), y: num(a.y, -64, 320), z: num(a.z, -30000, 30000) }
    case 'chop': return { cmd: 'chop', count: num(a.count || 8, 1, 32) }
    case 'hunt': return ['sheep', 'cow', 'pig', 'chicken', 'rabbit', 'food'].includes(a.animal) ? { cmd: 'hunt', animal: a.animal, count: num(a.count || 3, 1, 10) } : null
    case 'mine': return { cmd: 'mine', count: num(a.count || 20, 1, 64) }
    case 'craft': return /^[a-z_]+$/.test(a.item || '') ? { cmd: 'craft', item: a.item, count: num(a.count || 1, 1, 16) } : null
    case 'place': return /^[a-z_]+$/.test(a.item || '') ? { cmd: 'place', item: a.item } : null
    case 'placeat': return /^[a-z_]+$/.test(a.item || '') ? { cmd: 'placeat', item: a.item, x: num(a.x, -30000, 30000), y: num(a.y, -64, 320), z: num(a.z, -30000, 30000) } : null
    case 'scanwide': return { cmd: 'scanwide', radius: num(a.radius || 16, 4, 24) }
    case 'chat': return { cmd: 'chat', text: String(a.text || '').slice(0, 100) }
    case 'status': case 'sleep': case 'eat': case 'collect': return { cmd: c.tool }
    case 'done': return { cmd: 'done', reason: String(a.reason || '').slice(0, 200) }
  }
  return null
}
let lastGroq = 0; let busy = false; let currentGoalId = null
async function groqDecide (goal) {
  const state = {
    pos: bot.entity.position, health: bot.health, food: bot.food, timeOfDay: bot.time.timeOfDay,
    inventory: invSummary(),
    nearbyEntities: Object.values(bot.entities).filter(e => e !== bot.entity && e.position.distanceTo(bot.entity.position) < 32)
      .slice(0, 20).map(e => `${e.name}@${e.position.distanceTo(bot.entity.position).toFixed(0)}m`)
  }
  const prompt = `You control a Minecraft survival bot. High-level goal from Muse: ${goal}\n${rulesMemoryPrompt()}\nState: ${JSON.stringify(state)}\nTools: ${JSON.stringify(TOOLS)}\nReply ONLY JSON: {"tool":"name","args":{},"why":"short"}. Pick the single best next step. Never attack players. Bed needs 3 wool + 3 planks, craft at crafting table.`
  // Groq direct from PC gets 403; route via local proxy 10808 in python helper
  const { execFile } = require('child_process')
  const text = await new Promise((resolve, reject) => {
    const p = execFile('python', [path.join(__dirname, 'groq_decide.py')], { timeout: 40000 }, (e, out, err) => e ? reject(new Error('groq helper ' + (err || e.message).slice(0, 200))) : resolve(out))
    p.stdin.end(prompt)
  })
  const m = text.match(/\{[\s\S]*\}/)
  return JSON.parse(m[0])
}
function localFallback (goal) {
  if (/床|bed|羊毛|wool/i.test(goal)) return { cmd: 'hunt', animal: 'sheep', count: 3 }
  if (/食物|food|吃/i.test(goal)) return { cmd: 'hunt', animal: 'food', count: 3 }
  if (/石|stone|cobble/i.test(goal)) return { cmd: 'mine', count: 20 }
  if (/scan|扫描|安全/i.test(goal)) return { cmd: 'scanwide', radius: 16 }
  return { cmd: 'status' }
}
async function execCmd (c) {
  log('EXEC', JSON.stringify(c))
  if (c.cmd === 'goto') await gotoNear({ x: c.x, y: c.y, z: c.z }, 2)
  else if (c.cmd === 'chop') await chopLogs(c.count)
  else if (c.cmd === 'hunt') await hunt(c.animal, c.count)
  else if (c.cmd === 'mine') { fs.writeFileSync(path.join(__dirname, 'cmd.json'), JSON.stringify(c)); await sleep(1000) }
  else if (c.cmd === 'craft') await craft(c.item, c.count)
  else if (c.cmd === 'place') await placeBlockNear(c.item)
  else if (c.cmd === 'placeat') await placeAt(c.item, c.x, c.y, c.z)
  else if (c.cmd === 'scanwide') scanWide(c.radius)
  else if (c.cmd === 'sleep') await sleepBed()
  else if (c.cmd === 'eat') await eatFood()
  else if (c.cmd === 'collect') await collectDrops(12)
  else if (c.cmd === 'chat') bot.chat(c.text)
  else if (c.cmd === 'status') log('STATUS pos', bot.entity.position, 'health', bot.health, 'food', bot.food, 'inv:', invSummary())
  log('EXEC done pos', bot.entity.position, 'health', bot.health, 'food', bot.food, 'inv:', invSummary())
}
setInterval(async () => {
  if (!authed || busy || busyTask || !bot.entity) return
  let g
  try { g = JSON.parse(fs.readFileSync(path.join(__dirname, 'goal.json'), 'utf8')) } catch { return }
  if (!g.goal) return
  if (Date.now() - lastGroq < 20000) return
  busy = true; lastGroq = Date.now(); currentGoalId = g.id
  const dlog = s => { log('DECIDE', s); fs.appendFileSync(path.join(__dirname, 'decision.log'), `${new Date().toISOString()} ${s}\n`) }
  try {
    dlog(`goal=${g.goal} pos=${bot.entity.position} hp=${bot.health} food=${bot.food} inv=${invSummary()}`)
    let call = null
    if (groqKey) {
      try { const raw = await groqDecide(g.goal); dlog(`groq=${JSON.stringify(raw)}`); call = validateCall(raw); if (!call) dlog('groq call rejected by whitelist') } catch (e) { dlog('groq fail ' + e.message) }
    }
    if (!call) { call = localFallback(g.goal); dlog(`fallback=${JSON.stringify(call)}`) }
    if (call.cmd === 'done') { dlog('goal done: ' + call.reason); fs.writeFileSync(path.join(__dirname, 'goal.json'), '{}') } else await execCmd(call)
  } catch (e) { dlog('exec err ' + e.message) }
  busy = false
}, 5000)

async function craftBedManual () {
  const mcData = require('minecraft-data')(bot.version)
  const table = bot.findBlock({ matching: mcData.blocksByName.crafting_table.id, maxDistance: 6 })
  if (!table) throw new Error('no table')
  await gotoNear(table.position, 2)
  const win = await bot.openBlock(table)
  log('CRAFTBED window', win.id, win.type, 'slots', win.slots.length)
  // crafting grid slots 1-9, result 0; wool top row 1,2,3 planks 4,5,6
  async function put (itemName, slot) {
    const item = bot.inventory.items().find(i => i.name === itemName)
    if (!item) throw new Error('no ' + itemName)
    await bot.clickWindow(item.slot, 0, 0); await sleep(300)
    await bot.clickWindow(slot, 1, 0); await sleep(300) // right click place 1
    await bot.clickWindow(item.slot, 0, 0); await sleep(300)
    log('CRAFTBED put', itemName, 'slot', slot, 'result', win.slots[0]?.name)
  }
  for (const s of [1, 2, 3]) await put('oak_planks', s)
  for (const s of [4, 5, 6]) await put('white_wool', s)
  await sleep(800)
  log('CRAFTBED result slot', win.slots[0]?.name, win.slots[0]?.count)
  await bot.clickWindow(0, 0, 1); await sleep(800) // shift click take
  bot.closeWindow(win); await sleep(500)
  log('CRAFTBED done inv:', invSummary())
}

async function craftManual (itemName) {
  const patterns = {
    stone_pickaxe: [[1, 'cobblestone'], [2, 'cobblestone'], [3, 'cobblestone'], [5, 'stick'], [8, 'stick']],
    bucket: [[4, 'iron_ingot'], [6, 'iron_ingot'], [8, 'iron_ingot']],
    iron_pickaxe: [[1, 'iron_ingot'], [2, 'iron_ingot'], [3, 'iron_ingot'], [5, 'stick'], [8, 'stick']],
    furnace: [[1, 'cobblestone'], [2, 'cobblestone'], [3, 'cobblestone'], [4, 'cobblestone'], [6, 'cobblestone'], [7, 'cobblestone'], [8, 'cobblestone'], [9, 'cobblestone']],
    smoker: [[2, 'oak_log'], [4, 'oak_log'], [5, 'furnace'], [6, 'oak_log'], [8, 'oak_log']],
    blast_furnace: [[1, 'iron_ingot'], [2, 'iron_ingot'], [3, 'iron_ingot'], [4, 'iron_ingot'], [5, 'furnace'], [6, 'iron_ingot'], [7, 'smooth_stone'], [8, 'smooth_stone'], [9, 'smooth_stone']],
    anvil: [[1, 'iron_block'], [2, 'iron_block'], [3, 'iron_block'], [5, 'iron_ingot'], [7, 'iron_ingot'], [8, 'iron_ingot'], [9, 'iron_ingot']],
    iron_block: [[1, 'iron_ingot'], [2, 'iron_ingot'], [3, 'iron_ingot'], [4, 'iron_ingot'], [5, 'iron_ingot'], [6, 'iron_ingot'], [7, 'iron_ingot'], [8, 'iron_ingot'], [9, 'iron_ingot']],
    enchanting_table: [[2, 'book'], [4, 'diamond'], [5, 'obsidian'], [6, 'diamond'], [7, 'obsidian'], [8, 'obsidian'], [9, 'obsidian']],
    brewing_stand: [[2, 'blaze_rod'], [7, 'cobblestone'], [8, 'cobblestone'], [9, 'cobblestone']]
  }
  const pattern = patterns[itemName]
  if (!pattern) throw new Error('no manual pattern ' + itemName)
  const mcData = require('minecraft-data')(bot.version)
  const table = bot.findBlock({ matching: mcData.blocksByName.crafting_table.id, maxDistance: 8 })
  if (!table) throw new Error('no table')
  await gotoNear(table.position, 2)
  const win = await bot.openBlock(table)
  async function put (name, slot) {
    const item = bot.inventory.items().find(i => i.name === name)
    if (!item) throw new Error('no ' + name)
    await bot.clickWindow(item.slot, 0, 0); await sleep(300)
    await bot.clickWindow(slot, 1, 0); await sleep(300)
    await bot.clickWindow(item.slot, 0, 0); await sleep(300)
    log('CRAFTMANUAL put', name, slot, 'result', win.slots[0]?.name)
  }
  for (const [slot, name] of pattern) await put(name, slot)
  await sleep(800)
  log('CRAFTMANUAL result', itemName, win.slots[0]?.name, win.slots[0]?.count)
  await bot.clickWindow(0, 0, 1); await sleep(800)
  bot.closeWindow(win); await sleep(500)
  log('CRAFTMANUAL done', itemName, invSummary())
  return bot.inventory.items().some(i => i.name === itemName)
}

// ---------- long travel / village bed / stone / generator (2026-12-19) ----------
function groundYAt (x, z) {
  const Vec3 = require('vec3')
  const top = Math.floor(bot.entity.position.y) + 24
  for (let y = top; y > top - 64; y--) {
    const b = bot.blockAt(new Vec3(Math.floor(x), y, Math.floor(z)))
    if (b && b.name === 'water') return y + 1
    if (b && b.boundingBox === 'block' && !/leaves|log$/.test(b.name)) return y + 1
  }
  return Math.floor(bot.entity.position.y)
}
// ---------- creeper hit-and-run (see CREEPER constants) ----------
function creeperClaimPath () { return path.join(__dirname, 'creeper-claim.json') }
function readCreeperClaim () {
  try { return JSON.parse(fs.readFileSync(creeperClaimPath(), 'utf8')) } catch { return null }
}
function creeperClaimedByOther (m) {
  const c = readCreeperClaim()
  return !!(c && c.bot !== bot.username && Date.now() - (c.ts || 0) < CREEPER.claimTtlMs &&
    Math.hypot((c.x || 0) - m.position.x, (c.z || 0) - m.position.z) < 12)
}
function claimCreeper (m) {
  try {
    fs.writeFileSync(creeperClaimPath(), JSON.stringify({
      bot: bot.username, id: m.id,
      x: Math.round(m.position.x), z: Math.round(m.position.z), ts: Date.now()
    }))
  } catch {}
}
function releaseCreeperClaim () {
  const c = readCreeperClaim()
  if (c && c.bot === bot.username) { try { fs.unlinkSync(creeperClaimPath()) } catch {} }
}
function evadeCreeper (m) {
  if (Date.now() - lastCreeperEvadeAt < 3000) return
  lastCreeperEvadeAt = Date.now()
  const p = bot.entity.position
  let dx = p.x - m.position.x; let dz = p.z - m.position.z
  const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len
  const tx = p.x + dx * 12; const tz = p.z + dz * 12
  log('CREEPER evade (claimed by other / busy) dist', m.position.distanceTo(p).toFixed(1))
  try { bot.pathfinder.setGoal(new goals.GoalNear(tx, groundYAt(tx, tz), tz, 2), true) } catch {}
}
function hasBowArrows () {
  const items = bot.inventory.items()
  return items.some(i => i.name === 'bow') &&
    items.some(i => /^(arrow|spectral_arrow|tipped_arrow)$/.test(i.name))
}
// Sprint in a horizontal direction; stopFn() true ends early. Hole-guard
// runtime stop still applies if a deep drop opens ahead.
async function sprintDir (dx, dz, timeoutMs, stopFn) {
  const len = Math.hypot(dx, dz) || 1
  const ux = dx / len; const uz = dz / len
  const t0 = Date.now()
  let lastPos = bot.entity.position.clone(); let stuckSince = Date.now()
  try {
    await bot.lookAt(bot.entity.position.offset(ux * 10, 1.2, uz * 10), true)
    bot.setControlState('forward', true); bot.setControlState('sprint', true)
    while (Date.now() - t0 < timeoutMs) {
      if (stopFn && stopFn()) break
      const p = bot.entity.position
      if (p.distanceTo(lastPos) > 0.6) { lastPos = p.clone(); stuckSince = Date.now() }
      // hop only when actually blocked (1-block step / fence), not bunny-hop
      bot.setControlState('jump', Date.now() - stuckSince > 450)
      await bot.lookAt(p.offset(ux * 10, 1.2, uz * 10), true).catch(() => {})
      await sleep(60)
    }
  } finally {
    bot.clearControlStates()
  }
}
function retreatDirFrom (m) {
  const p = bot.entity.position
  let dx = p.x - m.position.x; let dz = p.z - m.position.z
  // Near a building, bias the retreat away from the building centre so
  // the creeper is kited outward, never along/into the wall.
  const zone = protectedZoneAt(m.position) || protectedZoneAt(p)
  if (zone) { dx += (p.x - zone.cx) * 0.7; dz += (p.z - zone.cz) * 0.7 }
  const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len
  // Never sprint-retreat over a deep drop: rotate until the way is safe.
  for (const deg of [0, 45, -45, 90, -90, 135, -135]) {
    const a = deg * Math.PI / 180
    const rx = dx * Math.cos(a) - dz * Math.sin(a)
    const rz = dx * Math.sin(a) + dz * Math.cos(a)
    const drop = Math.max(holeAheadDrop(rx, rz, 0.95), holeAheadDrop(rx, rz, 1.9))
    if (drop < 4) return { dx: rx, dz: rz }
  }
  return { dx, dz }
}
async function retreatFromCreeper (m, targetDist, timeoutMs) {
  const cur = bot.entities[m.id] || m
  if (cur.position.distanceTo(bot.entity.position) >= targetDist) return true
  const { dx, dz } = retreatDirFrom(cur)
  await sprintDir(dx, dz, timeoutMs, () => {
    const e = bot.entities[m.id]
    return !e || e.position.distanceTo(bot.entity.position) >= targetDist
  })
  const e = bot.entities[m.id]
  return !e || e.position.distanceTo(bot.entity.position) >= CREEPER.safeWait
}
async function waitCreeperFuse (id, hitAt) {
  // Stay at safe distance until the fuse has had time to burn out
  // (fuse is 1.5s; we wait 1.7s from the hit, retreating if it closes).
  while (Date.now() - hitAt < CREEPER.fuseWaitMs) {
    const m = bot.entities[id]
    if (!m) return
    const dist = m.position.distanceTo(bot.entity.position)
    if (!creeperSafeDist(dist)) {
      await retreatFromCreeper(m, CREEPER.retreat, 1800)
    } else {
      await bot.lookAt(m.position.offset(0, m.height * 0.8, 0), true).catch(() => {})
      await sleep(100)
    }
  }
}
async function approachCreeper (id, deadline) {
  const t0 = Date.now()
  while (Date.now() < deadline && Date.now() - t0 < 7000) {
    const m = bot.entities[id]
    if (!m) return false
    const dist = m.position.distanceTo(bot.entity.position)
    if (creeperStrikeReady(dist)) return true
    if (Math.abs(m.position.y - bot.entity.position.y) > 2) {
      // Different level: pathfind to its level, stop short of fuse range.
      try {
        await Promise.race([gotoNear(m.position, 3), sleep(5000)])
        try { bot.pathfinder.setGoal(null) } catch {}
      } catch {}
      const m2 = bot.entities[id]
      return !!m2 && m2.position.distanceTo(bot.entity.position) <= 3.4
    }
    const p = bot.entity.position
    await sprintDir(m.position.x - p.x, m.position.z - p.z, 900, () => {
      const e = bot.entities[id]
      return !e || creeperStrikeReady(e.position.distanceTo(bot.entity.position))
    })
  }
  const m = bot.entities[id]
  return !!m && m.position.distanceTo(bot.entity.position) <= 3.4
}
function bowAimPoint (m) {
  const dist = m.position.distanceTo(bot.entity.position)
  // Lead the target: entity velocity is blocks/tick, a full-draw arrow
  // covers ~3 blocks/tick, so lead = velocity * dist/3 (capped). Aim
  // slightly high for arrow drop.
  const v = m.velocity || { x: 0, y: 0, z: 0 }
  const leadTicks = dist / 3
  let lx = v.x * leadTicks; let lz = v.z * leadTicks
  const leadLen = Math.hypot(lx, lz)
  if (leadLen > 3) { lx *= 3 / leadLen; lz *= 3 / leadLen }
  const raise = Math.min(2.5, dist * dist * 0.004)
  return m.position.offset(lx, m.height * 0.7 + raise, lz)
}
async function shootMob (m) {
  const bow = bot.inventory.items().find(i => i.name === 'bow')
  if (!bow) return false
  if (!bot.heldItem || bot.heldItem.name !== 'bow') await bot.equip(bow, 'hand')
  const dist = m.position.distanceTo(bot.entity.position)
  await bot.lookAt(bowAimPoint(m), true).catch(() => {})
  bot.activateItem()
  await sleep(1150) // full draw
  const m2 = bot.entities[m.id]
  if (m2) await bot.lookAt(bowAimPoint(m2), true).catch(() => {})
  bot.deactivateItem()
  log('COMBAT bow shot', m.name, 'dist', dist.toFixed(1))
  await sleep(350)
  return true
}
async function shootCreeper (m) { return shootMob(m) }
// Strafe sideways between shots (skeleton/pillager duels): pick the side
// without a deep drop, sprint ~0.7s, alternating direction.
let strafeSide = 1
async function strafeFromMob (m) {
  const p = bot.entity.position
  let dx = -(m.position.z - p.z); let dz = (m.position.x - p.x)
  const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len
  strafeSide = -strafeSide
  dx *= strafeSide; dz *= strafeSide
  if (Math.max(holeAheadDrop(dx, dz, 0.95), holeAheadDrop(dx, dz, 1.9)) >= 4) { dx = -dx; dz = -dz }
  if (Math.max(holeAheadDrop(dx, dz, 0.95), holeAheadDrop(dx, dz, 1.9)) >= 4) return
  await sprintDir(dx, dz, 700, () => !bot.entities[m.id])
}
async function lureCreeperFromBuildings (id, deadline) {
  let m = bot.entities[id]
  if (!m || !protectedZoneAt(m.position)) return true
  const zone = protectedZoneAt(m.position)
  log('CREEPER lure out of', zone.label, 'at', Math.round(m.position.x), Math.round(m.position.z))
  reportChat('苦力怕靠近建筑，先引开再打')
  const t0 = Date.now()
  while (Date.now() < deadline && Date.now() - t0 < 25000) {
    m = bot.entities[id]
    if (!m) return true
    if (!protectedZoneAt(m.position)) { log('CREEPER lured clear of', zone.label); return true }
    if (bot.health <= 6) return false
    claimCreeper(m)
    const dist = m.position.distanceTo(bot.entity.position)
    if (dist < 3.5) {
      // Too close to keep luring: one hit (knockback) + sprint outward.
      await equipBestWeapon()
      await bot.lookAt(m.position.offset(0, m.height * 0.8, 0), true).catch(() => {})
      bot.setControlState('sprint', true); bot.attack(m); creeperHits++
      const hitAt = Date.now()
      log('CREEPER lure emergency hit dist', dist.toFixed(1))
      await retreatFromCreeper(m, CREEPER.retreat, 3200)
      await waitCreeperFuse(id, hitAt)
      continue
    }
    // Stand on the outward side so it chases us away from the building:
    // first get within aggro/LOS range on that side, then walk it out.
    let ox = m.position.x - zone.cx; let oz = m.position.z - zone.cz
    const olen = Math.hypot(ox, oz) || 1; ox /= olen; oz /= olen
    const p = bot.entity.position
    if (dist > 10) {
      const sx = m.position.x + ox * 6; const sz = m.position.z + oz * 6
      await sprintDir(sx - p.x, sz - p.z, 3500, () => {
        const e = bot.entities[id]
        return !e || e.position.distanceTo(bot.entity.position) <= 8
      })
    } else {
      await sprintDir(ox, oz, 2200, () => {
        const e = bot.entities[id]
        return !e || !protectedZoneAt(e.position) ||
          e.position.distanceTo(bot.entity.position) < 3.5
      })
      await sleep(500) // let it follow before stepping further out
    }
  }
  m = bot.entities[id]
  const clear = !m || !protectedZoneAt(m.position)
  log('CREEPER lure', clear ? 'clear' : 'timeout, fighting at range only')
  return clear
}
async function fightCreeper (mob) {
  if (!mob || mob.name !== 'creeper') return false
  const num = parseInt((bot.username.match(/\d+/) || ['1'])[0], 10)
  const startDist = mob.position.distanceTo(bot.entity.position)
  // Stagger claim checks so a clustered fleet does not all pile onto one
  // creeper; point-blank creepers skip the stagger.
  if (startDist > 6) await sleep((num % 8) * 120)
  let m = bot.entities[mob.id]
  if (!m) return false
  if (creeperClaimedByOther(m) && m.position.distanceTo(bot.entity.position) >= 4) {
    log('CREEPER claimed by other bot, standing off')
    if (m.position.distanceTo(bot.entity.position) < CREEPER.evade && !cmdRunning) evadeCreeper(m)
    return false
  }
  claimCreeper(m)
  const deadline = Date.now() + CREEPER.fightTimeoutMs
  let hits = 0; let approachFails = 0
  log('CREEPER fight start dist', startDist.toFixed(1), 'hp', bot.health,
    'bow', hasBowArrows(), 'zone', (protectedZoneAt(m.position) || {}).label || 'none')
  reportChat('发现苦力怕，保持距离打带跑')
  try {
    await lureCreeperFromBuildings(mob.id, deadline)
    while (Date.now() < deadline) {
      m = bot.entities[mob.id]
      if (!m) break
      claimCreeper(m)
      const dist = m.position.distanceTo(bot.entity.position)
      if (dist > CREEPER.giveUp) { log('CREEPER lost dist', dist.toFixed(1)); break }
      if (bot.health <= 6) {
        log('CREEPER abort low health', bot.health)
        await retreatFromCreeper(m, 14, 4000)
        await eatFood().catch(() => {})
        break
      }
      if (hasBowArrows()) {
        if (dist >= CREEPER.bowMin && dist <= CREEPER.bowMax) { await shootCreeper(m); continue }
        if (dist < CREEPER.bowMin) { await retreatFromCreeper(m, CREEPER.bowRetreat, 3000); continue }
        // Beyond bow range: close to bow range, never into fuse range.
        const p = bot.entity.position
        await sprintDir(m.position.x - p.x, m.position.z - p.z, 2500, () => {
          const e = bot.entities[mob.id]
          return !e || e.position.distanceTo(bot.entity.position) <= 18
        })
        continue
      }
      // Melee hit-and-run cycle: one hit, out to 7.5+, fuse wait, repeat.
      await equipBestWeapon()
      const reached = await approachCreeper(mob.id, deadline)
      m = bot.entities[mob.id]
      if (!m) break
      const dNow = m.position.distanceTo(bot.entity.position)
      if (!reached || dNow > 3.4) {
        approachFails++
        log('CREEPER approach failed', approachFails, 'dist', dNow.toFixed(1))
        if (dNow < CREEPER.safeWait) await retreatFromCreeper(m, CREEPER.retreat, 3000)
        if (approachFails >= 3) break
        await sleep(400)
        continue
      }
      approachFails = 0
      await bot.lookAt(m.position.offset(0, m.height * 0.8, 0), true).catch(() => {})
      bot.setControlState('forward', true); bot.setControlState('sprint', true)
      bot.attack(m)
      bot.clearControlStates()
      hits++; creeperHits++
      const hitAt = Date.now()
      log('CREEPER hit', hits, 'dist', dNow.toFixed(1), 'hp', bot.health)
      await retreatFromCreeper(m, CREEPER.retreat, 3200)
      await waitCreeperFuse(mob.id, hitAt)
    }
  } finally {
    bot.clearControlStates()
    try { bot.pathfinder.setGoal(null) } catch {}
    releaseCreeperClaim()
  }
  const dead = !bot.entities[mob.id]
  if (dead && hits > 0) {
    creeperKills++; noteKill('creeper')
    log('CREEPER killed hits', hits, 'totalKills', creeperKills, 'hp', bot.health)
    reportChat('苦力怕已打死')
    progress(`苦力怕已按打带跑规则打死（命中 ${hits} 下），未在建筑旁引爆。位置：${posText()}；生命：${bot.health}。`)
  } else {
    log('CREEPER fight end dead', dead, 'hits', hits, 'hp', bot.health)
  }
  return true
}
// Explicit task order ("除非有需要"): attack nearest mob of this name
// even if neutral/friendly. Players/bots are refused unconditionally.
async function attackNamedMob (name) {
  if (!name) throw new Error('attack needs name')
  const mob = bot.nearestEntity(e => e.type === 'mob' && e.name === name &&
    e.position.distanceTo(bot.entity.position) < 48)
  if (!mob) { log('COMBAT attack order: no', name, 'within 48'); return false }
  log('COMBAT attack order explicit', name, classifyMob(name))
  return fightMob(mob, { explicit: true })
}
// Bow+arrows supply (survival, never give): craft from inventory first,
// else take from an unlocked public chest (takeChest checks locks and
// logs the withdrawal). One bot fleet-wide at a time via claim file.
async function ensureBowArrows () {
  if (hasBowArrows()) return true
  const claimFile = path.join(__dirname, 'bow-fetch-claim.json')
  try {
    const c = JSON.parse(fs.readFileSync(claimFile, 'utf8'))
    if (c.bot !== bot.username && Date.now() - (c.ts || 0) < 5 * 60 * 1000) {
      log('BOW fetch claimed by', c.bot, 'standing off')
      return false
    }
  } catch {}
  try { fs.writeFileSync(claimFile, JSON.stringify({ bot: bot.username, ts: Date.now() })) } catch {}
  try {
    const count = n => bot.inventory.items().filter(i => i.name === n).reduce((s, i) => s + i.count, 0)
    log('BOW ensure start bow', count('bow'), 'arrows', count('arrow'),
      'string', count('string'), 'stick', count('stick'))
    if (!count('bow')) {
      if (count('string') >= 3 && count('stick') >= 3) {
        await craft('bow', 1).catch(e => log('BOW craft err', e.message))
      }
      if (!count('bow')) await takeChest('bow', 1).catch(e => log('BOW takeChest err', e.message))
    }
    if (count('arrow') < 16) {
      if (count('flint') >= 1 && count('stick') >= 1 && count('feather') >= 1) {
        await craft('arrow', 4).catch(e => log('BOW arrow craft err', e.message))
      }
      if (count('arrow') < 16) await takeChest('arrow', 32).catch(e => log('BOW arrow takeChest err', e.message))
    }
    const ok = hasBowArrows()
    log('BOW ensure done ready', ok, 'bow', count('bow'), 'arrows', count('arrow'))
    if (ok) progress('已备好弓和箭，敌对生物优先远程射击。位置：' + posText())
    return ok
  } finally {
    try {
      const c = JSON.parse(fs.readFileSync(claimFile, 'utf8'))
      if (c.bot === bot.username) fs.unlinkSync(claimFile)
    } catch {}
  }
}
async function approachMob (id, deadline, zigzag) {
  const t0 = Date.now()
  let phase = 0
  while (Date.now() < deadline && Date.now() - t0 < 9000) {
    const m = bot.entities[id]
    if (!m) return false
    const dist = m.position.distanceTo(bot.entity.position)
    if (dist <= 2.9) return true
    if (Math.abs(m.position.y - bot.entity.position.y) > 2 && !FLYING_MOBS.includes(m.name)) {
      try {
        await Promise.race([gotoNear(m.position, 2), sleep(5000)])
        try { bot.pathfinder.setGoal(null) } catch {}
      } catch {}
      const m2 = bot.entities[id]
      return !!m2 && m2.position.distanceTo(bot.entity.position) <= 3.4
    }
    const p = bot.entity.position
    let dx = m.position.x - p.x; let dz = m.position.z - p.z
    if (zigzag && dist > 5) {
      // Weave while closing on a shooter so arrows/missiles miss.
      phase++
      const side = phase % 2 === 0 ? 1 : -1
      const len = Math.hypot(dx, dz) || 1
      dx += (-dz / len) * dist * 0.45 * side
      dz += (dx / len) * dist * 0.45 * side
    }
    await sprintDir(dx, dz, zigzag ? 650 : 900, () => {
      const e = bot.entities[id]
      return !e || e.position.distanceTo(bot.entity.position) <= 2.9
    })
  }
  const m = bot.entities[id]
  return !!m && m.position.distanceTo(bot.entity.position) <= 3.4
}
// Proactive hostile fight (also neutral self-defense / explicit order).
// Bow first at 8-24 with strafe; melee otherwise. Creeper never comes
// here (fightCreeper hit-and-run). Players/bots refused outright.
async function fightMob (mob, opts = {}) {
  if (!mob || mob.type !== 'mob') return false
  if (mob.name === 'creeper') return fightCreeper(mob)
  const cls = classifyMob(mob.name)
  if (cls !== 'hostile' && !opts.selfDefense && !opts.explicit) {
    log('COMBAT refuse', cls, mob.name, '(neutral/friendly not attacked without need)')
    return false
  }
  const num = parseInt((bot.username.match(/\d+/) || ['1'])[0], 10)
  if (mob.position.distanceTo(bot.entity.position) > 6) await sleep((num % 8) * 120)
  let m = bot.entities[mob.id]
  if (!m) return false
  if (creeperClaimedByOther(m) && m.position.distanceTo(bot.entity.position) >= 5) {
    log('COMBAT claimed by other bot, standing off', m.name)
    return false
  }
  claimCreeper(m) // shared one-fight claim file (anti pile-on)
  const deadline = Date.now() + 60000
  let hits = 0; let shots = 0; let approachFails = 0
  log('COMBAT fight start', m.name, cls, 'dist', m.position.distanceTo(bot.entity.position).toFixed(1),
    'hp', bot.health, 'bow', hasBowArrows())
  try {
    while (Date.now() < deadline) {
      m = bot.entities[mob.id]
      if (!m) break
      claimCreeper(m)
      const dist = m.position.distanceTo(bot.entity.position)
      if (dist > 28) { log('COMBAT lost', m.name, 'dist', dist.toFixed(1)); break }
      if (bot.health <= 6) {
        log('COMBAT abort low health', bot.health)
        await retreatFromCreeper(m, 14, 4000)
        await eatFood().catch(() => {})
        break
      }
      const decision = bowDecision(dist, hasBowArrows())
      if (decision === 'shoot') {
        await shootMob(m); shots++
        const m2 = bot.entities[mob.id]
        if (m2 && RANGED_MOBS.includes(m2.name)) await strafeFromMob(m2)
        continue
      }
      if (decision === 'retreat') { await retreatFromCreeper(m, 11, 3000); continue }
      if (decision === 'close') {
        const p = bot.entity.position
        await sprintDir(m.position.x - p.x, m.position.z - p.z, 2500, () => {
          const e = bot.entities[mob.id]
          return !e || e.position.distanceTo(bot.entity.position) <= 18
        })
        continue
      }
      // Melee (no bow/arrows, or bow band unavailable).
      if (FLYING_MOBS.includes(m.name) && dist >= 5) {
        log('COMBAT flying mob without bow, not chasing', m.name)
        break
      }
      await equipBestWeapon()
      const reached = await approachMob(mob.id, deadline, RANGED_MOBS.includes(m.name))
      m = bot.entities[mob.id]
      if (!m) break
      if (!reached || m.position.distanceTo(bot.entity.position) > 3.4) {
        approachFails++
        log('COMBAT approach failed', approachFails, m.name)
        if (approachFails >= 3) break
        await sleep(400)
        continue
      }
      approachFails = 0
      for (let i = 0; i < 6; i++) {
        const e = bot.entities[mob.id]
        if (!e || bot.health <= 6) break
        if (e.position.distanceTo(bot.entity.position) > 3.4) break
        await bot.lookAt(e.position.offset(0, e.height * 0.8, 0), true).catch(() => {})
        bot.attack(e); hits++
        await sleep(600)
      }
    }
  } finally {
    bot.clearControlStates()
    try { bot.pathfinder.setGoal(null) } catch {}
    releaseCreeperClaim()
  }
  const dead = !bot.entities[mob.id]
  if (dead && (hits > 0 || shots > 0)) {
    hostileKills++; noteKill(mob.name)
    log('COMBAT killed', mob.name, 'hits', hits, 'shots', shots, 'totalKills', hostileKills, 'hp', bot.health)
    reportChat(`已打死 ${mob.name}`)
    await collectDrops(8).catch(() => {})
  } else {
    log('COMBAT fight end', mob.name, 'dead', dead, 'hits', hits, 'shots', shots, 'hp', bot.health)
  }
  return true
}
async function fightNearby (radius = 7) {
  const creeper = bot.nearestEntity(e => e.type === 'mob' && e.name === 'creeper' &&
    e.position.distanceTo(bot.entity.position) < Math.max(radius, 10) &&
    Math.abs(e.position.y - bot.entity.position.y) < 4)
  if (creeper && bot.health > 6) return fightCreeper(creeper)
  const mob = bot.nearestEntity(e => e.type === 'mob' && e.name !== 'creeper' &&
    shouldProactiveAttack(e.name) &&
    e.position.distanceTo(bot.entity.position) < Math.max(radius, 12) &&
    Math.abs(e.position.y - bot.entity.position.y) < 5)
  if (mob && bot.health > 6) return fightMob(mob)
  if (!mob) return false
  // Low health: do not trade hits; retreat and eat.
  log('FIGHT flee low health', mob.name, 'hp', bot.health)
  if (!cmdRunning) await retreatFromCreeper(mob, 14, 4000)
  await eatFood().catch(() => {})
  return true
}
// No-dig zones: bed house, cobble-gen trench, home core. digAt/placeAt refuse.
const NO_DIG = [
  { x1: -850, x2: -834, y1: 67, y2: 73, z1: -650, z2: -642, label: 'bed-house' },
  { x1: -825, x2: -813, y1: 69, y2: 72, z1: -636, z2: -632, label: 'cobble-gen' }
]
function inNoDig (x, y, z) {
  return NO_DIG.find(b => x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2 && z >= b.z1 && z <= b.z2)
}
async function shelterNight () {
  log('SHELTER night time', bot.time.timeOfDay, 'pos', bot.entity.position)
  // Spread out first: fleet bots respawning at the same spawn point used to
  // dig the same column deeper every night -> fall-death loop in the shaft.
  const Vec3 = require('vec3')
  const seed = [...(bot.username || 'MuseBot')].reduce((s, ch) => s + ch.charCodeAt(0), 0)
  const ang = (seed % 8) * Math.PI / 4
  const spread = bot.entity.position.offset(Math.round(Math.cos(ang) * 9), 0, Math.round(Math.sin(ang) * 9))
  try { await gotoNear({ x: spread.x, y: groundYAt(spread.x, spread.z), z: spread.z }, 1) } catch (e) { log('SHELTER spread err', e.message) }
  // dig a 3-deep hole and cap it, unless already under cover.
  // Never dig if the block 4 below is air/water/lava (shaft/cave fall risk).
  const startY = Math.floor(bot.entity.position.y)
  const deep = bot.blockAt(bot.entity.position.offset(0, -4, 0))
  if (!deep || deep.boundingBox !== 'block') {
    log('SHELTER unsafe below', deep?.name, '- staying put, fighting only in place')
    progress(`MuseBot 夜晚原地警戒（脚下不安全，未挖洞）。位置：${posText()}；生命：${bot.health}；饥饿：${bot.food}。`)
    while (bot.time.timeOfDay > 12000 && bot.time.timeOfDay < 23800) {
      if (bot.food < 14) await eatUp(16)
      await fightNearby(6)
      await sleep(3000)
    }
    return
  }
  const pick = bot.inventory.items().find(i => /pickaxe|shovel/.test(i.name))
  if (pick) await bot.equip(pick, 'hand')
  for (let i = 0; i < 3; i++) {
    const below = bot.blockAt(bot.entity.position.offset(0, -1, 0))
    if (below && bot.canDigBlock(below) && !/bedrock|lava|water/.test(below.name)) {
      try { await bot.dig(below) } catch (e) { log('SHELTER dig err', e.message); break }
      await sleep(500)
    } else break
  }
  const capItem = bot.inventory.items().find(i => /dirt|cobblestone|_planks|stone|grass_block/.test(i.name))
  if (capItem && bot.entity.position.y < startY - 1) {
    try {
      await bot.equip(capItem, 'hand')
      // cap ABOVE head: feet+3 (feet+2 intersects head -> suffocation deaths)
      const head = bot.entity.position.offset(0, 3, 0)
      const ref = bot.blockAt(head.offset(1, 0, 0))
      if (ref && ref.boundingBox === 'block') await bot.placeBlock(ref, new Vec3(-1, 0, 0))
      log('SHELTER capped at', bot.entity.position)
    } catch (e) { log('SHELTER cap err', e.message) }
  }
  const shelterPos = bot.entity.position.clone()
  progress(`MuseBot 夜晚躲避中。位置：${posText()}；生命：${bot.health}；饥饿：${bot.food}。`)
  while (bot.time.timeOfDay > 12000 && bot.time.timeOfDay < 23800) {
    if (bot.entity.position.distanceTo(shelterPos) > 6) { log('SHELTER aborted, position changed (respawn)'); return }
    if (bot.food < 14) await eatUp(16)
    // Attack only mobs already inside the hole; never leave shelter to fight.
    const mob = bot.nearestEntity(e => e.type === 'mob' && HOSTILE.includes(e.name) &&
      e.position.distanceTo(bot.entity.position) < 3.5)
    if (mob && mob.name === 'creeper') {
      // Never stand in the hole trading hits with a creeper: hit-and-run.
      await fightCreeper(mob)
    } else if (mob) {
      await equipBestWeapon()
      await bot.lookAt(mob.position.offset(0, mob.height * 0.8, 0))
      bot.attack(mob)
      log('SHELTER fighting inside', mob.name, 'hp', bot.health)
    }
    await sleep(3000)
    log('SHELTER waiting time', bot.time.timeOfDay, 'hp', bot.health)
  }
  log('SHELTER morning time', bot.time.timeOfDay, 'pos', bot.entity.position)
  // dig staircase out toward +x
  if (pick) await bot.equip(pick, 'hand')
  for (let i = 0; i < 4 && bot.entity.position.y < startY; i++) {
    const p = bot.entity.position
    for (const off of [[1, 1, 0], [1, 0, 0], [1, -1, 0]]) {
      const b = bot.blockAt(p.offset(off[0], off[1], off[2]))
      if (b && b.name !== 'air' && bot.canDigBlock(b)) { try { await bot.dig(b) } catch {} }
    }
    try { await gotoNear(p.offset(1, -1, 0), 0) } catch {}
    await sleep(400)
  }
  log('SHELTER out pos', bot.entity.position)
}
async function travelTo (tx, tz, label = '') {
  const deadline = Date.now() + 35 * 60 * 1000
  let stuck = 0
  log('TRAVEL start to', tx, tz, label, 'from', bot.entity.position, 'hp', bot.health, 'food', bot.food, 'time', bot.time.timeOfDay)
  progress(`MuseBot 开始前往目标 ${tx}, ${tz}${label ? '（' + label + '）' : ''}。当前位置：${posText()}；生命：${bot.health}；饥饿：${bot.food}；关键材料：${keyInv()}。`)
  while (Date.now() < deadline) {
    const p = bot.entity.position
    const dx = tx - p.x; const dz = tz - p.z
    const dist = Math.hypot(dx, dz)
    log('TRAVEL pos', p.x.toFixed(0), p.y.toFixed(0), p.z.toFixed(0), 'dist', dist.toFixed(0), 'hp', bot.health, 'food', bot.food, 'time', bot.time.timeOfDay)
    if (dist < 4) { log('TRAVEL arrived', p, 'inv:', invSummary()); reportChat(`回队到达 ${tx},${tz}`); progress(`MuseBot 已到达目标 ${tx}, ${tz}。位置：${posText()}；生命：${bot.health}；饥饿：${bot.food}。`); return true }
    if (Date.now() - lastProgressAt > 5 * 60 * 1000) progress(`MuseBot 赶路进度：位置 ${posText()}，距目标 ${tx}, ${tz} 还有 ${dist.toFixed(0)} 格；生命：${bot.health}；饥饿：${bot.food}；关键材料：${keyInv()}。`)
    if (bot.time.timeOfDay > 12500 && bot.time.timeOfDay < 23500 && dist > 250) { await shelterNight(); continue }
    if (bot.food < 14) await eatUp(16)
    if (bot.oxygenLevel !== undefined && bot.oxygenLevel < 12) {
      log('TRAVEL low oxygen', bot.oxygenLevel, 'surfacing')
      bot.setControlState('jump', true)
      await bot.lookAt(bot.entity.position.offset(dx / dist * 8, 2, dz / dist * 8))
      bot.setControlState('forward', true)
      await sleep(2500)
      bot.clearControlStates()
      continue
    }
    if (await fightNearby(9)) continue
    const rawCount = bot.inventory.items().filter(i => /^(beef|porkchop|chicken|mutton|rabbit|cod|salmon)$/.test(i.name) || /cooked_|bread|apple|carrot|berries/.test(i.name)).reduce((s, i) => s + i.count, 0)
    if (bot.food < 8 && rawCount < 2 && dist >= 40 && !(bot.time.timeOfDay > 12000 && bot.time.timeOfDay < 23500)) { log('TRAVEL hungry, hunting'); await hunt('food', 2).catch(e => log('TRAVEL hunt err', e.message)); await eatUp(16); await sleep(3000); continue }
    const step = Math.min(48, dist)
    let wx = p.x + dx / dist * step
    let wz = p.z + dz / dist * step
    if (stuck >= 2) { // sidestep
      const side = stuck % 2 === 0 ? 1 : -1
      wx += -dz / dist * 14 * side; wz += dx / dist * 14 * side
      log('TRAVEL sidestep', stuck, 'waypoint', wx.toFixed(0), wz.toFixed(0))
    }
    const wy = groundYAt(wx, wz)
    const before = p.clone()
    try {
      await Promise.race([
        gotoNear({ x: wx, y: wy, z: wz }, 2),
        sleep(60000).then(() => { bot.pathfinder.setGoal(null); throw new Error('goto timeout 60s') })
      ])
    } catch (e) { log('TRAVEL goto err', e.message) }
    const moved = bot.entity.position.distanceTo(before)
    if (moved < 3) {
      stuck++
      log('TRAVEL stuck count', stuck, 'moved', moved.toFixed(1))
      // manual push: look toward target, forward + jump; hole guard first:
      // never blind-push toward a deep drop ahead (sidestep next loop).
      try {
        const pushDrop = Math.max(holeAheadDrop(dx / dist, dz / dist, 0.95), holeAheadDrop(dx / dist, dz / dist, 1.9))
        if (pushDrop >= 4) {
          log('HOLE-GUARD manual push skipped, aheadDrop', pushDrop, 'pos', bot.entity.position)
        } else {
          await bot.lookAt(bot.entity.position.offset(dx / dist * 10, 1.5, dz / dist * 10))
          bot.setControlState('forward', true); bot.setControlState('jump', true); bot.setControlState('sprint', true)
          await sleep(3000)
          bot.clearControlStates()
        }
      } catch {}
      if (stuck > 14) { log('TRAVEL give up stuck at', bot.entity.position); progress(`MuseBot 赶路受阻：位置 ${posText()}，距目标 ${tx}, ${tz} 还有 ${dist.toFixed(0)} 格，多次寻路未能通过，需要处理。`); return false }
    } else stuck = 0
  }
  log('TRAVEL deadline at', bot.entity.position)
  return false
}
function villageScan () {
  const p = bot.entity.position
  const villagers = Object.values(bot.entities).filter(e => e.name === 'villager')
    .map(e => `${e.position.x.toFixed(0)},${e.position.y.toFixed(0)},${e.position.z.toFixed(0)} d${e.position.distanceTo(p).toFixed(0)}`)
  const beds = bot.findBlocks({ matching: b => /_bed$/.test(b.name), maxDistance: 64, count: 40 })
    .map(v => `${v.x},${v.y},${v.z}`)
  log('VILLAGE pos', p, 'villagers', villagers.length, villagers.join(' | '), 'beds', beds.length, beds.join(' | '))
}
async function takeBed () {
  villageScan()
  if (bot.inventory.items().some(i => /_bed$/.test(i.name))) { log('TAKEBED already have bed inv:', invSummary()); return true }
  const beds = bot.findBlocks({ matching: b => /_bed$/.test(b.name), maxDistance: 64, count: 40 })
  if (!beds.length) { log('TAKEBED no bed within 64'); return false }
  beds.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
  for (const bp of beds.slice(0, 6)) {
    const bed = bot.blockAt(bp)
    if (!bed || !/_bed$/.test(bed.name)) continue
    log('TAKEBED trying', bed.name, 'at', bp)
    try {
      await gotoNear(bp, 2)
      const axe = bot.inventory.items().find(i => /axe/.test(i.name) && !/pickaxe/.test(i.name))
      if (axe) await bot.equip(axe, 'hand')
      const b2 = bot.blockAt(bp)
      await bot.dig(b2)
      await sleep(800)
      await collectDrops(8)
      if (bot.inventory.items().some(i => /_bed$/.test(i.name))) {
        log('TAKEBED success inv:', invSummary(), 'pos', bot.entity.position)
        progress(`MuseBot 已在村庄取得一张床。位置：${posText()}；生命：${bot.health}；饥饿：${bot.food}。`)
        villageScan()
        return true
      }
    } catch (e) { log('TAKEBED err', e.message) }
  }
  log('TAKEBED failed inv:', invSummary())
  progress(`MuseBot 未能取得床。位置：${posText()}；背包：${invSummary()}。`)
  return false
}
async function digAt (x, y, z) {
  const zone = inNoDig(x, y, z)
  if (zone) { log('DIGAT refused, no-dig zone', zone.label, x, y, z); progress(`MuseBot 拒绝挖掘禁挖区（${zone.label}）${x}, ${y}, ${z}。`); return }
  // explicit digat may remove misplaced building blocks, but never
  // beds/chests/functional blocks or bedrock (checked after arrival)
  const dug = await digBlockVerified({ x, y, z }, 'DIGAT')
  if (dug) { await sleep(400); await collectDrops(6) }
  log('DIGAT done', x, y, z, 'dug', dug, 'inv:', invSummary())
}
async function ensureTable () {
  const mcData = require('minecraft-data')(bot.version)
  let table = bot.findBlock({ matching: mcData.blocksByName.crafting_table.id, maxDistance: 24 })
  if (table) { await gotoNear(table.position, 2); log('TABLE existing at', table.position); return table }
  if (!bot.inventory.items().some(i => i.name === 'crafting_table')) await craft('crafting_table', 1)
  await placeBlockNear('crafting_table')
  await sleep(600)
  table = bot.findBlock({ matching: mcData.blocksByName.crafting_table.id, maxDistance: 6 })
  log('TABLE placed at', table?.position)
  return table
}
async function getStone (want = 32) {
  const start = bot.entity.position.clone()
  log('GETSTONE start', start, 'want', want, 'inv:', invSummary())
  const countCobble = () => bot.inventory.items().filter(i => i.name === 'cobblestone').reduce((s, i) => s + i.count, 0)
  // staircase down toward +x until stone or y<=48
  const pick = () => bot.inventory.items().find(i => /pickaxe/.test(i.name))
  for (let step = 0; step < 24; step++) {
    const p = bot.entity.position
    const below = bot.blockAt(p.offset(0, -1, 0))
    const stoneNear = bot.findBlock({ matching: b => ['stone', 'cobblestone', 'andesite', 'diorite', 'granite'].includes(b.name), maxDistance: 6 })
    log('GETSTONE step', step, 'pos', p.x.toFixed(0), p.y.toFixed(0), p.z.toFixed(0), 'below', below?.name, 'stoneNear', stoneNear?.position, stoneNear?.name, 'cobble', countCobble())
    if (stoneNear && p.y < start.y - 2) break
    if (pick()) await bot.equip(pick(), 'hand')
    // dig step: front head, front feet, front below
    let dug = false
    for (const off of [[1, 1, 0], [1, 0, 0], [1, -1, 0]]) {
      const b = bot.blockAt(p.offset(off[0], off[1], off[2]))
      if (b && b.name !== 'air' && b.name !== 'water' && b.name !== 'lava' && bot.canDigBlock(b)) {
        try { await bot.dig(b); dug = true } catch (e) { log('GETSTONE dig err', e.message) }
      }
    }
    try { await gotoNear(p.offset(1, -1, 0), 0) } catch (e) { log('GETSTONE step goto err', e.message); if (!dug) break }
    await sleep(400)
    if (bot.food < 12) await eatFood().catch(() => {})
    await fightNearby(8)
  }
  // mine reachable stone; tunnel east when none reachable
  for (let t = 0; t < 160 && countCobble() < want; t++) {
    if (pick()) await bot.equip(pick(), 'hand')
    const blocks = bot.findBlocks({ matching: x => x.name === 'stone', maxDistance: 5, count: 20 })
      .map(pos => bot.blockAt(pos)).filter(b => b && bot.canDigBlock(b))
    if (blocks.length) {
      try { await bot.dig(blocks[0]) } catch (e) { log('GETSTONE mine err', e.message); await sleep(500) }
    } else {
      const p = bot.entity.position
      let dug = false
      for (const off of [[1, 1, 0], [1, 0, 0], [0, 1, 1], [0, 0, 1], [-1, 1, 0], [-1, 0, 0]]) {
        const b = bot.blockAt(p.offset(off[0], off[1], off[2]))
        if (b && !['air', 'water', 'lava', 'bedrock'].includes(b.name) && bot.canDigBlock(b)) {
          try { await bot.dig(b); dug = true } catch (e) { log('GETSTONE tunnel dig err', e.message) }
        }
      }
      if (!dug) { log('GETSTONE tunnel blocked'); break }
      try { await gotoNear(p.offset(1, 0, 0), 0) } catch {}
    }
    if (t % 8 === 0) log('GETSTONE mined t', t, 'cobble', countCobble(), 'pos', bot.entity.position)
    if (t % 6 === 5) await collectDrops(6)
    if (bot.food < 8) await eatFood().catch(() => {})
  }
  await collectDrops(10)
  log('GETSTONE done cobble', countCobble(), 'pos', bot.entity.position, 'inv:', invSummary())
  progress(`MuseBot 挖石阶段完成：圆石 ${countCobble()} 个。位置：${posText()}；关键材料：${keyInv()}。`)
  // climb back to start
  try { await gotoNear(start, 2); log('GETSTONE back at surface', bot.entity.position) } catch (e) { log('GETSTONE return err', e.message, 'pos', bot.entity.position) }
  return countCobble()
}
async function smelt (itemName, count = 1) {
  const mcData = require('minecraft-data')(bot.version)
  const furnaceIds = [mcData.blocksByName.furnace.id]
  if (/raw_|_ore$/.test(itemName) && mcData.blocksByName.blast_furnace) furnaceIds.unshift(mcData.blocksByName.blast_furnace.id)
  let furnaceBlock = bot.findBlock({ matching: furnaceIds, maxDistance: 24 })
  if (!furnaceBlock) {
    if (!bot.inventory.items().some(i => i.name === 'furnace')) { await ensureTable(); await craft('furnace', 1) }
    await placeBlockNear('furnace'); await sleep(600)
    furnaceBlock = bot.findBlock({ matching: mcData.blocksByName.furnace.id, maxDistance: 6 })
  }
  await gotoNear(furnaceBlock.position, 2)
  const furnace = await bot.openFurnace(furnaceBlock)
  // Manual shift-clicks (2026-12-20): prismarine putInput/putFuel moved items
  // into the furnace but smelting never progressed on 26.3 via Via; shift-click
  // lets the server place input/fuel itself. Window slots 0=input 1=fuel
  // 2=output; player inventory slot s maps to window slot s-6.
  const slotLog = () => log('SMELT slots in', furnace.inputItem()?.name, furnace.inputItem()?.count, 'fuel', furnace.fuelItem()?.name, furnace.fuelItem()?.count, 'out', furnace.outputItem()?.name, furnace.outputItem()?.count, 'raw', (furnace.slots || []).slice(0, 6).map((s, i) => i + ':' + (s ? s.name + 'x' + s.count : '-')).join(' '))
  slotLog()
  for (const s of [2, 0, 1]) { try { await bot.clickWindow(s, 0, 1); await sleep(350) } catch (e) { log('SMELT clear shift err', s, e.message) } }
  slotLog()
  const input = bot.inventory.items().find(i => i.name === itemName)
  if (!input) { log('SMELT no input', itemName); bot.closeWindow(furnace); return }
  const fuel = bot.inventory.items().find(i => /^(coal|charcoal)$/.test(i.name)) || bot.inventory.items().find(i => /_log$|_planks|bamboo/.test(i.name))
  if (!fuel) { log('SMELT no fuel'); bot.closeWindow(furnace); return }
  const want = Math.min(count, input.count)
  try { await bot.clickWindow(fuel.slot - 6, 0, 1); await sleep(500) } catch (e) { log('SMELT fuel shift err', e.message) }
  slotLog()
  const input2 = bot.inventory.items().find(i => i.name === itemName)
  if (!input2) { log('SMELT input vanished after fuel'); bot.closeWindow(furnace); return }
  try { await bot.clickWindow(input2.slot - 6, 0, 1); await sleep(500) } catch (e) { log('SMELT input shift err', e.message) }
  slotLog()
  log('SMELT started', itemName, 'x', want, 'fuel', fuel.name)
  const deadline = Date.now() + (want * 12 + 40) * 1000
  while (Date.now() < deadline) {
    await sleep(5000)
    slotLog()
    if (furnace.outputItem() && furnace.outputItem().count >= want) break
  }
  try { await bot.clickWindow(2, 0, 1); await sleep(500); log('SMELT output shift done') } catch (e) { log('SMELT output shift err', e.message) }
  slotLog()
  bot.closeWindow(furnace)
  log('SMELT done inv:', invSummary())
}
async function fillBucket (fluid = 'water') {
  const bucket = bot.inventory.items().find(i => i.name === 'bucket')
  if (!bucket) { log('BUCKET no empty bucket'); return false }
  const src = bot.findBlock({ matching: b => b.name === fluid, maxDistance: 48 })
  if (!src) { log('BUCKET no', fluid, 'within 48'); return false }
  log('BUCKET', fluid, 'source at', src.position)
  // Only level=0 sources can be bucketed; flowing fluid silently fails.
  const candidates = bot.findBlocks({ matching: b => b.name === fluid && (b.metadata === 0 || b.metadata === undefined), maxDistance: 48, count: 12 })
  log('BUCKET source candidates', candidates.map(p => `${p.x},${p.y},${p.z}`).join(' '))
  for (const pos of candidates) {
    // Stand in/above the source and look steeply down: shore-level shallow
    // rays hit the bank block first (blueprint section 1.2, method A/C).
    try { await gotoNear({ x: pos.x, y: pos.y + 1, z: pos.z }, 1) } catch { await gotoNear(pos, 2) }
    const bk = bot.inventory.items().find(i => i.name === 'bucket')
    if (!bk) break
    await bot.equip(bk, 'hand')
    const b = bot.blockAt(pos)
    if (!b || b.name !== fluid) continue
    if (b.metadata !== undefined && b.metadata !== 0) { log('BUCKET skip flowing level', b.metadata, pos); continue }
    for (const dy of [0.875, 0.5, 0.1]) {
      await bot.lookAt(b.position.offset(0.5, dy, 0.5), true)
      await sleep(300)
      log('BUCKET try', pos, 'dy', dy, 'held', bot.heldItem?.name, bot.heldItem?.count, 'cursor', bot.blockAtCursor(6)?.name, bot.blockAtCursor(6)?.position)
      bot.activateItem()
      await sleep(700)
      if (bot.inventory.items().some(i => i.name === fluid + '_bucket')) break
    }
    if (bot.inventory.items().some(i => i.name === fluid + '_bucket')) break
  }
  log('BUCKET after fill inv:', invSummary())
  return bot.inventory.items().some(i => i.name === fluid + '_bucket')
}
async function pourBucket (x, y, z) {
  const Vec3 = require('vec3')
  const bucket = bot.inventory.items().find(i => /_bucket$/.test(i.name) && i.name !== 'bucket')
  if (!bucket) { log('POUR no filled bucket'); return }
  // Stand adjacent south of target, steep downward ray: shallow rays from
  // 3 blocks away hit bamboo/walls first and waste the bucket (2026-12-19).
  // If coordinator already placed us within reach (e.g. on trench wall), stay.
  const distNow = bot.entity.position.distanceTo(new Vec3(x + 0.5, y, z + 0.5))
  if (distNow > 3) {
    try { await gotoNear({ x, y, z: z + 2 }, 1) } catch { await gotoNear({ x, y, z }, 2) }
  }
  await bot.equip(bucket, 'hand')
  // pour onto top face of block below target
  const below = bot.blockAt(new Vec3(x, y - 1, z))
  await bot.lookAt(new Vec3(x + 0.5, y - 0.5, z + 0.5), true)
  await sleep(400)
  const cursor = bot.blockAtCursor(6)
  log('POUR try held', bot.heldItem?.name, 'below', below?.name, 'cursor', cursor?.name, cursor?.position)
  if (!cursor || cursor.position.x !== x || cursor.position.z !== z) {
    log('POUR aborted, ray blocked by', cursor?.name, cursor?.position, '- bucket kept')
    return
  }
  bot.activateItem()
  await sleep(800)
  log('POUR', bucket.name, 'at', x, y, z, 'block now', bot.blockAt(new Vec3(x, y, z))?.name, 'inv:', invSummary())
}
// Cobblestone generator at flat area: origin = cobble mining point.
// Layout (y = ground top): water trench west, lava east elevated, cobble forms at origin.
//   y+1:            [lava contained]
//   y  : [water][flow][COBBLE][wall]
// Built with cobblestone/dirt blocks from inventory; needs water_bucket + lava_bucket.
async function buildGen (x, y, z) {
  const Vec3 = require('vec3')
  log('BUILDGEN at', x, y, z, 'inv:', invSummary())
  const place = async (bx, by, bz) => {
    const cur = bot.blockAt(new Vec3(bx, by, bz))
    if (cur && cur.boundingBox === 'block') return
    const item = bot.inventory.items().find(i => /cobblestone|dirt|stone|_planks/.test(i.name))
    if (!item) throw new Error('no building blocks')
    await placeAt(item.name, bx, by, bz)
  }
  // floor + walls around channel x-3..x+1
  for (let bx = x - 3; bx <= x + 1; bx++) {
    await place(bx, y - 1, z)
    await place(bx, y, z - 1)
    await place(bx, y, z + 1)
  }
  await place(x + 1, y, z) // east wall behind cobble point
  await place(x - 4, y, z) // west wall behind water
  // lava container east of cobble point, one up: floor at y (x+1 is wall) -> lava at x+1,y+1 with walls
  await place(x + 1, y + 1, z - 1)
  await place(x + 1, y + 1, z + 1)
  await place(x + 2, y + 1, z)
  await place(x + 2, y, z)
  log('BUILDGEN structure done, pouring water then lava')
  // water at west end x-3,y,z ; lava at x+1,y+1,z (flows west/down onto water flow at x,y,z)
  const wb = bot.inventory.items().find(i => i.name === 'water_bucket')
  const lb = bot.inventory.items().find(i => i.name === 'lava_bucket')
  if (!wb || !lb) { log('BUILDGEN missing buckets water', !!wb, 'lava', !!lb); return false }
  await pourBucket(x - 3, y, z)
  await sleep(2000)
  await pourBucket(x + 1, y + 1, z)
  await sleep(4000)
  for (let bx = x - 3; bx <= x + 1; bx++) {
    log('BUILDGEN block', bx, y, z, bot.blockAt(new Vec3(bx, y, z))?.name, '| above', bot.blockAt(new Vec3(bx, y + 1, z))?.name)
  }
  log('BUILDGEN done cobble point block', bot.blockAt(new Vec3(x, y, z))?.name)
  progress(`MuseBot 刷石机结构已建成。刷石点：${x}, ${y}, ${z}，当前方块：${bot.blockAt(new Vec3(x, y, z))?.name}；下一步实测产出。`)
  return true
}
async function mineGen (x, y, z, want = 16) {
  const Vec3 = require('vec3')
  const before = bot.inventory.items().filter(i => i.name === 'cobblestone').reduce((s, i) => s + i.count, 0)
  const startedAt = Date.now()
  // Alcove south of gen cell; never stand in the trench.
  try { await gotoNear({ x, y, z: z + 1 }, 1) } catch { await gotoNear({ x, y, z }, 3) }
  for (let t = 0; t < want + 80; t++) {
    const b = bot.blockAt(new Vec3(x, y, z))
    log('MINEGEN t', t, 'block', b?.name, 'cobble inv', bot.inventory.items().filter(i => i.name === 'cobblestone').reduce((s, i) => s + i.count, 0))
    if (b && (b.name === 'cobblestone' || b.name === 'stone')) {
      const pick = bot.inventory.items().find(i => /pickaxe/.test(i.name))
      if (pick) await bot.equip(pick, 'hand')
      try { await bot.dig(b) } catch (e) { log('MINEGEN dig err', e.message) }
      await sleep(600); await collectDrops(3)
    } else await sleep(1200)
    const now = bot.inventory.items().filter(i => i.name === 'cobblestone').reduce((s, i) => s + i.count, 0)
    if (now - before >= want) break
  }
  const after = bot.inventory.items().filter(i => i.name === 'cobblestone').reduce((s, i) => s + i.count, 0)
  const mins = (Date.now() - startedAt) / 60000
  log('MINEGEN done gained', after - before, 'minutes', mins.toFixed(2), 'perMinute', ((after - before) / mins).toFixed(1), 'inv:', invSummary())
  progress(`MuseBot 刷石机实测完成：本次取得圆石 ${after - before} 个。位置：${posText()}；关键材料：${keyInv()}。`)
  return after - before
}
