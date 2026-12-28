import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, DEFAULT_CONFIG } from '../waechter.mjs'

// The entropy check inside the hook: commit and Write/Edit, three levels. Values are made up at run time.
for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL', 'GIT_DIR', 'GIT_WORK_TREE']) delete process.env[k]

let seed = 314159
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const invent = n => {
  for (;;) { // retry the rare value that would be excluded as word-like or repetitive
    const v = Array.from({ length: n }, () => LETTERS[Math.floor(rand() * LETTERS.length)]).join('')
    if (/\d/.test(v) && /[A-Z]/.test(v) && /[a-z]/.test(v) && !/(.)\1{2}/.test(v)) return v
  }
}
const VALUE = invent(36)
const HINT = invent(40)

const PUBLIC = 'git@github.com:example/public.git'
const PRIVATE = 'git@github.com:example/private.git'
const cfg = (over = {}) => ({ ...DEFAULT_CONFIG, publicRepoPatterns: ['example/public'], ...over })
const root = mkdtempSync(join(tmpdir(), 'waechter-entropy-'))
let counter = 0

function staged(remote, files) {
  const dir = join(root, String(++counter))
  mkdirSync(dir, { recursive: true })
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' })
  g('init', '-q', '-b', 'main')
  g('remote', 'add', 'origin', remote)
  g('config', 'user.name', 't'); g('config', 'user.email', 't@users.noreply.github.com'); g('config', 'commit.gpgsign', 'false')
  writeFileSync(join(dir, 'a.txt'), 'hello\n')
  g('add', 'a.txt'); g('commit', '-q', '-m', 'init')
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), content)
    g('add', name)
  }
  return dir
}
const commit = (dir, config) => check({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' }, cwd: dir }, config)

test('default is off: an unknown secret passes as before', () => {
  assert.equal(DEFAULT_CONFIG.entropyCheck, 'off')
  const d = staged(PUBLIC, { 'src/conf.js': `const token = "${VALUE}"\n` })
  assert.equal(commit(d, cfg()), undefined)
  assert.equal(commit(d, cfg({ entropyCheck: 'unbekannt' })), undefined)
})

test('warnen: asks, also in a public repo, and names file, line and masked value', () => {
  const d = staged(PUBLIC, { 'src/conf.js': `// config\nconst token = "${VALUE}"\n` })
  const v = commit(d, cfg({ entropyCheck: 'warnen' }))
  assert.equal(v.decision, 'ask')
  assert.match(v.reason, /possible secret \(high entropy\) in src\/conf\.js:2/)
  assert.ok(v.reason.includes(`${VALUE.slice(0, 4)}… (36 characters)`))
  assert.ok(!v.reason.includes(VALUE.slice(4, 12)))
})

test('blocken: denies in a public repo, asks in a private one', () => {
  const files = { 'src/conf.js': `API_SECRET=${VALUE}\n` }
  assert.equal(commit(staged(PUBLIC, files), cfg({ entropyCheck: 'blocken' })).decision, 'deny')
  assert.equal(commit(staged(PRIVATE, files), cfg({ entropyCheck: 'blocken' })).decision, 'ask')
})

test('a hint without a secret name only asks, even with blocken', () => {
  const d = staged(PUBLIC, { 'notes.md': `Wert: ${HINT}\n` })
  const v = commit(d, cfg({ entropyCheck: 'blocken' }))
  assert.equal(v.decision, 'ask')
  assert.match(v.reason, /random-looking string \(hint\) in notes\.md:1/)
})

test('fixed patterns still deny when entropy findings are only hints', () => {
  const key = 'AKIA' + 'Q7XK2MPD4ZRT9WNB'
  const d = staged(PUBLIC, { 'a.js': `k = "${key}"\nWert: ${HINT}\n` })
  const v = commit(d, cfg({ entropyCheck: 'warnen' }))
  assert.equal(v.decision, 'deny')
  assert.match(v.reason, /AWS access key/)
  assert.match(v.reason, /hint/)
})

test('lockfiles, entropyIgnorePaths and allow marks are skipped', () => {
  const on = cfg({ entropyCheck: 'blocken' })
  assert.equal(commit(staged(PUBLIC, { 'package-lock.json': `{"token": "${VALUE}"}\n` }), on), undefined)
  assert.equal(commit(staged(PUBLIC, { 'dist/app.min.js': `var token="${VALUE}"\n` }), on), undefined)
  const fixture = { 'test/fixtures/conf.js': `const token = "${VALUE}"\n` }
  assert.equal(commit(staged(PUBLIC, fixture), cfg({ entropyCheck: 'blocken', entropyIgnorePaths: ['^test/fixtures/'] })), undefined)
  assert.equal(commit(staged(PUBLIC, fixture), on).decision, 'deny')
  assert.equal(commit(staged(PUBLIC, { 'a.js': `const token = "${VALUE}" // waechter:erlaubt\n` }), on), undefined)
})

test('thresholds from the config are used', () => {
  const d = staged(PUBLIC, { 'a.js': `const token = "${VALUE}"\n` })
  assert.equal(commit(d, cfg({ entropyCheck: 'blocken', entropyBase64Threshold: 6 })), undefined)
  assert.equal(commit(d, cfg({ entropyCheck: 'blocken', entropyMinLength: 40 })), undefined)
})

test('many findings are listed up to 10, the rest counted', () => {
  const lines = Array.from({ length: 14 }, (_, i) => `TOKEN_${i}=${invent(30)}`).join('\n')
  const v = commit(staged(PUBLIC, { 'many.env.example': lines + '\n' }), cfg({ entropyCheck: 'blocken' }))
  assert.equal(v.decision, 'deny')
  assert.match(v.reason, /4 more/)
})

// ---- Write/Edit (only when writeCheck is on)
function pubRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'waechter-ew-'))
  execFileSync('git', ['-C', dir, 'init', '-q'], { stdio: 'ignore' })
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', PUBLIC], { stdio: 'ignore' })
  return dir
}
const write = (cwd, file, content) => ({ tool_name: 'Write', cwd, tool_input: { file_path: file, content } })

