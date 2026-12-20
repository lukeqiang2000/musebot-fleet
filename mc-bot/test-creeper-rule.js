// Logic tests for the creeper hit-and-run rule (2026-12-20).
// Extracts the pure CREEPER-RULE block from bot.js and checks the distance
// parameters + protected zones; also compile-checks bot.js and the fleet
// transform for leader + a numbered bot (no execution, no connection).
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const assert = require('assert')

const src = fs.readFileSync(path.join(__dirname, 'bot.js'), 'utf8')
new vm.Script(src, { filename: 'bot.js' }) // syntax check only
console.log('ok bot.js syntax')

const begin = src.indexOf('// CREEPER-RULE-BEGIN')
const end = src.indexOf('// CREEPER-RULE-END')
assert(begin >= 0 && end > begin, 'creeper rule markers present')
const sandbox = { RULES: { creeper: { detectRange: 16, hitRange: 2.8, retreatDistance: 7.5, safeWaitDistance: 6.5 } } }
vm.createContext(sandbox)
vm.runInContext(src.slice(begin, end) +
  '\n;globalThis.__t = { CREEPER, PROTECTED_ZONES, protectedZoneAt,' +
  ' creeperStrikeReady, creeperSafeDist, creeperRetreatTarget }', sandbox)
const t = sandbox.__t

// Distance contract: hit at <=2.8, retreat to >=7.5, fuse-wait >=6.5,
// bow keeps >=8. Strike range must be inside melee reach (~3) and the
// retreat target outside fuse-cancel / blast danger.
assert.strictEqual(t.CREEPER.strike, 2.8)
assert(t.CREEPER.retreat >= 7, 'retreat beyond fuse-cancel distance')
assert(t.CREEPER.safeWait >= 6.5, 'fuse wait at safe distance')
assert(t.CREEPER.fuseWaitMs >= 1500, 'wait at least the 1.5s fuse')
assert.strictEqual(t.creeperStrikeReady(2.8), true)
assert.strictEqual(t.creeperStrikeReady(2.9), false)
assert.strictEqual(t.creeperSafeDist(6.5), true)
assert.strictEqual(t.creeperSafeDist(6.4), false)
assert.strictEqual(t.creeperRetreatTarget(false), 7.5)
assert.strictEqual(t.creeperRetreatTarget(true), 10.5)
assert(t.CREEPER.bowMin >= 8, 'bow never inside 8')
console.log('ok distance parameters')

// Protected zones: house south wall, arena centre are protected;
// open ground away from builds is not.
assert.strictEqual(t.protectedZoneAt({ x: -831, z: -651 }).label, 'home')
assert.strictEqual(t.protectedZoneAt({ x: -815, z: -600 }).label, 'arena')
assert.strictEqual(t.protectedZoneAt({ x: -790, z: -625 }).label, 'iron-farm')
assert.strictEqual(t.protectedZoneAt({ x: -700, z: -500 }), null)
assert.strictEqual(t.protectedZoneAt({ x: -815, z: -560 }), null) // fleet formation, clear of arena
console.log('ok protected zones')

// Behavioural anchors: proactive engage, claim, lure, bow, one-hit cycle,
// no old "flee creeper / stand and trade hits" path left.
for (const anchor of [
  'CREEPER engage hit-run', 'fightCreeper(creeper)', 'creeperClaimedByOther',
  'lureCreeperFromBuildings', 'shootCreeper', 'waitCreeperFuse',
  'retreatFromCreeper(m, CREEPER.retreat', "creeperRule: 'hit-run-v1'"
]) assert(src.includes(anchor), 'anchor present: ' + anchor)
assert(!src.includes('FIGHT flee creeper'), 'old flee-only creeper path removed')
console.log('ok behaviour anchors')

// Fleet transform must still apply (anchors intact) and compile per bot.
const { transformSource } = require('./fleet.js')
for (const name of ['MuseBot', 'MuseBot40']) {
  const out = transformSource({ name, role: 'test' })
  new vm.Script(out, { filename: `bot-${name}.js` })
  assert(out.includes(`username: '${name}'`), name + ' username')
  assert(out.includes('hit-run-v1'), name + ' creeper rule present')
  console.log('ok fleet transform compiles for', name)
}
console.log('ALL CREEPER TESTS PASSED')
