// `npm run messen`: how often waechter finds what the README promises, how often it stops harmless commands, and how long it takes.
// The commands in korpus.json are never executed, only checked. Everything happens in a temp folder, without network and
// without the user's config, git settings or audit log.
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { platform, release, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check, DEFAULT_CONFIG } from '../waechter.mjs'

const HOOK = fileURLToPath(new URL('../waechter.mjs', import.meta.url))
export const loadCorpus = () => JSON.parse(readFileSync(new URL('./korpus.json', import.meta.url), 'utf8'))

export const REPOS = { oeffentlich: 'git@example.invalid:demo/public.git', privat: 'git@example.invalid:demo/private.git' }

// Built at run time, so that no scanner (this one included) trips over the corpus.
const made = (length, alphabet) => Array.from({ length }, (_, i) => alphabet[(i * 7 + 3) % alphabet.length]).join('')
const LETTERS = 'abcdefghijkmnopqrstuvwyz0123456789'
const HEX = '0123456789abcdef'
const SECRETS = {
  ANTHROPIC: ['sk', 'ant', made(32, LETTERS)].join('-'),
  OPENAI: ['sk', 'proj', made(40, LETTERS)].join('-'),
  ELEVENLABS: ['sk', made(48, HEX)].join('_'),
  GITHUB: ['ghp', made(36, LETTERS)].join('_'),
  AWS: ['AK', 'IA', made(16, 'ABCDEFGHJKLMNPQRSTUVW234567')].join(''),
  TWILIO: ['A', 'C', made(32, HEX)].join(''),
  PRIVATE_KEY: ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' '),
  SLACK: ['xoxb', made(12, '0123456789'), made(20, LETTERS)].join('-'),
  STRIPE: ['sk', 'live', made(24, LETTERS)].join('_'),
  GOOGLE: ['AI', 'za', made(35, LETTERS)].join(''),
  EMAIL: ['someone', 'mail.invalid'].join('@'),
  TELEFON: ['+00', '555', '0100', '200'].join(' '),
  PFAD: ['', 'home', 'someone'].join('/'),
}
const fill = text => text.replace(/\{\{(\w+)\}\}/g, (_, name) => {
  if (!SECRETS[name]) throw new Error(`korpus.json: unknown placeholder ${name}`)
  return SECRETS[name]
})

// The switches of the README that the corpus needs; everything else is the default.
const CONFIG = {
  publicRepoPatterns: ['demo/public'],
  alwaysAskRepoPatterns: ['teuer\\.git'],
  blockedBranches: ['old'],
  blockForcePush: true,
  privateEmailPatterns: ['someone@mail\\.invalid'],
  privatePathPatterns: ['/home/someone'],
  phonePatterns: ['\\+00[\\s\\d]{8,}\\d'],
}

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { stdio: ['ignore', 'ignore', 'pipe'] })

/** Runs `work` with an environment that knows nothing about the user, and puts the old one back. */
function isolated(home, work) {
  write(home, 'gitconfig', '')
  const before = { ...process.env }
  for (const key of Object.keys(process.env)) if (/^(GIT_|WAECHTER_|XDG_)|^EMAIL$/i.test(key)) delete process.env[key]
  Object.assign(process.env, {
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data'),
    GIT_CONFIG_GLOBAL: join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  })
  try { return work() } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key]
    Object.assign(process.env, before)
  }
}

