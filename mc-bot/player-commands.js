// Player summon & command system (2026-12-20 user order).
// Real players summon up to 3 bots to work; owner / admins / Telegram-set
// special users are exempt. Commands in game chat: !bot ...
// Pure logic module (no mineflayer) so it is unit-testable; observer.js
// wires it to chat, cmd-inbox.jsonl dispatch and replies.
// Summon source: idle bots from the existing fleet first; if none idle,
// a temporary bot is created (fleet-config append) and deleted on cancel.
// (User had not chosen source yet; this default is changeable.)
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const OWNERS = ['luke', 'lukepad', 'lukes']
const LIMIT = 3
const RATE_MS = 3000 // per player, anti-spam
const FORBIDDEN = /(give|op\s|deop|gamemode|创造模式|tp\s|传送我|杀了|攻击玩家|打玩家|拆.*(房子|建筑|家)|破坏|规则|记忆文件|改规则|fill|setblock|clone)/i

function loadJson (f, dflt) { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return dflt } }
function saveJson (f, o) {
  const tmp = f + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(o, null, 1))
  fs.renameSync(tmp, f)
}

class PlayerCommands {
  // opts: {dir, dispatch(name,cmd), reply(text), isAdmin(name)->bool,
  //        fleetStatus()->[{name,busy,online,...}], log(...)}
  constructor (opts) {
    this.dir = opts.dir
    this.dispatch = opts.dispatch
    this.reply = opts.reply
    this.isAdmin = opts.isAdmin || (() => false)
    this.fleetStatus = opts.fleetStatus || (() => [])
    this.exitAll = opts.exitAll || null
    this.whisper = opts.whisper || null // private /msg for binding codes
    this.log = opts.log || (() => {})
    this.bindingsFile = path.join(this.dir, 'player-bindings.json')
    this.stateFile = path.join(this.dir, 'summon-state.json')
    this.specialFile = path.join(this.dir, 'special-users.json')
    this.logFile = path.join(this.dir, 'player-commands.jsonl')
    this.state = loadJson(this.stateFile, { owners: {}, aliases: {}, logOn: true })
    // owners: player -> {bots:[names], temp:[names], paused:bool, task:''}
    this.rate = {}
  }

  specialUsers () { return loadJson(this.specialFile, { users: [] }).users || [] }
  exempt (player) {
    return OWNERS.includes(player) || this.isAdmin(player) ||
      this.specialUsers().map(s => s.toLowerCase()).includes(String(player).toLowerCase())
  }

  audit (player, text, result) {
    try {
      fs.appendFileSync(this.logFile, JSON.stringify(
        { ts: new Date().toISOString(), player, text, result }) + '\n')
    } catch {}
    this.log('PLAYERCMD', player, text, '->', result)
  }

  save () { saveJson(this.stateFile, this.state) }
  mine (player) {
    if (!this.state.owners[player]) {
      this.state.owners[player] = { bots: [], temp: [], paused: false, task: '' }
    }
    return this.state.owners[player]
  }
  assigned () {
    const s = new Set()
    for (const o of Object.values(this.state.owners)) (o.bots || []).forEach(b => s.add(b))
    return s
  }
  display (name) { return this.state.aliases[name] ? `${this.state.aliases[name]}(${name})` : name }

