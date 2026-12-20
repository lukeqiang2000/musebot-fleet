// Observer bot: Muse joins the server to watch the fleet, read-only.
// Tries username Muse first; if AuthMe login fails (already registered with
// unknown password), falls back to MuseCmd with a fresh registration.
// Passwords are generated into muse_tools files, never printed.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const https = require('https')
const mineflayer = require('mineflayer')
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder')

const TOOLS = path.join(__dirname, '..')
function pwFor (name) {
  const f = path.join(TOOLS, `mc-observer-password-${name}.txt`)
  try {
    const v = fs.readFileSync(f, 'utf8').trim()
    if (v) return v
  } catch {}
  const v = crypto.randomBytes(18).toString('base64url')
  fs.writeFileSync(f, v + '\n', { mode: 0o600 })
  return v
}
function log (...a) { console.log(new Date().toISOString(), ...a) }

let currentUser = null
let bot = null
let authed = false
let authTimer = null

function writeStatus (extra) {
  const st = Object.assign({ ts: new Date().toISOString(), user: currentUser, authed }, extra || {})
  try { fs.writeFileSync(path.join(__dirname, 'observer-status.json'), JSON.stringify(st, null, 1)) } catch {}
}

function scan () {
  if (!bot || !bot.entity) return
  const p = bot.entity.position
  const players = Object.keys(bot.players || {})
  const nearby = []
  for (const e of Object.values(bot.entities || {})) {
    if (!e || e === bot.entity || !e.position) continue
    if (e.type !== 'player' && !e.username) continue
    const d = e.position.distanceTo(p)
    nearby.push({
      name: e.username || e.name || '?',
      x: Math.round(e.position.x * 10) / 10,
      y: Math.round(e.position.y * 10) / 10,
      z: Math.round(e.position.z * 10) / 10,
      dist: Math.round(d * 10) / 10
    })
  }
  nearby.sort((a, b) => a.dist - b.dist)
  let beds = []
  try {
    const found = bot.findBlocks({
      matching: b => b && /_bed$/.test(b.name),
      maxDistance: 48,
      count: 80
    })
    beds = found.map(v => ({ x: v.x, y: v.y, z: v.z }))
  } catch (e) { beds = [{ error: e.message }] }
  // Look toward luke if visible, so the observer faces the action.
  try {
    const luke = bot.players && bot.players.luke && bot.players.luke.entity
    if (luke) bot.lookAt(luke.position.offset(0, 1.6, 0), true)
  } catch {}
  writeStatus({
    pos: { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, z: Math.round(p.z * 10) / 10 },
    health: bot.health, food: bot.food,
    playerCount: players.length, players,
    nearby, bedCount: beds.length, beds
  })
}

