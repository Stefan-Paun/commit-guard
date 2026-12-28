import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { scanDiff, scanText, check, parseIgnore, allowList, sensitiveFiles, SECRET_PATTERNS, DEFAULT_CONFIG } from '../waechter.mjs'

const cfg = { ...DEFAULT_CONFIG, publicRepoPatterns: ['example/public'] }
// Fake values are assembled at run time, never written as literals.
const fake = {
  slack: 'xox' + 'b-' + '123456789012-abcdefABCDEF',
  stripe: 'sk' + '_live_' + 'Qw3rTy7UiOp9AsDf5GhJk2LzXc',
  google: 'AI' + 'za' + 'Zx8CvBn4Mq1WeRt6YuIo0PaSdFgHjKl3Nz9',
  pgp: '-----BEGIN PGP PRIVATE ' + 'KEY BLOCK-----',
  openai: 'sk' + '-proj-' + 'Qw3rTy7UiOp9AsDf5GhJk2LzXc8VbNm4QwEr',
  aws: 'AKIA' + 'A'.repeat(16),
}
const diff = f => `+++ b/${f}\n`
const hits = text => scanText(text, SECRET_PATTERNS).length

test('neue Muster: Slack, Stripe, Google, PGP-Block', () => {
  for (const v of [fake.slack, fake.stripe, fake.google, fake.pgp]) assert.equal(hits('k=' + v), 1, v.slice(0, 8))
})
test('sk- in einem Slug ist kein OpenAI-Schlüssel, echte Schlüssel bleiben erkannt', () => {
  assert.equal(hits('see disk-encryption-configuration-guide-for-all-users'), 0)
  assert.equal(hits('OPENAI_API_KEY=' + fake.openai), 1)
  assert.equal(hits('"' + fake.openai + '"'), 1)
})

