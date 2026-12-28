import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, mkdirSync, copyFileSync, statSync, symlinkSync, lstatSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { doctor, formatDoctor, parseArgs, claudeDir, configPath, scriptFromCommand, selfTest, STARTER_CONFIG } from '../cli.mjs'
import { hookCommand } from '../setup.mjs'
import { DEFAULT_CONFIG } from '../waechter.mjs'

const SCRIPT = fileURLToPath(new URL('../waechter.mjs', import.meta.url))
const temp = () => mkdtempSync(join(tmpdir(), 'waechter-cli-'))

// Environment of every CLI run: home folder bent to a temp folder, no inherited config paths.
function envFor(home, extra = {}) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CODE_USE_POWERSHELL_TOOL: '0', ...extra }
  for (const k of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'WAECHTER_CONFIG', 'WAECHTER_CLAUDE_DIR', 'CLAUDE_CONFIG_DIR']) if (!(k in extra)) delete env[k]
  return env
}
function run(args, home, extra = {}, input = '') {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: 'utf8', env: envFor(home, extra), timeout: 60000 })
  return { code: r.status, out: r.stdout, err: r.stderr }
}
// every file below a folder, relative
function files(dir) {
  const out = []
  const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(join(d, e.name)) : out.push(relative(dir, join(d, e.name))) }
  if (existsSync(dir)) walk(dir)
  return out.sort()
}
const FOREIGN = {
  model: 'x',
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'other-guard' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
  },
}

test('init --trocken shows the diff and writes nothing', () => {
  const home = temp()
  const r = run(['init', '--trocken'], home)
  assert.equal(r.code, 0)
  assert.match(r.out, /\+ +"PreToolUse"/)
  assert.match(r.out, /Dry run: nothing was written/)
  assert.deepEqual(files(home), [])
})

test('init without --ja and without a terminal writes nothing', () => {
  const home = temp()
  const r = run(['init'], home)
  assert.equal(r.code, 1)
  assert.match(r.out, /Nothing was written\. Run again with --yes/)
  assert.deepEqual(files(home), [])
})

test('without --ziel only the (bent) home folder is used; nothing lands anywhere else', () => {
  const home = temp()
  const r = run(['init', '--ja'], home)
  assert.equal(r.code, 0, r.err)
  assert.deepEqual(files(home), ['.claude/settings.json', '.config/waechter/config.json'].map(p => join(...p.split('/'))))
  const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'))
  assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, hookCommand(SCRIPT))
  assert.equal(readFileSync(join(home, '.config', 'waechter', 'config.json'), 'utf8'), STARTER_CONFIG)
  assert.deepEqual(JSON.parse(STARTER_CONFIG), { publicRepoPatterns: [] }, 'starter config adds nothing beyond the defaults')
})

test('CLAUDE_CONFIG_DIR and XDG_CONFIG_HOME are respected', () => {
  const home = temp()
  const cdir = join(temp(), 'claude')
  const xdg = temp()
  assert.equal(run(['init', '--ja'], home, { CLAUDE_CONFIG_DIR: cdir, XDG_CONFIG_HOME: xdg }).code, 0)
  assert.deepEqual(files(home), [])
  assert.ok(existsSync(join(cdir, 'settings.json')))
  assert.ok(existsSync(join(xdg, 'waechter', 'config.json')))
})

test('init keeps foreign hooks, makes a backup, and a second run adds no duplicate', () => {
  const home = temp()
  const ziel = join(home, 'c')
  mkdirSync(ziel)
  const original = JSON.stringify(FOREIGN, null, 4)
  writeFileSync(join(ziel, 'settings.json'), original)
  const cfg = join(home, 'cfg.json')
  writeFileSync(cfg, '{}')
  const r = run(['init', '--ziel', ziel, '--config', cfg, '--ja'], home)
  assert.equal(r.code, 0, r.err)
  const backups = readdirSync(ziel).filter(f => f.startsWith('settings.json.waechter-backup-'))
  assert.equal(backups.length, 1)
  assert.equal(readFileSync(join(ziel, backups[0]), 'utf8'), original)
  const s = JSON.parse(readFileSync(join(ziel, 'settings.json'), 'utf8'))
  assert.deepEqual(Object.keys(s), ['model', 'hooks'])
  assert.deepEqual(Object.keys(s.hooks), ['PreToolUse', 'Stop'])
  assert.deepEqual(s.hooks.PreToolUse.map(g => g.hooks[0].command), ['other-guard', hookCommand(SCRIPT)])
  assert.deepEqual(s.hooks.Stop, FOREIGN.hooks.Stop)

  const again = run(['init', '--ziel', ziel, '--config', cfg, '--ja'], home)
  assert.equal(again.code, 0)
  assert.match(again.out, /already installed/)
  assert.equal(readdirSync(ziel).filter(f => f.startsWith('settings.json.waechter-backup-')).length, 1)
  assert.equal(JSON.parse(readFileSync(join(ziel, 'settings.json'), 'utf8')).hooks.PreToolUse.length, 2)
})

