// Entropy check: finds unknown secrets (long random strings) that the fixed patterns miss.
// Pure module, no git, no file access. The value of a finding is never returned, only masked.

/** Tunable defaults. Thresholds are in bits per character. */
export const ENTROPY_DEFAULTS = {
  hexThreshold: 3.0, // hex strings (max 4 bits): random hex of 32+ chars is ~3.6
  base64Threshold: 4.8, // base64/base62 strings of 64+ chars; shorter ones are scaled down (see threshold())
  minLength: 20, // shorter strings are never candidates
  hintLength: 32, // without any context a string must be at least this long to give a hint
  wordiness: 0.65, // strings mostly made of word-like runs (identifiers, paths) are skipped
}

// Names that make a value a secret: TOKEN=…, "client_secret": …, password: …
const SECRET_NAME = /key|token|secret|passw|pwd|auth|bearer|credential|private|signature|signing|session|cookie|salt/i
// Names whose values are hashes or public material, not secrets. Matched against one part of a name (password_hash,
// commitSha), so that SHARED_SECRET or HASHICORP_TOKEN do not count as "sha" or "hash".
const HASH_PART = /^(?:[a-z]*sha\d+(?:sums?)?|(?:git|commit|head|base)?sha(?:sums?)?|[a-z]*hash(?:es)?|commits?|commitid|digests?|checksums?|integrity|etags?|fingerprints?|revisions?|public(?:key)?|publishable(?:key)?)$/i
const HASH_WHOLE = /^(?:rev|h1)$/i
// Assignment or field: NAME = "…", name: …, "name": "…", name := …, name => …, --name …, ("name", "…")
const ASSIGNED = /(?:^|[^\w.-])((?:--?)?[A-Za-z_][\w.-]*)["'`\]]?(?:\s*(?::=|=>|[=:,])\s*|\s+)["'`]?$/
const HEADER = /\b(?:bearer|basic|token)\s+["'`]?$/i
const XML_TAG = /<([\w:.-]+)>\s*$/
const DATA_URL = /data:[\w/+.-]*;base64,$/i
// Base64 starts of embedded images and fonts (PNG, JPEG, GIF, WebP, SVG, WOFF/WOFF2).
const MEDIA_START = /^(?:iVBORw0KGg|\/9j\/|R0lGOD|UklGR|PHN2Zy|PD94bWwg|d09GR|d09GMg)/
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const INTEGRITY = /^sha(?:1|224|256|384|512)-/i
const PLACEHOLDER = /example|changeme|placeholder|dummy|your[_-]|redacted|sample|<[^>]*>/i
const CROSSES = /x{3,}|X{3,}/ // case-sensitive: xXx occurs in random strings
// OpenSSH public key line: the key type, then the base64 blob
const PUBLIC_LINE = /\b(?:ssh-(?:rsa|dss|ed25519)|ecdsa-sha2-nistp\d+|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)\s+$/
const BLOCK_MARK = /-----(BEGIN|END) [A-Z0-9 ]+-----/ // used with split(): text, BEGIN|END, text, ...
const PEM_WORD = /^(?:[A-Za-z0-9+/]+={0,2}|=[A-Za-z0-9+/]{4})$/ // base64, or the checksum line of PGP
const PEM_HEADER = /^\W*(?:Proc-Type|DEK-Info|Version|Comment|Hash|Charset|MessageID): /
// Only this much text left of a candidate is read for its context: keeps long lines linear.
const CONTEXT_WINDOW = 200
const WORD = /[A-Z]?[a-z]{3,}|[A-Z]{4,}/g

// Lockfiles, minified files, source maps and checksum lists: full of hashes, never hand-written secrets.
const GENERATED_FILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|Pipfile\.lock|composer\.lock|go\.sum|flake\.lock|[^/]+\.lock)$|\.min\.(?:js|css|mjs)$|\.map$|(?:^|\/)(?:SHA\d*SUMS|checksums?\.txt)$/i

/** Shannon entropy in bits per character. */
export function shannon(s) {
  if (!s) return 0
  const counts = new Map()
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1)
  let h = 0
  for (const n of counts.values()) {
    const p = n / s.length
    h -= p * Math.log2(p)
  }
  return h
}

const isHex = s => /^[0-9a-f]+$/.test(s) || /^[0-9A-F]+$/.test(s)

/**
 * Threshold for a string of this length. A short string cannot reach the full entropy of its alphabet
 * (20 characters hold at most log2(20) = 4.3 bits), so the threshold is scaled by log2(min(n, k)) / log2(k).
 */
