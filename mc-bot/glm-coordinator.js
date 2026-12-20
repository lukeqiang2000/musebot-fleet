// GLM fleet-goal consumer (mc-bot side). Deterministic cmd chain stays primary:
// this process only assigns whitelisted deterministic commands to IDLE bots,
// rate-limited, with no-dig guards. Telegram writes fleet-goal.json
// (see FLEET-GOAL-FORMAT.md). Key: ../glm_key.txt, never logged.
const fs = require('fs')
const path = require('path')
const https = require('https')
const crypto = require('crypto')

const DIR = __dirname
const GOAL_FILE = path.join(DIR, 'fleet-goal.json')
const STATUS_FILE = path.join(DIR, 'fleet-status.json')
const STATE_FILE = path.join(DIR, 'glm-coordinator-state.json')
const LOG_FILE = path.join(DIR, 'glm-coordinator.log')
const KEY_FILE = path.join(DIR, '..', 'glm_key.txt')
const MODEL = 'glm-4-flash'
const HOME = { x: -832, z: -640 }
const MIN_INTERVAL_MS = 75 * 1000
const MAX_PER_HOUR = 20
const MAX_PER_DAY = 200
const CIRCUIT_MS = 30 * 60 * 1000
const NO_DIG = [
  { x1: -850, x2: -834, y1: 67, y2: 73, z1: -650, z2: -642, label: 'bed-house' },
  { x1: -825, x2: -813, y1: 69, y2: 72, z1: -636, z2: -632, label: 'cobble-gen' }
]
const CRAFT_OK = new Set(['stick', 'crafting_table', 'wooden_pickaxe', 'wooden_sword',
  'stone_pickaxe', 'stone_sword', 'furnace', 'chest', 'torch', 'oak_planks', 'spruce_planks',
  'birch_planks', 'cobblestone_slab', 'bucket', 'shears', 'white_bed'])

function log (...a) {
  const line = new Date().toISOString() + ' [glm-coord] ' + a.join(' ') + '\n'
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 1024 * 1024) {
      fs.renameSync(LOG_FILE, LOG_FILE + '.1')
    }
    fs.appendFileSync(LOG_FILE, line)
  } catch {}
  console.log(line.trim())
}
function progress (text) {
  try { fs.appendFileSync(path.join(DIR, 'progress.jsonl'), JSON.stringify({ ts: new Date().toISOString(), text }) + '\n') } catch {}
}
function loadState () {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) } catch {
    return { lastGoalId: '', lastHash: '', day: '', callsToday: 0, callTimes: [], lastCallAt: 0, circuitUntil: 0, failStreak: 0, history: [] }
  }
}
function saveState (s) { try { fs.writeFileSync(STATE_FILE, JSON.stringify(s)) } catch {} }
function inNoDig (x, y, z) {
  return NO_DIG.find(b => x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2 && z >= b.z1 && z <= b.z2)
}
function num (v, lo, hi) { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n) : null }

// Validate one GLM assignment -> deterministic cmd object or null.
function validate (a, idleNames) {
  if (!a || !idleNames.includes(a.bot)) return null
  const args = a.args || {}
  switch (a.cmd) {
    case 'travel': {
      const x = num(args.x, -30000, 30000); const z = num(args.z, -30000, 30000)
      if (x === null || z === null || inNoDig(x, 69, z)) return null
      return { bot: a.bot, cmd: { cmd: 'travel', x, z, label: String(args.label || 'glm').slice(0, 40) } }
    }
    case 'goto': {
      const x = num(args.x, HOME.x - 64, HOME.x + 64)
      const y = num(args.y, 40, 90)
      const z = num(args.z, HOME.z - 64, HOME.z + 64)
      if (x === null || y === null || z === null || inNoDig(x, y, z)) return null
      return { bot: a.bot, cmd: { cmd: 'goto', x, y, z, range: 2 } }
    }
    case 'chop': return { bot: a.bot, cmd: { cmd: 'chop', count: num(args.count || 10, 1, 32) || 10 } }
    case 'hunt': return ['sheep', 'cow', 'pig', 'chicken', 'rabbit', 'food'].includes(args.animal)
      ? { bot: a.bot, cmd: { cmd: 'hunt', animal: args.animal, count: num(args.count || 3, 1, 10) || 3 } } : null
    case 'craft': return CRAFT_OK.has(args.item)
      ? { bot: a.bot, cmd: { cmd: 'craft', item: args.item, count: num(args.count || 1, 1, 16) || 1 } } : null
    case 'eat': case 'sleep': case 'collect': return { bot: a.bot, cmd: { cmd: a.cmd } }
    case 'scanwide': return { bot: a.bot, cmd: { cmd: 'scanwide', radius: num(args.radius || 16, 4, 24) || 16 } }
    case 'getstone': return { bot: a.bot, cmd: { cmd: 'getstone', count: num(args.count || 32, 1, 128) || 32 } }
    case 'buildgen': case 'minegen': {
      const x = num(args.x, -830, -810); const y = num(args.y, 66, 72); const z = num(args.z, -638, -630)
      if (x === null || y === null || z === null) return null
      const c = { cmd: a.cmd, x, y, z }
      if (a.cmd === 'minegen') c.count = num(args.count || 64, 1, 512) || 64
      return { bot: a.bot, cmd: c }
    }
    default: return null // digat/placeat/takebed/quit/chat etc: deterministic chain only
  }
}