function repo(remote, files, { commit = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'waechter-'))
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' })
  g('init', '-q'); g('remote', 'add', 'origin', remote)
  g('config', 'user.name', 't'); g('config', 'user.email', 't@users.noreply.github.com')
  const put = (name, text) => { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text) }
  if (commit.length) {
    for (const [n, t] of commit) { put(n, t); g('add', '-f', n) }
    g('commit', '-q', '-m', 'basis')
  }
  for (const [n, t] of files) { put(n, t); g('add', '-f', n) }
  return { dir, put, g }
}
const bash = cwd => ({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' }, cwd })
const PUB = 'git@github.com:example/public.git'
const PRIV = 'git@github.com:example/private.git'
const sens = { ...cfg, sensitiveFilePatterns: 'default' }

test('sensible Dateien: .env, id_rsa, server.pem im öffentlichen Repo = deny', () => {
  for (const n of ['.env', 'sub/.env.local', 'id_ed25519', 'server.pem']) {
    const v = check(bash(repo(PUB, [[n, 'nur Text']]).dir), sens)
    assert.equal(v?.decision, 'deny', n)
    assert.match(v.reason, /Sensitive file/)
  }
})
test('sensible Dateien: im privaten Repo ask', () => {
  assert.equal(check(bash(repo(PRIV, [['.env', 'x']]).dir), sens)?.decision, 'ask')
})
test('.env.example ist erlaubt', () => {
  assert.equal(check(bash(repo(PUB, [['.env.example', 'x']]).dir), sens), undefined)
})
test('gelöschte .env gibt kein Finding', () => {
  const r = repo(PUB, [], { commit: [['.env', 'x']] })
  r.g('rm', '-q', '.env')
  assert.equal(check(bash(r.dir), sens), undefined)
})
test('mit -a: geänderte, nicht gestagte .env wird gefunden', () => {
  const r = repo(PUB, [], { commit: [['.env', 'a']] })
  r.put('.env', 'b')
  const v = check({ tool_name: 'Bash', tool_input: { command: 'git commit -am x' }, cwd: r.dir }, sens)
  assert.equal(v?.decision, 'deny')
})
test('Standard bleibt aus; [] schaltet ab', () => {
  const d = repo(PUB, [['.env', 'x']]).dir
  assert.equal(check(bash(d), cfg), undefined)
  assert.equal(check(bash(d), { ...cfg, sensitiveFilePatterns: [] }), undefined)
  assert.equal(check(bash(d), { ...cfg, sensitiveFilePatterns: ['\\.env$'] })?.decision, 'deny')
})
test('sensitiveFiles: eigene Liste und Allowlist', () => {
  assert.deepEqual(sensitiveFiles(['a.txt'], sens), [])
  assert.deepEqual(sensitiveFiles(['t/x.pem', 'y.pem'], sens, parseIgnore('t/**')), ['Sensitive file: y.pem'])
})

test('parseIgnore: Kommentare, Globs, pattern:Name@glob', () => {
  const a = parseIgnore('# Kommentar\n\ntest/fixtures/**\npattern:Twilio SID@docs/*.md\n*.snap\n')
  assert.equal(a.length, 3)
  const d = (name, file) => scanDiff(diff(file) + '+k=' + (name === 'aws' ? fake.aws : 'AC' + 'a'.repeat(32)), cfg, false, a).length
  assert.equal(d('aws', 'test/fixtures/deep/x.txt'), 0)
  assert.equal(d('aws', 'src/x.txt'), 1)
  assert.equal(d('twilio', 'docs/a.md'), 0)
  assert.equal(d('twilio', 'docs/sub/a.md'), 1) // * bleibt in einem Ordner
  assert.equal(d('aws', 'docs/a.md'), 1) // Name passt nicht
  assert.equal(d('aws', 'a/b/c.snap'), 0) // ohne "/" in jedem Ordner
})
test('allowPaths aus der Config (Regex) und Rückwärtskompatibilität', () => {
  const a = allowList({ allowPaths: ['^fixtures/'] }, '')
  assert.equal(scanDiff(diff('fixtures/a') + '+' + fake.aws, cfg, false, a).length, 0)
  assert.equal(scanDiff(diff('src/a') + '+' + fake.aws, cfg, false, a).length, 1)
  assert.equal(scanDiff(diff('fixtures/a') + '+' + fake.aws, cfg, false).length, 1)
})

test('.waechter-ignore im Commit: Fake-Schlüssel in test/fixtures wird ignoriert, in src nicht', () => {
  const base = [['.waechter-ignore', 'test/fixtures/**\n']]
  const ok = repo(PUB, [['test/fixtures/x.txt', fake.aws]], { commit: base })
  assert.equal(check(bash(ok.dir), cfg), undefined)
  const bad = repo(PUB, [['src/x.txt', fake.aws]], { commit: base })
  assert.equal(check(bash(bad.dir), cfg)?.decision, 'deny')
})
test('nur die committete Ignore-Datei zählt, nicht eine ungespeicherte', () => {
  const r = repo(PUB, [['test/fixtures/x.txt', fake.aws]])
  r.put('.waechter-ignore', 'test/fixtures/**\n') // nicht gestagt
  assert.equal(check(bash(r.dir), cfg)?.decision, 'deny')
})
test('Änderung der Ignore-Datei fragt immer nach, auch ohne weitere Funde', () => {
  const r = repo(PUB, [['.waechter-ignore', '**\n']], { commit: [['.waechter-ignore', '# leer\n']] })
  const v = check(bash(r.dir), cfg)
  assert.equal(v?.decision, 'ask')
  assert.match(v.reason, /ignore list changed/)
})
test('Ignore-Datei neu anlegen im öffentlichen Repo: ask; mit echtem Fund bleibt deny', () => {
  const r = repo(PUB, [['.waechter-ignore', 'a/**\n']])
  assert.equal(check(bash(r.dir), cfg)?.decision, 'ask')
  const s = repo(PUB, [['.waechter-ignore', 'a/**\n'], ['src/k.txt', fake.aws]])
  assert.equal(check(bash(s.dir), cfg)?.decision, 'deny')
})

const lauf = (command, cwd) => check({ tool_name: 'Bash', tool_input: { command }, cwd }, cfg)
test('Ignore-Datei geändert und git add im selben Befehl: fragt, obwohl sie noch nicht gestagt ist', () => {
  const neu = repo(PUB, [], { commit: [['a.txt', 'x']] })
  const alt = repo(PRIV, [], { commit: [['.waechter-ignore', 'a/**\n']] })
  for (const r of [neu, alt]) {
    r.put('.waechter-ignore', '**\n')
    for (const c of ['git add .waechter-ignore && git commit -m x', 'git add -A; git commit -m x', 'cd . && git stage . && git commit -m x', 'git ls-files -mo | xargs git add && git commit -m x']) {
      const v = lauf(c, r.dir)
      assert.equal(v?.decision, 'ask', c)
      assert.match(v.reason, /ignore list may change/, c)
    }
    // hier kommt sie nicht in den Commit
    for (const c of ['git commit -m x', 'npm test && git commit -m x', 'git commit -m x && git add -A', 'git add -A && git status']) assert.equal(lauf(c, r.dir), undefined, c)
  }
  neu.put('k.txt', fake.aws)
  neu.g('add', 'k.txt')
  assert.equal(lauf('git add -A && git commit -m x', neu.dir)?.decision, 'deny', 'ein Fund blockt weiterhin')
})
test('Ignore-Datei unverändert: git add im selben Befehl fragt nicht', () => {
  const r = repo(PUB, [], { commit: [['.waechter-ignore', '# Liste\na/**\n']] })
  assert.equal(lauf('git add -A && git commit -m x', r.dir), undefined)
  r.put('.waechter-ignore', '# Liste\r\na/**\r\n') // Zeilenenden wie unter Windows
  assert.equal(lauf('git add -A && git commit -m x', r.dir), undefined)
  assert.equal(lauf('git add -A && git commit -m x', repo(PUB, [], { commit: [['a.txt', 'x']] }).dir), undefined, 'gar keine Liste')
})
test('Ignore-Datei entsteht erst im selben Befehl: fragt, wenn der Befehl sie nennt; die Commit-Nachricht zählt nicht', () => {
  const r = repo(PUB, [], { commit: [['.waechter-ignore', 'a/**\n'], ['regeln.txt', '**\n']] })
  for (const c of ["echo '**' > .waechter-ignore && git add -A && git commit -m x", "echo '**' >> .waechter-ignore && git commit -am x", "cat > .waechter-ignore <<'EOF'\n**\nEOF\ngit add .\ngit commit -m x",
    'git mv -f regeln.txt .waechter-ignore && git commit -m x', "bash -c 'cp regeln.txt .waechter-ignore; git commit -am x'", 'cp regeln.txt .waechter-ignore; git add -A; git commit -m "Liste: .waechter-ignore"'])
    assert.match(lauf(c, r.dir)?.reason ?? '', /ignore list may change/, c)
  for (const c of ['git commit -m "README erklärt .waechter-ignore"', 'git add -A && git commit -m "README erklärt .waechter-ignore"', "git add -A && git commit -m \"$(cat <<'EOF'\nREADME erklärt .waechter-ignore\nEOF\n)\"", 'cat .waechter-ignore'])
    assert.equal(lauf(c, r.dir), undefined, c)
})
test('Symlink wird zur Datei: zählt als Änderung der Ignore-Datei und als sensible Datei', { skip: process.platform === 'win32' }, () => {
  const r = repo(PUB, [], { commit: [['ziel.txt', 'x']] })
  for (const n of ['.waechter-ignore', 'server.pem']) symlinkSync('ziel.txt', join(r.dir, n))
  r.g('add', '-f', '.waechter-ignore', 'server.pem'); r.g('commit', '-q', '-m', 'links')
  for (const n of ['.waechter-ignore', 'server.pem']) { rmSync(join(r.dir, n)); r.put(n, 'nur Text\n'); r.g('add', '-f', n) }
  assert.match(check(bash(r.dir), cfg)?.reason ?? '', /ignore list changed/)
  assert.match(check(bash(r.dir), sens)?.reason ?? '', /Sensitive file: server\.pem/)
  // git committet das Ziel eines Links als Text, auch wenn es die Datei dahinter nicht gibt
  const s = repo(PUB, [], { commit: [['a.txt', 'x']] })
  symlinkSync('src', join(s.dir, '.waechter-ignore'))
  assert.match(lauf('git add -A && git commit -m x', s.dir)?.reason ?? '', /ignore list may change/)
})

test('hinzugefügte Zeile "++ b/<erlaubt>" schaltet den Dateinamen nicht um', () => {
  const a = parseIgnore('test/fixtures/**')
  const d = '+++ b/src/evil.txt\n@@ -0,0 +1,2 @@\n+++ b/test/fixtures/x\n+' + fake.aws
  assert.deepEqual(scanDiff(d, cfg, false, a), ['AWS access key in src/evil.txt'])
})
test('Dateinamen mit Leerzeichen und Anführungszeichen passen auf Globs', () => {
  const a = parseIgnore('sp ace/**\nq/**')
  assert.equal(scanDiff('diff --git a/x b/x\n+++ b/sp ace/k.txt\t\n@@ -0,0 +1 @@\n+' + fake.aws, cfg, false, a).length, 0)
  assert.equal(scanDiff('+++ "b/q/a\\"b.txt"\n@@ -0,0 +1 @@\n+' + fake.aws, cfg, false, a).length, 0)
})
test('Glob mit vielen ** hängt den Wächter nicht auf', () => {
  const a = parseIgnore('**/**/**/**/**/**/**/**/**/**/b')
  const t = Date.now()
  scanDiff('+++ b/' + 'a/'.repeat(30) + 'c\n+' + fake.aws, cfg, false, a)
  assert.ok(Date.now() - t < 1000)
})
test('Commit mit Leerzeichen im Dateinamen: Ignore-Eintrag greift', () => {
  const r = repo(PUB, [['sp ace/k.txt', fake.aws]], { commit: [['.waechter-ignore', 'sp ace/**\n']] })
  assert.equal(check(bash(r.dir), cfg), undefined)
})