// ---------- In-game chat relay (2026-12-20) ----------
// luke talks in game chat; observer Muse replies in game via API cascade
// (Gemini -> Groq -> GLM, identity: Muse, not Dolphin). Every message is
// logged to game-chat-inbox.jsonl / game-chat-log.jsonl for the main-chat
// side to read. Main-chat side can also make Muse speak by writing
// observer-say.json {"text":"..."}. Command-like messages are recorded to
// game-commands.jsonl and written to fleet-goal.json for GLM dispatch.
const OWNERS = ['luke', 'lukepad', 'lukes']
// Player summon/commands (2026-12-20): !bot ... for any real player,
// max 3 bots each; owner/admin/special-users exempt. See player-commands.js.
const { PlayerCommands } = require('./player-commands')
let playerCmds = null
function fleetStatusList () {
  try {
    const agg = JSON.parse(fs.readFileSync(path.join(__dirname, 'fleet-status.json'), 'utf8'))
    const bots = agg.bots || agg
    return (Array.isArray(bots) ? bots : Object.values(bots))
      .map(b => ({ name: b.name, online: !!b.online, busy: !!b.busy,
        health: b.health, food: b.food, pos: b.pos, inventory: b.inventory }))
      .filter(b => b.name)
  } catch { return [] }
}
function initPlayerCmds () {
  playerCmds = new PlayerCommands({
    dir: __dirname,
    dispatch: (name, cmd) => {
      try {
        fs.appendFileSync(path.join(__dirname, 'cmd-inbox.jsonl'),
          JSON.stringify({ name, cmd }) + '\n')
      } catch (e) { log('PLAYERCMD dispatch fail', e.message) }
    },
    reply: text => { chatChain = chatChain.then(() => sayInGame(text, 'player-cmd')).catch(() => {}) },
    // Private whisper for Telegram binding codes (never public chat,
    // never logged with the code).
    whisper: (player, text) => {
      chatChain = chatChain.then(async () => {
        if (!bot || !authed) { log('WHISPER skipped, not authed'); return }
        try { bot.chat(`/msg ${player} ${text}`) } catch (e) { log('WHISPER fail', e.message) }
        appendJsonl(CHAT_LOG_FILE, { ts: new Date().toISOString(), dir: 'out', from: currentUser, text: `(私聊 ${player}) 绑定码已发送`, source: 'player-bind' })
        await new Promise(r => setTimeout(r, 700))
      }).catch(() => {})
    },
    // OP list file if present (admins exempt); LuckPerms checked via file sync
    isAdmin: name => {
      try {
        const ops = JSON.parse(fs.readFileSync(path.join(__dirname, 'admin-users.json'), 'utf8'))
        return (ops.users || ops).map(s => String(s).toLowerCase()).includes(name.toLowerCase())
      } catch { return false }
    },
    fleetStatus: fleetStatusList,
    // 一键退出所有 bot (manager only, checked in player-commands):
    // hidden PowerShell kills loop parents + fleet/observer/notify/
    // glm node processes (mc-bot dir + known scripts only, after a
    // short delay so the reply gets out); MC java never matched.
    exitAll: (player, online) => {
      log('EXITALL by', player, 'online', online)
      const ps = 'Start-Sleep -Seconds 3; ' +
        'Get-CimInstance Win32_Process | Where-Object { ' +
        "($_.Name -eq 'node.exe' -or $_.Name -eq 'cmd.exe') -and " +
        "$_.CommandLine -like '*mc-bot*' -and " +
        "($_.CommandLine -match 'fleet\\.js|bot\\.js|observer\\.js|" +
        "notify\\.js|glm-coordinator\\.js') } | " +
        'Sort-Object { if ($_.Name -eq \'cmd.exe\') { 0 } else { 1 } } | ' +
        'ForEach-Object { Stop-Process -Id $_.ProcessId -Force ' +
        '-ErrorAction SilentlyContinue }'
      try {
        require('child_process').spawn('powershell',
          ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps],
          { detached: true, stdio: 'ignore', windowsHide: true }).unref()
      } catch (e) { log('EXITALL spawn fail', e.message) }
    },
    log
  })
}
// /bot plugin queue: BotCmd Paper plugin appends player-cmd-queue.jsonl
let queueOffset = 0
setInterval(() => {
  const f = path.join(__dirname, 'player-cmd-queue.jsonl')
  let raw
  try { raw = fs.readFileSync(f, 'utf8') } catch { return }
  if (raw.length < queueOffset) queueOffset = 0
  if (raw.length === queueOffset) return
  const chunk = raw.slice(queueOffset)
  queueOffset = raw.length
  if (!playerCmds) initPlayerCmds()
  for (const line of chunk.split('\n')) {
    if (!line.trim()) continue
    try {
      const o = JSON.parse(line.replace(/^\uFEFF/, ''))
      if (o.admin) { // sync admin list for exempt check
        try {
          const af = path.join(__dirname, 'admin-users.json')
          const cur = JSON.parse(fs.readFileSync(af, 'utf8'))
          const users = cur.users || cur
          if (!users.includes(o.player)) { users.push(o.player); fs.writeFileSync(af, JSON.stringify({ users })) }
        } catch { try { fs.writeFileSync(path.join(__dirname, 'admin-users.json'), JSON.stringify({ users: [o.player] })) } catch {} }
      }
      playerCmds.handle(o.player, '!bot ' + (o.args || '帮助'))
    } catch (e) { log('PLAYERCMD queue parse err', e.message) }
  }
}, 1000)
const INBOX_FILE = path.join(__dirname, 'game-chat-inbox.jsonl')
const CHAT_LOG_FILE = path.join(__dirname, 'game-chat-log.jsonl')
const GAME_CMD_FILE = path.join(__dirname, 'game-commands.jsonl')
const SAY_FILE = path.join(__dirname, 'observer-say.json')
const FLEET_GOAL_FILE = path.join(__dirname, 'fleet-goal.json')
const chatHistory = []
let chatChain = Promise.resolve()

