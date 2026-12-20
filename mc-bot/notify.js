// Notify process (2026-12-20 architecture): separate Node process so
// status aggregation and command routing never run on a bot movement
// main thread (3 shard processes keep connection/physics/movement).
// Duties:
//  - aggregate status-<name>.json -> fleet-status.json every 10s
//    (aggregation compute in a worker_thread pool of 1)
//  - route cmd-inbox.jsonl lines {"name":"MuseBot3","cmd":{...}} to
//    per-bot cmd files (direct cmd-<name>.json writes still work)
//  - expose notify-status.json heartbeat for idle/GLM/coordinator
// Chat reporting stays in each bot (only the bot can speak in game),
// throttled >=30s per bot in bot.js.
const fs = require('fs')
const path = require('path')
const os = require('os')
const { Worker } = require('worker_threads')

const DIR = __dirname
function log (...a) { console.log(new Date().toISOString(), '[notify]', ...a) }
function freeMB () { return Math.round(os.freemem() / 1048576) }

const workerSrc = `
const { parentPort } = require('worker_threads')
parentPort.on('message', (msg) => {
  const bots = msg.bots || []
  const online = bots.filter(b => b.online)
  parentPort.postMessage({
    ts: new Date().toISOString(),
    freeMB: msg.freeMB,
    shards: 3,
    count: online.length,
    bots,
    summary: online.map(b => b.name).join(',')
  })
})`
let aggWorker = null
try {
  aggWorker = new Worker(workerSrc, { eval: true })
  aggWorker.on('error', e => { log('agg worker err', e.message); aggWorker = null })
  log('aggregation worker_thread up')
} catch (e) { log('agg worker start fail, inline fallback', e.message) }

function readConfig () {
  try { return JSON.parse(fs.readFileSync(path.join(DIR, 'fleet-config.json'), 'utf8')) } catch { return { bots: [] } }
}
function readBotStatus (name) {
  const file = name === 'MuseBot' ? 'status.json' : `status-${name}.json`
  try {
    const st = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'))
    if (Date.now() - Date.parse(st.ts || 0) > 45000) return { name, online: false }
    return { name, ...st }
  } catch { return { name, online: false } }
}
function writeMerged (merged) {
  try { fs.writeFileSync(path.join(DIR, 'fleet-status.json'), JSON.stringify(merged)) } catch {}
  try {
    fs.writeFileSync(path.join(DIR, 'notify-status.json'), JSON.stringify({
      ts: merged.ts, freeMB: merged.freeMB, online: merged.count,
      summary: merged.summary || '', pid: process.pid
    }))
  } catch {}
}
if (aggWorker) aggWorker.on('message', writeMerged)
function aggregate () {
  const bots = (readConfig().bots || []).map(b => readBotStatus(b.name))
  if (aggWorker) aggWorker.postMessage({ bots, freeMB: freeMB() })
  else writeMerged({ ts: new Date().toISOString(), freeMB: freeMB(), shards: 3, count: bots.filter(b => b.online).length, bots, summary: bots.filter(b => b.online).map(b => b.name).join(',') })
}

// Command inbox routing: append-only jsonl, offset persisted.
const inboxFile = path.join(DIR, 'cmd-inbox.jsonl')
const stateFile = path.join(DIR, 'notify-state.json')
let inboxOffset = 0
try { inboxOffset = JSON.parse(fs.readFileSync(stateFile, 'utf8')).inboxOffset || 0 } catch {}
function routeInbox () {
  let raw
  try { raw = fs.readFileSync(inboxFile, 'utf8') } catch { return }
  if (raw.length < inboxOffset) inboxOffset = 0
  const fresh = raw.slice(inboxOffset)
  if (!fresh.trim()) return
  const lines = fresh.split('\n')
  // keep last partial line for next round
  const complete = fresh.endsWith('\n') ? lines : lines.slice(0, -1)
  let consumed = 0
  for (const line of complete) {
    consumed += line.length + 1
    if (!line.trim()) continue
    try {
      const item = JSON.parse(line)
      const name = item.name
      if (!/^MuseBot\\d*$/.test(name || '')) { log('inbox skip bad name'); continue }
      const file = name === 'MuseBot' ? 'cmd.json' : `cmd-${name}.json`
      fs.writeFileSync(path.join(DIR, file), JSON.stringify(item.cmd))
      log('inbox routed ->', name, item.cmd && item.cmd.cmd)
    } catch (e) { log('inbox line err', e.message) }
  }
  inboxOffset += consumed
  try { fs.writeFileSync(stateFile, JSON.stringify({ inboxOffset })) } catch {}
}

log('notify process up pid', process.pid, 'freeMB', freeMB())
aggregate()
setInterval(aggregate, 10000)
setInterval(routeInbox, 1000)