test('init --entfernen restores the original settings', () => {
  const home = temp()
  const ziel = join(home, 'c')
  mkdirSync(ziel)
  writeFileSync(join(ziel, 'settings.json'), JSON.stringify(FOREIGN))
  const cfg = join(home, 'cfg.json')
  writeFileSync(cfg, '{}')
  assert.equal(run(['init', '--ziel', ziel, '--config', cfg, '--ja'], home).code, 0)
  const dry = run(['init', '--entfernen', '--ziel', ziel, '--trocken'], home)
  assert.match(dry.out, /- +"command": "node/)
  assert.notDeepEqual(JSON.parse(readFileSync(join(ziel, 'settings.json'), 'utf8')), FOREIGN)
  const r = run(['init', '--entfernen', '--ziel', ziel, '--ja'], home)
  assert.equal(r.code, 0, r.err)
  assert.deepEqual(JSON.parse(readFileSync(join(ziel, 'settings.json'), 'utf8')), FOREIGN)
  assert.match(run(['init', '--entfernen', '--ziel', ziel, '--ja'], home).out, /No waechter entry found/)
})

test('broken settings JSON aborts with a clear message and changes nothing', () => {
  const home = temp()
  const ziel = join(home, 'c')
  mkdirSync(ziel)
  writeFileSync(join(ziel, 'settings.json'), '{ "hooks": ')
  const r = run(['init', '--ziel', ziel, '--ja'], home)
  assert.equal(r.code, 1)
  assert.match(r.err, /not valid JSON.*Nothing was changed/)
  assert.deepEqual(readdirSync(ziel), ['settings.json'])
  assert.equal(readFileSync(join(ziel, 'settings.json'), 'utf8'), '{ "hooks": ')
  assert.ok(!existsSync(join(home, '.config')))
})

test('without a subcommand waechter still runs as the hook', () => {
  const home = temp()
  const ls = run([], home, {}, JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: home }))
  assert.equal(ls.code, 0)
  assert.equal(ls.out, '')
  // an error in the check asks, and says what went wrong
  for (const [input, reason] of [['key=abc', /check failed \(the tool call on stdin is not valid JSON\)/], [JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'cd x' }, cwd: 5 }), /check failed \(.+\)/]]) {
    const { permissionDecision, permissionDecisionReason } = JSON.parse(run([], home, {}, input).out).hookSpecificOutput
    assert.equal(permissionDecision, 'ask')
    assert.match(permissionDecisionReason, reason)
    assert.doesNotMatch(permissionDecisionReason, /abc/)
  }
})

test('help, unknown command and bad options', () => {
  const home = temp()
  assert.match(run(['help'], home).out, /waechter init/)
  assert.equal(run(['frobnicate'], home).code, 0, 'unknown first argument keeps hook behaviour (empty stdin → ask)')
  assert.equal(run(['init', '--bogus'], home).code, 2)
  assert.equal(run(['doctor', '--ja'], home).code, 2)
  assert.deepEqual(files(home), [])
  assert.deepEqual(parseArgs(['--ziel=/x', '--ja', '--config', 'c.json']), { ziel: '/x', ja: true, config: 'c.json' })
  assert.throws(() => parseArgs(['--ziel']), /needs a value/)
  assert.throws(() => parseArgs(['--ja=1']), /takes no value/)
})