test('write check: three levels of entropyCheck', () => {
  const d = pubRepo()
  const w = write(d, 'src/conf.js', `x\nconst secret = '${VALUE}'\n`)
  assert.equal(check(w, cfg({ writeCheck: 'blocken' })), undefined)
  assert.equal(check(w, cfg({ writeCheck: 'blocken', entropyCheck: 'warnen' })).decision, 'ask')
  const v = check(w, cfg({ writeCheck: 'blocken', entropyCheck: 'blocken' }))
  assert.equal(v.decision, 'deny')
  assert.match(v.reason, /possible secret \(high entropy\) in line 2/)
  assert.ok(!v.reason.includes(VALUE.slice(4, 12)))
  // writeCheck 'warnen' never denies
  assert.equal(check(w, cfg({ writeCheck: 'warnen', entropyCheck: 'blocken' })).decision, 'ask')
  // writeCheck off: no entropy check on writes either
  assert.equal(check(w, cfg({ entropyCheck: 'blocken' })), undefined)
})

test('write check: hints ask, generated files and ignore paths are skipped', () => {
  const d = pubRepo()
  const on = cfg({ writeCheck: 'blocken', entropyCheck: 'blocken', entropyIgnorePaths: ['^fixtures/'] })
  assert.equal(check(write(d, 'notes.md', `Wert: ${HINT}`), on).decision, 'ask')
  assert.equal(check(write(d, 'yarn.lock', `token "${VALUE}"`), on), undefined)
  assert.equal(check(write(d, 'fixtures/a.js', `token = "${VALUE}"`), on), undefined)
  const edit = { tool_name: 'Edit', cwd: d, tool_input: { file_path: 'a.js', old_string: 'x', new_string: `auth: "${VALUE}"` } }
  assert.equal(check(edit, on).decision, 'deny')
})

test('allow list also covers the entropy check (allowPaths and the committed .waechter-ignore)', () => {
  const secret = { 'fix/a.env.txt': `API_TOKEN=${VALUE}\n` }
  const on = { entropyCheck: 'blocken' }
  assert.equal(commit(staged(PUBLIC, secret), cfg(on))?.decision, 'deny')
  assert.equal(commit(staged(PUBLIC, secret), cfg({ ...on, allowPaths: ['^fix/'] })), undefined)
  for (const [entry, passes] of [['fix/**', true], ['pattern:High entropy@fix/**', true], ['pattern:Slack token@fix/**', false]]) {
    const dir = staged(PUBLIC, {})
    const g = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' })
    writeFileSync(join(dir, '.waechter-ignore'), `${entry}\n`)
    g('add', '.waechter-ignore'); g('commit', '-q', '-m', 'ignore')
    mkdirSync(join(dir, 'fix')); writeFileSync(join(dir, 'fix/a.env.txt'), secret['fix/a.env.txt'])
    g('add', 'fix/a.env.txt')
    assert.equal(commit(dir, cfg(on))?.decision, passes ? undefined : 'deny', entry)
  }
})

test('an ignore file staged together with a secret does not hide it', () => {
  const dir = staged(PUBLIC, { '.waechter-ignore': 'fix/**\n', 'fix/a.env.txt': `API_TOKEN=${VALUE}\n` })
  const hard = commit(dir, cfg({ entropyCheck: 'blocken' }))
  assert.equal(hard.decision, 'deny')
  assert.match(hard.reason, /ignore list changed/)
  assert.match(hard.reason, /high entropy/)
  const soft = commit(dir, cfg({ entropyCheck: 'warnen' }))
  assert.equal(soft.decision, 'ask')
  assert.match(soft.reason, /high entropy/)
  assert.equal(commit(dir, cfg()).decision, 'ask') // entropy off: the changed list alone still asks
})

test('audit rules: entropy, sensitive file and allow list have their own names', () => {
  assert.equal(commit(staged(PUBLIC, { 'a.txt': `API_TOKEN=${VALUE}\n` }), cfg({ entropyCheck: 'warnen' })).rule, 'entropie')
  assert.equal(commit(staged(PUBLIC, { 'a.txt': `API_TOKEN=${VALUE}\n` }), cfg({ entropyCheck: 'blocken' })).rule, 'entropie')
  assert.equal(commit(staged(PUBLIC, { 'entropy.mjs': 'AKIA' + 'B'.repeat(16) }), cfg()).rule, 'geheimnis', 'the name of the file does not decide')
  assert.equal(commit(staged(PUBLIC, { 'server.pem': 'x\n' }), cfg({ sensitiveFilePatterns: 'default' })).rule, 'sensible-datei')
  assert.equal(commit(staged(PUBLIC, { '.waechter-ignore': 'a/**\n' }), cfg()).rule, 'ausnahmeliste')
})