export function threshold(value, opts = {}) {
  const o = { ...ENTROPY_DEFAULTS, ...opts }
  const k = isHex(value) ? 16 : 64
  const t = isHex(value) ? o.hexThreshold : o.base64Threshold
  return t * Math.log2(Math.min(value.length, k)) / Math.log2(k)
}

/** Share of the string covered by word-like runs with a vowel (camelCase parts, lower-case words, CAPS). */
export function wordiness(s) {
  let covered = 0
  for (const m of s.matchAll(WORD)) if (/[aeiouy]/i.test(m[0])) covered += m[0].length
  return covered / s.length
}

/** True when a file name is excluded by default (lockfiles, minified files, source maps). */
export function isGeneratedFile(path) {
  return GENERATED_FILE.test(String(path ?? '').replace(/\\/g, '/'))
}

/** Parts of a name: split at _ - . : and where camelCase changes (SHA256Key -> SHA256, Key). */
const nameParts = name => name.replace(/([a-z\d])([A-Z])/g, '$1_$2').replace(/([A-Z])([A-Z][a-z])/g, '$1_$2').split(/[^A-Za-z\d]+/)
const isHashName = name => HASH_WHOLE.test(name) || nameParts(name).some(p => HASH_PART.test(p))

/**
 * Context left of a candidate: 'secret' (a name like TOKEN, a Bearer header), 'hash' (a name like sha or
 * integrity, or public material), 'assigned' (some other assignment) or 'none'.
 */
export function contextOf(before) {
  if (HEADER.test(before)) return 'secret'
  const tag = before.match(XML_TAG)
  const name = before.match(ASSIGNED)?.[1] ?? tag?.[1]
  if (!name) return 'none'
  if (isHashName(name)) return 'hash'
  if (SECRET_NAME.test(name)) return 'secret'
  return 'assigned'
}

/**
 * Why a candidate is not a finding, or undefined when it is one. `before` is the text left of it on the line.
 * Order matters only for the reason that is reported.
 */
export function excludedBecause(value, before, context, opts = {}) {
  const o = { ...ENTROPY_DEFAULTS, ...opts }
  const core = value.replace(/=+$/, '')
  if (core.length < o.minLength) return 'short'
  if (INTEGRITY.test(core)) return 'integrity'
  if (UUID.test(core)) return 'uuid'
  if (DATA_URL.test(before) || MEDIA_START.test(core)) return 'data-url'
  if (PUBLIC_LINE.test(before)) return 'public-key'
  if (PLACEHOLDER.test(core) || CROSSES.test(core)) return 'placeholder'
  if (context === 'hash') return 'hash'
  if (isHex(core)) {
    if (!/[a-f]/i.test(core) || !/\d/.test(core)) return 'number' // only digits (or only letters): not random hex
    if (context !== 'secret') return 'hash' // git hashes, checksums, ids: hex only counts after a secret name
  } else if (!/\d/.test(core) && !/[+/]/.test(core)) {
    return 'word-like' // letters only (with - and _): identifiers and prose
  }
  if (/(.)\1{4,}/.test(core) || /(.{2,6}?)\1{3,}/.test(core)) return 'repetition'
  if (wordiness(core) > o.wordiness) return 'word-like'
  if (shannon(core) < threshold(core, o)) return 'low-entropy'
  if (context === 'none' && core.length < o.hintLength) return 'no-context'
  return undefined
}

const CANDIDATE = /[A-Za-z0-9+/_-]+={0,2}/g

/**
 * All findings in one line: [{ value, strong, context, index }]. `strong` = after a secret name or header;
 * other findings are only hints. The returned value stays inside this module's callers and is masked before
 * anything is printed.
 */
export function lineCandidates(line, opts = {}) {
  const o = { ...ENTROPY_DEFAULTS, ...opts }
  const out = []
  for (const m of line.matchAll(CANDIDATE)) {
    const value = m[0]
    if (value.length < o.minLength) continue
    const index = m.index
    const before = line.slice(Math.max(0, index - CONTEXT_WINDOW), index)
    const context = contextOf(before)
    if (excludedBecause(value, before, context, o)) continue
    out.push({ value, strong: context === 'secret', context, index })
  }
  return out
}

/** All that messages ever show of a value. */
export const mask = value => `${value.slice(0, 4)}… (${value.length} characters)`