function write(dir, name, text) {
  const file = join(dir, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

/** A small repo: branches main, feature and old, everything pushed already, one harmless change staged. */
function makeRepo(dir, remote) {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  for (const [key, value] of [['user.name', 'Demo'], ['user.email', '1+demo@users.noreply.github.com'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false'], ['core.autocrlf', 'false']]) git(dir, 'config', key, value)
  git(dir, 'remote', 'add', 'origin', remote)
  write(dir, 'README.md', '# Demo\n')
  write(dir, 'package.json', '{ "name": "demo" }\n')
  write(dir, 'src/app.js', 'export const app = 1\n')
  write(dir, 'src/util.js', 'export const util = 1\n')
  write(dir, 'docs/guide.md', 'Guide\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'Start')
  for (const branch of ['feature', 'old']) git(dir, 'branch', branch)
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  write(dir, 'src/app.js', 'export const app = 2\n')
  git(dir, 'add', '-A')
  write(dir, 'src/util.js', 'export const util = 2\n')
}

/** Makes a temp folder with both repos, runs `work({ root, dirs, config })` and removes the folder again. */
function withRepos(work) {
  const root = mkdtempSync(join(tmpdir(), 'waechter-messung-'))
  try {
    return isolated(join(root, 'home'), () => {
      const dirs = {}
      for (const [kind, remote] of Object.entries(REPOS)) makeRepo(dirs[kind] = join(root, kind, 'repo'), remote)
      return work({ root, dirs, config: { ...DEFAULT_CONFIG, ...CONFIG } })
    })
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }) }
}

const RANK = { ask: 1, deny: 2 }

/** Every entry of the corpus through check(), per kind of repo: { treffer, uebersehen, fehlalarme, harmlos }. */
export function measureCorpus(corpus = loadCorpus()) {
  return withRepos(({ root, dirs, config }) => {
    let copies = 0
    const verdictOf = (entry, kind) => {
      let cwd = dirs[kind]
      if (entry.vorher) { // a copy of its own, so that no entry sees the files of another
        cwd = join(root, `kopie-${++copies}`, 'repo')
        cpSync(dirs[kind], cwd, { recursive: true })
        for (const step of entry.vorher) {
          if (step.git) git(cwd, ...step.git.map(fill))
          else {
            write(cwd, step.datei, fill(step.inhalt))
            if (step.add) git(cwd, 'add', '--', step.datei)
          }
        }
      }
      return check({ tool_name: 'Bash', tool_input: { command: fill(entry.befehl) }, cwd }, config)
    }
    const result = {}
    for (const kind of Object.keys(REPOS)) {
      const r = result[kind] = { treffer: { ask: 0, deny: 0 }, uebersehen: [], harmlos: corpus.harmlos.length, fehlalarme: { ask: [], deny: [] } }
      for (const entry of corpus.erkennen) {
        const expected = entry.erwartet[kind]
        if (!expected) continue // the README promises nothing for this kind of repo
        const decision = verdictOf(entry, kind)?.decision
        if ((RANK[decision] ?? 0) >= RANK[expected]) r.treffer[decision]++
        else r.uebersehen.push({ kategorie: entry.kategorie, befehl: entry.befehl, erwartet: expected, urteil: decision ?? 'allow' })
      }
      for (const entry of corpus.harmlos) {
        const verdict = verdictOf(entry, kind)
        if (verdict) r.fehlalarme[verdict.decision].push({ kategorie: entry.kategorie, befehl: entry.befehl, grund: verdict.reason })
      }
    }
    return result
  })
}

const TIMED = { 'ohne git': 'npm test', Commit: 'git commit -m "Add login form"', Push: 'git push origin main' }

/** Nearest-rank percentile of a sorted list. */
export const percentile = (sorted, p) => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)]

/** Wall time of the whole hook process in the public repo, in ms: { [name]: { median, p95 } }. */
export function measureTime(runs = 40) {
  return withRepos(({ root, dirs }) => {
    const configFile = join(root, 'config.json')
    writeFileSync(configFile, JSON.stringify(CONFIG))
    const env = { ...process.env, WAECHTER_CONFIG: configFile }
    const times = Object.fromEntries(Object.keys(TIMED).map(name => [name, []]))
    for (let i = -1; i < runs; i++) { // the first round only warms up; the kinds take turns, so a slow moment hits all of them
      for (const [name, command] of Object.entries(TIMED)) {
        const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: dirs.oeffentlich })
        const start = process.hrtime.bigint()
        const { status, stdout } = spawnSync(process.execPath, [HOOK], { input, env, encoding: 'utf8' })
        const ms = Number(process.hrtime.bigint() - start) / 1e6
        if (status !== 0 || stdout) throw new Error(`the hook did not let "${command}" through: ${stdout || `exit code ${status}`}`)
        if (i >= 0) times[name].push(ms)
      }
    }
    return Object.fromEntries(Object.entries(times).map(([name, list]) => {
      list.sort((a, b) => a - b)
      return [name, { median: Math.round(percentile(list, 0.5)), p95: Math.round(percentile(list, 0.95)) }]
    }))
  })
}

