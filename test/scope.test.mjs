// What the check looks at must be what git acts on: all staged files, the real push target, the real directory.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, DEFAULT_CONFIG } from '../waechter.mjs'

for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL', 'GIT_DIR', 'GIT_WORK_TREE']) delete process.env[k]

const PUBLIC = 'git@github.com:example/public.git'
const PRIVATE = 'git@github.com:example/private.git'
const cfg = { ...DEFAULT_CONFIG, publicRepoPatterns: ['example/public'], alwaysAskRepoPatterns: ['example/costly'], blockedBranches: ['old'] }
const fakeKey = 'AKIA' + 'C'.repeat(16)
const root = mkdtempSync(join(tmpdir(), 'waechter-scope-'))
let counter = 0

const g = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' })
const run = (command, cwd, config = cfg) => check({ tool_name: 'Bash', tool_input: { command }, cwd }, config)
const decision = (...a) => run(...a)?.decision

// A temp repo with one commit on `main` and a branch `old`.
function mk(remote) {
  const dir = join(root, String(++counter), 'repo')
  mkdirSync(join(dir, 'sub'), { recursive: true })
  g(dir, 'init', '-q', '-b', 'main')
  g(dir, 'remote', 'add', 'origin', remote)
  g(dir, 'config', 'user.name', 't'); g(dir, 'config', 'user.email', 't@users.noreply.github.com'); g(dir, 'config', 'commit.gpgsign', 'false')
  stage(dir, 'a.txt', 'hello')
  g(dir, 'commit', '-q', '-m', 'init')
  g(dir, 'branch', 'old')
  return dir
}
function stage(dir, file, text) {
  mkdirSync(join(dir, file, '..'), { recursive: true })
  writeFileSync(join(dir, file), text + '\n')
  g(dir, 'add', '-f', file)
}
const skip = (...globs) => ({ ...cfg, skipScanPaths: globs })

// ---- commit: every staged file is scanned, wherever the command runs
test('skipScanPaths: a commit from a subfolder still scans the whole index', () => {
  const d = mk(PUBLIC)
  stage(d, 'config.js', 'key ' + fakeKey)
  stage(d, 'sub/b.txt', 'fine')
  const c = skip('**/package-lock.json')
  assert.equal(decision('git commit -m x', d, c), 'deny')
  for (const cmd of ['cd sub && git commit -m x', 'git -C sub commit -m x', 'cd sub && git commit -am x']) assert.equal(decision(cmd, d, c), 'deny', cmd)
  assert.equal(decision('git commit -m x', join(d, 'sub'), c), 'deny')
})
test('skipScanPaths: globs count from the top of the repo and only skip what they name', () => {
  const d = mk(PUBLIC)
  stage(d, 'dist/x.js', 'key ' + fakeKey)
  stage(d, 'sub/package-lock.json', 'key ' + fakeKey)
  const c = skip('dist/**', '**/package-lock.json')
  assert.equal(run('git commit -m x', d, c), undefined)
  assert.equal(run('cd sub && git commit -m x', d, c), undefined)
  assert.equal(run('cd sub && git commit -m x package-lock.json', d, c), undefined)
  stage(d, 'sub/dist/y.js', 'key ' + fakeKey)
  const v = run('git commit -m x', d, c)
  assert.equal(v?.decision, 'deny')
  assert.match(v.reason, /sub\/dist\/y\.js/)
  assert.doesNotMatch(v.reason, /package-lock|in dist\//)
})
test('diff.relative=true in the git config does not hide files outside the subfolder', () => {
  const d = mk(PUBLIC)
  g(d, 'config', 'diff.relative', 'true')
  stage(d, 'config.js', 'key ' + fakeKey)
  assert.equal(decision('cd sub && git commit -m x', d), 'deny')
  const e = mk(PUBLIC)
  g(e, 'config', 'diff.relative', 'true')
  stage(e, '.env', 'fine')
  assert.match(run('cd sub && git commit -m x', e, { ...cfg, sensitiveFilePatterns: 'default' })?.reason ?? '', /Sensitive file: \.env/)
})
