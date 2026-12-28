// `waechter init` and `waechter doctor`: set up the hook in Claude Code's settings and check
// that it works. The settings folder is always a parameter (--target, WAECHTER_CLAUDE_DIR,
// CLAUDE_CONFIG_DIR); the home-folder default is only computed at run time.
import { execFileSync } from 'node:child_process'
import {
  writeFileSync, existsSync, mkdirSync, copyFileSync, renameSync, statSync,
  accessSync, mkdtempSync, rmSync, realpathSync, constants,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import {
  parseSettings, hookCommand, findWaechterHooks, matcherCovers, addHook, removeHook,
  formatSettings, lineDiff, compactDiff, validateConfig, DEFAULT_MATCHER,
} from './setup.mjs'
import { readText, levelOf } from './waechter.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const OWN_SCRIPT = (() => {
  const p = join(HERE, 'waechter.mjs')
  try { return realpathSync(p) } catch { return p }
})()
// How to call this copy in hints: a clone has no `waechter` command on PATH, the full path always works.
const SELF = `node "${OWN_SCRIPT}"`

export const HELP = `waechter – Claude Code hook for git commit/push

Usage:
  waechter init [--target <dir>] [--config <file>] [--matcher <m>] [--dry-run] [--yes]
  waechter init --remove [--target <dir>] [--dry-run] [--yes]
  waechter doctor [--target <dir>] [--config <file>] [--json]
  waechter report [--days <n>] [--repo <name>] [--format text|json|md] [--clear]

From a clone there is no waechter command: use node <folder>/waechter.mjs instead of waechter.

  --target, --ziel     Claude Code settings folder (default: $WAECHTER_CLAUDE_DIR,
                       $CLAUDE_CONFIG_DIR or ~/.claude)
  --config             waechter config file (default: $WAECHTER_CONFIG or
                       $XDG_CONFIG_HOME/waechter/config.json, ~/.config/... otherwise)
  --matcher            hook matcher (default "${DEFAULT_MATCHER}")
  --dry-run, --trocken show what would change, never write
  --yes, --ja          write without asking
  --remove, --entfernen  take exactly the waechter entry out again
  --json               doctor: machine-readable output
  --days, --tage       report: only the last n days (default 7, 0 = all); the report itself is in German
  --clear, --leeren    report: move the log aside (nothing is deleted)

Without arguments waechter runs as the hook (reads the tool call from stdin).`

const FLAGS = {
  '--ziel': 'ziel', '--target': 'ziel', '--config': 'config', '--matcher': 'matcher',
  '--trocken': 'trocken', '--dry-run': 'trocken', '--ja': 'ja', '--yes': 'ja', '-y': 'ja',
  '--entfernen': 'entfernen', '--remove': 'entfernen', '--json': 'json',
}
const WITH_VALUE = new Set(['ziel', 'config', 'matcher'])

export function parseArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i]
    let value
    const eq = arg.indexOf('=')
    if (arg.startsWith('--') && eq > 0) { value = arg.slice(eq + 1); arg = arg.slice(0, eq) }
    const key = FLAGS[arg]
    if (!key) throw new Error(`unknown option ${arg}`)
    if (WITH_VALUE.has(key)) {
      if (value === undefined) value = argv[++i]
      if (value === undefined || value === '') throw new Error(`${arg} needs a value`)
      opts[key] = value
    } else {
      if (value !== undefined) throw new Error(`${arg} takes no value`)
      opts[key] = true
    }
  }
  return opts
}

/** Claude Code settings folder: option, then environment, then ~/.claude (computed now, not at import). */
export function claudeDir(opts = {}, env = process.env) {
  const dir = opts.ziel || env.WAECHTER_CLAUDE_DIR || env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  return resolve(dir)
}

/** waechter config path, same order as loadConfig in waechter.mjs. */
export function configPath(opts = {}, env = process.env) {
  if (opts.config) return resolve(opts.config)
  if (env.WAECHTER_CONFIG) return resolve(env.WAECHTER_CONFIG)
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'waechter', 'config.json')
}

// Starter config: nothing beyond the defaults, so no check gets stricter or looser by itself.
export const STARTER_CONFIG = '{ "publicRepoPatterns": [] }\n'

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')