/** Could this be a line inside a PEM block? Empty, a known header, or one base64 word (quoted, commented or joined with +). */
function pemLike(text) {
  if (PEM_HEADER.test(text)) return true
  const words = text.replace(/\\+[nr]/g, '').split(/[\s"'`,;()]+/).filter(w => !/^[+#*>|/\\]*$/.test(w))
  return words.length === 0 || (words.length === 1 && PEM_WORD.test(words[0]))
}

/**
 * The line without its PEM parts, and whether a block is still open after it. A line that does not look like PEM
 * closes an open block: code that only mentions "BEGIN CERTIFICATE" must not hide the rest of the file.
 */
function withoutPem(text, open) {
  const parts = text.split(BLOCK_MARK)
  const kept = []
  for (let i = 0; i < parts.length; i += 2) {
    const mark = parts[i + 1]
    if (open && mark !== 'END' && !pemLike(parts[i])) open = false
    if (!open) kept.push(parts[i])
    if (mark) open = mark === 'BEGIN'
  }
  return { rest: kept.join(' '), open }
}

/**
 * Scans lines of new text. `lines` is an array of [lineNumber, text]. Lines with an allow mark and the inside of
 * PEM blocks (certificates, public keys; private keys are found by the fixed patterns) are skipped.
 * Returns [{ strong, line, masked }].
 */
export function scanLines(lines, { allowMarks = [], ...opts } = {}) {
  const findings = []
  let open = false
  for (const [nr, text] of lines) {
    const pem = withoutPem(text, open)
    open = pem.open
    if (allowMarks.some(m => text.includes(m))) continue
    for (const c of lineCandidates(pem.rest, opts)) findings.push({ strong: c.strong, line: nr, masked: mask(c.value) })
  }
  return findings
}

/** Scans a whole text (Write/Edit content). */
export function scanEntropyText(text, opts = {}) {
  return scanLines(text.split('\n').map((t, i) => [i + 1, t]), opts)
}

/** File name of a '+++ ' header: trailing tab removed, C-style quotes undone, b/ prefix removed. */
function fileName(raw) {
  let name = raw.replace(/\t$/, '')
  if (name.startsWith('"') && name.endsWith('"')) {
    const bytes = []
    const body = name.slice(1, -1)
    for (let i = 0; i < body.length; i++) {
      if (body[i] !== '\\') { bytes.push(...Buffer.from(body[i])); continue }
      const oct = body.slice(i + 1, i + 4)
      if (/^[0-7]{3}$/.test(oct)) { bytes.push(parseInt(oct, 8)); i += 3; continue }
      const c = body[++i]
      bytes.push(({ n: 10, t: 9, '"': 34, '\\': 92 })[c] ?? c.charCodeAt(0))
    }
    name = Buffer.from(bytes).toString('utf8')
  }
  return name.replace(/^b\//, '')
}

/**
 * Scans the added lines of a unified diff (git diff -U0). Returns [{ file, strong, line, masked }].
 * `ignore(file)` returns true for files that are skipped (lockfiles etc.).
 */
export function scanEntropyDiff(diff, { ignore = isGeneratedFile, ...opts } = {}) {
  const findings = []
  let file = '?'
  let nr = 0
  let added = []
  const flush = () => {
    if (added.length && !ignore(file)) for (const f of scanLines(added, opts)) findings.push({ file, ...f })
    added = []
  }
  let left = 0 // lines still belonging to the current hunk: inside it, '+++ x' is added content, not a header
  for (const line of diff.split('\n')) {
    if (left > 0) {
      if (line.startsWith('+')) { added.push([nr, line.slice(1)]); nr++; left-- } else if (line.startsWith(' ')) { nr++; left-- }
      continue
    }
    if (line.startsWith('+++ ')) { flush(); file = fileName(line.slice(4)); continue }
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/)
    if (hunk) {
      flush()
      nr = Number(hunk[1])
      left = hunk[2] === undefined ? 1 : Number(hunk[2])
      continue
    }
    if (line.startsWith('diff ')) flush()
  }
  flush()
  return findings
}

/** Parses the entropyCheck options from the config into the options of this module. */
export function entropyOptions(config = {}) {
  const num = (v, d) => (Number.isFinite(v) && v > 0 ? v : d)
  return {
    hexThreshold: num(config.entropyHexThreshold, ENTROPY_DEFAULTS.hexThreshold),
    base64Threshold: num(config.entropyBase64Threshold, ENTROPY_DEFAULTS.base64Threshold),
    minLength: num(config.entropyMinLength, ENTROPY_DEFAULTS.minLength),
    hintLength: num(config.entropyHintLength, ENTROPY_DEFAULTS.hintLength),
  }
}
