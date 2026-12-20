// Logic tests for proactive hostile combat + bow rule (2026-12-20 13:41).
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const assert = require('assert')

const src = fs.readFileSync(path.join(__dirname, 'bot.js'), 'utf8')
new vm.Script(src, { filename: 'bot.js' })
console.log('ok bot.js syntax')

function extract (beginMark, endMark, names) {
  const begin = src.indexOf(beginMark)
  const end = src.indexOf(endMark)
  assert(begin >= 0 && end > begin, 'markers ' + beginMark)
  const sandbox = {}
  vm.createContext(sandbox)
  vm.runInContext(src.slice(begin, end) +
    '\n;globalThis.__t = { ' + names.join(', ') + ' }', sandbox)
  return sandbox.__t
}
const t = extract('// COMBAT-RULE-BEGIN', '// COMBAT-RULE-END',
  ['HOSTILE_PROACTIVE', 'NEUTRAL_MOBS', 'FRIENDLY_MOBS', 'RANGED_MOBS',
   'classifyMob', 'shouldProactiveAttack', 'bowDecision'])

// Hostile: proactive attack.
for (const n of ['zombie', 'skeleton', 'spider', 'creeper', 'witch', 'pillager',
  'drowned', 'husk', 'stray', 'phantom', 'slime', 'cave_spider', 'vindicator']) {
  assert.strictEqual(t.classifyMob(n), 'hostile', n)
  assert.strictEqual(t.shouldProactiveAttack(n), true, n)
}
// Neutral (enderman!) and friendly: never proactive.
for (const n of ['enderman', 'wolf', 'piglin', 'iron_golem', 'bee']) {
  assert.strictEqual(t.classifyMob(n), 'neutral', n)
  assert.strictEqual(t.shouldProactiveAttack(n), false, n)
}
for (const n of ['villager', 'cow', 'pig', 'sheep', 'chicken', 'horse']) {
  assert.strictEqual(t.classifyMob(n), 'friendly', n)
  assert.strictEqual(t.shouldProactiveAttack(n), false, n)
}
assert.strictEqual(t.shouldProactiveAttack('some_unknown_mob'), false)
assert(!t.HOSTILE_PROACTIVE.includes('enderman'), 'enderman not hostile')
console.log('ok mob classification')

// Bow band decisions.
assert.strictEqual(t.bowDecision(12, true), 'shoot')
assert.strictEqual(t.bowDecision(8, true), 'shoot')
assert.strictEqual(t.bowDecision(24, true), 'shoot')
assert.strictEqual(t.bowDecision(7.9, true), 'retreat')
assert.strictEqual(t.bowDecision(25, true), 'close')
assert.strictEqual(t.bowDecision(12, false), 'melee')
assert.strictEqual(t.bowDecision(2, false), 'melee')
console.log('ok bow decisions')

// Behavioural anchors in bot.js.
for (const anchor of [
  'COMBAT proactive engage', 'fightMob(mob)', 'shootMob', 'bowAimPoint',
  'strafeFromMob', 'ensureBowArrows', 'attackNamedMob',
  'neutral self-defense', "combatRule: 'proactive-hostile-v2'",
  'takeChest(\'bow\'', 'craft(\'bow\'', 'fightCreeper(creeper)'
]) assert(src.includes(anchor), 'anchor present: ' + anchor)
// Players/bots refused: fightMob only accepts type mob.
assert(src.includes("if (!mob || mob.type !== 'mob') return false"))
console.log('ok behaviour anchors')

// BOT-RULES.md carries the rule + machine-readable combat block.
const rules = fs.readFileSync(path.join(__dirname, 'BOT-RULES.md'), 'utf8')
assert(rules.includes('"proactiveHostile": true'))
assert(rules.includes('敌对生物主动攻击'))
assert(rules.includes('末影人是中立'))
const jsonBlock = rules.match(/```json\n([\s\S]*?)\n```/)[1]
const parsed = JSON.parse(jsonBlock)
assert.strictEqual(parsed.combat.bowFirst, true)
assert.strictEqual(parsed.combat.attackPlayers, false)
console.log('ok BOT-RULES.md combat section')

// Fleet transform compiles for leader + numbered bot.
const { transformSource } = require('./fleet.js')
for (const name of ['MuseBot', 'MuseBot40']) {
  const out = transformSource({ name, role: 'test' })
  new vm.Script(out, { filename: `bot-${name}.js` })
  assert(out.includes('proactive-hostile-v2'), name + ' combat rule present')
  console.log('ok fleet transform compiles for', name)
}
console.log('ALL COMBAT TESTS PASSED')
