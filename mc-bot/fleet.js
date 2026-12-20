// Fleet runner: up to 10 MuseBot workers in ONE Node process (PC RAM is tight:
// ~600MB free at design time; 10 separate processes would OOM the box).
// Each worker runs the existing bot.js source in its own vm context with
// per-bot username / password file / status+cmd+goal files. Shared module
// cache (mineflayer, minecraft-data) keeps incremental RAM per bot low.
// Control files in this dir:
//   fleet-config.json  {"bots":[{"name":"MuseBot","role":"leader"},...]}
//                      edit to add bots live (staggered login, RAM guard)
//   cmd-<name>.json    one command object, same schema as bot.js cmd.json
//                      (leader MuseBot also accepts legacy cmd.json)
//   status-<name>.json written by each bot every 10s (leader also status.json)
//   progress.jsonl     shared, text prefixed with bot name (Telegram forwards)
//   fleet-status.json  aggregate written by this runner every 10s
// Passwords: muse_tools\mc-bot-password.txt (leader, existing) and
// muse_tools\mc-bot-password-<name>.txt (others). Never printed.
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const os = require('os')

const DIR = __dirname
const TOOLS_DIR = path.join(DIR, '..')
const MIN_FREE_MB = parseInt(process.env.FLEET_MIN_FREE_MB || '600')
// Bots 11-20 only join while free RAM stays above ~1GB (user order 2026-12-19:
// closed WeChat to free RAM, expand to 20 keeping roughly 1GB free).
const MIN_FREE_MB_EXPAND = parseInt(process.env.FLEET_MIN_FREE_MB_EXPAND || '1000')
const LOGIN_GAP_MS = parseInt(process.env.FLEET_LOGIN_GAP_MS || '25000')
// Sharding (2026-12-20 user order): split fleet across 2-3 Node processes to
// spread single-thread load. FLEET_SHARDS=3, FLEET_SHARD=0|1|2; bots are
// dealt interleaved by config index (10 bots -> 4/3/3). Each shard writes
// fleet-status-shard<N>.json; shard 0 also writes merged fleet-status.json
// for idle-dispatcher / GLM / Telegram. Cmd files stay per-bot name, so
// routing is implicit: only the owning shard's worker reads its cmd file.
const SHARDS = Math.max(1, parseInt(process.env.FLEET_SHARDS || '1'))
const SHARD = Math.min(SHARDS - 1, Math.max(0, parseInt(process.env.FLEET_SHARD || '0')))
function shardBots (cfg) {
  return (cfg.bots || []).map((b, i) => ({ ...b, _idx: i + 1 }))
    .filter(b => (b._idx - 1) % SHARDS === SHARD)
}

function log (...a) { console.log(new Date().toISOString(), '[fleet]', ...a) }
function progress (text) {
  const line = JSON.stringify({ ts: new Date().toISOString(), text }) + '\n'
  try { fs.appendFileSync(path.join(DIR, 'progress.jsonl'), line) } catch {}
  log('PROGRESS', text)
}
function freeMB () { return Math.round(os.freemem() / 1048576) }

const botSource = fs.readFileSync(path.join(DIR, 'bot.js'), 'utf8')

// Rules/memory files (user 2026-12-20 13:37/13:38): BOT-RULES.md (one),
// memory/<name>.md per bot, memory/SHARED.md pool. A NEW bot added to
// fleet-config / start-fleet auto-creates its memory file here before
// first start; rules/shared auto-created if missing, never overwritten.
function ensureBotFiles (name) {
  const created = []
  const memDir = path.join(DIR, 'memory')
  try { fs.mkdirSync(memDir, { recursive: true }) } catch {}
  const put = (file, content, label) => {
    try { fs.writeFileSync(file, content, { flag: 'wx' }); created.push(label) } catch {}
  }
  put(path.join(DIR, 'BOT-RULES.md'),
    '# MuseBot 规则（唯一规则文件）\n\n> 自动创建：新规则只改本文件。\n\n```json\n' +
    JSON.stringify({ version: 'auto', taskThreadsPerBot: 3, creeper: { proactiveKill: true, hitRange: 2.8, retreatDistance: 7.5, safeWaitDistance: 6.5, detectRange: 16 }, homeAreaNoDig: { xMin: -852, xMax: -818, zMin: -678, zMax: -632, yMin: 58, yMax: 86 }, chatReportThrottleSec: 30 }, null, 2) +
    '\n```\n', 'BOT-RULES.md')
  put(path.join(memDir, 'SHARED.md'),
    '# MuseBot 共享记忆池\n\n> 自动创建。全队共享事实，只写确证并注明日期。\n\n## 事件追加（bot.js 自动追加）\n', 'memory/SHARED.md')
  if (name) {
    put(path.join(memDir, name + '.md'),
      '# ' + name + ' 个人记忆\n\n> 自动创建于 ' + new Date().toISOString().slice(0, 10) +
      '（新 bot 首次创建/启动）。规则见 `../BOT-RULES.md`，共享事实见 `SHARED.md`。无确证写未知，不编造。\n\n' +
      '- 编号：未知（按名字数字站队）\n- 床位：未知（禁占 luke 床）\n- 装备：未知（现况现查）\n' +
      '- 重要物品：无已知\n- 任务历史：无（新建 bot）\n- 死亡：无记录\n\n## 事件追加（bot.js 自动追加）\n',
      'memory/' + name + '.md')
  }
  if (created.length) log('auto-created files', created.join(', '))
  return created
}

