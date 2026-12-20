// Unit test for hole-guard helpers extracted from bot.js (fake world).
const fs = require('fs')
const src = fs.readFileSync(__dirname + '/bot.js', 'utf8')
const begin = src.indexOf('// HOLE-GUARD-BEGIN')
const end = src.indexOf('// HOLE-GUARD-END')
if (begin < 0 || end < 0) throw new Error('markers missing')
const code = src.slice(begin, end)

// Fake world: map "x,y,z" -> block; default air; null = unloaded.
let world = new Map()
let unloaded = false
const air = { name: 'air', boundingBox: 'empty' }
const solid = { name: 'stone', boundingBox: 'block' }
const water = { name: 'water', boundingBox: 'empty' }
const Vec3 = require('vec3')
const bot = {
  blockAt: (p) => {
    if (unloaded) return null
    return world.get(`${p.x},${p.y},${p.z}`) || air
  },
  entity: { position: new Vec3(0.5, 76, 0.5) }
}
eval(code + ';global.__hg = { holePenaltyCache }') // function decls leak into this scope

let pass = 0, fail = 0
function eq (label, got, want) {
  if (got === want) { pass++; console.log('ok', label, got) } else { fail++; console.log('FAIL', label, 'got', got, 'want', want) }
}
function floorAt (x, y, z, b = solid) { world.set(`${x},${y},${z}`, b) }
function reset () { world = new Map(); unloaded = false; global.__hg.holePenaltyCache.clear() }
const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z))

// supported flat ground: feet 76, floor 75 everywhere
reset(); for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) floorAt(x, 75, z)
eq('flat own drop', columnDrop(at, 0, 76, 0), 0)
eq('flat penalty', holeStepPenalty({ position: new Vec3(0, 76, 0) }), 0)
eq('flat head penalty', holeStepPenalty({ position: new Vec3(0, 77, 0) }), 0)

// step down 1 / 2 / 3
reset(); floorAt(1, 74, 0); eq('drop1', columnDrop(at, 1, 76, 0), 1)
reset(); floorAt(1, 73, 0); eq('drop2', columnDrop(at, 1, 76, 0), 2)
reset(); floorAt(1, 72, 0); eq('drop3', columnDrop(at, 1, 76, 0), 3)
eq('drop3 cell penalty', holeStepPenalty({ position: new Vec3(1, 76, 0) }), 14)

// deep hole: floor 10 below
reset(); floorAt(1, 66, 0); eq('deep drop', columnDrop(at, 1, 76, 0), 9)
eq('deep cell penalty', holeStepPenalty({ position: new Vec3(1, 76, 0) }), 25)
// void: no floor in scan
reset(); eq('void drop', columnDrop(at, 1, 76, 0), 99)
eq('void cell penalty', holeStepPenalty({ position: new Vec3(1, 76, 0) }), 25)

// cliff rim: own floor, east neighbour deep, others flat
reset(); for (let x = -2; x <= 0; x++) for (let z = -2; z <= 2; z++) floorAt(x, 75, z)
floorAt(1, 60, 0)
eq('rim feet penalty', holeStepPenalty({ position: new Vec3(0, 76, 0) }), 7)
eq('rim head penalty', holeStepPenalty({ position: new Vec3(0, 77, 0) }), 7)

// narrow bridge over void: both sides deep
reset(); floorAt(0, 75, 0)
eq('bridge feet penalty', holeStepPenalty({ position: new Vec3(0, 76, 0) }), 28)

// water landing counts as support; ladder cell supported
reset(); floorAt(1, 72, 0, water); eq('water drop', columnDrop(at, 1, 76, 0), 3)
reset(); floorAt(0, 76, 0, { name: 'ladder', boundingBox: 'empty' }); eq('ladder drop', columnDrop(at, 0, 76, 0), 0)
// slab in feet cell
reset(); floorAt(0, 76, 0, { name: 'stone_slab', boundingBox: 'block' }); eq('slab drop', columnDrop(at, 0, 76, 0), 0)

// unloaded chunk: unknown, no penalty
reset(); unloaded = true
eq('unloaded drop', columnDrop(at, 0, 76, 0), -1)
eq('unloaded penalty', holeStepPenalty({ position: new Vec3(0, 76, 0) }), 0)

// holeAheadDrop: bot at 0.5,76,0.5 facing east, hole at x=1
reset(); floorAt(0, 75, 0); floorAt(1, 60, 0)
eq('ahead deep', holeAheadDrop(1, 0, 0.95) >= 4, true)
reset(); floorAt(0, 75, 0); floorAt(1, 75, 0)
eq('ahead flat', holeAheadDrop(1, 0, 0.95), 0)

console.log(`hole-guard unit: ${pass} pass, ${fail} fail`)
process.exit(fail ? 1 : 0)