  parseTask (text) {
    // natural language -> deterministic bot cmd (whitelist only)
    const t = text.toLowerCase()
    const num = (text.match(/(\d+)/) || [])[1]
    const n = num ? Math.min(64, parseInt(num)) : undefined
    if (/跟随|跟着我|follow/.test(t)) return { cmd: 'follow', seconds: 600, label: '跟随' }
    if (/砍树|伐木|木头|原木|chop/.test(t)) return { cmd: 'chop', count: n || 16, label: '砍树' }
    if (/挖铁|铁矿/.test(t)) return { cmd: 'mineblock', name: 'iron_ore', count: n || 8, label: '挖铁矿' }
    if (/挖煤|煤矿/.test(t)) return { cmd: 'mineblock', name: 'coal_ore', count: n || 16, label: '挖煤矿' }
    if (/挖钻|钻石/.test(t)) return { cmd: 'mineblock', name: 'diamond_ore', count: n || 4, label: '挖钻石矿' }
    if (/挖矿|石头|圆石|mine/.test(t)) return { cmd: 'mine', count: n || 20, label: '挖石头' }
    if (/钓鱼|fish/.test(t)) return { cmd: 'autofish', seconds: 300, label: '钓鱼' }
    if (/农场|种地|收获|farm/.test(t)) return { cmd: 'autofarm', radius: 16, label: '农场' }
    if (/打怪|战斗|清怪|fight/.test(t)) return { cmd: 'attack', name: 'zombie', label: '打怪(敌对自动)' }
    if (/收集|捡|collect/.test(t)) return { cmd: 'collect', radius: 16, label: '收集掉落物' }
    if (/吃|eat/.test(t)) return { cmd: 'eat', label: '吃东西' }
    if (/睡觉|sleep/.test(t)) return { cmd: 'sleep', label: '睡觉' }
    if (/整理|tidy/.test(t)) return { cmd: 'tidy', label: '整理背包' }
    if (/建造|建房|build/.test(t)) return null // needs blueprint/coords; manager task
    return null
  }

  // ---- Telegram binding (2026-12-20): game name <-> Telegram account.
  // Shared file with telegram_bot.py; code is one-time, 10 min expiry,
  // whispered privately, never written to the audit log.
  bindings () {
    return loadJson(this.bindingsFile, { codes: {}, bindings: {}, tg: {} })
  }
  saveBindings (b) { saveJson(this.bindingsFile, b) }

  helpText () {
    return '!bot 召唤 [1-3] [名称] | !bot 任务 <挖矿/砍树/跟随/钓鱼/农场/打怪/收集...> | ' +
      '!bot 暂停/继续/取消 | !bot 数量 | !bot 名称 <bot> <新名> | !bot 聊天 <内容> | ' +
      '!bot 数据 [bot] | !bot 绑定 | !bot 解绑 | !bot 日志 开/关(管理者) | ' +
      '!bot 一键退出(管理者) | !bot 帮助。普通玩家最多召唤3个。'
  }

  // returns reply text or null if not a !bot command
  handle (player, message) {
    const m = String(message || '').trim().match(/^!bot(?:\s+(.*))?$/i)
    if (!m) return null
    const now = Date.now()
    if (this.rate[player] && now - this.rate[player] < RATE_MS && !this.exempt(player)) {
      this.audit(player, message, 'rate-limited')
      return null // silent anti-spam
    }
    this.rate[player] = now
    const arg = (m[1] || '帮助').trim()
    const [verb, ...rest] = arg.split(/\s+/)
    const restText = rest.join(' ')
    let out
    try { out = this.exec(player, verb, rest, restText) } catch (e) { out = '出错：' + e.message }
    this.audit(player, message, out)
    if (out) this.reply(out)
    return out
  }

