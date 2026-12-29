// outward.mjs: recognises commands that publish something without `git push`, or that give the repo another remote.
// Pure: it only interprets the words that shell.mjs found and never calls gh, npm or git.
import { clean } from './audit.mjs'

/**
 * Splits words into { plain, options }: `options` maps the long name to its last value (a word), or to true/false for a switch.
 * `values`: options that take a value, as { long name: short letter or '' }.
 */
function readWords(words, values) {
  const plain = []
  const options = {}
  const longOf = Object.fromEntries(Object.entries(values).filter(([, short]) => short).map(([long, short]) => [`-${short}`, long]))
  for (let i = 0; i < words.length; i++) {
    const { text: t, dyn } = words[i]
    if (!t.startsWith('-') || t === '-') { plain.push(words[i]); continue }
    const eq = t.indexOf('=')
    const isLong = t.startsWith('--')
    const name = isLong ? (eq > 0 ? t.slice(2, eq) : t.slice(2)) : longOf[t.slice(0, 2)]
    if (!name) continue
    if (!Object.hasOwn(values, name)) options[name] = eq < 0 || !/^(0|f|false)$/i.test(t.slice(eq + 1))
    else if (isLong ? eq < 0 : t.length === 2) options[name] = words[++i]
    else options[name] = { text: isLong ? t.slice(eq + 1) : t.slice(2).replace(/^=/, ''), dyn }
  }
  return { plain, options }
}

const HERE = 'the repo of this folder'
const isHelp = words => words.length === 1 && /^(-h|--help)$/.test(words[0].text) // further back it can be the value of an option

// Options of `gh <group> create|edit` that take a value
const GH_VALUES = {
  pr: { repo: 'R', assignee: 'a', base: 'B', body: 'b', 'body-file': 'F', head: 'H', label: 'l', milestone: 'm', project: 'p', recover: '', reviewer: 'r', template: 'T', title: 't' },
  release: { repo: 'R', 'discussion-category': '', notes: 'n', 'notes-file': 'F', 'notes-start-tag': '', target: '', title: 't' },
  gist: { desc: 'd', filename: 'f' },
  repo: {
    'add-topic': '', 'default-branch': '', description: 'd', gitignore: 'g', homepage: 'h', license: 'l', remote: 'r', 'remove-topic': '',
    source: 's', 'squash-merge-commit-message': '', team: 't', template: 'p', visibility: '',
  },
}

function ghAction(words, assigns) {
  const group = readWords(words, { repo: 'R' }).plain[0]?.text
  if (!Object.hasOwn(GH_VALUES, group ?? '')) return undefined
  const values = { ...GH_VALUES[group] }
  if (group === 'repo' && words.some(w => w.text === 'edit')) delete values.template // a switch there, a value for `create`
  const { plain: [, verb, first], options } = readWords(words, values)
  if (!verb || isHelp(words.slice(words.indexOf(verb) + 1))) return undefined
  const creates = verb.text === 'create' || verb.text === 'new' // gh knows both names
  if (group === 'repo') {
    if (creates && options.public === true) return { what: 'gh repo create --public', target: first?.text ?? 'a new repo' }
    const { visibility } = options
    if (verb.text === 'edit' && visibility && (visibility.dyn || visibility.text.toLowerCase() === 'public'))
      return { what: `gh repo edit --visibility ${visibility.text}`, target: first?.text ?? HERE }
    return undefined
  }
  if (!creates) return undefined
  const fromEnv = assigns.findLast(a => a.startsWith('GH_REPO='))?.slice(8)
  return { what: `gh ${group} create`, target: group === 'gist' ? 'gist.github.com' : options.repo?.text ?? (fromEnv || HERE) }
}

const NPM_VALUES = { workspace: 'w', prefix: 'C', registry: '', tag: '', access: '', otp: '', scope: '', userconfig: '', globalconfig: '', cache: '', loglevel: '', 'auth-type': '', before: '', 'provenance-file': '' }

