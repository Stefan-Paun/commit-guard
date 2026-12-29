// The corpus of `npm run messen`: everything the README promises is found, and false alarms do not grow unnoticed.
// Run times are never checked here: on a slow computer the test would fail for no reason.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCorpus, measureCorpus, percentile, REPOS } from '../messung/messen.mjs'
import { SECRET_PATTERNS } from '../waechter.mjs'

const corpus = loadCorpus()

test('corpus: big enough, every entry has a category, none twice', () => {
  assert.ok(corpus.harmlos.length >= 100)
  assert.ok(corpus.erkennen.length >= 40)
  for (const entry of [...corpus.harmlos, ...corpus.erkennen]) assert.ok(entry.kategorie && entry.befehl, JSON.stringify(entry))
  const keys = [...corpus.harmlos, ...corpus.erkennen].map(e => JSON.stringify([e.befehl, e.vorher]))
  assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), [])
  for (const { erwartet } of corpus.erkennen) assert.ok(erwartet.oeffentlich || erwartet.privat)
})

test('corpus and script contain no text that looks like a secret', () => {
  for (const name of ['korpus.json', 'messen.mjs']) {
    const text = readFileSync(new URL(`../messung/${name}`, import.meta.url), 'utf8')
    for (const [kind, re] of SECRET_PATTERNS) assert.ok(!re.test(text), `${kind} in ${name}`)
  }
})

test('everything it must find is found, and there are no more false alarms than recorded', () => {
  const env = { ...process.env }
  const result = measureCorpus(corpus)
  assert.deepEqual({ ...process.env }, env, 'the environment is as before')
  for (const kind of Object.keys(REPOS)) {
    const { uebersehen, fehlalarme } = result[kind]
    assert.deepEqual(uebersehen, [], kind)
    const alarms = [...fehlalarme.ask, ...fehlalarme.deny]
    const limit = corpus.stand.fehlalarme[kind]
    assert.ok(alarms.length <= limit, `${kind}: ${alarms.length} false alarms, recorded are ${limit}:\n${alarms.map(a => a.befehl).join('\n')}`)
  }
})

test('a missed case and a false alarm show up in the result', () => {
  const both = { oeffentlich: 'deny', privat: 'ask' }
  const result = measureCorpus({ harmlos: [{ kategorie: 'x', befehl: 'eval "ls"' }], erkennen: [{ kategorie: 'x', befehl: 'ls', erwartet: both }] })
  assert.equal(result.oeffentlich.uebersehen[0].urteil, 'allow')
  assert.equal(result.oeffentlich.fehlalarme.deny.length, 1)
  assert.equal(result.privat.fehlalarme.ask.length, 1)
})

test('percentile: nearest rank', () => {
  const list = Array.from({ length: 20 }, (_, i) => i + 1)
  assert.equal(percentile(list, 0.5), 10)
  assert.equal(percentile(list, 0.95), 19)
  assert.equal(percentile([7], 0.95), 7)
})

test('npm run messen -- --json: valid JSON, ignores the config of the user, leaves no temp folder', () => {
  const temp = mkdtempSync(join(tmpdir(), 'waechter-messtest-'))
  try {
    const config = join(temp, 'config.json')
    writeFileSync(config, '{ broken')
    const script = fileURLToPath(new URL('../messung/messen.mjs', import.meta.url))
    const r = spawnSync(process.execPath, [script, '--json', '--laeufe=1'], { encoding: 'utf8', env: { ...process.env, WAECHTER_CONFIG: config, TMPDIR: temp, TEMP: temp, TMP: temp } })
    assert.equal(r.status, 0, r.stderr)
    const out = JSON.parse(r.stdout)
    assert.deepEqual(Object.keys(out), ['umgebung', 'repos', 'laeufe', 'laufzeit'])
    assert.deepEqual(Object.keys(out.laufzeit), ['ohne git', 'Commit', 'Push'])
    assert.deepEqual(readdirSync(temp).filter(n => n.startsWith('waechter-')), []) // git itself may put caches there
  } finally { rmSync(temp, { recursive: true, force: true }) }
})

test('unknown options are refused', () => {
  const script = fileURLToPath(new URL('../messung/messen.mjs', import.meta.url))
  assert.equal(spawnSync(process.execPath, [script, '--laeufe=0']).status, 1)
  assert.equal(spawnSync(process.execPath, [script, '--jsn']).status, 1)
})
