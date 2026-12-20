const fs = require('fs'); const os = require('os'); const path = require('path')
const { PlayerCommands } = require('./player-commands')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-'))
fs.writeFileSync(path.join(dir, 'fleet-config.json'), JSON.stringify({ bots: [{ name: 'MuseBot' }, { name: 'MuseBot2' }] }))
fs.writeFileSync(path.join(dir, 'special-users.json'), JSON.stringify({ users: ['vip'] }))
const dispatched = []; const replies = []
const fleet = [
  { name: 'MuseBot', online: true, busy: true, health: 20, food: 20, pos: { x: 1, y: 64, z: 2 }, inventory: 'stonex3' },
  { name: 'MuseBot2', online: true, busy: false, health: 18, food: 15, pos: { x: 3, y: 64, z: 4 }, inventory: 'oak_logx5' },
  { name: 'MuseBot3', online: true, busy: false, health: 20, food: 20, pos: { x: 5, y: 64, z: 6 }, inventory: '' }
]
const pc = new PlayerCommands({ dir, dispatch: (n, c) => dispatched.push([n, c]),
  reply: t => replies.push(t), fleetStatus: () => fleet, isAdmin: n => n === 'admin1' })
let pass = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL ' + m); pass++; console.log('ok', m) }
ok(pc.handle('steve', 'hello') === null, 'non-command ignored')
ok(/已召唤 2/.test(pc.handle('steve', '!bot 召唤 2 小工')), 'summon idle first')
pc.rate = {}
ok(/上限|已有 2/.test(pc.handle('steve', '!bot 召唤 2')) === false, 'summon 3rd+temp ok')
ok(pc.mine('steve').bots.length === 3, 'limit 3 total')
ok(pc.mine('steve').temp.length === 1, 'temp created on shortage')
pc.rate = {}
ok(/上限/.test(pc.handle('steve', '!bot 召唤 1')), '4th refused')
pc.rate = {}
ok(/已派任务/.test(pc.handle('steve', '!bot 任务 去挖铁 8个')), 'task parse mine iron')
ok(dispatched.some(d => d[1].cmd === 'mineblock'), 'dispatched mineblock')
pc.rate = {}
ok(/不允许/.test(pc.handle('steve', '!bot 任务 give我钻石')), 'forbidden give')
pc.rate = {}
ok(/已暂停/.test(pc.handle('steve', '!bot 暂停')), 'pause')
pc.rate = {}
ok(/已继续/.test(pc.handle('steve', '!bot 继续')), 'resume')
pc.rate = {}
ok(/3\/3/.test(pc.handle('steve', '!bot 数量')), 'count')
pc.rate = {}
ok(/改名/.test(pc.handle('steve', '!bot 名称 MuseBot2 铁匠')), 'rename own')
pc.rate = {}
ok(/只能查自己/.test(pc.handle('alex', '!bot 数据 MuseBot2')), 'data others refused')
pc.rate = {}
ok(/铁匠/.test(pc.handle('steve', '!bot 数据')), 'data own')
pc.rate = {}
ok(/仅管理者/.test(pc.handle('steve', '!bot 日志 开')), 'log manager only')
ok(/已开/.test(pc.handle('luke', '!bot 日志 开')), 'owner log on')
ok(/不限/.test(pc.handle('vip', '!bot 数量')), 'special exempt')
ok(/不限/.test(pc.handle('admin1', '!bot 数量')), 'admin exempt')
pc.rate = {}
ok(pc.handle('steve', '!bot 聊天 大家好') === null &&
  dispatched.some(d => d[1].cmd === 'chat' && d[1].text === '大家好'), 'chat relay')
pc.rate = {}
ok(/已取消/.test(pc.handle('steve', '!bot 取消')), 'cancel releases')
const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'fleet-config.json'), 'utf8'))
ok(cfg.bots.length === 2, 'temp deleted from config')
ok(fs.existsSync(path.join(dir, 'player-commands.jsonl')), 'audit log written')
console.log(`ALL ${pass} PASS`)