function npmAction(words) {
  // The command is the first word that is no option. A word after an option may be its value, so there the search goes on.
  const at = words.findIndex(({ text: t }, i) => !t.startsWith('-') &&
    ((t.length > 1 && 'publish'.startsWith(t)) || !/^-[^=]*$/.test(words[i - 1]?.text ?? ''))) // npm accepts abbreviations
  if (at < 0 || words[at].text.length < 2 || !'publish'.startsWith(words[at].text)) return undefined
  const rest = words.slice(at + 1)
  if (isHelp(rest)) return undefined
  let dryRun = false // the last one counts; npm also reads `--dry-run false` and `--no-dry-run`
  const others = words.filter(({ text: t }, i) => {
    if (words[i - 1]?.text === '--dry-run' && /^(true|false)$/.test(t)) { dryRun = t === 'true'; return false }
    if (/^--(no-)?dry-run(=|$)/.test(t)) dryRun = t === '--dry-run' || t === '--dry-run=true'
    return i > at
  })
  if (dryRun) return undefined
  return { what: 'npm publish', target: readWords(others, NPM_VALUES).plain[0]?.text ?? 'the package in this folder' }
}

/**
 * What a gh or npm command publishes, as { what, target }; undefined for every other command.
 * @param {{text:string,dyn:boolean}[]} argv words, argv[0] is the program
 * @param {string[]} assigns `VAR=x` that hold for the command
 */
export function publishAction(name, argv, assigns = []) {
  if (name === 'gh') return ghAction(argv.slice(1), assigns)
  if (/^npm(\.cmd)?$/.test(name)) return npmAction(argv.slice(1))
}

/** { what, target, dyn } for the arguments of `git remote` if they set an address: `add <name> <url>`, `set-url <name> <url>`. */
export function remoteAction(args) {
  const { plain, options } = readWords(args, { track: 't', master: 'm' })
  const [action, name, url] = plain
  if (!action || !(action.dyn || action.text === 'add' || (action.text === 'set-url' && !options.delete))) return undefined
  const dyn = plain.slice(0, 3).some(w => w.dyn) // one variable can stand for several words
  if (!url && !dyn) return undefined
  return { what: `git remote ${action.text}${name ? ` ${name.text}` : ''}`, target: url?.text ?? 'unknown (a variable)', dyn, remote: true }
}

// `https://user:token@host/…`: what stands before the @ is a login, so it must neither be shown nor make an address trusted.
// A plain `git@` is no secret and stays.
const LOGIN = /(:\/\/)(?!git@[^/?#@]*(?:[/?#]|$))[^/?#\s]*@/gi
const SCP_LOGIN = /^(?!git@)[^/\s]+@(?=[^/\s@]+:)/i // token@host:path

/** Text for the message, without logins, query values and known key formats. */
function shown(text, secrets) {
  let out = text.replace(LOGIN, '$1***@').replace(SCP_LOGIN, '***@').replace(/\?.*/s, '?***')
  for (const [, re] of secrets) out = out.replace(new RegExp(re.source, 'g'), '***')
  return clean(out, 200)
}

/** Does the address lead where it seems to? Not with `..` in the path, and not with a remote helper (`ext::…`), which can start a program. */
const isPlainAddress = url => !/(^|[/\\:])(\.|%2e){2}([/\\?#]|$)/i.test(url) && !/^[\w.+-]+::/.test(url)

/**
 * One verdict (ask) that names all collected actions: everything that publishes, and every remote whose address matches
 * none of `trustedRemotePatterns` (with a variable it is unknown, so it never matches). undefined if there is nothing to ask.
 * `secrets`: [name, regex] of formats that must not be shown.
 */
export function checkOutward(actions, config, secrets = []) {
  if (!config.outwardActions) return undefined
  const trusted = (config.trustedRemotePatterns ?? []).map(s => new RegExp(s, 'i'))
  const isTrusted = a => !a.dyn && isPlainAddress(a.target) && trusted.some(r => r.test(a.target.replace(LOGIN, '$1')))
  const open = actions.filter(a => !a.remote || !isTrusted(a))
  if (!open.length) return undefined
  const texts = open.map(a => `"${shown(a.what, secrets)}" ${a.remote ? 'sets an address that is not in trustedRemotePatterns' : 'publishes without git push'}, target: ${shown(a.target, secrets)}`)
  const [first] = open
  return {
    decision: 'ask', rule: first.remote ? 'fremdes-remote' : 'veroeffentlichen',
    kind: first.remote ? 'git remote' : first.what.startsWith('npm') ? 'npm publish' : 'gh',
    where: first.where, reason: `waechter: ${[...new Set(texts)].join('; ')}. Run it anyway?`,
  }
}