function appendJsonl (file, obj) {
  try { fs.appendFileSync(file, JSON.stringify(obj) + '\n') } catch (e) { log('CHAT log fail', e.message) }
}
function splitChat (text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  const parts = []
  let rest = clean
  while (rest.length > 90) {
    let cut = rest.lastIndexOf('。', 90)
    if (cut < 30) cut = rest.lastIndexOf('，', 90)
    if (cut < 30) cut = 90
    else cut += 1
    parts.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) parts.push(rest)
  return parts.slice(0, 6)
}
async function sayInGame (text, source) {
  if (!bot || !authed) { log('CHAT say skipped, not authed'); return false }
  const parts = splitChat(text)
  for (const p of parts) {
    try { bot.chat(p) } catch (e) { log('CHAT say fail', e.message); return false }
    appendJsonl(CHAT_LOG_FILE, { ts: new Date().toISOString(), dir: 'out', from: currentUser, text: p, source: source || 'api' })
    await new Promise(r => setTimeout(r, 700))
  }
  return parts.length > 0
}
function postJson (host, urlPath, headers, bodyObj, timeoutMs) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(bodyObj)
    const req = https.request({
      host, path: urlPath, method: 'POST', timeout: timeoutMs || 25000,
      headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, headers)
    }, res => {
      let data = ''
      res.on('data', d => { data += d })
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('http ' + res.statusCode))
        try { resolve(JSON.parse(data)) } catch (e) { reject(e) }
      })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end(body)
  })
}
function readSecrets () {
  const out = {}
  try {
    const s = JSON.parse(fs.readFileSync(process.env.MUSEBOT_SECRETS_FILE || path.join(TOOLS, 'secrets.json'), 'utf8'))
    out.gemini = s.geminiApiKey; out.groq = s.groqApiKey
  } catch {}
  try { out.glm = fs.readFileSync(path.join(TOOLS, 'glm_key.txt'), 'utf8').trim() } catch {}
  return out
}
async function apiReply (userText) {
  const keys = readSecrets()
  const pos = bot && bot.entity ? bot.entity.position : null
  const players = bot ? Object.keys(bot.players || {}) : []
  const system = '你是 Muse 本人，正在 Minecraft 游戏里以观察者身份站在服主身边，和他通过游戏聊天对话。' +
    '你不是 Dolphin，不要自称 Dolphin。回复简短口语，像真人在游戏里打字，一般 1-3 句、不超过 200 字，不要用 markdown。' +
    '背景：机器人舰队在生存模式干活，先装备防护再建房子，夜晚回二楼睡自己的床，不占别人的床；禁止传送（tp），全部走路寻路或交通工具，物品不 give，自卫反击。' +
    '你负责盯指挥、汇报进度。不知道的就说不知道，不要编造进度数字。' +
    (pos ? `你现在坐标约 ${Math.round(pos.x)},${Math.round(pos.y)},${Math.round(pos.z)}。` : '') +
    `在线玩家：${players.join(',')}。`
  const hist = chatHistory.slice(-12)
  const errors = []
  if (keys.gemini) {
    try {
      const contents = hist.map(h => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: h.text }] }))
      contents.push({ role: 'user', parts: [{ text: userText }] })
      const r = await postJson('generativelanguage.googleapis.com',
        '/v1beta/models/gemini-flash-latest:generateContent',
        { 'x-goog-api-key': keys.gemini },
        { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { maxOutputTokens: 500, temperature: 0.7 } })
      const t = r.candidates && r.candidates[0] && r.candidates[0].content &&
        (r.candidates[0].content.parts || []).map(p => p.text || '').join('')
      if (t && t.trim()) return { text: t.trim(), provider: 'gemini' }
      errors.push('gemini empty')
    } catch (e) { errors.push('gemini ' + e.message) }
  }
  const oaMessages = [{ role: 'system', content: system }]
    .concat(hist.map(h => ({ role: h.role, content: h.text })))
    .concat([{ role: 'user', content: userText }])
  if (keys.groq) {
    try {
      const r = await postJson('api.groq.com', '/openai/v1/chat/completions',
        { Authorization: 'Bearer ' + keys.groq },
        { model: 'openai/gpt-oss-120b', messages: oaMessages, max_tokens: 500, temperature: 0.7 })
      const t = r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content
      if (t && t.trim()) return { text: t.trim(), provider: 'groq' }
      errors.push('groq empty')
    } catch (e) { errors.push('groq ' + e.message) }
  }
  if (keys.glm) {
    try {
      const r = await postJson('open.bigmodel.cn', '/api/paas/v4/chat/completions',
        { Authorization: 'Bearer ' + keys.glm },
        { model: 'glm-4-flash', messages: oaMessages, max_tokens: 500, temperature: 0.7 })
      const t = r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content
      if (t && t.trim()) return { text: t.trim(), provider: 'glm' }
      errors.push('glm empty')
    } catch (e) { errors.push('glm ' + e.message) }
  }
  log('CHAT api cascade failed:', errors.join('; '))
  return null
}
const COMMAND_RE = /(让他们|派人|去挖|去砍|去建|建房|装备|睡觉|站队|集合|回来|停下|停止|开始|继续|白天|设.*重生|高炉|熔炉|刷铁|刷石|收集|挖铁|砍树|猎|tp|传送)/
async function handleOwnerChat (username, message) {
  const ts = new Date().toISOString()
  appendJsonl(INBOX_FILE, { ts, from: username, text: message })
  appendJsonl(CHAT_LOG_FILE, { ts, dir: 'in', from: username, text: message })
  log('CHAT in', username, message.slice(0, 120))
  if (COMMAND_RE.test(message)) {
    appendJsonl(GAME_CMD_FILE, { ts, from: username, text: message, status: 'recorded' })
    try {
      const id = 'game-' + Date.now()
      fs.writeFileSync(FLEET_GOAL_FILE, JSON.stringify({ id, goal: message, ts }, null, 1))
      log('CHAT command -> fleet-goal', id)
    } catch (e) { log('CHAT fleet-goal write fail', e.message) }
    chatHistory.push({ role: 'user', text: message })
    const ack = '收到，已记下并转给舰队指挥：' + message.slice(0, 60)
    chatHistory.push({ role: 'assistant', text: ack })
    await sayInGame(ack, 'command-ack')
    return
  }
  const reply = await apiReply(message)
  chatHistory.push({ role: 'user', text: message })
  if (reply) {
    chatHistory.push({ role: 'assistant', text: reply.text })
    log('CHAT reply via', reply.provider)
    await sayInGame(reply.text, reply.provider)
  } else {
    const fb = '收到，我在。刚才回复通道卡了一下，你再说一遍？'
    chatHistory.push({ role: 'assistant', text: fb })
    await sayInGame(fb, 'fallback')
  }
  while (chatHistory.length > 24) chatHistory.shift()
}
function pollSayFile () {
  let raw
  try { raw = fs.readFileSync(SAY_FILE, 'utf8') } catch { return }
  if (!raw.trim()) return
  try { fs.writeFileSync(SAY_FILE, '') } catch {}
  let text = raw.trim()
  try {
    const o = JSON.parse(raw)
    text = o.text || (Array.isArray(o.lines) ? o.lines.join(' ') : text)
  } catch {}
  if (text) {
    log('CHAT say-file:', text.slice(0, 120))
    chatChain = chatChain.then(() => sayInGame(text, 'say-file')).catch(e => log('CHAT say-file err', e.message))
  }
}
setInterval(pollSayFile, 1000)