test('claudeDir and configPath: option, then environment, then home folder at run time', () => {
  const env = { WAECHTER_CLAUDE_DIR: '/a', CLAUDE_CONFIG_DIR: '/b' }
  assert.equal(claudeDir({ ziel: '/z' }, env), resolve('/z'))
  assert.equal(claudeDir({}, env), resolve('/a'))
  assert.equal(claudeDir({}, { CLAUDE_CONFIG_DIR: '/b' }), resolve('/b'))
  assert.equal(configPath({}, { XDG_CONFIG_HOME: '/x' }), join('/x', 'waechter', 'config.json'))
  assert.equal(configPath({ config: '/c.json' }, { WAECHTER_CONFIG: '/w.json' }), resolve('/c.json'))
})

test('scriptFromCommand', () => {
  assert.equal(scriptFromCommand('node "/a b/waechter.mjs"'), '/a b/waechter.mjs')
  assert.equal(scriptFromCommand('node /a/waechter.mjs'), '/a/waechter.mjs')
  assert.equal(scriptFromCommand('node $UNKNOWN/waechter.mjs'), null)
  assert.equal(scriptFromCommand('npx waechter'), null)
  assert.equal(scriptFromCommand('node "%USERPROFILE%/tools/waechter.mjs"', { USERPROFILE: '/u' }), null, 'only cmd.exe expands %VAR%')
})

// A folder with a working install: settings with the hook, a valid config.
function installed(command = hookCommand(SCRIPT), config = { publicRepoPatterns: ['example/public'] }) {
  const dir = temp()
  const ziel = join(dir, 'claude')
  mkdirSync(ziel)
  writeFileSync(join(ziel, 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }] } }))
  const cfg = join(dir, 'config.json')
  writeFileSync(cfg, typeof config === 'string' ? config : JSON.stringify(config))
  return { dir, ziel, cfg }
}
const status = (checks, name) => checks.find(c => c.name === name)?.status

test('doctor: everything fine gives exit 0 and ✓ everywhere, also as JSON', () => {
  const { dir, ziel, cfg } = installed()
  const before = files(dir)
  const r = run(['doctor', '--ziel', ziel, '--json'], temp(), { WAECHTER_CONFIG: cfg })
  assert.equal(r.code, 0, r.out)
  const json = JSON.parse(r.out)
  assert.equal(json.ok, true)
  assert.deepEqual(json.checks.map(c => c.status), json.checks.map(() => 'ok'))
  assert.deepEqual(json.checks.map(c => c.name), ['node', 'git', 'settings', 'config', 'hook', 'script', 'selftest'])
  assert.deepEqual(files(dir), before, 'doctor writes nothing')
  assert.match(run(['doctor', '--ziel', ziel], temp(), { WAECHTER_CONFIG: cfg }).out, /^waechter doctor\n✓ Node\.js[\s\S]*All good\.\n$/)
  const other = run(['doctor', '--ziel', ziel, '--config', cfg, '--json'], temp())
  assert.equal(JSON.parse(other.out).checks.find(c => c.name === 'config-path').status, 'warn', '--config that the hook does not read is pointed out')
})