// Writes via a temp file + rename. A symlinked file (dotfile managers) keeps its link: the target is written.
function writeAtomic(link, text) {
  let path = link
  try { path = realpathSync(link) } catch {}
  const tmp = `${path}.waechter-tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  let mode
  try { mode = statSync(path).mode & 0o777 } catch {}
  writeFileSync(tmp, text, { flag: 'wx', mode: mode ?? 0o600 })
  renameSync(tmp, path)
}

async function confirm(io, question) {
  if (!io.stdin.isTTY) return false
  const { createInterface } = await import('node:readline/promises')
  const rl = createInterface({ input: io.stdin, output: io.stdout })
  try {
    return /^(j|ja|y|yes)$/i.test((await rl.question(question)).trim())
  } finally {
    rl.close()
  }
}

export async function init(opts, io, env = process.env) {
  const out = s => io.stdout.write(s + '\n')
  const dir = claudeDir(opts, env)
  const settingsPath = join(dir, 'settings.json')
  const exists = existsSync(settingsPath)
  const before = exists ? readText(settingsPath) : ''
  let current
  try {
    current = parseSettings(before, settingsPath)
  } catch (e) {
    io.stderr.write(`waechter init: ${e.message}\n`)
    return 1
  }

  let result
  try {
    result = opts.entfernen ? removeHook(current) : addHook(current, hookCommand(OWN_SCRIPT), opts.matcher || DEFAULT_MATCHER)
  } catch (e) {
    io.stderr.write(`waechter init: ${e.message}\n`)
    return 1
  }
  const after = formatSettings(result.settings)
  const cfgPath = configPath(opts, env)
  const createConfig = !opts.entfernen && !existsSync(cfgPath)

  out(`Settings: ${settingsPath}${exists ? '' : ' (does not exist yet)'}`)
  if (!result.changes.length) {
    if (opts.entfernen) out('No waechter entry found, nothing to remove.')
    else {
      out(`waechter is already installed (${result.already.map(h => `matcher "${h.matcher}": ${h.command}`).join(', ')}), nothing to change.`)
      if (!result.already.some(h => matcherCovers(h.matcher, 'Bash'))) {
        io.stderr.write(`waechter init: the existing entry does not cover Bash, so commit/push are not checked. Run: ${SELF} init --remove, then: ${SELF} init\n`)
        return 1
      }
      if (opts.matcher && !result.already.some(h => h.matcher === opts.matcher)) {
        io.stderr.write(`waechter init: --matcher "${opts.matcher}" was not applied because an entry exists; to change it, first run: ${SELF} init --remove\n`)
      }
    }
  } else {
    out('')
    out(compactDiff(lineDiff(before, after)))
    out('')
  }
  if (createConfig) out(`Config: ${cfgPath} does not exist yet, a starter config will be created (${STARTER_CONFIG.trim()}).`)
  if (!result.changes.length && !createConfig) return 0

  if (opts.trocken) { out('Dry run: nothing was written.'); return 0 }
  if (!opts.ja && !(await confirm(io, 'Write these changes? [y/N] '))) {
    out('Nothing was written. Run again with --yes to confirm.')
    return 1
  }

  if (result.changes.length) {
    const now = existsSync(settingsPath) ? readText(settingsPath) : ''
    if (now !== before) {
      io.stderr.write(`waechter init: ${settingsPath} was changed meanwhile; nothing was written. Run init again.\n`)
      return 1
    }
    mkdirSync(dir, { recursive: true })
    if (exists) {
      const backup = `${settingsPath}.waechter-backup-${stamp()}`
      copyFileSync(settingsPath, backup, constants.COPYFILE_EXCL)
      out(`Backup: ${backup}`)
    }
    writeAtomic(settingsPath, after)
    out(`Written: ${settingsPath}`)
  }
  if (createConfig) {
    mkdirSync(dirname(cfgPath), { recursive: true })
    writeFileSync(cfgPath, STARTER_CONFIG, { flag: 'wx', mode: 0o600 })
    out(`Config created: ${cfgPath}. Add your public repos to publicRepoPatterns; config.example.json shows all other keys.`)
  }
  if (!opts.entfernen) out(`Restart Claude Code (or open /hooks) so the hook is picked up, then run: ${SELF} doctor`)
  return 0
}

/** Path to the script from a hook command, with $HOME and ~ expanded; null if unknown. %VAR% stays unknown: only cmd.exe expands it, and Claude Code runs hooks through sh, Git Bash or PowerShell. */
export function scriptFromCommand(command) {
  const m = command.match(/"([^"]*waechter\.mjs)"|'([^']*waechter\.mjs)'|(\S*waechter\.mjs)/)
  if (!m) return null
  const home = homedir()
  let p = (m[1] ?? m[2] ?? m[3])
    .replace(/^~(?=[/\\])/, home)
    .replace(/\$\{HOME\}|\$HOME\b/g, home)
  if (/[$%]/.test(p)) return null
  return isAbsolute(p) ? p : null
}

/** Id of the plugin as in `/plugin install`. Another marketplace can have a plugin called waechter too, so the whole id counts. */
export const PLUGIN = 'waechter@waechter'

/** waechter.mjs of the installed plugin, looked up in Claude Code's own list; null if it is not there (the format of that list is not documented). */
function pluginScript(dir) {
  try {
    const [entry] = JSON.parse(readText(join(dir, 'plugins', 'installed_plugins.json'))).plugins[PLUGIN]
    const script = join(entry.installPath, 'waechter.mjs')
    return existsSync(script) ? script : null
  } catch { return null }
}

function gitWorks(gitCmd) {
  try {
    return execFileSync(gitCmd, ['--version'], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

/** Feeds the hook script two made-up inputs in a temporary repo. Returns null if fine, else a message. */
export function selfTest(script, gitCmd = 'git') {
  const dir = mkdtempSync(join(tmpdir(), 'waechter-selbsttest-'))
  try {
    const repo = join(dir, 'repo')
    const g = (...a) => execFileSync(gitCmd, ['-C', repo, ...a], { stdio: 'ignore', timeout: 10000 })
    mkdirSync(repo)
    g('init', '-q')
    g('remote', 'add', 'origin', 'git@github.com:waechter-selbsttest/public.git')
    g('config', 'user.name', 'selbsttest')
    g('config', 'user.email', 'selbsttest@users.noreply.github.com')
    // made up at run time: matches the AWS key pattern, belongs to nobody
    const fakeKey = 'AKIA' + Array.from(randomBytes(16), b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[b % 32]).join('')
    writeFileSync(join(repo, 'f.txt'), `key=${fakeKey}\n`)
    g('add', 'f.txt')
    const cfg = join(dir, 'config.json')
    writeFileSync(cfg, JSON.stringify({ publicRepoPatterns: ['waechter-selbsttest/public'], auditLog: false }))
    const run = command => {
      const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: repo })
      const stdout = execFileSync(process.execPath, [script], {
        input, encoding: 'utf8', timeout: 30000, cwd: repo, stdio: ['pipe', 'pipe', 'ignore'],
        env: { ...process.env, WAECHTER_CONFIG: cfg },
      })
      return stdout.trim() ? JSON.parse(stdout).hookSpecificOutput?.permissionDecision ?? 'unreadable' : 'none'
    }
    const harmless = run('git status')
    if (harmless !== 'none') return `a harmless "git status" got "${harmless}" instead of passing`
    const blocked = run('git commit -m selftest')
    if (blocked !== 'deny') return `a commit with a made-up key in a public repo got "${blocked}" instead of "deny"`
    return null
  } catch (e) {
    return `the hook could not be run (${String(e.message).split('\n')[0]})`
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Runs all doctor checks. Never writes outside a temporary folder.
 * Returns [{ name, status: 'ok' | 'warn' | 'fail', message, fix? }].
 */
export function doctor(opts = {}, env = process.env, deps = {}) {
  const checks = []
  const add = (name, status, message, fix) => checks.push(fix ? { name, status, message, fix } : { name, status, message })
  const nodeVersion = deps.nodeVersion ?? process.versions.node
  const gitCmd = deps.git ?? 'git'

  const major = Number(String(nodeVersion).split('.')[0])
  if (major >= 18) add('node', 'ok', `Node.js ${nodeVersion} (18 or newer needed)`)
  else add('node', 'fail', `Node.js ${nodeVersion} is too old (18 or newer needed)`, 'Install Node.js 18 or newer (https://nodejs.org).')

  const gitVersion = gitWorks(gitCmd)
  if (gitVersion) add('git', 'ok', gitVersion)
  else add('git', 'fail', 'git was not found', 'Install git and make sure it is on PATH.')

  const settingsPath = join(claudeDir(opts, env), 'settings.json')
  let settings = null
  if (!existsSync(settingsPath)) {
    add('settings', 'fail', `${settingsPath} does not exist`, `Run: ${SELF} init (add --target <folder> if Claude Code uses another folder).`)
  } else {
    try {
      settings = parseSettings(readText(settingsPath), settingsPath)
      add('settings', 'ok', `${settingsPath} is readable`)
    } catch (e) {
      add('settings', 'fail', e.message.replace(/ Nothing was changed.*$/, ''), 'Fix the JSON by hand (or restore a waechter-backup file next to it).')
    }
  }

  // config (needed for the matcher warning below)
  const cfgPath = configPath(opts, env)
  let config = {}
  if (!existsSync(cfgPath)) {
    add('config', 'warn', `no config at ${cfgPath}: only the built-in secret patterns run and no repo counts as public`, `Run: ${SELF} init, then set publicRepoPatterns in the new file. With the plugin, create the file by hand instead (README, Configure).`)
  } else {
    try {
      config = parseSettings(readText(cfgPath), cfgPath)
      const { errors, warnings } = validateConfig(config)
      if (errors.length) add('config', 'fail', `${cfgPath}: ${errors.join('; ')}`, 'Fix these fields; compare with config.example.json.')
      else if (warnings.length) add('config', 'warn', `${cfgPath}: ${warnings.join('; ')}`, 'Remove or rename these fields; compare with config.example.json.')
      else add('config', 'ok', `${cfgPath} is valid`)
      if (opts.config && resolve(opts.config) !== configPath({}, env)) {
        add('config-path', 'warn', `the hook itself does not read ${cfgPath} but ${configPath({}, env)}`, 'Set WAECHTER_CONFIG for Claude Code, or move the file to that path.')
      }
    } catch (e) {
      add('config', 'fail', e.message.replace(/ Nothing was changed.*$/, ''), 'Fix the JSON in the config file; compare with config.example.json.')
      config = {}
    }
  }

  let script = null
  let which = 'the installed hook'
  if (settings) {
    const hooks = findWaechterHooks(settings)
    const forBash = hooks.filter(h => matcherCovers(h.matcher, 'Bash'))
    const plugin = settings.enabledPlugins?.[PLUGIN] === true
    if (plugin && hooks.length) add('twice', 'warn', `installed twice, as the plugin ${PLUGIN} and in hooks.PreToolUse: every command is checked twice`, `Keep one of them; to take the entry out, run: ${SELF} init --remove`)
    if (plugin && !hooks.length) {
      add('hook', 'ok', `the plugin ${PLUGIN} is switched on (its hook covers Bash and file writes)`)
      script = pluginScript(dirname(settingsPath))
      which = 'the installed plugin'
    } else if (!hooks.length) add('hook', 'fail', `no waechter entry in hooks.PreToolUse, and the plugin ${PLUGIN} is not switched on`, `Install the plugin (README, Install), or run: ${SELF} init`)
    else if (!forBash.length) add('hook', 'fail', `waechter is installed with matcher "${hooks[0].matcher}", which does not cover Bash`, `Set the matcher to "Bash", or run: ${SELF} init --remove, then: ${SELF} init`)
    else {
      add('hook', 'ok', `hook installed: ${forBash[0].command}`)
      if (['ask', 'block'].includes(levelOf(config.writeCheck)) && !hooks.some(h => matcherCovers(h.matcher, 'Write'))) {
        add('matcher', 'warn', `writeCheck is "${config.writeCheck}", but the hook matcher does not cover Write/Edit`, 'Use the matcher "Bash|Write|Edit|MultiEdit|NotebookEdit".')
      }
      const cmd = forBash[0].command
      script = scriptFromCommand(cmd)
      const cmdVar = cmd.match(/%\w+%/)?.[0]
      if (!script && cmdVar) {
        add('script', 'fail', `the hook cannot start: ${cmdVar} in "${cmd}" is only expanded by cmd.exe, but Claude Code runs hooks through Git Bash or PowerShell`, `Write the full path or use $HOME, e.g. node "$HOME/tools/commit-guard/waechter.mjs"; or run: ${SELF} init --remove, then: ${SELF} init`)
      } else if (!script) {
        add('script', 'warn', `cannot tell which file "${cmd}" runs`, 'Use the form node "/full/path/to/waechter.mjs" so it can be checked.')
      } else if (!existsSync(script)) {
        add('script', 'fail', `${script} does not exist`, `Correct the path in settings.json, or run: ${SELF} init --remove, then: ${SELF} init`)
        script = null
      } else {
        const viaNode = /^\s*(?:"[^"]*node(?:\.exe)?"|\S*node(?:\.exe)?)\s/i.test(cmd)
        try {
          accessSync(script, viaNode || process.platform === 'win32' ? constants.R_OK : constants.R_OK | constants.X_OK)
          add('script', 'ok', `${script} exists${viaNode ? ' and is readable' : ' and is executable'}`)
        } catch {
          add('script', 'fail', `${script} is not ${viaNode ? 'readable' : 'executable'}`, viaNode ? 'Fix the file permissions (chmod u+r).' : 'Start it with node "<path>" or run chmod u+x on it.')
          script = null
        }
      }
    }
  }

  // check() reads POSIX shell syntax and only gets Bash calls. On Windows the PowerShell tool is usually on, elsewhere it is opt-in.
  const psTool = String(settings?.env?.CLAUDE_CODE_USE_POWERSHELL_TOOL ?? env.CLAUDE_CODE_USE_POWERSHELL_TOOL ?? '')
  if ((deps.platform ?? process.platform) === 'win32' ? psTool !== '0' : psTool === '1') {
    add('powershell', 'warn', 'commands Claude runs with its PowerShell tool are not checked, only Bash commands are', 'Install Git Bash (Windows) and set "env": { "CLAUDE_CODE_USE_POWERSHELL_TOOL": "0" } in settings.json, so Claude uses Bash.')
  }

  if (!gitVersion) {
    add('selftest', 'fail', 'skipped: git is missing', 'Install git, then run doctor again.')
  } else {
    const target = script ?? OWN_SCRIPT
    const problem = selfTest(target, gitCmd)
    if (!script) which = 'this copy of waechter'
    if (problem) add('selftest', 'fail', `self-test of ${which} failed: ${problem}`, 'Update waechter, check the path in settings.json, and run the hook by hand to see the error.')
    else add('selftest', 'ok', `self-test of ${which}: harmless command passes, commit with a made-up key in a public repo is denied`)
  }
  return checks
}

const SYMBOL = { ok: '✓', warn: '⚠', fail: '✗' }

export function formatDoctor(checks) {
  const lines = ['waechter doctor']
  for (const c of checks) {
    lines.push(`${SYMBOL[c.status]} ${c.message}`)
    if (c.fix) lines.push(`    Fix: ${c.fix}`)
  }
  const fails = checks.filter(c => c.status === 'fail').length
  const warns = checks.filter(c => c.status === 'warn').length
  lines.push(fails ? `${fails} problem${fails === 1 ? '' : 's'} found.` : warns ? `No errors, ${warns} warning${warns === 1 ? '' : 's'}.` : 'All good.')
  return lines.join('\n')
}

/** Entry point for `waechter <subcommand>`. Returns the exit code. */
export async function main(argv, io = { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr }, env = process.env) {
  const [sub, ...rest] = argv
  if (sub === 'help' || sub === '--help' || sub === '-h') { io.stdout.write(HELP + '\n'); return 0 }
  let opts
  try {
    opts = parseArgs(rest)
  } catch (e) {
    io.stderr.write(`waechter ${sub}: ${e.message}\n\n${HELP}\n`)
    return 2
  }
  if (sub === 'init') {
    if (opts.json) { io.stderr.write('waechter init: --json is only for doctor\n'); return 2 }
    return init(opts, io, env)
  }
  if (sub === 'doctor') {
    if (opts.trocken || opts.ja || opts.entfernen || opts.matcher) { io.stderr.write('waechter doctor: only --target, --config and --json are allowed\n'); return 2 }
    const checks = doctor(opts, env)
    const ok = !checks.some(c => c.status === 'fail')
    io.stdout.write((opts.json ? JSON.stringify({ ok, checks }, null, 2) : formatDoctor(checks)) + '\n')
    return ok ? 0 : 1
  }
  io.stderr.write(`waechter: unknown command ${sub}\n\n${HELP}\n`)
  return 2
}