// Observer own-bed command (2026-12-20 user: do not take anyone else's bed).
// observer-cmd.json {"action":"ownbed","x":-826,"z":-661}: walk stairs to
// 2F empty slot, place own white_bed from inventory, activate it.
const OBS_CMD_FILE = path.join(__dirname, 'observer-cmd.json')
let obsCmdRunning = false
async function obsGoto (x, y, z, range) {
  await Promise.race([
    bot.pathfinder.goto(new goals.GoalNear(x, y, z, range || 1)),
    new Promise((_, rej) => setTimeout(() => rej(new Error('goto timeout')), 30000))
  ])
}
async function handleObsCmd (c) {
  if (!bot || !authed || obsCmdRunning) return
  obsCmdRunning = true
  try {
    if (c.action === 'ownbed') {
      const inv = bot.inventory.items().map(i => i.name + 'x' + i.count).join(' ')
      log('OBS ownbed start inv:', inv)
      const bedItem = bot.inventory.items().find(i => /_bed$/.test(i.name))
      if (!bedItem) { log('OBS ownbed no bed in inventory'); await sayInGame('我背包里还没有床，等机器人给我一张公共床。', 'ownbed'); return }
      try { await obsGoto(-828, 76, -662, 1) } catch (e) { log('OBS goto mid err', e.message) }
      try { await obsGoto(-826, 76, -662, 1) } catch (e) { log('OBS goto stairbot err', e.message) }
      await obsGoto(-825, 80, -667, 1)
      await obsGoto(c.x, 80, c.z + 2, 1)
      const target = bot.blockAt(bot.entity.position.offset(0, 0, 0)) // placeholder
      const Vec3 = require('vec3')
      const bedPos = new Vec3(c.x, 80, c.z)
      const existing = bot.blockAt(bedPos)
      if (existing && /_bed$/.test(existing.name)) { log('OBS ownbed slot occupied, not taking'); return }
      await bot.equip(bedItem, 'hand')
      const floor = bot.blockAt(bedPos.offset(0, -1, 0))
      await bot.lookAt(bedPos.offset(0.5, 0, 0.5), true)
      await bot.placeBlock(floor, new Vec3(0, 1, 0))
      log('OBS ownbed placed at', c.x, 80, c.z)
      await new Promise(r => setTimeout(r, 800))
      const placed = bot.blockAt(bedPos) || bot.blockAt(bedPos.offset(0, 0, -1))
      if (placed) { try { await bot.activateBlock(placed); log('OBS ownbed activated', placed.position) } catch (e) { log('OBS ownbed activate err', e.message) } }
      await sayInGame('我回来了，刚在二楼放了自己的床并点了床设重生点，不占别人的床。', 'ownbed')
      scan()
    }
  } catch (e) { log('OBS cmd err', e.message) } finally { obsCmdRunning = false }
}
setInterval(() => {
  let raw
  try { raw = fs.readFileSync(OBS_CMD_FILE, 'utf8') } catch { return }
  if (!raw.trim()) return
  try { fs.writeFileSync(OBS_CMD_FILE, '') } catch {}
  try { handleObsCmd(JSON.parse(raw)) } catch (e) { log('OBS cmd parse err', e.message) }
}, 1000)