  exec (player, verb, rest, restText) {
    const me = this.mine(player)
    const exempt = this.exempt(player)
    switch (verb) {
      case '帮助': case 'help': return this.helpText()
      case '绑定': case 'bind': {
        const b = this.bindings()
        if (b.bindings[player]) {
          return `${player} 已绑定 Telegram（${b.bindings[player].tg_username || b.bindings[player].tg_id}）。解绑用 !bot 解绑。`
        }
        // one live code per player; drop expired/old codes
        const now = Date.now()
        for (const [c, e] of Object.entries(b.codes)) {
          if (e.player === player || e.expires < now) delete b.codes[c]
        }
        const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
        let code = ''
        do {
          code = Array.from(crypto.randomBytes(6))
            .map(x => alphabet[x % alphabet.length]).join('')
        } while (b.codes[code])
        b.codes[code] = { player, expires: now + 10 * 60 * 1000 }
        this.saveBindings(b)
        const tgBot = process.env.TELEGRAM_BOT_USERNAME || '@YourTelegramBot'
        const msg = `绑定码 ${code}（10分钟内有效）：在 Telegram 给 ${tgBot} 发「绑定 ${code}」完成绑定，之后可在 Telegram 操作自己的 bot（限3个）。`
        if (this.whisper) {
          this.whisper(player, msg)
          return `${player} 绑定码已私聊发给你，10分钟内在 Telegram 发给 ${tgBot} 完成绑定。`
        }
        return msg
      }
      case '解绑': case 'unbind': {
        const b = this.bindings()
        const cur = b.bindings[player]
        if (!cur) return `${player} 还没有绑定 Telegram。`
        delete b.tg[String(cur.tg_id)]
        delete b.bindings[player]
        this.saveBindings(b)
        return `${player} 已解除 Telegram 绑定。`
      }
      case '绑定状态': case 'bindstatus': {
        const b = this.bindings()
        const cur = b.bindings[player]
        return cur
          ? `${player} 已绑定 Telegram（${cur.tg_username || cur.tg_id}，${cur.bound_at || ''}）。`
          : `${player} 未绑定 Telegram，发 !bot 绑定 获取绑定码。`
      }
      case '召唤': case 'summon': {
        let want = parseInt(rest[0]) || 1
        const alias = isNaN(parseInt(rest[0])) ? rest[0] : rest[1]
        if (!exempt) want = Math.min(want, LIMIT - me.bots.length)
        if (want <= 0) return `${player} 你已有 ${me.bots.length} 个 bot（上限${LIMIT}），先 !bot 取消 释放。`
        const taken = this.assigned()
        const idle = this.fleetStatus()
          .filter(b => b.online && !b.busy && !taken.has(b.name))
          .map(b => b.name)
        const got = idle.slice(0, want)
        // shortage: create temporary bots (fleet-config append; fleet.js
        // auto-creates memory + staggered login; deleted on 取消)
        const cfgFile = path.join(this.dir, 'fleet-config.json')
        const cfg = loadJson(cfgFile, { bots: [] })
        let next = 41
        const names = new Set((cfg.bots || []).map(b => b.name))
        while (got.length < want) {
          while (names.has('MuseBot' + next)) next++
          const name = 'MuseBot' + next++
          cfg.bots.push({ name, role: 'summoned-by-' + player })
          names.add(name); got.push(name); me.temp.push(name)
        }
        if (me.temp.length) saveJson(cfgFile, cfg)
        me.bots.push(...got)
        if (alias && got[0]) this.state.aliases[got[0]] = alias.slice(0, 16)
        this.save()
        for (const b of got) this.dispatch(b, { cmd: 'chat', text: `已召唤，为 ${player} 工作` })
        return `已召唤 ${got.length} 个：${got.map(b => this.display(b)).join('、')}。用 !bot 任务 <内容> 派活。`
      }
      case '任务': case 'task': {
        if (!me.bots.length) return '你还没有 bot，先 !bot 召唤。'
        if (FORBIDDEN.test(restText)) return '该任务不允许（不能 give/破坏建筑/攻击玩家/改规则）。'
        const cmd = this.parseTask(restText)
        if (!cmd) return '没听懂任务。可派：挖矿、挖铁、砍树、跟随、钓鱼、农场、打怪、收集、睡觉、整理。建造请找管理者用蓝图。'
        me.task = restText; me.paused = false; this.save()
        for (const b of me.bots) this.dispatch(b, cmd)
        return `已派任务「${cmd.label}」给 ${me.bots.length} 个 bot。`
      }
      case '暂停': case 'pause':
        me.paused = true; this.save()
        for (const b of me.bots) this.dispatch(b, { cmd: 'chat', text: '已暂停（当前动作做完停下）' })
        return `已暂停你的 ${me.bots.length} 个 bot（新任务不再下发，!bot 继续 恢复）。`
      case '继续': case 'resume': {
        me.paused = false; this.save()
        const cmd = me.task && this.parseTask(me.task)
        if (cmd) for (const b of me.bots) this.dispatch(b, cmd)
        return cmd ? `已继续任务「${me.task}」。` : '已继续（无待恢复任务）。'
      }
      case '取消': case 'cancel': case '释放': {
        const bots = me.bots.slice(); const temp = me.temp.slice()
        me.bots = []; me.temp = []; me.task = ''; me.paused = false
        if (temp.length) { // delete temporary bots from fleet-config
          const cfgFile = path.join(this.dir, 'fleet-config.json')
          const cfg = loadJson(cfgFile, { bots: [] })
          cfg.bots = (cfg.bots || []).filter(b => !temp.includes(b.name))
          saveJson(cfgFile, cfg)
          for (const b of temp) this.dispatch(b, { cmd: 'quit' })
        }
        this.save()
        return `已取消，释放 ${bots.length} 个 bot${temp.length ? `（临时 bot ${temp.join('、')} 已删除）` : ''}。`
      }
      case '数量': case 'count':
        return exempt
          ? `你有 ${me.bots.length} 个 bot（管理者/特定用户不限）：${me.bots.map(b => this.display(b)).join('、') || '无'}`
          : `你有 ${me.bots.length}/${LIMIT} 个 bot：${me.bots.map(b => this.display(b)).join('、') || '无'}`
      case '名称': case 'name': {
        const [target, newName] = rest
        const bot = me.bots.find(b => b === target || this.state.aliases[b] === target) ||
          (exempt && target)
        if (!bot || !newName) return '用法：!bot 名称 <你的bot> <新名>'
        if (!me.bots.includes(bot) && !exempt) return '只能改自己 bot 的名称。'
        this.state.aliases[bot] = newName.slice(0, 16); this.save()
        return `${bot} 已改名为 ${newName}。`
      }
      case '聊天': case 'chat': case '说': {
        if (!me.bots.length) return '你还没有 bot，先 !bot 召唤。'
        if (!restText) return '用法：!bot 聊天 <内容>'
        this.dispatch(me.bots[0], { cmd: 'chat', text: restText.slice(0, 100) })
        return null // bot speaks; no extra reply
      }
      case '数据': case 'data': case '状态': {
        const status = this.fleetStatus()
        const targets = rest[0]
          ? status.filter(b => b.name === rest[0] || this.state.aliases[b.name] === rest[0])
          : status.filter(b => me.bots.includes(b.name))
        if (!targets.length) return rest[0] ? '没找到该 bot 或它不归你。' : '你还没有 bot，先 !bot 召唤。'
        if (!exempt && targets.some(b => !me.bots.includes(b.name))) return '只能查自己 bot 的数据。'
        return targets.map(b =>
          `${this.display(b.name)} 血${b.health ?? '?'} 食${b.food ?? '?'} ` +
          `坐标${b.pos ? `${b.pos.x},${b.pos.y},${b.pos.z}` : '?'} ${b.busy ? '忙' : '闲'} ` +
          `背包:${(b.inventory || '未知').slice(0, 80)}`).join('；')
      }
      case '一键退出': case 'exitall': case '全部退出': {
        if (!exempt) return '一键退出所有 bot 仅管理者可用。'
        const online = this.fleetStatus().filter(b => b.online).length
        // Clear summon assignments; observer kills fleet processes.
        this.state.owners = {}
        this.save()
        if (this.exitAll) this.exitAll(player, online)
        else {
          try {
            fs.writeFileSync(path.join(this.dir, 'exitall-request.json'),
              JSON.stringify({ player, online, ts: new Date().toISOString() }))
          } catch {}
        }
        return `已一键退出所有 bot（在线 ${online} 个下线中，MC 服务器不动）。`
      }
      case '日志': case 'log': {
        if (!exempt) return '日志仅管理者可见，你的 bot 进度用 !bot 数据 查看。'
        if (rest[0] === '开' || rest[0] === 'on') this.state.logOn = true
        else if (rest[0] === '关' || rest[0] === 'off') this.state.logOn = false
        else return `日志输出当前${this.state.logOn ? '开' : '关'}（仅管理者可见）。用法：!bot 日志 开/关`
        this.save()
        return `日志输出已${this.state.logOn ? '开' : '关'}（仅管理者可见）。`
      }
      default: return '未知指令。' + this.helpText()
    }
  }
}

module.exports = { PlayerCommands, OWNERS, LIMIT }