function transformSource (cfg) {
  const name = cfg.name
  const leader = name === 'MuseBot'
  const pwFile = leader
    ? path.join(TOOLS_DIR, 'mc-bot-password.txt')
    : path.join(TOOLS_DIR, `mc-bot-password-${name}.txt`)
  let src = botSource
  const must = (from, to) => {
    if (!src.includes(from)) throw new Error(`transform anchor missing: ${from.slice(0, 60)}`)
    src = src.split(from).join(to)
  }
  // label progress/log text with bot name FIRST (later inserts contain name)
  src = src.split('MuseBot').join(name)
  // identity + credentials
  must(`username: '${name}'`, `username: '${name}'`)
  must("const PW_FILE = process.env.MC_PW_FILE || path.join(__dirname, '..', 'mc-bot-password.txt')",
    `const PW_FILE = ${JSON.stringify(pwFile)}`)
  // small view distance: less RAM here and fewer chunks loaded on server
  must("version: VERSION, auth: 'offline', hideErrors: false",
    "version: VERSION, auth: 'offline', hideErrors: false, viewDistance: 'tiny', checkTimeoutInterval: 60000")
  // per-bot state files (leader keeps legacy names for Telegram compat)
  if (!leader) {
    must("'status.json'", `'status-${name}.json'`)
    must("'cmd.json'", `'cmd-${name}.json'`)
    must("'goal.json'", `'goal-${name}.json'`)
    must("'decision.log'", `'decision-${name}.log'`)
  }
  // deterministic command chain only: no Groq goal loop in fleet mode
  // (it previously dug up the bed and fought the coordinator for pathfinder)
  must('try { groqKey = JSON.parse(fs.readFileSync(GROQ_SECRETS, \'utf8\')).groqApiKey } catch (e) { log(\'GROQ key load fail\', e.message) }',
    'groqKey = null // fleet mode: coordinator issues deterministic commands')
  // new bots: skip stage-1 auto chop; go straight to guard/cmd mode
  if (!leader) {
    must('if (bot.inventory.items().length > 0) { log(\'MAIN skip stage1, guard mode\'); watchCmdFile(); return }',
      'log(\'MAIN fleet guard mode\'); watchCmdFile(); return')
  }
  // expose cmd execution state in status.json for the coordinator
  must('let authed = false', 'let authed = false\nlet cmdBusy = false; let lastCmd = \'\'; let lastCmdErr = \'\'; let lastCmdAt = 0')
  must('busy: busyTask, goal,', `busy: busyTask || cmdBusy, cmdBusy, lastCmd, lastCmdErr, lastCmdAt, name: '${name}', role: '${cfg.role || ''}', goal,`)
  must('log(\'CMD\', JSON.stringify(c))',
    'log(\'CMD\', JSON.stringify(c)); cmdBusy = true; lastCmd = c.cmd || \'\'; lastCmdErr = \'\'')
  must('} catch (e) { log(\'CMD err\', e.message) }',
    '} catch (e) { log(\'CMD err\', e.message); lastCmdErr = e.message } cmdBusy = false; lastCmdAt = Date.now()')
  return src
}

const workers = new Map() // name -> {cfg, startedAt}

// Per-shard pathfinding concurrency gate (see bot.js gotoNear). Limit
// simultaneous A* goto per shard so main-thread tick/keepalive keep up.
const PF_LIMIT = Math.max(1, parseInt(process.env.FLEET_PF_CONCURRENCY || '2'))
const pfGate = (() => {
  let active = 0
  const queue = []
  function release () {
    active = Math.max(0, active - 1)
    const next = queue.shift()
    if (next) { active++; next(release) }
  }
  return {
    limit: PF_LIMIT,
    stats: () => ({ active, queued: queue.length, limit: PF_LIMIT }),
    acquire (timeoutMs) {
      if (active < PF_LIMIT) { active++; return Promise.resolve(release) }
      return new Promise(resolve => {
        const entry = r => { clearTimeout(timer); resolve(r) }
        const timer = setTimeout(() => {
          const i = queue.indexOf(entry)
          if (i >= 0) queue.splice(i, 1)
          active++; resolve(release)
        }, timeoutMs || 90000)
        queue.push(entry)
      })
    }
  }
})()
log('pathfinding gate limit', PF_LIMIT, 'per shard')