function start (username, isFallback) {
  currentUser = username
  authed = false
  const password = pwFor(username)
  log('START observer as', username, isFallback ? '(fallback)' : '')
  writeStatus({ stage: 'connecting' })
  bot = mineflayer.createBot({
    host: '127.0.0.1', port: 25565, username,
    version: '26.1', auth: 'offline', hideErrors: false
  })
  bot.loadPlugin(pathfinder)
  let authStage = 0
  const failAuth = why => {
    if (authed) return
    log('AUTH FAIL', username, why)
    clearTimeout(authTimer)
    try { bot.quit('auth fallback') } catch {}
    if (!isFallback) setTimeout(() => start('MuseCmd', true), 3000)
    else writeStatus({ stage: 'auth-failed', why })
  }
  bot.on('login', () => log('LOGIN ok', username, bot.version))
  bot.on('spawn', () => {
    log('SPAWN', username, bot.entity.position)
    try {
      const mcData = require('minecraft-data')(bot.version)
      const mv = new Movements(bot, mcData)
      mv.canDig = false; mv.allowParkour = false; mv.canOpenDoors = true; mv.maxDropDown = 3
      bot.pathfinder.setMovements(mv)
    } catch (e) { log('OBS movements err', e.message) }
    if (!authed && authStage === 0) {
      authStage = 1
      setTimeout(() => { bot.chat(`/login ${password}`); log('AUTH sent login') }, 1500)
      setTimeout(() => {
        if (!authed) { bot.chat(`/register ${password} ${password}`); log('AUTH sent register') }
      }, 5000)
      authTimer = setTimeout(() => failAuth('timeout 25s not authed'), 25000)
    }
    scan()
  })
  bot.on('message', msg => {
    const t = msg.toString()
    if (/successful login|successfully (logged|registered)|logged in!|you are now logged|登录成功|注册成功/i.test(t) && !authed) {
      authed = true
      clearTimeout(authTimer)
      log('AUTHED', username)
      scan()
    } else if (!authed && /wrong password|incorrect password|密码错误|already registered|already exists|已被注册|已注册/i.test(t)) {
      log('AUTH MSG>', t.slice(0, 160))
      // Give register attempt a chance if this was only the login failure
      // for a fresh account; if register also fails, timeout/fallback hits.
      if (/already registered|already exists|已被注册/i.test(t)) failAuth('already registered, password unknown')
    } else if (/login|register|password|登录|注册/i.test(t)) {
      log('CHAT-AUTH>', t.slice(0, 160))
    }
  })
  bot.on('chat', (username, message) => {
    if (!authed || username === currentUser) return
    if (/^!bot\b/i.test(message.trim())) {
      if (!playerCmds) initPlayerCmds()
      playerCmds.handle(username, message)
      return
    }
    if (!OWNERS.includes(username)) return
    chatChain = chatChain.then(() => handleOwnerChat(username, message))
      .catch(e => log('CHAT handle err', e.message))
  })
  bot.on('whisper', (username, message) => {
    if (!authed || username === currentUser) return
    // /msg Muse !bot ... also works
    if (/^!bot\b/i.test(message.trim())) {
      if (!playerCmds) initPlayerCmds()
      playerCmds.handle(username, message)
      return
    }
    if (!OWNERS.includes(username)) return
    chatChain = chatChain.then(() => handleOwnerChat(username, message))
      .catch(e => log('CHAT whisper handle err', e.message))
  })
  bot.on('death', () => { log('DEATH respawning'); setTimeout(() => { try { bot.respawn() } catch {} }, 1000) })
  bot.on('kicked', r => { log('KICKED', JSON.stringify(r).slice(0, 300)); writeStatus({ stage: 'kicked' }) })
  bot.on('error', e => log('ERROR', e.message))
  bot.on('end', r => {
    log('END', username, r)
    if (!authed && !isFallback) { /* failAuth path handles restart */ return }
    writeStatus({ stage: 'ended', reason: String(r) })
    // Stay available: reconnect same identity after 15s if dropped.
    if (authed) setTimeout(() => start(username, isFallback), 15000)
  })
}

setInterval(scan, 5000)
start(process.env.OBS_USER || 'Muse', false)
