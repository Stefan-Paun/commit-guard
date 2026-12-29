#!/usr/bin/env node
// waechter: Claude Code PreToolUse hook that checks `git commit` and `git push`
// for secrets, private identifiers and risky branches. No dependencies.
import { execFileSync } from 'node:child_process'
import { readFileSync, readlinkSync, existsSync, lstatSync, statSync, accessSync, constants, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname, resolve, relative, basename, isAbsolute, sep } from 'node:path'
import { parseShell, trackDirs } from './shell.mjs'
import { parseGit, parseAddArgs, parseCommitArgs, parsePushArgs, parseRefspec, refNames, stripHeads, gitContext, resolveFrom, BRACES } from './gitargs.mjs'
import { fileURLToPath } from 'node:url'
import { scanEntropyDiff, scanEntropyText, isGeneratedFile, entropyOptions, mask, ENTROPY_DEFAULTS } from './entropy.mjs'
import { makeEntry, writeEntry, NO_REPO } from './audit.mjs'
import { publishAction, remoteAction, checkOutward } from './outward.mjs'

// Built-in secret patterns (checked on added diff lines only)
export const SECRET_PATTERNS = [
  ['Anthropic key', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI key', /(?<![A-Za-z0-9])sk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{32,}/], // not inside words/slugs like "disk-..."
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['Stripe live key', /\b[sr]k_live_[A-Za-z0-9]{24,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['ElevenLabs key', /\bsk_[a-f0-9]{40,}/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Twilio SID', /\bAC[a-f0-9]{32}\b/],
  ['Private key block', /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/],
]

// Recommended list for `"sensitiveFilePatterns": "default"`: whole files that should never be committed.
export const SENSITIVE_FILE_DEFAULTS = [
  '(^|/)\\.env(\\.(?!example|sample|template)[^/]*)?$',
  '(^|/)id_(rsa|ed25519|ecdsa|dsa)$',
  '\\.(pem|p12|pfx|keychain|kdbx)$',
  '(^|/)\\.npmrc$',
  '(^|/)\\.netrc$',
  '(^|/)credentials\\.json$',
]

export const IGNORE_FILE = '.waechter-ignore'

// Values of writeCheck and entropyCheck. The German names are the older ones and stay valid.
const LEVELS = { off: 'off', ask: 'ask', block: 'block', aus: 'off', warnen: 'ask', blocken: 'block' }
/** 'off', 'ask' or 'block'; a key that is not set is off, any other value gives undefined. */
export const levelOf = value => (value === undefined ? 'off' : typeof value === 'string' && Object.hasOwn(LEVELS, value) ? LEVELS[value] : undefined)

export const DEFAULT_CONFIG = {
  publicRepoPatterns: [], // regexes matched against the origin URL; matches get strict mode (deny)
  alwaysAskRepoPatterns: [], // regexes; every push to a matching remote asks first
  blockedBranches: [], // branch names that may never be pushed from a public repo (checked for source and destination)
  blockForcePush: false, // deny --force, -f, --force-with-lease, --force-if-includes and +ref in public repos
  privateEmailPatterns: [], // regexes for addresses that must not appear in diffs
  privatePathPatterns: [], // regexes for paths (e.g. your home dir) not allowed in public repos
  phonePatterns: [], // regexes for phone numbers
  requiredEmailPattern: 'noreply\\.github\\.com', // authors/committers in public repos must match
  maxDiffMegabytes: 20, // diffs/logs larger than this (or too slow to read) are not scanned silently: waechter asks
  skipScanPaths: [], // git globs (e.g. "**/package-lock.json", "**/*.min.js") excluded from the commit scan; opt-in, default scans everything
  sensitiveFilePatterns: [], // regexes on staged file names (.env, id_rsa, *.pem ...); "default" = recommended list; [] = off
  allowPaths: [], // regexes on the repo-relative path: findings in matching files are ignored (see also .waechter-ignore)
  writeCheck: 'off', // Write/Edit check in public repos: 'off' | 'ask' | 'block' (deny)
  writeCheckIgnorePaths: [], // regexes on the repo-relative path (test fixtures etc.) that are never checked
  writeCheckMaxBytes: 1000000, // larger new content is skipped
  entropyCheck: 'off', // unknown secrets by entropy (commit, and Write/Edit when writeCheck is on): 'off' | 'ask' | 'block'
  entropyIgnorePaths: [], // regexes on the repo-relative path skipped by the entropy check (lockfiles and *.min.js are always skipped)
  entropyHexThreshold: ENTROPY_DEFAULTS.hexThreshold, // bits per character for hex strings
  entropyBase64Threshold: ENTROPY_DEFAULTS.base64Threshold, // bits per character for base64 strings of 64+ characters (scaled for shorter ones)
  entropyMinLength: ENTROPY_DEFAULTS.minLength, // shorter strings are never checked
  entropyHintLength: ENTROPY_DEFAULTS.hintLength, // minimum length of a hint without any context
  outwardActions: false, // ask before commands that publish without git push (gh pr/release/gist/repo, npm publish) or set a remote address
  trustedRemotePatterns: [], // regexes; with outwardActions, `git remote add/set-url` to a matching address does not ask
  auditLog: true, // local log of warnings/blocks for `waechter report`; false switches it off completely
  auditDir: '', // folder of the log; empty = $XDG_DATA_HOME/waechter or ~/.local/share/waechter
  auditAllowed: false, // also log allowed git push/commit (and checked writes)
  auditFullPath: false, // log the full repo path instead of the folder name
  auditMaxBytes: 1000000, // rotate after this size, three generations are kept
}

/** Text of a JSON file. Windows editors and PowerShell 5.1 save it with a byte order mark or as UTF-16, which JSON.parse rejects. */
export function readText(path) {
  const bytes = readFileSync(path)
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe
  return bytes.toString(utf16 ? 'utf16le' : 'utf8').replace(/^\ufeff/, '')
}

export function loadConfig(path) {
  const candidates = [path, process.env.WAECHTER_CONFIG, join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'waechter', 'config.json')]
  for (const p of candidates) {
    if (!p || !existsSync(p)) continue
    let own
    // the messages never quote the file: it may hold private patterns (addresses, phone numbers)
    try { own = JSON.parse(readText(p)) } catch (e) { throw new ConfigError(p, e instanceof SyntaxError ? 'not valid JSON' : `not readable (${e.code ?? e.name})`) }
    if (own === null || typeof own !== 'object' || Array.isArray(own)) throw new ConfigError(p, 'must be a JSON object')
    const problem = configProblem(own)
    if (problem) throw new ConfigError(p, problem)
    return { ...DEFAULT_CONFIG, ...own }
  }
  return { ...DEFAULT_CONFIG }
}

export class ConfigError extends Error {
  constructor(path, problem) {
    super(`config ${path}: ${problem}`)
    this.name = 'ConfigError'
  }
}

export const REGEX_LISTS = ['publicRepoPatterns', 'alwaysAskRepoPatterns', 'privateEmailPatterns', 'privatePathPatterns', 'phonePatterns',
  'sensitiveFilePatterns', 'allowPaths', 'writeCheckIgnorePaths', 'entropyIgnorePaths', 'trustedRemotePatterns']
export const STRING_LISTS = ['blockedBranches', 'skipScanPaths']
export const LEVEL_FIELDS = ['writeCheck', 'entropyCheck']
export const LEVEL_NAMES = '"off", "ask" or "block"'

/**
 * First field whose value would break a check or silently change it, as text without the value itself; undefined if there is none.
 * A wrong number or switch only falls back to the default or the stricter side: `waechter doctor` reports those (setup.mjs, validateConfig).
 */
function configProblem(config) {
  for (const key of LEVEL_FIELDS) if (levelOf(config[key]) === undefined) return `${key} must be ${LEVEL_NAMES}`
  for (const key of STRING_LISTS) {
    if (config[key] !== undefined && !(Array.isArray(config[key]) && config[key].every(s => typeof s === 'string'))) return `${key} must be a list of strings`
  }
  for (const key of [...REGEX_LISTS, 'requiredEmailPattern']) {
    const value = config[key]
    if (value === undefined || (key === 'sensitiveFilePatterns' && value === 'default')) continue
    const single = key === 'requiredEmailPattern'
    if (single ? typeof value !== 'string' : !Array.isArray(value)) return `${key} must be ${single ? 'a string' : 'a list of strings'}`
    for (const [i, source] of (single ? [value] : value).entries()) {
      const name = single ? key : `${key}[${i}]`
      if (typeof source !== 'string') return `${name} must be a string`
      try { new RegExp(source, 'i') } catch { return `${name} is not a valid regex` }
    }
  }
}

const rx = list => list.map(s => new RegExp(s, 'i'))

export function buildPatterns(config, isPublic) {
  return [
    ...SECRET_PATTERNS,
    ...rx(config.privateEmailPatterns).map(r => ['Private email address', r]),
    ...rx(config.phonePatterns).map(r => ['Phone number', r]),
    ...(isPublic ? rx(config.privatePathPatterns).map(r => ['Private path', r]) : []),
  ]
}

// Glob for .waechter-ignore: ** = any depth, * = within one folder, ? = one character; without "/" it matches in every folder.
function globToRegex(glob) {
  const g = glob.replace(/^\//, '').replace(/(\*\*\/)+/g, '**/')
  // many "**" make the regex slow (ReDoS): such an entry matches nothing instead of hanging the hook
  if (g.length > 300 || (g.match(/\*\*/g) ?? []).length > 4) return /(?!)/
  let out = ''
  for (let i = 0; i < g.length; i++) {
    const c = g[i]
    if (c === '*' && g[i + 1] === '*') {
      if (g[i + 2] === '/') { out += '(?:.*/)?'; i += 2 } else { out += '.*'; i += 1 }
    } else if (c === '*') out += '[^/]*'
    else if (c === '?') out += '[^/]'
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${glob.includes('/') ? '' : '(?:.*/)?'}${out}$`, 'i')
}

/** Parses the text of .waechter-ignore: `glob` or `pattern:<Name>@<glob>`, `#` starts a comment. Returns [{ name, re }]. */
export function parseIgnore(text) {
  const entries = []
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^pattern:(.+?)@(.+)$/.exec(line)
    entries.push(m ? { name: m[1].trim().toLowerCase(), re: globToRegex(m[2].trim()) } : { name: null, re: globToRegex(line) })
  }
  return entries
}

/** Entries from the config (`allowPaths`, any finding) plus parsed ignore-file entries. */
export function allowList(config, ignoreText) {
  const fromConfig = (config.allowPaths ?? []).map(s => ({ name: null, re: new RegExp(s, 'i') }))
  return [...fromConfig, ...parseIgnore(ignoreText)]
}

const isAllowed = (allow, name, file) => allow.some(a => (!a.name || a.name === name.toLowerCase()) && a.re.test(file))

// "b/path", "b/path<TAB>" (names with spaces) or "\"b/pa\\\"th\"" (quoted names) -> repo-relative path
function headerName(raw) {
  let n = raw.replace(/\t.*$/, '')
  if (n.startsWith('"') && n.endsWith('"') && n.length > 1) n = n.slice(1, -1).replace(/\\(["\\])/g, '$1')
  return n.replace(/^[a-z]\//, '')
}

/** UTF-16 text has a NUL byte next to every ASCII character: drop those, so the patterns see plain text. Other NULs stay as separators. */
const readUtf16 = diff => diff.replace(/(?:[^\0]\0){4,}/g, run => run.replaceAll('\0', ''))

export function scanDiff(diff, config, isPublic, allow = []) {
  const patterns = buildPatterns(config, isPublic)
  const findings = []
  let file = '?'
  let inHunk = false // an added line "++ b/x" looks like a "+++ b/x" header: headers only count outside hunks
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) { inHunk = false; continue }
    if (line.startsWith('@@ ')) { inHunk = true; continue }
    if (!inHunk && line.startsWith('+++ ')) { file = headerName(line.slice(4)); continue }
    if (!line.startsWith('+')) continue
    for (const [name, re] of patterns) {
      const entry = `${name} in ${file}`
      if (re.test(line) && !findings.includes(entry) && !isAllowed(allow, name, file)) findings.push(entry)
    }
  }
  return findings
}

/** Names of staged files (or, with -a / paths, working-tree changes) that match `sensitiveFilePatterns`. */
export function sensitiveFiles(names, config, allow = []) {
  const list = config.sensitiveFilePatterns === 'default' ? SENSITIVE_FILE_DEFAULTS : config.sensitiveFilePatterns
  if (!Array.isArray(list) || !list.length) return []
  const res = rx(list)
  return names.filter(n => res.some(r => r.test(n)) && !isAllowed(allow, 'Sensitive file', n)).map(n => `Sensitive file: ${n}`)
}

export const ALLOW_MARKS = ['waechter:erlaubt', 'waechter:allow']

// Obvious placeholders: xxx, example, changeme, <...>, or a long run of one character.
export function isPlaceholder(value) {
  return /x{3,}|example|changeme|placeholder|dummy|<[^>]*>|(.)\1{9,}/i.test(value)
}

// Scans new text. Returns [{ kind, line, masked }]; the value itself is never returned.
export function scanText(text, patterns) {
  const findings = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (ALLOW_MARKS.some(m => line.includes(m))) continue
    for (const [kind, re] of patterns) {
      // every hit in the line counts: a placeholder before a real key must not hide the key
      const all = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
      for (const m of line.matchAll(all)) {
        if (!m[0] || isPlaceholder(m[0])) continue
        findings.push({ kind, line: i + 1, masked: mask(m[0]) })
      }
    }
  }
  return findings
}

const MAX_LISTED = 10

/**
 * Entropy findings as { hard, soft } message lists. hard = after a secret name with entropyCheck 'block'
 * (treated like a fixed pattern); soft = everything else (only ever asks). Empty when the check is off.
 */
function entropyFindings(config, scan, allow = []) {
  const out = { hard: [], soft: [] }
  const level = levelOf(config.entropyCheck)
  if (level !== 'ask' && level !== 'block') return out
  const ignorePaths = rx(config.entropyIgnorePaths ?? [])
  const ignore = file => isGeneratedFile(file) || ignorePaths.some(r => r.test(file)) || isAllowed(allow, 'High entropy', file)
  for (const f of scan({ ignore, allowMarks: ALLOW_MARKS, ...entropyOptions(config) })) {
    const where = f.file ? `${f.file}:${f.line}` : `line ${f.line}`
    const text = `${f.strong ? 'possible secret (high entropy)' : 'random-looking string (hint)'} in ${where} (${f.masked})`
    const list = f.strong && level === 'block' ? out.hard : out.soft
    if (!list.includes(text)) list.push(text)
  }
  return out
}

const listed = items => items.length > MAX_LISTED
  ? [...items.slice(0, MAX_LISTED), `${items.length - MAX_LISTED} more`].join('; ')
  : items.join('; ')

const TOO_BIG = Symbol('too-big')
const megabytes = config => Math.max(Number(config?.maxDiffMegabytes) || DEFAULT_CONFIG.maxDiffMegabytes, 0.001)
const tooBig = config => ({ decision: 'ask', rule: 'diff-zu-gross', reason: `waechter: diff too large or too slow to scan (limit ${megabytes(config)} MB), check manually` })

// Environment variables from `VAR=x git ...` that change what git would do.
const GIT_ENV = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL'])
// Variables that give git other settings than waechter reads, or other files for the same path. GIT_CONFIG_NOSYSTEM only leaves settings out.
const SETTINGS_ENV = /^(GIT_CONFIG_(?!NOSYSTEM)\w+|GIT_COMMON_DIR|GIT_ICASE_PATHSPECS|HOME|XDG_CONFIG_HOME)=/
// `include.path` and `includeIf.<condition>.path`: settings in another file
const INCLUDE = /^include(if\..*)?\.path=/is

// Keys of `git -c key=value` that are passed on to waechter's own git calls (identity, URL rewriting, push target).
// Of remote.* only these: uploadpack and others start programs.
const SAFE_CONFIG = /^((user|author|committer|url|branch)\.|(push\.(default|followTags)|remote\.(pushDefault|.+\.(url|pushurl|push|mirror)))(=|$))/i
// Set in every own git call: no fsmonitor command, no hooks, no signature program, no second git inside a submodule
// (it would follow the submodule's config), diffs cover the whole repo and not only the current folder.
const HARDEN = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.quotepath=off', '-c', 'diff.relative=false', '-c', 'diff.submodule=short', '-c', 'log.showSignature=false']
// Environment variables that make git start other programs or add config; removed for own git calls.
const DANGEROUS_ENV = /^(GIT_EXTERNAL_DIFF|GIT_PAGER|PAGER|GIT_EDITOR|GIT_SEQUENCE_EDITOR|EDITOR|VISUAL|GIT_SSH|GIT_SSH_COMMAND|GIT_ASKPASS|SSH_ASKPASS|GIT_PROXY_COMMAND|GIT_EXEC_PATH|GIT_TEMPLATE_DIR|GIT_DIFF_OPTS|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY_.*|GIT_CONFIG_VALUE_.*|GIT_CONFIG_SYSTEM|GIT_CONFIG|GIT_TRACE.*|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_ATTR_SOURCE)$/

/** `key=value` of the settings that the environment gives git: GIT_CONFIG_COUNT, GIT_CONFIG_KEY_0, GIT_CONFIG_VALUE_0, ... */
const envSettings = () => Array.from({ length: Math.min(Number(process.env.GIT_CONFIG_COUNT) || 0, 1000) },
  (_, i) => `${process.env[`GIT_CONFIG_KEY_${i}`]}=${process.env[`GIT_CONFIG_VALUE_${i}`]}`)

/**
 * Runs git the way the checked command would (same -C, --git-dir, --work-tree, -c, env).
 * Returns the trimmed output, undefined on an ordinary git error, or TOO_BIG when the output
 * exceeded maxBuffer (ctx.config.maxDiffMegabytes) or git timed out: that must never count as "empty".
 */
function git(ctx, args, timeout = 10000) {
  const pre = ['-C', ctx.dir]
  if (ctx.gitDir) pre.push('--git-dir', ctx.gitDir)
  if (ctx.workTree) pre.push('--work-tree', ctx.workTree)
  // Only harmless settings from the session's environment and the checked command are passed on: `-c core.fsmonitor="cmd"` would run code
  // in the hook. The later one wins, as in git. safe.directory only from the environment: a command must not vouch for a repo itself.
  const settings = [...envSettings().filter(c => SAFE_CONFIG.test(c) || /^safe\.directory=/i.test(c)), ...(ctx.configs ?? []).filter(c => SAFE_CONFIG.test(c))]
  for (const c of settings) pre.push('-c', c)
  pre.push(...HARDEN)
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (DANGEROUS_ENV.test(k)) delete env[k]
  Object.assign(env, ctx.env, { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' })
  try {
    return execFileSync('git', [...pre, ...args], {
      encoding: 'utf8', timeout, maxBuffer: Math.ceil(megabytes(ctx.config) * 1024 * 1024),
      stdio: ['ignore', 'pipe', 'ignore'], env,
    }).trim()
  } catch (e) {
    return e?.code === 'ENOBUFS' || e?.code === 'ETIMEDOUT' || e?.killed ? TOO_BIG : undefined
  }
}

/** Like git(), for calls whose output is small: a timeout aborts the check (the hook then asks). */
function gitStr(ctx, args) {
  const out = git(ctx, args)
  if (out === TOO_BIG) throw new Error(`git ${args[0]} timed out`)
  return out
}

/**
 * Environment that switches off the hooks set up in the git config (`hook.<name>.command`, git 2.54+): core.hooksPath does not
 * cover them, and each has only its own switch. `git diff` runs them when it reads the working tree and refreshes the index.
 */
function configHooksOff(ctx) {
  const keys = (gitStr(ctx, ['config', '--name-only', '--get-regexp', '^hook\\..*\\.command$']) ?? '').split('\n').filter(Boolean)
  const env = { GIT_CONFIG_COUNT: String(keys.length) }
  keys.forEach((key, i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key.replace(/command$/, 'enabled')
    env[`GIT_CONFIG_VALUE_${i}`] = 'false'
  })
  return env
}

function gitEnv(assigns) {
  const env = {}
  for (const a of assigns) {
    const i = a.indexOf('=')
    if (GIT_ENV.has(a.slice(0, i))) env[a.slice(0, i)] = a.slice(i + 1)
  }
  return env
}

/** URLs a push to `remote` goes to (a remote can have several push URLs). Without a remote of that name it is a URL or path itself. */
function pushUrls(ctx, remote) {
  // get-url does not know a remote that exists only as -c
  const given = (ctx.configs ?? []).map(c => /^remote\.(.+)\.(?:push)?url=(.*)$/is.exec(c)).filter(m => m?.[1] === remote).map(m => m[2])
  return [...given, ...(gitStr(ctx, ['remote', 'get-url', '--push', '--all', remote]) ?? remote).split('\n')]
}

/** What `git config key value` or `git remote add/set-url name url` writes, as `key=value`; [] if it only reads or removes. */
function configChanges(sub, args) {
  const words = args.map(a => a.text)
  const plain = words.filter(t => !t.startsWith('-'))
  if (sub === 'remote') {
    const [action, ...rest] = plain
    const [name, url] = action === 'add' ? rest.slice(-2) : action === 'set-url' && !words.includes('--delete') ? rest : []
    return url ? [`remote.${name}.url=${url}`] : []
  }
  if (words.some(t => /^(--(get|unset|remove|rename|file|blob)|-f)/.test(t))) return []
  const key = plain.findIndex(t => t.includes('.')) // after `set` or the value of an option
  return key >= 0 && key + 1 < plain.length ? [`${plain[key]}=${plain[key + 1]}`] : []
}

/** Name of the checked-out branch, undefined when HEAD is detached. `ctx.head`: assume that this one is checked out, see headAfter(). */
function currentBranch(ctx) {
  if (ctx.head) return ctx.head.branch
  // full ref name: --short would say heads/main when a tag of the same name exists
  return gitStr(ctx, ['symbolic-ref', '-q', 'HEAD'])?.replace(/^refs\/heads\//, '')
}

/** Branch (created or not) and start point that `git switch`/`git checkout` goes to, as words; undefined when it only restores files. */
function switchTarget(sub, args) {
  const words = []
  let branch
  let track = false
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    const create = /^(?:-[a-zA-Z]*?[bBcC]|--(?:create|force-create|orphan)(?:=|$))(.*)$/s.exec(a.text)
    if (create) branch = create[1] ? { ...a, text: create[1] } : args[++i]
    else if (a.text === '--conflict') i++
    else if (a.text === '--' && sub === 'checkout' && i < args.length - 1) return undefined // files follow
    else if (/^(-[a-z]*t|--track)/.test(a.text)) track = true
    else if (a.text === '-' || !a.text.startsWith('-')) words.push(a)
  }
  const [start] = words
  if (branch) return { branch, start, created: true }
  if (!start || (sub === 'checkout' && words.length > 1)) return undefined // `git checkout main file`
  return { branch: track ? { ...start, text: start.text.replace(/^(refs\/)?(remotes\/)?[^/]+\//, '') } : start, start } // --track origin/x creates x
}

/** HEAD after that switch: name of the branch and the commit it points at. */
function headAfter(ctx, { branch, start, created }) {
  if (branch.dyn || start?.dyn) return { unknown: true }
  const full = word => { // "-" and "@{-2}" stand for an earlier branch
    const name = word === '-' ? '@{-1}' : word
    return (/^@\{-\d+\}$/.test(name) && gitStr(ctx, ['rev-parse', '--symbolic-full-name', name])) || name
  }
  const name = full(branch.text)
  const from = full(start?.text ?? 'HEAD')
  const commit = rev => gitStr(ctx, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])
  // No such commit: for a new branch the push check will not be able to read it and ask. Otherwise the word is a file or a branch still to come.
  const rev = commit(`refs/heads/${from}`) ?? commit(from) ?? (created ? from : 'HEAD')
  return { branch: refNames(parseRefspec(name))[0] ?? name, rev }
}

/** The remote `git push` uses when none is named, looked up in the same order as git does. */
function defaultPushRemote(ctx) {
  const setting = key => gitStr(ctx, ['config', '--get', key])
  const branch = currentBranch(ctx)
  const named = (branch && setting(`branch.${branch}.pushRemote`)) || setting('remote.pushDefault') || (branch && setting(`branch.${branch}.remote`))
  if (named) return named
  const remotes = (gitStr(ctx, ['remote']) ?? '').split('\n')
  return remotes.length === 1 && remotes[0] ? remotes[0] : 'origin'
}

/**
 * `target` only for a push: the remote named on the command line, null = none named.
 * Public/always-ask count if origin OR the push target matches.
 */
function repoInfo(ctx, config, target) {
  if (gitStr(ctx, ['rev-parse', '--git-dir']) === undefined) return undefined
  const origin = gitStr(ctx, ['remote', 'get-url', 'origin']) ?? ''
  const urls = [origin]
  if (target !== undefined) {
    target ??= defaultPushRemote(ctx)
    urls.push(...pushUrls(ctx, target))
  }
  return {
    ctx, remote: origin, target,
    isPublic: urls.some(u => rx(config.publicRepoPatterns).some(r => r.test(u))),
    alwaysAsk: urls.some(u => rx(config.alwaysAskRepoPatterns).some(r => r.test(u))),
  }
}

// Audit rule of a commit finding (the first finding names the entry).
function findingRule(finding) {
  if (finding.startsWith('Private email address')) return 'private-email'
  if (finding.startsWith('Phone number')) return 'telefonnummer'
  if (finding.startsWith('Private path')) return 'privater-pfad'
  if (/ does not match /.test(finding)) return 'identitaet'
  if (finding.startsWith('Sensitive file')) return 'sensible-datei'
  if (finding === IGNORE_FILE) return 'ausnahmeliste'
  if (/^(possible secret \(high entropy\)|entropy$)/.test(finding)) return 'entropie' // not a file that has the word in its name
  return 'geheimnis'
}

/** `skipScanPaths` entry as a glob from the top of the repo; '' = names nothing. */
export const skipGlob = g => String(g ?? '').trim().replace(/^\/+/, '')

const emailOk = (text, config) => new RegExp(config.requiredEmailPattern, 'i').test(text)

const bracesUnclear = words => words.filter(t => BRACES.test(t)).map(t => `"${t}" contains braces that the shell replaces; write the names out`)

// --pathspec-from-file, also abbreviated: the paths are in a file or come from stdin
const pathsFromFile = args => args.some(a => /^--pathspec-fr[a-z-]*(=|$)/.test(a.text))

/** Is the ignore file in the working tree another one than `committed` (its text in HEAD)? A `git add` would then stage it. */
function ignoreFileEdited(ctx, committed) {
  const top = gitStr(ctx, ['rev-parse', '--show-toplevel'])
  const file = top && join(top, IGNORE_FILE)
  if (!file || !lstatSync(file, { throwIfNoEntry: false })) return false
  const plain = text => text.replace(/\r\n/g, '\n').trim()
  try { return plain(readFileSync(file, 'utf8')) !== plain(committed) } catch { return true } // a link to nowhere, no permission: ask
}

// --text: otherwise git prints only "Binary files differ" for a NUL byte, UTF-16 or `-diff` in .gitattributes
const DIFF = ['--text', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', '-U0']
const NAMES = ['--name-only', '-z', '--diff-filter=ACMRT', '--no-ext-diff']

/** New files (`names`: -z list from git) as the diff that git shows once they are staged; undefined if one cannot be read, TOO_BIG over the limit. */
function newFilesDiff(ctx, names) {
  if (typeof names !== 'string') return names
  try {
    const top = gitStr(ctx, ['rev-parse', '--show-toplevel'])
    const files = names.split('\0').filter(n => n && !n.endsWith('/')) // "x/" is a repo of its own: git records only its commit
      .map(name => ({ name, path: join(top, name) }))
      .map(f => ({ ...f, info: lstatSync(f.path) }))
    if (files.reduce((sum, f) => sum + f.info.size, 0) > megabytes(ctx.config) * 1024 * 1024) return TOO_BIG
    return files.map(({ name, path, info }) => {
      const lines = (info.isSymbolicLink() ? readlinkSync(path) : readFileSync(path, 'utf8')).replace(/\n$/, '').split('\n')
      const header = /["\\\0-\x1f]/.test(name) ? JSON.stringify(`b/${name}`) : `b/${name}` // git quotes such names, too
      return `diff --git a/x b/x\n--- /dev/null\n+++ ${header}\n@@ -0,0 +1,${lines.length} @@\n+${lines.join('\n+')}`
    }).join('\n')
  } catch { return undefined }
}

/**
 * Files as they are in the working tree, for what is not staged yet: `git commit -a`, `git commit <paths>` or a `git add` before it.
 * `paths` empty = everything; `fresh`: new files as well, with `force` also ignored ones. In the results undefined = git cannot tell.
 */
function readTree(ctx, { paths, fresh, force }, skips) {
  const where = ['--', ...(paths.length ? paths : [':/'])]
  const changed = (...a) => git(ctx, ['diff', 'HEAD', ...a]) ?? git(ctx, ['diff', ...a]) // no HEAD yet: plain diff
  const diffs = [changed(...DIFF, ...where, ...skips)]
  const names = [changed(...NAMES, ...where)]
  if (fresh) {
    const list = (...a) => git(ctx, ['ls-files', '-z', '--others', '--full-name', ...(force ? [] : ['--exclude-standard']), ...where, ...a])
    names.push(list())
    diffs.push(newFilesDiff(ctx, skips.length ? list(...skips) : names[1]))
  }
  return { diffs, names }
}

/** Text of a commit message file (-F); '' for stdin and for a file that only an earlier step of the same command writes. */
function messageFrom(dir, file) {
  try {
    const path = resolveFrom(dir, file)
    return statSync(path).isFile() ? readText(path) : ''
  } catch { return '' }
}

/** `earlier`: what the rest of the command does before this commit: { stages, namesIgnoreFile, adds }, adds = parseAddArgs() plus ctx. */
function checkCommit(args, repo, config, earlier = {}) {
  const opts = parseCommitArgs(args)
  if (pathsFromFile(args)) opts.all = true // scan every tracked file: a superset of what the list can name
  const adds = earlier.adds ?? []
  const readsTree = opts.all || opts.paths.length > 0
  const hooksOff = readsTree || adds.length ? configHooksOff(repo.ctx) : {}
  const quiet = c => ({ ...c, env: { ...c.env, ...hooksOff } })
  const ctx = quiet(repo.ctx)
  // `top`: git commits the whole index, so the scan must not depend on the folder the command runs in
  // An empty glob would exclude everything; a leading slash (as in .gitignore) would match nothing.
  const skips = (config.skipScanPaths ?? []).map(skipGlob).filter(Boolean).map(g => `:(top,exclude,glob)${g}`)
  const staged = {
    diffs: [git(ctx, ['diff', '--cached', ...DIFF, ...(skips.length ? ['--', ':/', ...skips] : [])])],
    names: [git(ctx, ['diff', '--cached', ...NAMES])],
  }
  // -a: everything tracked; with paths: those files as they are in the working tree
  const own = readsTree ? [readTree(ctx, { paths: opts.all ? [] : opts.paths }, skips)] : []
  // `git add` has not run yet. It may fail, so what is staged now counts as well.
  const added = adds.map(a => readTree(quiet(a.ctx), { ...a, fresh: !a.tracked }, skips))
  const reads = [staged, ...own, ...added]
  if (reads.some(r => [...r.diffs, ...r.names].includes(TOO_BIG))) return tooBig(config)
  const unreadable = reads.some(r => r.diffs.includes(undefined)) // a git error is not an empty diff
  const textOfDiffs = list => readUtf16(list.flatMap(r => r.diffs).filter(Boolean).join('\n'))
  const diff = textOfDiffs(reads)
  // Allow list comes from the committed version of the ignore file (an edit can only take effect after it was reviewed).
  const shown = git(ctx, ['show', `HEAD:${IGNORE_FILE}`])
  const ignoreText = typeof shown === 'string' ? shown : ''
  const allow = allowList(config, ignoreText)
  const findings = scanDiff(diff, config, repo.isPublic, allow)
  if (adds.length) { // the file on disk may be repaired already: say that the stage still has the old text
    const onDisk = scanDiff(textOfDiffs([...own, ...added]), config, repo.isPublic, allow)
    findings.forEach((f, i) => { if (!onDisk.includes(f)) findings[i] = `${f} (staged earlier)` })
  }
  const namesOf = list => new Set(list.flatMap(r => r.names).filter(Boolean).flatMap(n => n.split('\0')).filter(Boolean))
  findings.push(...sensitiveFiles([...namesOf(reads)], config, allow))
  const inFiles = findings.length > 0
  const message = [...opts.messages, ...opts.messageFiles.map(f => messageFrom(ctx.dir, f))].join('\n')
  findings.push(...new Set(scanText(message, buildPatterns(config, repo.isPublic)).map(f => `${f.kind} in the commit message`)))
  let ignoreNote = ''
  if (namesOf([staged, ...own]).has(IGNORE_FILE)) ignoreNote = `${IGNORE_FILE}: ignore list changed`
  // earlier steps of the same command have not run yet, so the stage does not show what they do
  else if (earlier.namesIgnoreFile || (earlier.stages && ignoreFileEdited(ctx, ignoreText))) ignoreNote = `${IGNORE_FILE}: ignore list may change in this command`
  if (repo.isPublic) {
    for (const [what, name] of [['author', 'GIT_AUTHOR_IDENT'], ['committer', 'GIT_COMMITTER_IDENT']]) {
      const ident = gitStr(ctx, ['var', name]) ?? ''
      if (!emailOk(ident, config)) findings.push(`${what} does not match ${config.requiredEmailPattern}`)
    }
    if (opts.author?.includes('<') && !emailOk(opts.author, config)) findings.push(`--author does not match ${config.requiredEmailPattern}`)
  }
  const entropy = entropyFindings(config, o => scanEntropyDiff(diff, o), allow)
  // Changes to the allow list and unreadable diffs never pass silently, and never harder than a question: the user decides.
  const random = listed([...entropy.hard, ...entropy.soft])
  const parts = [...findings, unreadable ? 'could not read the diff, so its content is unchecked' : '', ignoreNote, random].filter(Boolean)
  findings.push(...entropy.hard)
  if (!parts.length) return
  if ((inFiles || random) && adds.some(a => a.unknown)) parts.push('which files git add takes cannot be read from this command, so every changed file counts')
  const text = `waechter: ${parts.join('; ')}`
  const rule = !findings.length && unreadable ? 'diff-unlesbar' : findingRule(findings[0] ?? (ignoreNote ? IGNORE_FILE : 'entropy'))
  if (!findings.length) return { decision: 'ask', rule, reason: `${text}. Commit anyway?` }
  return repo.isPublic
    ? { decision: 'deny', rule, reason: `${text}. Public repo, commit blocked.` }
    : { decision: 'ask', rule, reason: `${text}. Commit anyway?` }
}

/** Where the refspec `rule` (maybe with `*`) sends `ref`; undefined if it is about other refs. */
function mapRef(rule, ref) {
  const [head, tail] = rule.src.split('*')
  if (tail === undefined) return rule.src === ref ? rule.dst : undefined
  if (!ref.startsWith(head) || !ref.endsWith(tail) || ref.length < head.length + tail.length) return undefined
  return rule.dst.replace('*', () => ref.slice(head.length, ref.length - tail.length))
}

/**
 * What the git config adds to the push: `remote.<name>.mirror` acts like --mirror. When the command names no refspec,
 * `remote.<name>.push` counts, then `push.default`. A branch named without a destination goes where `remote.<name>.push`
 * sends it, or with push.default=upstream to its `branch.<name>.merge`. `push.followTags` acts like --follow-tags.
 */
function applyRemoteSettings(ctx, push, target) {
  const isOn = key => gitStr(ctx, ['config', '--type=bool', '--get', key]) === 'true'
  if (isOn(`remote.${target}.mirror`)) push.mirror = true
  push.followTags ??= isOn('push.followTags')
  const rules = (gitStr(ctx, ['config', '--get-all', `remote.${target}.push`]) ?? '').split('\n').filter(Boolean).map(parseRefspec)
  const empty = !push.refspecs.length && !push.tags
  if (empty && rules.length) {
    push.refspecs = rules
    push.forceKinds.push(...rules.filter(s => s.force).map(s => '+' + s.src))
    return // git ignores push.default then
  }
  const mode = gitStr(ctx, ['config', '--get', 'push.default'])
  const upstream = branch => (mode === 'upstream' || mode === 'tracking' ? gitStr(ctx, ['config', '--get', `branch.${branch}.merge`]) : undefined)
  if (empty) {
    const branch = currentBranch(ctx)
    const dst = branch && upstream(branch)
    if (mode === 'matching') push.refspecs = [parseRefspec(':')]
    else if (dst) push.refspecs = [parseRefspec(`refs/heads/${branch}:${dst}`)]
  }
  for (const s of push.refspecs) {
    if (s.raw.includes(':') || s.force || s.delete || /^(HEAD|@)$/.test(s.src)) continue // git takes these as they are
    const branch = stripHeads(s.src)
    const ref = branch.startsWith('refs/') ? branch : `refs/heads/${branch}`
    const rule = rules.find(r => mapRef(r, ref) !== undefined)
    if (rule?.force) push.forceKinds.push('+' + s.src)
    s.dst = (rule ? mapRef(rule, ref) : upstream(branch)) || s.dst
  }
}

/** { ref, name, email } if `ref` is an annotated tag whose tagger address does not match. A tag inside the tag goes out with it, so it counts too. */
function badTagger(ctx, config, ref) {
  for (let next = ref; next;) {
    const [head] = (gitStr(ctx, ['cat-file', 'tag', next]) ?? '').split('\n\n') // fails for anything that is no annotated tag
    const [, name, email] = /^tagger (.*?) ?<(.*)>/m.exec(head) ?? []
    if (email && !emailOk(email, config)) return { ref, name, email }
    next = /^object (\w+)\ntype tag$/m.exec(head)?.[1]
  }
}

/** The same for the annotated tags that --tags (all) or --follow-tags (those on the pushed commits) adds; undefined if git cannot list them. */
function addedTags(ctx, config, sources, push) {
  const filters = push.tags ? [[]] : push.followTags ? sources.map(s => [`--merged=${s}`]) : []
  const found = []
  for (const filter of filters) {
    const list = gitStr(ctx, ['for-each-ref', ...filter, '--format=%(refname)%00%(type)%00%(taggername)%00%(taggeremail)', 'refs/tags'])
    if (list === undefined) return undefined
    for (const line of list.split('\n')) {
      const [ref, type, name, address] = line.split('\0')
      if (!type) continue // a lightweight tag has no tagger
      const email = address.slice(1, -1) // without < >
      if (email && !emailOk(email, config)) found.push({ ref, name, email })
      else if (type === 'tag') found.push(badTagger(ctx, config, ref))
    }
  }
  return found.filter(Boolean)
}

/** Does `git tag <args>` make an annotated tag? With tag.gpgSign (`signs`) every new one is. */
function makesAnnotatedTag(args, signs) {
  const options = args.map(a => a.text).filter(t => t.startsWith('-'))
  return options.some(t => /^(-[a-zA-Z]*[asumF]|--(annotate|sign|local-user|message|file)(=|$))/.test(t)) ||
    (signs && options.length < args.length && options.every(t => /^(-f|--force)$/.test(t)))
}

/**
 * Verdict on the tagger addresses of the tags that go out; undefined if they match or there are none.
 * `ctx.newTags`: where earlier steps of the same command make annotated tags. These get the committer address of that moment.
 */
function checkTags(ctx, config, sources, push) {
  const verdict = (decision, reason, rule = 'push-identitaet') => ({ decision, rule, reason: `waechter: ${reason}` })
  const named = sources.map(s => badTagger(ctx, config, s)).filter(Boolean)
  const added = addedTags(ctx, config, sources, push)
  if (added === undefined) return verdict('ask', 'could not read the tags to push, so their addresses are unchecked. Really push?', 'push-unlesbar')

  // Somebody else's tag (fetched from a fork's upstream or a colleague) is known by its name, unless the config lists the address as private.
  const me = named.length || added.length ? gitStr(ctx, ['var', 'GIT_COMMITTER_IDENT'])?.replace(/ ?<.*/s, '') : undefined
  const isOwn = t => me === undefined || t.name === me || rx(config.privateEmailPatterns).some(r => r.test(t.email))
  const mismatch = tags => `tagger address of ${listed([...new Set(tags.map(t => `${t.ref.replace(/^refs\/tags\//, '')} (${t.email})`))])} does not match ${config.requiredEmailPattern}`
  const own = named.filter(isOwn)
  if (own.length) return verdict('deny', `${mismatch(own)}. Make the tag again with the right address first, as its own command: git tag -f -a <tag> "<tag>^{}"`)

  const isTag = s => gitStr(ctx, ['show-ref', '--verify', '--quiet', `refs/tags/${s.replace(/^(refs\/)?tags\//, '')}`]) !== undefined
  if (ctx.newTags.some(c => !emailOk(gitStr(c, ['var', 'GIT_COMMITTER_IDENT']) ?? '', config)) && (push.tags || push.followTags || sources.some(isTag)))
    return verdict('deny', `the address of the tag that this command makes does not match ${config.requiredEmailPattern}.`)

  // Which tags the remote already has is not recorded anywhere here, so added ones only ask, and only about your own.
  const maybe = [...named, ...added.filter(isOwn)]
  if (maybe.length) return verdict('ask', `${mismatch(maybe)}; the remote may have it already, or somebody else made it. Really push?`)
}

/** Remotes whose commits need no second look: the push target, and remotes that are public themselves. */
function settledRemotes(ctx, config, target) {
  const isPublic = name => (gitStr(ctx, ['remote', 'get-url', '--all', name]) ?? '').split('\n')
    .every(u => rx(config.publicRepoPatterns).some(r => r.test(u)))
  return (gitStr(ctx, ['remote']) ?? '').split('\n').filter(n => n && (n === target || isPublic(n)))
}

function checkPush(args, ctxIn, config) {
  const push = parsePushArgs(args)
  const repo = repoInfo(ctxIn, config, push.remote)
  if (!repo) return
  const ctx = repo.ctx

  if (repo.isPublic) {
    applyRemoteSettings(ctx, push, repo.target)
    if (push.all || push.mirror)
      return { decision: 'deny', rule: 'all-mirror', reason: 'waechter: --all/--mirror (or a remote set to mirror) on a public repo would upload every local branch.' }
    // ":" is no deletion: it means every branch that exists on both sides
    if (push.refspecs.some(s => /^\+?:$/.test(s.raw)))
      return { decision: 'deny', rule: 'all-mirror', reason: 'waechter: refspec ":" (or push.default=matching) on a public repo uploads every branch that exists on both sides. Please name the branch, e.g. git push origin main.' }
    const wild = push.refspecs.filter(s => s.glob)
    if (wild.length)
      return { decision: 'deny', rule: 'wildcard-refspec', reason: `waechter: refspec ${wild.map(s => s.raw).join(', ')} contains a wildcard and may upload several branches.` }

    const current = currentBranch(ctx)
    const names = (push.refspecs.length ? push.refspecs.flatMap(refNames) : push.tags ? [] : ['HEAD'])
      .map(n => (n === 'HEAD' && current ? current : n))
    const blocked = [...new Set(names.filter(n => config.blockedBranches.includes(n)))]
    if (blocked.length)
      return { decision: 'deny', rule: 'gesperrter-branch', reason: `waechter: branch ${blocked.join(', ')} is on the blocked list and must not be pushed.` }

    if (config.blockForcePush && push.forceKinds.length)
      return { decision: 'deny', rule: 'force-push', reason: `waechter: force push (${[...new Set(push.forceKinds)].join(', ')}) to a public repo is blocked (blockForcePush).` }

    const sources = (push.refspecs.length
      ? push.refspecs.filter(s => !s.delete).map(s => s.src.replace(/^\+/, ''))
      : push.tags ? [] : ['HEAD']).map(s => (ctx.head ? s.replace(/^(HEAD|@)(?=$|[~^])/, ctx.head.rev) : s))
    if (sources.length || push.tags) {
      const unreadable = { decision: 'ask', rule: 'push-unlesbar', reason: 'waechter: could not read the commits to push, so their author addresses are unchecked. Really push?' }
      if (sources.some(s => s.startsWith('-'))) return unreadable // no ref, but an option for git log: --output=x writes a file
      // addresses that do not match, in commits that none of the given remotes has; "--": a branch can be called like a folder
      const badBeyond = remotes => {
        const idents = git(ctx, ['log', ...sources, ...(push.tags ? ['--tags'] : []), '--not', ...remotes, '--format=%ae%n%ce', '--'])
        return typeof idents === 'string' ? [...new Set(idents.split('\n').filter(a => a && !emailOk(a, config)))] : idents
      }
      const bad = badBeyond(settledRemotes(ctx, config, repo.target).map(n => `--remotes=${n}`))
      if (bad === TOO_BIG) return tooBig(config)
      if (bad === undefined) return unreadable
      // Commits that some other remote already has may be fetched work of other people (a fork's upstream): only ask.
      const local = bad.length ? badBeyond(['--remotes']) : []
      if (local === TOO_BIG) return tooBig(config)
      if (local === undefined) return unreadable
      if (local.length)
        return { decision: 'deny', rule: 'push-identitaet', reason: `waechter: new commits carry ${local.join(', ')} instead of an address matching ${config.requiredEmailPattern}.` }

      const tags = checkTags(ctx, config, sources, push)
      if (tags?.decision === 'deny') return tags
      if (bad.length)
        return { decision: 'ask', rule: 'push-identitaet', reason: `waechter: commits that are new for the push target, but already on another remote, carry ${listed(bad)} instead of an address matching ${config.requiredEmailPattern}. Really push?` }
      if (tags) return tags
    }
  }
  if (repo.alwaysAsk) return { decision: 'ask', rule: 'immer-fragen', reason: 'waechter: this remote is on the always-ask list. Really push?' }
}

/** Can a shell `cd` there? */
function canEnter(dir) {
  try { accessSync(dir, constants.X_OK); return statSync(dir).isDirectory() } catch { return false }
}
const repoAbove = dir => existsSync(join(dir, '.git')) || (dirname(dir) !== dir && repoAbove(dirname(dir)))

/**
 * Why waechter cannot look at the repo of a commit or push; undefined if it can, or if there clearly is no repo (then git refuses by itself).
 * `createsRepo`: a `git init` or `git clone` came before in the same command.
 */
function blindSpot(ctx, sub, createsRepo) {
  const notYet = what => `${what} does not exist yet, so git ${sub} there cannot be checked; run git ${sub} as its own command once it exists`
  const index = sub === 'commit' ? ctx.env.GIT_INDEX_FILE : undefined
  const missing = [ctx.dir, ctx.gitDir, ctx.workTree, index].find(p => p !== undefined && !existsSync(p)) // made by the same command, or a typo
  if (missing !== undefined) return notYet(missing)
  if (!canEnter(ctx.dir)) return `${ctx.dir} cannot be entered, so it is unknown where git ${sub} would run`
  if (gitStr(ctx, ['rev-parse', '--git-dir']) !== undefined) return undefined
  if (createsRepo) return notYet(`a repository in ${ctx.dir}`)
  if (ctx.gitDir || repoAbove(ctx.dir)) return `git cannot read the repository in ${ctx.dir} (damaged, or owned by somebody else: see safe.directory), so git ${sub} there cannot be checked`
}

/** A path that `git add` names, but that is neither there nor tracked (then it would be a deletion): an earlier step is about to create it. */
function isMissing(ctx, path) {
  if (/[*?[\\]|^:/.test(path)) return false // a pattern may match nothing
  try { lstatSync(resolveFrom(ctx.dir, path)); return false } catch { return !gitStr(ctx, ['ls-files', '--', path]) }
}

const SEVERITY = { deny: 2, ask: 1 }

// New content of a write/edit tool call: Write.content, Edit.new_string,
// MultiEdit.edits[].new_string, NotebookEdit.new_source. Each piece is checked on its own.
function newContents(input) {
  const t = input.tool_input ?? {}
  const pick = v => (typeof v === 'string' ? [v] : [])
  switch (input.tool_name) {
    case 'Write': return pick(t.content)
    case 'Edit': return pick(t.new_string)
    case 'MultiEdit': return Array.isArray(t.edits) ? t.edits.flatMap(e => pick(e?.new_string)) : []
    case 'NotebookEdit': return pick(t.new_source)
    default: return undefined
  }
}

/** Repo at ctx.dir with its top-level directory, or undefined outside a repo. */
function repoAt(ctx, config) {
  const repo = repoInfo(ctx, config)
  if (!repo) return undefined
  const top = gitStr(ctx, ['rev-parse', '--show-toplevel'])
  return top === undefined ? undefined : { ...repo, top }
}

function isIgnored(ctx, abs) {
  return git(ctx, ['check-ignore', '-q', '--', abs]) === ''
}

const WRITE_HINT = 'Instead, read the value from an environment variable or the keychain, or write it to a file that git ignores (such as a .env that .gitignore lists). Mark a line that is meant to stay with "waechter:allow".'

function checkWrite(input, config, info) {
  const level = levelOf(config.writeCheck)
  if (level === 'off') return
  const pieces = newContents(input)
  if (!pieces?.length) return
  const t = input.tool_input ?? {}
  const file = t.file_path ?? t.notebook_path
  if (typeof file !== 'string' || !file) return
  const abs = resolve(input.cwd || process.cwd(), file)
  // nearest existing directory: the file (and its folders) may not exist yet
  let dir = dirname(abs)
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir)
  const repo = repoAt({ dir, config }, config)
  if (!repo?.isPublic) return
  info?.seen?.push({ kind: input.tool_name, where: { dir: repo.top, top: repo.top } })
  // git reports the real path (macOS: /var -> /private/var, Windows: RUNNER~1 -> runneradmin), so compare real paths.
  // Only the native variant expands Windows short names; without it the file looked as if it were outside the repo.
  const top = realpathSync.native(repo.top)
  const realAbs = join(realpathSync.native(dir), relative(dir, abs))
  const relNative = relative(top, realAbs)
  if (relNative === '..' || relNative.startsWith('..' + sep) || isAbsolute(relNative)) return
  const rel = relNative.split(sep).join('/') // ignore patterns and messages use forward slashes everywhere
  if (rx(config.writeCheckIgnorePaths ?? []).some(r => r.test(rel))) return
  const max = Number.isFinite(config.writeCheckMaxBytes) ? config.writeCheckMaxBytes : 1000000
  const patterns = buildPatterns(config, true)
  const findings = []
  const checked = pieces.filter(text => text.length <= max && !text.includes('\0'))
  for (const text of checked) findings.push(...scanText(text, patterns).map(f => `${f.kind}, line ${f.line} (${f.masked})`))
  const entropy = entropyFindings(config, o => (o.ignore(rel) ? [] : checked.flatMap(text => scanEntropyText(text, o))))
  findings.push(...entropy.hard)
  if (!findings.length && !entropy.soft.length) return
  if (isIgnored({ dir: repo.top, config }, realAbs)) return // ignored by git: never lands in the repo (errors count as not ignored)
  const reason = `waechter: ${rel} is in a public repo and would contain: ${[...findings.slice(0, findings.length - entropy.hard.length), listed([...entropy.hard, ...entropy.soft])].filter(Boolean).join('; ')}. ${WRITE_HINT}`
  return { decision: level === 'block' && findings.length ? 'deny' : 'ask', rule: 'schreibpruefung', kind: input.tool_name, where: { dir: repo.top, top: repo.top }, reason }
}

// Programs that only print or search text: `echo "git push"` is not a git call.
const TEXT_ONLY = new Set(['echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'cat', 'head', 'tail', 'wc', 'man', 'which', 'whereis', 'type', 'true', 'false', 'test', '['])
// Commands of the GitHub CLI whose arguments are text for GitHub, such as the body of a pull request. Not `gh alias`, `gh codespace` or
// extensions: they can run commands.
const GH_TEXT = new Set(['api', 'gist', 'issue', 'label', 'pr', 'project', 'release', 'search'])
const isTextOnly = cmd => TEXT_ONLY.has(cmd.name) || (cmd.name === 'gh' && GH_TEXT.has(cmd.argv[1]?.text))
// A non-git program whose arguments mention `git ... push|commit` (python -c "os.system('git push')", find -exec git push \;, ssh host git push).
// Not as part of a path, address or longer name: src/git/push.js, git+https://host/push, git commit-msg.
const HIDDEN_GIT = /(?<![.\w-])git(?:\.exe)?(?![\w.@+/\\-])[\s\S]*?(?<![\w/-])(push|commit)(?![\w/-]|\.\w)/i

// Subcommands that git itself provides: an alias of the same name is ignored by git. Anything else may be an alias.
const GIT_BUILTINS = new Set(`add am annotate apply archive bisect blame branch bundle cat-file check-attr check-ignore check-ref-format checkout cherry cherry-pick
clean clone column config count-objects credential describe diff difftool fetch filter-branch for-each-ref format-patch fsck gc grep gui help init
instaweb log ls-files ls-remote ls-tree maintenance merge merge-base mergetool mv name-rev notes pack-refs prune pull range-diff rebase reflog remote
repack replace request-pull rerere reset restore rev-list rev-parse revert rm scalar send-email shortlog show show-branch sparse-checkout stash status
submodule subtree switch symbolic-ref tag update-index update-ref var verify-commit verify-tag version whatchanged worktree write-tree commit-tree
commit-graph hash-object mktree unpack-file diff-tree diff-files diff-index read-tree checkout-index multi-pack-index fast-import fast-export
interpret-trailers patch-id stripspace upload-pack receive-pack stage show-ref merge-file pack-objects index-pack bugreport hook check-mailmap
update-server-info lfs filter-repo`.split(/\s+/))

const MAX_ALIAS_DEPTH = 5

const textOf = words => words.map(w => w.text).join(' ')

// What xargs appends from its input. Taken twice, because an option at the end can swallow the first word.
const XARGS_INPUT = { text: '$XARGS_INPUT', dyn: true }

/** Shell text that `git rebase` runs after each commit: `-x cmd`, `--exec cmd`, `--exec=cmd`. */
const execTexts = args => args.flatMap((a, i) => {
  const m = /^(?:-[a-zA-Z]*?x|--ex(?:ec?)?(?:=|$))(.*)$/s.exec(a.text)
  return m ? [m[1] || (args[i + 1]?.text ?? '')] : []
})

/** `git subtree push --prefix=dir <repo> [+][src:]dst` as the words of the `git push` it runs; without a source it takes HEAD. */
function subtreePush(args) {
  const words = []
  for (let i = 0; i < args.length; i++) {
    if (/^(-[Pbm]|--(prefix|branch|message|annotate|onto))$/.test(args[i].text)) i++ // the next word is its value
    else if (!args[i].text.startsWith('-')) words.push(args[i])
  }
  const action = words.findIndex(w => /^(add|merge|split|pull|push)$/.test(w.text))
  if (words[action]?.text !== 'push') return undefined
  const [repo, spec] = words.slice(action + 1).slice(-2)
  return [repo, spec && { ...spec, text: spec.text.includes(':') ? spec.text : spec.text.replace(/^\+?/, '$&HEAD:') }].filter(Boolean)
}

/**
 * Decision for one tool call: undefined (allow) or { decision, reason } plus, for the audit log,
 * rule, kind and where (directory of the repo). `info.seen` collects the checked git calls/writes.
 */
export function check(input, config, info) {
  if (input.tool_name !== 'Bash') return checkWrite(input, config, info)
  const command = String(input.tool_input?.command ?? '')
  const cwd = input.cwd || process.cwd()
  const parsed = parseShell(command, { home: homedir() })
  trackDirs(parsed.commands, cwd, { home: homedir() })
  const unclear = [...parsed.unclear]
  const verdicts = []
  const hidden = [] // { by, ctx }: commands that get git push/commit as an argument, and the repo they run in
  const switches = [] // { ctx, target }: every `git switch`/`git checkout` so far, for a push that follows
  const newTags = [] // { ctx }: every `git tag` so far that makes an annotated tag, for a push that follows
  const settings = [] // `key=value`: what `git config` and `git remote` commands so far write, for a push or commit that follows
  const adds = [] // parseAddArgs() and { ctx } of every `git add` so far, for a commit that follows
  const outward = [] // publishAction() and remoteAction() of every command, with { where }
  let createsRepo = false // a `git init` or `git clone` came before
  let stages = false // a `git add` or `git update-index` came before

  const ctxOf = (dir, g, assigns) => ({ ...gitContext(dir, g, assigns), configs: g.configs, env: gitEnv(assigns), config })
  /** The repo as it is, and with the config that earlier commands of the same line write; the stricter verdict counts. */
  const statesOf = ctx => (settings.length ? [ctx, { ...ctx, configs: [...settings, ...ctx.configs] }] : [ctx])
  /** Those of the earlier `steps` that ran in the same repo. */
  const inSameRepo = (ctx, steps) => {
    if (!steps.length) return []
    const gitDir = c => gitStr(c, ['rev-parse', '--absolute-git-dir'])
    const here = gitDir(ctx)
    return steps.filter(s => gitDir(s.ctx) === here)
  }

  function handleGit(argv, dir, assigns, depth, inherit) {
    const g = parseGit(argv)
    if (inherit) { // options given before an alias name still apply to the alias
      g.dirs = [...inherit.dirs, ...g.dirs]
      g.configs = [...inherit.configs, ...g.configs]
      g.configEnv = [...inherit.configEnv, ...g.configEnv]
      g.icase ??= inherit.icase
      g.gitDir ??= inherit.gitDir
      g.workTree ??= inherit.workTree
    }
    unclear.push(...g.unclear)
    if (g.sub === null || g.info) return
    const pushed = g.sub === 'subtree' ? subtreePush(g.args) : undefined
    if (pushed) { g.sub = 'push'; g.args = pushed }
    if (g.sub !== 'push' && g.sub !== 'commit') { handleOther(g, dir, assigns, depth); return }
    if (dir === null) { unclear.push('the directory is unknown after a cd with a variable or "cd -"'); return }
    const ctx = ctxOf(dir, g, assigns)
    // git counts a relative path from the top of the repo
    if (ctx.env.GIT_INDEX_FILE) ctx.env.GIT_INDEX_FILE = resolveFrom(gitStr(ctx, ['rev-parse', '--show-toplevel']) ?? ctx.dir, ctx.env.GIT_INDEX_FILE)
    const blind = blindSpot(ctx, g.sub, createsRepo)
    if (blind) { unclear.push(blind); return }
    // only the names go into the message: a value may be a private address
    const unread = [
      ...assigns.filter(a => SETTINGS_ENV.test(a)),
      ...g.configEnv.filter(c => SAFE_CONFIG.test(c)),
      ...[...settings, ...g.configs].filter(c => INCLUDE.test(c)),
      ...(g.icase ? ['--icase-pathspecs'] : []),
    ].map(s => s.split('=')[0])
    if (unread.length) unclear.push(`git ${g.sub} depends on settings that waechter does not follow (${[...new Set(unread)].join(', ')})`)
    info?.seen?.push({ kind: `git ${g.sub}`, where: ctx })
    const states = statesOf(ctx)
    const found = []
    if (g.sub === 'push') {
      const pa = parsePushArgs(g.args)
      unclear.push(...pa.unclear, ...bracesUnclear(g.args.map(a => a.text)))
      // `git remote add x "$URL"` before it: a real address contains neither $ nor a backtick
      if (settings.some(c => /^remote\.[^=]+url=.*[$`]/s.test(c) && (pa.remote === null || c.startsWith(`remote.${pa.remote}.`)))) unclear.push('the address of the remote is a variable')
      // the current branch decides what is pushed, and without a named remote also where to
      const usesHead = pa.remote === null || (pa.refspecs.length ? pa.refspecs.some(s => refNames(s).includes('HEAD')) : !pa.tags)
      const tagsHere = inSameRepo(ctx, newTags).map(t => t.ctx)
      for (const head of usesHead ? possibleHeads(ctx) : [undefined]) {
        if (head?.unknown) unclear.push('the current branch is unknown after a git switch/checkout with a variable')
        else found.push(...states.map(state => checkPush(g.args, { ...state, head, newTags: tagsHere }, config)))
      }
    } else {
      const ca = parseCommitArgs(g.args)
      unclear.push(...ca.unclear, ...bracesUnclear(ca.paths))
      const mentions = text => text.split(IGNORE_FILE).length
      const earlier = { stages, namesIgnoreFile: mentions(command) > mentions(textOf(g.args)), adds: inSameRepo(ctx, adds) } // a commit message may name the file
      const missing = earlier.adds.flatMap(a => a.paths.filter(p => isMissing(a.ctx, p)))
      if (missing.length) unclear.push(`${listed(missing)} does not exist yet, so what git add would stage cannot be checked; run git commit as its own command afterwards`)
      for (const state of states) { const repo = repoInfo(state, config); found.push(repo && checkCommit(g.args, repo, config, earlier)) }
    }
    for (const v of found) if (v) verdicts.push({ ...v, kind: `git ${g.sub}`, where: ctx })
  }

  /** Other subcommands: some start commands themselves, some change what a later push or commit in the same line does. */
  function handleOther(g, dir, assigns, depth) {
    switch (g.sub) {
      case 'rebase':
        for (const text of execTexts(g.args)) runShell(text, g, dir, assigns, depth)
        return
      case 'submodule':
      case 'bisect': // the command runs in other repos or at other commits, so it cannot be checked like a typed one
        if (HIDDEN_GIT.test(textOf(g.args))) hidden.push({ by: `git ${g.sub}`, ctx: dir === null ? { dir: cwd, config } : ctxOf(dir, g, assigns) })
        return
      case 'switch':
      case 'checkout': {
        const target = dir === null ? undefined : switchTarget(g.sub, g.args)
        if (target) switches.push({ ctx: ctxOf(dir, g, assigns), target })
        return
      }
      case 'tag': {
        const ctx = dir === null ? undefined : ctxOf(dir, g, assigns)
        if (ctx && makesAnnotatedTag(g.args, gitStr(ctx, ['config', '--type=bool', '--get', 'tag.gpgSign']) === 'true')) newTags.push(...statesOf(ctx).map(state => ({ ctx: state })))
        return
      }
      case 'init':
      case 'clone':
        createsRepo = true
        return
      case 'add':
      case 'stage': {
        stages = true
        const add = parseAddArgs(g.args)
        if (add) adds.push({ ...add, ...(dir === null || g.icase ? { paths: [], unknown: true } : {}), ctx: ctxOf(dir ?? cwd, g, assigns) })
        return
      }
      case 'update-index':
        stages = true
        return
      case 'config':
      case 'remote':
        if (g.sub === 'remote') noteOutward(remoteAction(g.args), { dir: dir ?? cwd })
        settings.push(...configChanges(g.sub, g.args).filter(c => SAFE_CONFIG.test(c) || INCLUDE.test(c)))
        return
      default:
        if (!GIT_BUILTINS.has(g.sub)) resolveAlias(g, dir, assigns, depth)
    }
  }

  const noteOutward = (action, where) => { if (action) outward.push({ ...action, where }) }

  /** HEAD as it is now (undefined) and after every earlier switch in the same repo: any of them may fail, so all count. */
  const possibleHeads = ctx => [undefined, ...inSameRepo(ctx, switches).map(s => headAfter(s.ctx, s.target))]

  // `git <alias>`: look the alias up (with the same protection flags as every own git call) and check what it expands to.
  function resolveAlias(g, dir, assigns, depth) {
    const sub = g.sub
    if (dir === null) { unclear.push(`git ${sub}: directory unknown, so a possible alias cannot be resolved`); return }
    if (depth >= MAX_ALIAS_DEPTH) { unclear.push(`git alias ${sub} is nested too deeply`); return }
    const ctx = ctxOf(dir, g, assigns)
    const value = /^[\w.-]+$/.test(sub) ? git(ctx, ['config', '--get', `alias.${sub}`]) : undefined
    if (typeof value !== 'string' || !value.trim()) { unclear.push(`git ${sub} is not a git command and no alias of that name could be resolved`); return }
    if (value.startsWith('!')) { runShell(`${value.slice(1)} ${textOf(g.args)}`, g, dir, assigns, depth); return }
    const p = parseShell(`git ${value}`, { home: homedir() })
    const only = p.commands.length === 1 && p.commands[0].name === 'git' ? p.commands[0] : null
    unclear.push(...p.unclear)
    if (!only) { unclear.push(`git alias ${sub} does not expand to a single git command`); return }
    handleGit([...only.argv, ...g.args], dir, assigns, depth + 1, g)
  }

  /** Checks shell text that git itself starts (`!` alias, `rebase --exec`): it runs in the top-level directory of the repo. */
  function runShell(text, g, dir, assigns, depth) {
    const top = dir === null ? null : git(ctxOf(dir, g, assigns), ['rev-parse', '--show-toplevel'])
    const p = parseShell(text, { home: homedir() })
    unclear.push(...p.unclear)
    trackDirs(p.commands, typeof top === 'string' && top ? top : dir, { home: homedir() })
    processCommands(p.commands, depth + 1, assigns)
  }

  /** `outer`: assignments that hold for all of these commands, because the alias or `--exec` was started with them. */
  function processCommands(commands, depth, outer = []) {
    const exported = [] // { scope, text }: `export VAR=x` holds for later commands of the same (sub)shell
    for (const cmd of commands) {
      const assigns = [...outer, ...exported.filter(e => e.scope.every((v, k) => cmd.scope[k] === v)).map(e => e.text), ...cmd.assigns]
      if (cmd.name === 'git') { handleGit(cmd.xargs ? [...cmd.argv, XARGS_INPUT, XARGS_INPUT] : cmd.argv, cmd.dir, assigns, depth, null); continue }
      if (/^(export|declare|typeset)$/.test(cmd.name)) // `export VAR` without a value: unknown, so take the text $VAR, which matches no rule
        exported.push(...cmd.argv.slice(1).map(w => ({ scope: cmd.scope, text: w.text.includes('=') ? w.text : `${w.text}=$${w.text}` })))
      noteOutward(publishAction(cmd.name, cmd.argv, assigns), { dir: cmd.dir ?? cwd })
      if (isTextOnly(cmd)) continue
      if (HIDDEN_GIT.test(textOf(cmd.argv))) hidden.push({ by: 'a program other than git', ctx: { dir: cmd.dir ?? cwd, config } })
    }
  }
  processCommands(parsed.commands, 0)

  for (const { by, ctx } of hidden) {
    const repo = repoInfo(ctx, config)
    const text = `waechter: ${by} gets "git ... push/commit" as an argument and may run it unseen`
    const tags = { rule: 'verstecktes-git', kind: 'anderes Programm', where: ctx }
    if (repo?.isPublic) verdicts.push({ decision: 'deny', ...tags, reason: `${text}. Public repo, blocked. Call git directly; if it is only text, put it into a file or leave out these words.` })
    else verdicts.push({ decision: 'ask', ...tags, reason: `${text}. Run it anyway?` })
  }

  const publishes = checkOutward(outward, config, SECRET_PATTERNS)
  if (publishes) verdicts.push(publishes)

  const worst = verdicts.sort((a, b) => SEVERITY[b.decision] - SEVERITY[a.decision])[0]
  if (worst?.decision === 'deny') return worst
  const uniq = [...new Set(unclear)]
  const hard = uniq.some(u => /eval|variable|stdin/.test(u)) // could hide a git call even without the word "git"
  if (uniq.length && (hard || /git/i.test(command))) {
    const repo = repoInfo({ dir: cwd, config }, config)
    const text = `waechter: cannot read this command safely (${uniq.join('; ')})`
    const tags = { rule: 'unklarer-befehl', kind: 'unklar', where: { dir: cwd } }
    if (repo?.isPublic) return { decision: 'deny', ...tags, reason: `${text}. Public repo, blocked. Write it out as plain commands.` }
    return worst ?? { decision: 'ask', ...tags, reason: `${text}. Run it anyway?` }
  }
  return worst
}

/** Name of the repo for the log: folder name of the top level (full path with auditFullPath). */
export function repoLabel(where, config) {
  if (!where?.dir) return NO_REPO
  // known top level (write check) needs no git call; otherwise a short one, so logging cannot hold up the hook
  const top = where.top ?? git({ ...where, config }, ['rev-parse', '--show-toplevel'], 2000)
  if (typeof top !== 'string' || !top) return NO_REPO
  return config?.auditFullPath ? top : basename(top)
}

/**
 * Writes the decision of one hook call to the audit log: the verdict (deny/ask), or with
 * auditAllowed every checked git push/commit/write that passed. Never throws, never blocks.
 */
export function logDecision(verdict, info, config, now = new Date()) {
  try {
    if (!config || config.auditLog === false) return 0
    const items = verdict
      ? [{ decision: verdict.decision, rule: verdict.rule, kind: verdict.kind ?? 'hook', where: verdict.where }]
      : config.auditAllowed ? (info?.seen ?? []).map(s => ({ decision: 'allow', rule: 'keine', kind: s.kind, where: s.where })) : []
    let written = 0
    for (const it of items) {
      const entry = makeEntry({ ...it, repo: repoLabel(it.where, config), now }, config)
      if (writeEntry(entry, config)) written++
    }
    return written
  } catch {
    return 0
  }
}

/**
 * Decision while the config is unusable: git push/commit and writes are never let through silently, because the
 * rules that would apply are unknown. Everything else stays untouched, so a typo does not stop all work.
 */
export function checkWithoutConfig(input, problem) {
  const hint = `waechter: ${problem}. Your own rules are not active until this is fixed (\`waechter doctor\` shows details).`
  if (input.tool_name !== 'Bash') return { decision: 'ask', rule: 'config-kaputt', kind: input.tool_name, reason: `${hint} Write anyway?` }
  const info = { seen: [] }
  const verdict = check(input, { ...DEFAULT_CONFIG }, info) // built-in checks still work, e.g. known secret patterns
  if (verdict) return { ...verdict, reason: `${verdict.reason} ${hint}` }
  if (info.seen.length) return { decision: 'ask', rule: 'config-kaputt', kind: info.seen[0].kind, reason: `${hint} Run it anyway?` }
}

function runHook() {
  let verdict, config
  const info = { seen: [] }
  try {
    let input
    try { input = JSON.parse(readFileSync(0, 'utf8')) } catch { throw new Error('the tool call on stdin is not valid JSON') } // the original message quotes it
    let broken
    try { config = loadConfig() } catch (e) {
      if (!(e instanceof ConfigError)) throw e
      broken = e.message
    }
    verdict = broken ? checkWithoutConfig(input, broken) : check(input, config, info)
  } catch (e) {
    verdict = { decision: 'ask', rule: 'pruefung-fehlgeschlagen', kind: 'hook', reason: `waechter: check failed (${String(e?.message ?? e).split('\n')[0].slice(0, 200)}), please decide yourself.` }
  }
  if (verdict) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: verdict.decision, permissionDecisionReason: verdict.reason },
    }))
  }
  // after the answer, so the log can never change or delay it; without a readable config nothing is logged
  logDecision(verdict, info, config)
}

// Node resolves symlinks for import.meta.url but not for argv[1]. Comparing the raw paths would make
// the hook exit silently (everything passes) when started through a link, e.g. a symlinked ~/.claude.
const startedDirectly = () => {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
}

// Subcommands for people (`waechter init`, `doctor`, `report`); without one, waechter runs as the hook.
const SUBCOMMANDS = new Set(['init', 'doctor', 'help', '--help', '-h'])

if (startedDirectly() && SUBCOMMANDS.has(process.argv[2])) {
  // not top-level await: cli.mjs imports this module again, which must finish evaluating first
  import('./cli.mjs')
    .then(m => m.main(process.argv.slice(2)))
    .then(code => { process.exitCode = code }, e => { process.stderr.write(`waechter: ${e.message}\n`); process.exitCode = 1 })
} else if (startedDirectly() && process.argv[2] === 'report') {
  import('./report.mjs')
    .then(m => { process.exitCode = m.runReport(process.argv.slice(3), { loadConfig }) })
    .catch(e => { process.stderr.write(`waechter: ${e.message}\n`); process.exitCode = 1 })
} else if (startedDirectly()) {
  runHook()
}
