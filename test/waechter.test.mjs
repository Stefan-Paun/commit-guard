import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, symlinkSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { scanDiff, check, DEFAULT_CONFIG } from '../waechter.mjs'

const cfg = {
  ...DEFAULT_CONFIG,
  publicRepoPatterns: ['example/public'],
  privateEmailPatterns: ['me@example\\.org'],
  privatePathPatterns: ['/home/someone'],
  blockedBranches: ['old'],
}
const diff = f => `+++ b/${f}\n`
const fake = {
  anthropic: 'sk-ant-' + 'a'.repeat(30),
  aws: 'AKIA' + 'A'.repeat(16),
  gh: 'ghp_' + 'b'.repeat(36),
  pk: '-----BEGIN RSA PRIVATE ' + 'KEY-----',
}

test('detects built-in secrets in added lines', () => {
  for (const v of Object.values(fake)) assert.equal(scanDiff(diff('x') + '+k=' + v, cfg, false).length, 1)
})
test('ignores removed and context lines', () => {
  assert.deepEqual(scanDiff(diff('x') + '-k=' + fake.aws + '\n k=' + fake.aws, cfg, false), [])
})
test('configurable email pattern', () => {
  assert.equal(scanDiff(diff('a.md') + '+mail me@example.org', cfg, false).length, 1)
})
test('path pattern only counts in public repos', () => {
  const d = diff('a') + '+cd /home/someone/x'
  assert.equal(scanDiff(d, cfg, false).length, 0)
  assert.equal(scanDiff(d, cfg, true).length, 1)
})

function repo(remote) {
  const dir = mkdtempSync(join(tmpdir(), 'waechter-'))
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' })
  g('init', '-q'); g('remote', 'add', 'origin', remote)
  g('config', 'user.name', 't'); g('config', 'user.email', 't@users.noreply.github.com')
  writeFileSync(join(dir, 'f.txt'), 'key ' + fake.aws + '\n')
  g('add', 'f.txt')
  return dir
}
const bash = (command, cwd) => ({ tool_name: 'Bash', tool_input: { command }, cwd })

test('commit with secret: public denies, private asks', () => {
  assert.equal(check(bash('git commit -m x', repo('git@github.com:example/public.git')), cfg)?.decision, 'deny')
  assert.equal(check(bash('git commit -m x', repo('git@github.com:example/private.git')), cfg)?.decision, 'ask')
})
test('push of blocked branch / --all to public repo is denied', () => {
  const d = repo('git@github.com:example/public.git')
  assert.equal(check(bash('git push origin old', d), cfg)?.decision, 'deny')
  assert.equal(check(bash('git push --all', d), cfg)?.decision, 'deny')
})
test('unrelated commands pass', () => {
  assert.equal(check(bash('ls -la', '/'), cfg), undefined)
  assert.equal(check({ tool_name: 'Read', tool_input: {} }, cfg), undefined)
})

function bigRepo(file, megabytes) {
  const dir = mkdtempSync(join(tmpdir(), 'waechter-'))
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' })
  g('init', '-q'); g('remote', 'add', 'origin', 'git@github.com:example/private.git')
  g('config', 'user.name', 't'); g('config', 'user.email', 't@users.noreply.github.com')
  const lines = []
  for (let n = 0; n < megabytes * 1024 * 1024; n += 41) lines.push(randomBytes(15).toString('hex'))
  lines.push('key ' + fake.aws)
  writeFileSync(join(dir, file), lines.join('\n') + '\n')
  g('add', file)
  return dir
}

test('staged file over maxDiffMegabytes asks instead of passing', () => {
  const v = check(bash('git commit -m x', bigRepo('big.txt', 2)), { ...cfg, maxDiffMegabytes: 1 })
  assert.equal(v?.decision, 'ask')
  assert.match(v.reason, /too large or too slow to scan/)
})
test('same big file passes the size check with a higher limit (finding stays)', () => {
  const v = check(bash('git commit -m x', bigRepo('big.txt', 2)), { ...cfg, maxDiffMegabytes: 20 })
  assert.match(v?.reason, /AWS access key in big\.txt/)
})
test('skipScanPaths excludes a big lockfile from the scan', () => {
  const d = bigRepo('package-lock.json', 2)
  assert.equal(check(bash('git commit -m x', d), { ...cfg, maxDiffMegabytes: 1, skipScanPaths: ['**/package-lock.json'] }), undefined)
  assert.equal(check(bash('git commit -m x', d), { ...cfg, maxDiffMegabytes: 1 })?.decision, 'ask')
})
test('small diff with fake key stays a finding under default config', () => {
  assert.match(check(bash('git commit -m x', repo('git@github.com:example/private.git')), cfg)?.reason, /AWS access key/)
})

const root = fileURLToPath(new URL('..', import.meta.url))

test('hook still checks when started through a symlinked directory', () => {
  const link = join(mkdtempSync(join(tmpdir(), 'wl-')), 'plugin')
  symlinkSync(root, link, 'junction') // junction: works on Windows without extra rights, ignored elsewhere
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'eval x' }, cwd: tmpdir() })
  const env = { ...process.env, WAECHTER_CONFIG: '', XDG_CONFIG_HOME: join(link, 'none'), XDG_DATA_HOME: join(link, '..', 'data') }
  const out = execFileSync(process.execPath, [join(link, 'waechter.mjs')], { input, env, encoding: 'utf8' })
  assert.equal(JSON.parse(out).hookSpecificOutput.permissionDecision, 'ask')
})

const json = f => JSON.parse(readFileSync(join(root, f), 'utf8'))

test('plugin manifest has the required fields and the package version', () => {
  const plugin = json('.claude-plugin/plugin.json')
  for (const k of ['name', 'version', 'description', 'homepage', 'repository', 'license', 'keywords']) assert.ok(plugin[k], k)
  assert.equal(plugin.version, json('package.json').version)
  const market = json('.claude-plugin/marketplace.json')
  assert.ok(market.name && market.owner?.name)
  assert.equal(market.plugins[0].name, plugin.name)
  assert.equal(market.plugins[0].source, './')
})

test('plugin hook is synchronous, points at an existing file and covers all checked tools', () => {
  const [entry] = json('hooks/hooks.json').hooks.PreToolUse
  for (const tool of ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']) assert.match(tool, new RegExp(`^(${entry.matcher})$`))
  const [hook] = entry.hooks
  assert.equal(hook.type, 'command')
  // shell form on purpose: Claude Code versions without `args` support would run a bare `node` and check nothing
  assert.equal(hook.args, undefined)
  const [, script] = hook.command.match(/^node "(.+)"$/)
  assert.ok(!hook.async, 'an async hook cannot block')
  assert.ok(existsSync(script.replace('${CLAUDE_PLUGIN_ROOT}', root)))
})