test('doctor finds a missing settings file and a missing hook', () => {
  const empty = temp()
  const r = run(['doctor', '--ziel', empty], temp())
  assert.equal(r.code, 1)
  assert.match(r.out, /✗ .*settings\.json does not exist\n {4}Fix: Run: node ".*waechter\.mjs" init/)
  // the command in the hint must work as it is: a clone has no `waechter` on PATH
  const hinted = r.out.match(/Fix: Run: node "(.*?)" init/)[1]
  assert.ok(existsSync(hinted), hinted)
  assert.doesNotMatch(r.out, /[Rr]un:? "?waechter /)
  assert.match(r.out, /self-test of this copy of waechter: /)
  const { ziel, cfg } = installed()
  writeFileSync(join(ziel, 'settings.json'), JSON.stringify(FOREIGN))
  assert.equal(status(doctor({ ziel, config: cfg }), 'hook'), 'fail')
})

test('doctor knows the plugin: no entry in settings.json is needed then, and the installed copy gets the self-test', () => {
  const { dir, ziel, cfg } = installed()
  const settings = join(ziel, 'settings.json')
  const both = JSON.parse(readFileSync(settings, 'utf8'))
  writeFileSync(settings, JSON.stringify({ enabledPlugins: { 'waechter@waechter': true } }))
  const withoutList = doctor({ ziel, config: cfg })
  assert.equal(status(withoutList, 'hook'), 'ok')
  assert.match(withoutList.find(c => c.name === 'selftest').message, /this copy/, 'without Claude Code\'s list the path is unknown')

  // Claude Code's list as version 2.1 writes it, with a copy that lets everything pass
  const copy = join(dir, 'cache', '0.2.1')
  mkdirSync(copy, { recursive: true }); mkdirSync(join(ziel, 'plugins'))
  writeFileSync(join(copy, 'waechter.mjs'), '')
  writeFileSync(join(ziel, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'waechter@waechter': [{ scope: 'user', installPath: copy, version: '0.2.1' }] } }))
  const broken = doctor({ ziel, config: cfg }).find(c => c.name === 'selftest')
  assert.equal(broken.status, 'fail')
  assert.match(broken.message, /the installed plugin/)
  const source = dirname(SCRIPT)
  for (const f of readdirSync(source).filter(f => f.endsWith('.mjs'))) copyFileSync(join(source, f), join(copy, f))
  const fine = run(['doctor', '--target', ziel], temp(), { WAECHTER_CONFIG: cfg })
  assert.equal(fine.code, 0, fine.out)
  assert.match(fine.out, /✓ the plugin waechter@waechter is switched on.*\n✓ self-test of the installed plugin: /)

  both.hooks.PreToolUse[0].hooks[0].command = hookCommand(join(dir, 'gone', 'waechter.mjs')) // a leftover entry does not make the plugin wrong
  writeFileSync(settings, JSON.stringify({ ...both, enabledPlugins: { 'waechter@waechter': true } }))
  const doubled = doctor({ ziel, config: cfg })
  assert.equal(status(doubled, 'twice'), 'warn')
  assert.deepEqual(doubled.filter(c => c.status === 'fail'), [])
  for (const enabledPlugins of [{ 'waechter@waechter': false }, { 'waechter@somewhere-else': true }, null]) {
    writeFileSync(settings, JSON.stringify({ enabledPlugins }))
    assert.equal(status(doctor({ ziel, config: cfg }), 'hook'), 'fail', JSON.stringify(enabledPlugins))
  }
})

test('doctor finds broken settings JSON', () => {
  const { ziel, cfg } = installed()
  writeFileSync(join(ziel, 'settings.json'), '{')
  assert.equal(status(doctor({ ziel, config: cfg }), 'settings'), 'fail')
})

test('init and doctor read files with a byte order mark or in UTF-16 (Windows editors, PowerShell 5.1)', () => {
  for (const encode of [s => Buffer.from('\ufeff' + s), s => Buffer.from('\ufeff' + s, 'utf16le')]) {
    const { ziel, cfg } = installed()
    const file = join(ziel, 'settings.json')
    for (const f of [file, cfg]) writeFileSync(f, encode(readFileSync(f, 'utf8')))
    const checks = doctor({ ziel, config: cfg })
    for (const name of ['settings', 'config', 'hook']) assert.equal(status(checks, name), 'ok', name)

    const original = encode(JSON.stringify(FOREIGN))
    writeFileSync(file, original)
    const r = run(['init', '--ziel', ziel, '--config', cfg, '--ja'], temp())
    assert.equal(r.code, 0, r.err)
    const s = JSON.parse(readFileSync(file, 'utf8'))
    assert.deepEqual(s.hooks.PreToolUse.map(g => g.hooks[0].command), ['other-guard', hookCommand(SCRIPT)])
    const backup = readdirSync(ziel).find(f => f.startsWith('settings.json.waechter-backup-'))
    assert.deepEqual(readFileSync(join(ziel, backup)), original, 'the backup keeps the old bytes')
  }
})

test('doctor finds a matcher that does not cover Bash, and warns about writeCheck without Write', () => {
  const { ziel, cfg } = installed()
  writeFileSync(join(ziel, 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: hookCommand(SCRIPT) }] }] } }))
  assert.equal(status(doctor({ ziel, config: cfg }), 'hook'), 'fail')
  for (const [level, expected] of [['ask', 'warn'], ['blocken', 'warn'], ['off', undefined]]) {
    const w = installed(undefined, { writeCheck: level })
    assert.equal(status(doctor({ ziel: w.ziel, config: w.cfg }), 'matcher'), expected, level)
  }
})

test('doctor finds a script path that does not exist', () => {
  const { ziel, cfg } = installed(hookCommand(join(tmpdir(), 'nowhere-' + Date.now(), 'waechter.mjs')))
  const checks = doctor({ ziel, config: cfg })
  assert.equal(status(checks, 'script'), 'fail')
  assert.equal(status(checks, 'selftest'), 'ok', 'falls back to testing this copy')
  assert.match(checks.find(c => c.name === 'selftest').message, /this copy/)
})

