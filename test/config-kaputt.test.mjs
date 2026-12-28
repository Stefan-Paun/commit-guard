import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const hook = fileURLToPath(new URL('../waechter.mjs', import.meta.url))
const g = (d, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@users.noreply.github.com', ...a], { cwd: d, encoding: 'utf8' })

function repo() {
  const d = mkdtempSync(join(tmpdir(), 'wk-'))
  g(d, 'init', '-q', '-b', 'main')
  g(d, 'remote', 'add', 'origin', 'https://github.com/example/repo.git')
  g(d, 'commit', '-q', '--allow-empty', '-m', 'a')
  return d
}

function lauf(inhalt, command, cwd = repo(), tool = 'Bash') {
  const ordner = mkdtempSync(join(tmpdir(), 'wc-'))
  const cfg = join(ordner, 'config.json')
  writeFileSync(cfg, inhalt)
  const tool_input = tool === 'Bash' ? { command } : { file_path: join(cwd, 'a.txt'), content: command }
  const out = execFileSync(process.execPath, [hook], {
    input: JSON.stringify({ tool_name: tool, tool_input, cwd }), encoding: 'utf8',
    env: { ...process.env, WAECHTER_CONFIG: cfg, XDG_DATA_HOME: ordner },
  })
  return { cfg, ...(out ? JSON.parse(out).hookSpecificOutput : {}) }
}

const KAPUTT = {
  'kein JSON': ['{kaputt geheim@example.org', /not valid JSON/],
  'kein Objekt': ['[]', /must be a JSON object/],
  'null': ['null', /must be a JSON object/],
  'ungültige Regex': ['{"privateEmailPatterns":["ok","(geheim@example.org"]}', /privateEmailPatterns\[1\] is not a valid regex/],
  'falscher Typ': ['{"publicRepoPatterns":"geheim@example.org"}', /publicRepoPatterns must be a list of strings/],
  'Regex im Einzelfeld': ['{"requiredEmailPattern":"(geheim@example.org"}', /requiredEmailPattern is not a valid regex/],
}

for (const [name, [inhalt, grund]] of Object.entries(KAPUTT)) {
  test(`kaputte Config (${name}): harmlose Befehle laufen, commit und push fragen mit Grund`, () => {
    const d = repo()
    for (const c of ['ls -la', 'git status', 'npm test']) assert.equal(lauf(inhalt, c, d).permissionDecision, undefined, c)
    for (const c of ['git commit -m x', 'git push origin main', 'cd . && git -c a.b=c push']) {
      const r = lauf(inhalt, c, d)
      assert.equal(r.permissionDecision, 'ask', c)
      assert.match(r.permissionDecisionReason, grund)
      assert.ok(r.permissionDecisionReason.includes(r.cfg), 'nennt die Datei')
      assert.ok(!r.permissionDecisionReason.includes('geheim@'), 'zitiert nichts aus der Config')
    }
  })
}

test('Werte, die eine Prüfung still aus- oder umschalten würden, gelten als kaputte Config', () => {
  const d = repo()
  for (const [werte, grund] of [[{ entropyCheck: 'an' }, /entropyCheck must be "off", "ask" or "block"/], [{ entropyCheck: true }, /entropyCheck must be/], [{ writeCheck: false }, /writeCheck must be/],
    [{ skipScanPaths: 'dist/**' }, /skipScanPaths must be a list of strings/], [{ blockedBranches: 'main' }, /blockedBranches must be a list/]]) {
    const r = lauf(JSON.stringify(werte), 'git commit -m x', d)
    assert.equal(r.permissionDecision, 'ask', JSON.stringify(werte))
    assert.match(r.permissionDecisionReason, grund)
  }
  for (const werte of [{ entropyCheck: 'block', writeCheck: 'off' }, { entropyCheck: 'aus', writeCheck: 'warnen' }, { blockedBranches: ['x'], skipScanPaths: [] }]) assert.equal(lauf(JSON.stringify(werte), 'git commit -m x', d).permissionDecision, undefined, JSON.stringify(werte))
})

test('kaputte Config: auch versteckte und umbenannte Pushes fragen', () => {
  const d = repo()
  g(d, 'config', 'alias.hoch', 'push')
  for (const c of ['git hoch', 'bash -c "git push"', 'eval "$X"', 'git "$X"']) assert.notEqual(lauf('{', c, d).permissionDecision, undefined, c)
})

test('kaputte Config: Schreiben fragt, eingebaute Muster blocken weiter', () => {
  assert.equal(lauf('{', 'text', repo(), 'Write').permissionDecision, 'ask')
  const d = repo()
  writeFileSync(join(d, 'a.txt'), `key = ${'AKIA' + 'ABCDEFGHIJKLMNOP'}\n`)
  g(d, 'add', 'a.txt')
  const r = lauf('{', 'git commit -m x', d)
  assert.ok(['ask', 'deny'].includes(r.permissionDecision))
  assert.match(r.permissionDecisionReason, /AWS/)
  assert.match(r.permissionDecisionReason, /not valid JSON/)
})

test('Config mit BOM oder in UTF-16 (Windows-Editor, PowerShell 5.1) ist nicht kaputt, ihre Regeln gelten', () => {
  const d = repo()
  const text = JSON.stringify({ publicRepoPatterns: ['example/repo'], blockedBranches: ['main'] })
  for (const [name, inhalt] of [['UTF-8 mit BOM', '\ufeff' + text], ['UTF-16', Buffer.from('\ufeff' + text, 'utf16le')]]) {
    assert.equal(lauf(inhalt, 'ls', d).permissionDecision, undefined, name)
    const r = lauf(inhalt, 'git push origin main', d)
    assert.equal(r.permissionDecision, 'deny', name)
    assert.match(r.permissionDecisionReason, /blocked list/, name)
  }
  assert.match(lauf('\ufeff{kaputt', 'git push origin main', d).permissionDecisionReason, /not valid JSON/)
})

test('heile Config: nichts ändert sich', () => {
  const d = repo()
  assert.equal(lauf('{"sensitiveFilePatterns":"default"}', 'ls', d).permissionDecision, undefined)
  assert.equal(lauf('{"publicRepoPatterns":["example/repo"],"blockedBranches":["main"]}', 'git push origin main', d).permissionDecision, 'deny')
})