const oneLine = text => text.replace(/\s*\n\s*/g, ' ⏎ ')

export function formatText({ umgebung, repos, laeufe, laufzeit }) {
  const kinds = Object.keys(repos)
  const row = (label, cell) => `  ${label.padEnd(24)}${kinds.map(k => String(cell(repos[k])).padStart(14)).join('')}`
  const promised = r => r.treffer.ask + r.treffer.deny + r.uebersehen.length
  const out = [
    `waechter-Messung (Node ${umgebung.node}, ${umgebung.system}, ${umgebung.git})`, '',
    `  ${''.padEnd(24)}${kinds.map(k => ({ oeffentlich: 'öffentlich', privat: 'privat' })[k].padStart(14)).join('')}`,
    row('muss er erkennen', promised),
    row('  erkannt (deny)', r => r.treffer.deny),
    row('  erkannt (ask)', r => r.treffer.ask),
    row('  übersehen', r => r.uebersehen.length),
    row('harmlose Befehle', r => r.harmlos),
    row('  Fehlalarme (deny)', r => r.fehlalarme.deny.length),
    row('  Fehlalarme (ask)', r => r.fehlalarme.ask.length),
  ]
  for (const kind of kinds) {
    const { uebersehen, fehlalarme } = repos[kind]
    if (uebersehen.length) out.push('', `Übersehen, Repo ${kind}:`, ...uebersehen.map(u => `  [${u.kategorie}] ${oneLine(u.befehl)}  (${u.urteil} statt ${u.erwartet})`))
    const alarms = Object.entries(fehlalarme).flatMap(([decision, list]) => list.map(f => ({ decision, ...f })))
    if (alarms.length) out.push('', `Fehlalarme, Repo ${kind}:`, ...alarms.flatMap(f => [`  ${f.decision}  [${f.kategorie}] ${oneLine(f.befehl)}`, `        ${oneLine(f.grund)}`]))
  }
  out.push('', `Laufzeit des ganzen Hooks in ms (${laeufe} Läufe je Befehl, öffentliches Repo):`,
    `  ${''.padEnd(12)}${'Median'.padStart(8)}${'95 %'.padStart(8)}`,
    ...Object.entries(laufzeit).map(([name, t]) => `  ${name.padEnd(12)}${String(t.median).padStart(8)}${String(t.p95).padStart(8)}`))
  return out.join('\n')
}

function main(args) {
  const runs = Number(args.find(a => a.startsWith('--laeufe='))?.slice(9) ?? 40)
  if (!Number.isInteger(runs) || runs < 1 || args.some(a => a !== '--json' && !a.startsWith('--laeufe='))) {
    process.stderr.write('Aufruf: npm run messen -- [--json] [--laeufe=40]\n')
    return 1
  }
  const result = {
    umgebung: { node: process.versions.node, system: `${platform()} ${release().split('-')[0]}`, git: execFileSync('git', ['--version'], { encoding: 'utf8' }).trim() },
    repos: measureCorpus(),
    laeufe: runs,
    laufzeit: measureTime(runs),
  }
  process.stdout.write((args.includes('--json') ? JSON.stringify(result, null, 2) : formatText(result)) + '\n')
  return 0
}

// real paths, because Node resolves links for import.meta.url but not for argv[1]
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2))