test('doctor rejects a hook command with %VAR%: Git Bash and PowerShell do not expand it', () => {
  const home = temp()
  mkdirSync(join(home, 'cg'))
  writeFileSync(join(home, 'cg', 'waechter.mjs'), '') // the file is there, but the hook command would not find it
  const { ziel, cfg } = installed('node "%USERPROFILE%/cg/waechter.mjs"')
  const r = run(['doctor', '--ziel', ziel], home, { WAECHTER_CONFIG: cfg })
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /✗ .*%USERPROFILE%[\s\S]*Fix: .*\$HOME/)
  assert.doesNotMatch(r.out, /self-test of the installed hook|All good/)
})

test('doctor points out that commands of the PowerShell tool are not checked', () => {
  const { ziel, cfg } = installed()
  const at = (platform, env = {}, dir = ziel) => doctor({ ziel: dir, config: cfg }, env, { platform })
  const checks = at('win32')
  assert.equal(status(checks, 'powershell'), 'warn')
  assert.match(formatDoctor(checks), /⚠ .*PowerShell[\s\S]*CLAUDE_CODE_USE_POWERSHELL_TOOL/)
  assert.doesNotMatch(formatDoctor(checks), /All good/)
  assert.equal(status(at('win32', { CLAUDE_CODE_USE_POWERSHELL_TOOL: '0' }), 'powershell'), undefined)
  assert.equal(status(at('darwin'), 'powershell'), undefined, 'opt-in outside Windows')
  assert.equal(status(at('darwin', { CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' }), 'powershell'), 'warn')
  const off = installed()
  const file = join(off.ziel, 'settings.json')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), env: { CLAUDE_CODE_USE_POWERSHELL_TOOL: '0' } }))
  assert.equal(status(at('win32', {}, off.ziel), 'powershell'), undefined, 'the env block of settings.json counts')
})