// Tolerant extraction: fences, prose around JSON, top-level array,
// {tasks:[...]} variants, trailing commas, truncated tail salvage.
function parseAssignments (content) {
  const text = String(content || '').replace(/```(?:json)?/gi, '').trim()
  const candidates = []
  const firstObj = text.indexOf('{'); const lastObj = text.lastIndexOf('}')
  if (firstObj >= 0 && lastObj > firstObj) candidates.push(text.slice(firstObj, lastObj + 1))
  const firstArr = text.indexOf('['); const lastArr = text.lastIndexOf(']')
  if (firstArr >= 0 && lastArr > firstArr) candidates.push(text.slice(firstArr, lastArr + 1))
  candidates.push(text)
  for (const c of candidates) {
    for (const variant of [c, c.replace(/,\s*([}\]])/g, '$1')]) {
      try {
        const v = JSON.parse(variant)
        if (Array.isArray(v)) return { assignments: v }
        if (v && Array.isArray(v.assignments)) return v
        if (v && Array.isArray(v.tasks)) return { assignments: v.tasks }
        if (v && Array.isArray(v.actions)) return { assignments: v.actions }
      } catch {}
    }
  }
  // Salvage complete assignment objects from a truncated reply.
  const salvaged = []
  const re = /\{\s*"bot"\s*:/g
  let m
  while ((m = re.exec(text)) !== null) {
    let depth = 0; let end = -1; let inStr = false; let esc = false
    for (let i = m.index; i < text.length; i++) {
      const ch = text[i]
      if (esc) { esc = false; continue }
      if (ch === '\\') { esc = true; continue }
      if (ch === '"') inStr = !inStr
      if (inStr) continue
      if (ch === '{') depth++
      if (ch === '}' && --depth === 0) { end = i; break }
    }
    if (end > m.index) {
      try { salvaged.push(JSON.parse(text.slice(m.index, end + 1).replace(/,\s*([}\]])/g, '$1'))) } catch {}
    }
  }
  if (salvaged.length) return { assignments: salvaged }
  throw new Error('glm parse fail raw=' + text.slice(0, 300).replace(/\s+/g, ' '))
}

function callGlm (key, goal, idleBots, history) {
  return new Promise((resolve, reject) => {
    const state = idleBots.map(b => ({
      name: b.name, role: b.role || '', pos: b.pos, health: b.health, food: b.food,
      inventory: String(b.inventory || '').slice(0, 200)
    }))
    const body = JSON.stringify({
      model: MODEL, temperature: 0.2, max_tokens: 2000,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'You assign Minecraft survival bots. Reply ONLY JSON: {"assignments":[{"bot":"MuseBot","cmd":"chop","args":{"count":10},"why":"short"}]}. Allowed cmd: travel{x,z}, goto{x,y,z near home -832,-640}, chop{count}, hunt{animal,count}, craft{item,count}, eat, sleep, collect, scanwide{radius}, getstone{count}, buildgen{x,y,z}, minegen{x,y,z,count}. Never attack players or villagers. Never dig beds or structures. Home is -832,-640. Cobble generator blueprint: water -824,70,-634, gen cell -817,70,-634, lava -814,70,-634. Movement rule: long-distance return may use OP teleport by coordinator; short distance and collecting use walking/vehicles. Assign at most 8 idle bots, each at most one task; omit bots that should wait. Keep why under 5 words.' },
        { role: 'user', content: `Goal: ${goal}\nIdle bots: ${JSON.stringify(state)}\nRecent assignments: ${JSON.stringify(history.slice(-5))}` }
      ]
    })
    const req = https.request({
      host: 'open.bigmodel.cn', path: '/api/paas/v4/chat/completions', method: 'POST', timeout: 30000,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, 'Content-Length': Buffer.byteLength(body) }
    }, res => {
      let data = ''
      res.on('data', d => { data += d })
      res.on('end', () => {
        if (res.statusCode === 429) return reject(Object.assign(new Error('glm 429'), { rateLimited: true }))
        if (res.statusCode !== 200) return reject(new Error('glm http ' + res.statusCode))
        try {
          const msg = JSON.parse(data).choices[0].message || {}
          const content = msg.content || msg.reasoning_content || ''
          resolve(parseAssignments(content))
        } catch (e) { reject(e) }
      })
    })
    req.on('timeout', () => req.destroy(new Error('glm timeout')))
    req.on('error', reject)
    req.end(body)
  })
}

let key = null
try { key = fs.readFileSync(KEY_FILE, 'utf8').trim() } catch { log('glm key file unreadable, coordinator idle (deterministic chain unaffected)') }

async function tick () {
  if (!key) return
  let goalObj
  try { goalObj = JSON.parse(fs.readFileSync(GOAL_FILE, 'utf8')) } catch { return }
  const goal = String(goalObj.goal || goalObj.text || goalObj.instruction || '').trim()
  const id = String(goalObj.id || '')
  if (!goal || !id) return
  const hash = crypto.createHash('sha256').update(id + '|' + goal).digest('hex')
  const s = loadState()
  const now = Date.now()
  const today = new Date().toISOString().slice(0, 10)
  if (s.day !== today) { s.day = today; s.callsToday = 0; s.callTimes = [] }
  if (now < s.circuitUntil) return
  if (now - s.lastCallAt < MIN_INTERVAL_MS) return
  s.callTimes = (s.callTimes || []).filter(t => now - t < 3600 * 1000)
  if (s.callTimes.length >= MAX_PER_HOUR || s.callsToday >= MAX_PER_DAY) return
  // dedup 2026-12-20: coordinator lock = highest priority channel;
  // GLM stands down while coordinator gear/build orders are active.
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(DIR, 'coord-lock.json'), 'utf8'))
    if (Number(lock.until || 0) * 1000 > now) { log('coord lock active, glm stands down'); return }
  } catch {}
  // idle bots only; never preempt deterministic commands
  let fleet
  try { fleet = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')) } catch { return }
  let idle = (fleet.bots || []).filter(b => b.online && b.authed && !b.busy && !b.cmdBusy)
  if (Array.isArray(goalObj.bots) && goalObj.bots.length) idle = idle.filter(b => goalObj.bots.includes(b.name))
  idle = idle.filter(b => {
    const f = path.join(DIR, b.name === 'MuseBot' ? 'cmd.json' : `cmd-${b.name}.json`)
    try { return !fs.readFileSync(f, 'utf8').trim() } catch { return true }
  })
  if (!idle.length) return
  const isNewGoal = hash !== s.lastHash
  log('calling glm goalId=' + id + ' new=' + isNewGoal + ' idle=' + idle.map(b => b.name).join(','))
  s.lastCallAt = now; s.callsToday++; s.callTimes.push(now); saveState(s)
  try {
    const out = await callGlm(key, goal, idle, s.history || [])
    s.failStreak = 0
    const idleNames = idle.map(b => b.name)
    const done = []
    for (const a of (out.assignments || []).slice(0, idle.length)) {
      const v = validate(a, idleNames)
      if (!v) { log('rejected assignment', JSON.stringify(a).slice(0, 160)); continue }
      const f = path.join(DIR, v.bot === 'MuseBot' ? 'cmd.json' : `cmd-${v.bot}.json`)
      try {
        if (fs.readFileSync(f, 'utf8').trim()) { log('skip busy cmd file', v.bot); continue }
      } catch {}
      fs.writeFileSync(f, JSON.stringify(v.cmd))
      done.push(v.bot + ':' + v.cmd.cmd)
      log('assigned', v.bot, JSON.stringify(v.cmd), String(a.why || '').slice(0, 80))
    }
    s.lastGoalId = id; s.lastHash = hash
    s.history = [...(s.history || []), { ts: new Date().toISOString(), goalId: id, assigned: done }].slice(-20)
    saveState(s)
    if (done.length) progress('GLM 决策已派活：' + done.join('、') + '。')
  } catch (e) {
    s.failStreak = (s.failStreak || 0) + 1
    if (e.rateLimited || s.failStreak >= 3) { s.circuitUntil = now + CIRCUIT_MS; log('glm circuit open 30min:', e.message) } else log('glm call fail:', e.message)
    saveState(s)
  }
}

if (require.main === module) {
  log('glm-coordinator up, model=' + MODEL + ' keyLoaded=' + !!key +
    ' limits interval75s hour20 day200')
  if (process.argv.includes('--selftest')) {
    const fake = [
      { name: 'MuseBot7', pos: { x: -828, y: 76, z: -661 }, health: 20, food: 20, inventory: '' },
      { name: 'MuseBot9', pos: { x: -826, y: 76, z: -661 }, health: 20, food: 20, inventory: '' }
    ]
    callGlm(key, 'Build house second floor beds first, collect wood and wool, walk only, no give', fake, [])
      .then(out => {
        const ok = (out.assignments || []).map(a => validate(a, fake.map(b => b.name))).filter(Boolean)
        log('glm selftest parse ok assignments=' + (out.assignments || []).length +
          ' validated=' + ok.length + ' ' + JSON.stringify(out.assignments).slice(0, 400))
        process.exit(ok.length ? 0 : 2)
      })
      .catch(e => { log('glm selftest fail', e.message); process.exit(1) })
  } else {
    tick().catch(e => log('tick err', e.message))
    setInterval(() => tick().catch(e => log('tick err', e.message)), 20000)
  }
}
module.exports = { validate, inNoDig, parseAssignments }