// Protocol grey test: mc-version-shard<N>.txt overrides bot protocol
// (mineflayer latest supports max 26.1; server is 26.3 via Via).
function mcVersionForShard () {
  try {
    const v = fs.readFileSync(path.join(DIR, `mc-version-shard${SHARD}.txt`), 'utf8').trim()
    if (/^[0-9.]+$/.test(v)) return v
  } catch {}
  return '1.21.1'
}
function startWorker (cfg) {
  ensureBotFiles(cfg.name)
  const src = transformSource(cfg)
  const sandbox = {
    console: {
      log: (...a) => console.log(new Date().toISOString(), `[${cfg.name}]`, ...a),
      error: (...a) => console.error(new Date().toISOString(), `[${cfg.name}]`, ...a),
      warn: (...a) => console.warn(new Date().toISOString(), `[${cfg.name}]`, ...a)
    },
    process: {
      env: { ...process.env, MC_VERSION: mcVersionForShard() },
      exit: code => { log(cfg.name, 'worker exit', code, '(fleet keeps running)'); workers.delete(cfg.name) },
      argv: process.argv,
      cwd: () => DIR
    },
    Buffer,
    setTimeout, clearTimeout, setInterval, clearInterval,
    __dirname: DIR,
    __FLEET_PF_GATE: pfGate,
    __filename: path.join(DIR, 'bot.js'),
    require: require('module').createRequire(path.join(DIR, 'bot.js'))
  }
  sandbox.global = sandbox
  vm.createContext(sandbox)
  new vm.Script(src, { filename: `bot-${cfg.name}.js` }).runInContext(sandbox)
  workers.set(cfg.name, { cfg, startedAt: Date.now() })
  log('started worker', cfg.name, 'role', cfg.role || '-', 'freeMB', freeMB())
}

function readConfig () {
  try { return JSON.parse(fs.readFileSync(path.join(DIR, 'fleet-config.json'), 'utf8')) } catch { return { bots: [] } }
}

let adding = false
let lastGuardProgressAt = 0
async function syncWorkers () {
  if (adding) return
  adding = true
  try {
    const cfg = readConfig()
    // Deleted bots (removed from fleet-config by delete-bot): stop just
    // that worker via its cmd file quit; other bots/shards untouched.
    const wanted = new Set(shardBots(cfg).map(b => b.name))
    for (const name of [...workers.keys()]) {
      if (!wanted.has(name)) {
        log('bot removed from config, quitting worker', name)
        try { fs.writeFileSync(path.join(DIR, name === 'MuseBot' ? 'cmd.json' : `cmd-${name}.json`), JSON.stringify({ cmd: 'quit', id: Date.now() })) } catch {}
        workers.delete(name)
      }
    }
    for (const botCfg of shardBots(cfg)) {
      ensureBotFiles(botCfg.name)
      if (workers.has(botCfg.name)) continue
      const needMB = botCfg._idx > 10 ? MIN_FREE_MB_EXPAND : MIN_FREE_MB
      if (freeMB() < needMB) {
        log('RAM guard: freeMB', freeMB(), '<', needMB, '- postponing', botCfg.name)
        if (Date.now() - lastGuardProgressAt > 10 * 60 * 1000) {
          lastGuardProgressAt = Date.now()
          progress(`舰队内存守卫：可用内存约 ${freeMB()}MB（需 ${needMB}MB），暂缓上线 ${botCfg.name}，等内存恢复再加。`)
        }
        break
      }
      try { startWorker(botCfg) } catch (e) { log('startWorker fail', botCfg.name, e.message); progress(`${botCfg.name} 启动失败：${e.message}`) }
      await new Promise(r => setTimeout(r, LOGIN_GAP_MS))
    }
  } finally { adding = false }
}

function readBotStatus (name) {
  const file = name === 'MuseBot' ? 'status.json' : `status-${name}.json`
  try {
    const st = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'))
    // stale status (worker offline / stopped) counts as offline
    if (Date.now() - Date.parse(st.ts || 0) > 45000) return { name, online: false }
    return { name, ...st }
  } catch { return { name, online: false } }
}
function aggregateStatus () {
  const bots = [...workers.keys()].map(readBotStatus)
  const agg = { ts: new Date().toISOString(), freeMB: freeMB(), shard: SHARD, shards: SHARDS, count: bots.length, pf: pfGate.stats(), bots }
  try { fs.writeFileSync(path.join(DIR, `fleet-status-shard${SHARD}.json`), JSON.stringify(agg)) } catch {}
  // Merged fleet-status.json is owned by notify.js (separate notify
  // process, 2026-12-20 architecture) so aggregation/routing work does
  // not run on a bot movement main thread.
}

if (require.main === module) {
  log('fleet runner up shard', SHARD, '/', SHARDS, 'freeMB', freeMB(), 'shard bots', shardBots(readConfig()).map(b => b.name).join(','))
  progress(`舰队指挥进程 ${SHARD + 1}/${SHARDS} 已启动。可用内存约 ${freeMB()}MB，机器人将错峰上线。`)
  syncWorkers()
  setInterval(syncWorkers, 8000)
  setInterval(aggregateStatus, 10000)
}
module.exports = { transformSource, ensureBotFiles }