test('README: no hook command uses %VAR%', () => {
  for (const file of ['README.md', 'README.de.md']) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    assert.doesNotMatch(text, /node \\?"?%\w+%/, file)
    const commands = [...text.matchAll(/```json\r?\n([\s\S]*?)```/g)].map(m => JSON.parse(m[1]))
      .flatMap(json => json.hooks?.PreToolUse ?? []).flatMap(g => g.hooks.map(h => h.command))
    assert.ok(commands.length, file)
    for (const c of commands) assert.match(c, /^node "?\$HOME\//, file)
  }
})

test('config.example.json has every key; it is plain JSON, so nothing may promise explanations in it', () => {
  const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
  assert.deepEqual(Object.keys(JSON.parse(read('config.example.json'))).sort(), Object.keys(DEFAULT_CONFIG).sort())
  for (const file of ['README.md', 'README.de.md', 'cli.mjs']) assert.doesNotMatch(read(file), /(explained in|erklärt) `?config\.example/, file)
})

test('doctor finds an invalid config and reports unknown fields as a warning', () => {
  const bad = installed(undefined, { publicRepoPatterns: ['(unclosed'] })
  const c1 = doctor({ ziel: bad.ziel, config: bad.cfg })
  assert.equal(status(c1, 'config'), 'fail')
  assert.match(c1.find(c => c.name === 'config').message, /publicRepoPatterns\[0\]: invalid regex/)
  const broken = installed(undefined, '{ nope')
  assert.equal(status(doctor({ ziel: broken.ziel, config: broken.cfg }), 'config'), 'fail')
  const typo = installed(undefined, { publicRepoPattern: ['x'] })
  const c3 = doctor({ ziel: typo.ziel, config: typo.cfg })
  assert.equal(status(c3, 'config'), 'warn')
  assert.ok(!formatDoctor(c3).includes('problem'))
  const none = installed()
  assert.equal(status(doctor({ ziel: none.ziel, config: join(none.dir, 'missing.json') }), 'config'), 'warn')
})

test('doctor self-test fails for a hook script that lets everything through', () => {
  const dir = temp()
  const fakeScript = join(dir, 'waechter.mjs')
  writeFileSync(fakeScript, '// does nothing\n')
  const { ziel, cfg } = installed(hookCommand(fakeScript))
  const checks = doctor({ ziel, config: cfg })
  assert.equal(status(checks, 'script'), 'ok')
  assert.equal(status(checks, 'selftest'), 'fail')
  assert.match(checks.find(c => c.name === 'selftest').message, /instead of "deny"/)
  assert.match(selfTest(fakeScript), /instead of "deny"/)
  assert.equal(selfTest(SCRIPT), null)
})

test('doctor finds a missing git and an old Node.js', () => {
  const { ziel, cfg } = installed()
  const checks = doctor({ ziel, config: cfg }, process.env, { git: 'git-does-not-exist-' + Date.now(), nodeVersion: '16.20.0' })
  assert.equal(status(checks, 'git'), 'fail')
  assert.equal(status(checks, 'node'), 'fail')
  assert.equal(status(checks, 'selftest'), 'fail')
  assert.match(formatDoctor(checks), /3 problems found/)
})

test('the self-test leaves no temporary repo behind', () => {
  const before = readdirSync(tmpdir()).filter(f => f.startsWith('waechter-selbsttest-')).length
  selfTest(SCRIPT)
  assert.equal(readdirSync(tmpdir()).filter(f => f.startsWith('waechter-selbsttest-')).length, before)
})

test('written settings keep the mode of the old file', { skip: process.platform === 'win32' }, () => {
  const home = temp()
  const ziel = join(home, 'c')
  mkdirSync(ziel)
  writeFileSync(join(ziel, 'settings.json'), '{}', { mode: 0o640 })
  const cfg = join(home, 'cfg.json')
  writeFileSync(cfg, '{}')
  assert.equal(run(['init', '--ziel', ziel, '--config', cfg, '--ja'], home).code, 0)
  assert.equal(statSync(join(ziel, 'settings.json')).mode & 0o777, 0o640)
})

test('init writes through a symlinked settings.json and keeps the link', { skip: process.platform === 'win32' }, () => {
  const home = temp()
  mkdirSync(join(home, 'real'))
  mkdirSync(join(home, 'c'))
  writeFileSync(join(home, 'real', 'settings.json'), JSON.stringify({ model: 'x' }))
  symlinkSync(join('..', 'real', 'settings.json'), join(home, 'c', 'settings.json'))
  const cfg = join(home, 'cfg.json')
  writeFileSync(cfg, '{}')
  assert.equal(run(['init', '--ziel', join(home, 'c'), '--config', cfg, '--ja'], home).code, 0)
  assert.ok(lstatSync(join(home, 'c', 'settings.json')).isSymbolicLink())
  const s = JSON.parse(readFileSync(join(home, 'real', 'settings.json'), 'utf8'))
  assert.equal(s.model, 'x')
  assert.equal(s.hooks.PreToolUse.length, 1)
})

test('init with an existing entry that does not cover Bash fails clearly', () => {
  const { dir, ziel, cfg } = installed()
  writeFileSync(join(ziel, 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: hookCommand(SCRIPT) }] }] } }))
  const r = run(['init', '--ziel', ziel, '--config', cfg, '--ja'], dir)
  assert.equal(r.code, 1)
  assert.match(r.err, /does not cover Bash/)
  const m = run(['init', '--ziel', installed().ziel, '--config', cfg, '--matcher', 'Bash|Write', '--ja'], dir)
  assert.equal(m.code, 0)
  assert.match(m.err, /--matcher "Bash\|Write" was not applied/)
})

test('init --entfernen leaves foreign hooks with similar names alone', () => {
  const home = temp()
  const ziel = join(home, 'c')
  mkdirSync(ziel)
  const foreign = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [
    { type: 'command', command: 'node /x/my-waechter.mjs' },
    { type: 'command', command: 'node a.mjs && node /w/waechter.mjs' },
  ] }] } }
  writeFileSync(join(ziel, 'settings.json'), JSON.stringify(foreign))
  const r = run(['init', '--entfernen', '--ziel', ziel, '--ja'], home)
  assert.match(r.out, /No waechter entry found/)
  assert.deepEqual(JSON.parse(readFileSync(join(ziel, 'settings.json'), 'utf8')), foreign)
})

test('doctor self-test leaves no audit log behind', () => {
  const home = temp()
  run(['doctor', '--json'], home)
  assert.equal(existsSync(join(home, '.local', 'share', 'waechter')), false)
})
