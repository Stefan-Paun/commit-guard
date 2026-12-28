import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  shannon, threshold, wordiness, contextOf, excludedBecause, lineCandidates, scanLines,
  scanEntropyText, scanEntropyDiff, isGeneratedFile, entropyOptions, mask, ENTROPY_DEFAULTS,
} from '../entropy.mjs'
import { SECRET_PATTERNS, ALLOW_MARKS } from '../waechter.mjs'

// All "secret" values are made up at run time by a seeded generator: no key-like literal in this file,
// and the same values on every run.
function prng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const ALPHABETS = { b62: LETTERS, url: LETTERS + '-_', b64: LETTERS + '+/', hex: '0123456789abcdef' }
const make = (rand, alphabet, n) => Array.from({ length: n }, () => alphabet[Math.floor(rand() * alphabet.length)]).join('')

// Realistic places for a secret. `hex` = also used with hex values.
const SECRET_LINES = [
  v => `API_TOKEN=${v}`,
  v => `export SERVICE_SECRET="${v}"`,
  v => `  "client_secret": "${v}",`,
  v => `password: ${v}`,
  v => `Authorization: Bearer ${v}`,
  v => `const apiKey = '${v}'`,
  v => `DB_PASSWORD=${v}`,
  v => `auth_token = "${v}"`,
  v => `session_secret: "${v}"`,
  v => `curl -H "Authorization: Bearer ${v}" https://api.invalid/v1/items`,
  v => `mytool deploy --token ${v}`,
  v => `private_key_id = "${v}"`,
  v => `  "webhookSecret": "${v}",`,
  v => `COOKIE_SECRET=${v}`,
  v => `credentials.accessKey = "${v}";`,
  v => `os.environ.setdefault("APP_KEY", "${v}")`,
  v => `    <password>${v}</password>`,
  v => `  api_key: ${v}`,
  v => `fetch("/hook?token=${v}&user=bot")`,
  v => `SECRET_KEY_BASE = '${v}'`,
  v => `{"refresh_token":"${v}","expires_in":3600}`,
  v => `  signing_secret => '${v}',`,
  v => `$password = "${v}";`,
  v => `PGPASSWORD=${v} psql -h db.internal`,
  v => `encryption_key: "${v}"`,
]

function positiveCorpus() {
  const rand = prng(20261203)
  const kinds = Object.keys(ALPHABETS)
  const lines = []
  for (let i = 0; i < 50; i++) {
    const kind = kinds[i % kinds.length]
    const n = 20 + Math.floor(rand() * 45)
    const value = make(rand, ALPHABETS[kind], n) + (kind === 'b64' && i % 8 === 2 ? '=' : '')
    lines.push({ line: SECRET_LINES[i % SECRET_LINES.length](value), value })
  }
  return lines
}

function negativeCorpus() {
  const rand = prng(42)
  const hex = n => make(rand, ALPHABETS.hex, n)
  const b64 = n => make(rand, ALPHABETS.b64, n)
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]), Buffer.from(b64(60))]).toString('base64')
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(b64(60))]).toString('base64')
  const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`
  return [
    // git hashes and checksums
    `commit ${hex(40)}`,
    `Merge: ${hex(7)} ${hex(7)}`,
    `  "sha": "${hex(40)}",`,
    `git checkout ${hex(40)}`,
    `      - uses: actions/checkout@${hex(40)} # v4`,
    `revision = "${hex(40)}"`,
    `${hex(64)}  release-1.2.3.tar.gz`,
    `checksum = "${hex(64)}"`,
    `  "digest": "sha256:${hex(64)}"`,
    `image: nginx@sha256:${hex(64)}`,
    `ETag: "${hex(32)}"`,
    `Fixes regression from ${hex(12)} and ${hex(40)}.`,
    // integrity values and lockfile lines
    `      "integrity": "sha512-${b64(86)}==",`,
    `  integrity sha1-${b64(27)}=`,
    `      "resolved": "https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz",`,
    `  resolved "https://registry.yarnpkg.com/left-pad/-/left-pad-1.3.0.tgz#${hex(40)}"`,
    `golang.org/x/text v0.3.7 h1:${b64(43)}=`,
    // UUIDs
    `  "id": "${uuid()}",`,
    `request_id=${uuid()}`,
    `INSERT INTO users (id) VALUES ('${uuid()}');`,
    // embedded images
    `  background: url(data:image/png;base64,${png});`,
    `<img alt="logo" src="data:image/jpeg;base64,${jpeg}">`,
    `const ICON = '${png}'`,
    // long words and identifiers
    'supercalifragilisticexpialidocious and antidisestablishmentarianism',
    'export function getUserAccountSettingsHandler(request) {',
    'HTTP_PROXY_CONFIGURATION_FILE=/etc/proxy.conf',
    'class ThisIsAVeryLongIdentifierName extends AbstractBaseRepositoryFactory {}',
    'const handleClick2FactorAuthentication = () => {}',
    '<div class="flex items-center justify-between rounded-lg shadow-md">',
    // paths and URLs
    "import Header from '../../components/HeaderNavigation/index.js'",
    'node /usr/local/lib/node_modules/typescript/lib/tsc.js --build',
    'See https://docs.invalid/api/v1/users/settings/notifications_and_privacy',
    'C:/Program_Files/SomeVendor/ApplicationData/configuration',
    // public keys and certificates
    `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${b64(43)} build@ci`,
    `PUBLIC_KEY="${b64(44)}"`,
    // placeholders and templates
    'API_KEY=your-api-key-goes-here-1234567890',
    'TOKEN=<insert-your-token-from-the-dashboard>',
    `SECRET=${'x'.repeat(32)}`,
    'api_key = "${API_KEY}"',
    'token: "{{ secrets.DEPLOY_TOKEN }}"',
    'password: changeme_changeme_changeme_1234',
    // numbers and versions
    'const big = 123456789012345678901234567890n',
    '"version": "1.2.3-beta.20231105123456",',
    'timestamp=17000000000000000000000000',
  ]
}

const found = line => lineCandidates(line).length > 0

test('shannon entropy against known values', () => {
  assert.equal(shannon(''), 0)
  assert.equal(shannon('aaaaaaaa'), 0)
  assert.equal(shannon('ab'), 1)
  assert.equal(shannon('abcd'), 2)
  assert.equal(shannon('0123456789abcdef'), 4)
  assert.ok(Math.abs(shannon('aab') - 0.9183) < 1e-4)
})

test('threshold is scaled for short strings and separate for hex and base64', () => {
  assert.equal(threshold('g1'.repeat(40)), ENTROPY_DEFAULTS.base64Threshold) // 80 chars: full threshold
  assert.equal(threshold('ab12'.repeat(10)), ENTROPY_DEFAULTS.hexThreshold) // hex, 40 >= 16
  assert.ok(threshold('Ab1'.repeat(7)) < ENTROPY_DEFAULTS.base64Threshold)
  assert.equal(threshold('g1'.repeat(40), { base64Threshold: 5 }), 5)
})

test('context: secret names, hash names, plain assignments', () => {
  assert.equal(contextOf('API_TOKEN='), 'secret')
  assert.equal(contextOf('"client_secret": "'), 'secret')
  assert.equal(contextOf('Authorization: Bearer '), 'secret')
  assert.equal(contextOf('mytool --token '), 'secret')
  assert.equal(contextOf('<password>'), 'secret')
  assert.equal(contextOf('os.environ.setdefault("APP_KEY", "'), 'secret')
  assert.equal(contextOf('"sha": "'), 'hash')
  assert.equal(contextOf('PUBLIC_KEY="'), 'hash')
  assert.equal(contextOf('const value = "'), 'assigned')
  assert.equal(contextOf('see the '), 'assigned')
  assert.equal(contextOf(''), 'none')
})

test('every exclusion rule on its own', () => {
  const rand = prng(7)
  const v = make(rand, ALPHABETS.b62, 40)
  assert.equal(excludedBecause(v, 'TOKEN=', 'secret'), undefined) // the baseline is a finding
  assert.equal(excludedBecause(v.slice(0, 19), 'TOKEN=', 'secret'), 'short')
  assert.equal(excludedBecause('sha512-' + v, '', 'none'), 'integrity')
  assert.equal(excludedBecause('123e4567-e89b-42d3-a456-426614174000', 'TOKEN=', 'secret'), 'uuid')
  assert.equal(excludedBecause(v, 'src="data:image/png;base64,', 'none'), 'data-url')
  assert.equal(excludedBecause('iVBORw0KGgo' + v, 'TOKEN=', 'secret'), 'data-url')
  assert.equal(excludedBecause('AAAAC3' + v, 'ssh-ed25519 ', 'assigned'), 'public-key')
  assert.equal(excludedBecause('your-token-' + v, 'TOKEN=', 'secret'), 'placeholder')
  assert.equal(excludedBecause(v.slice(0, 20) + 'xxx', 'TOKEN=', 'secret'), 'placeholder')
  assert.equal(excludedBecause(v, '"sha": "', 'hash'), 'hash')
  const h = make(rand, ALPHABETS.hex, 40)
  assert.equal(excludedBecause(h, 'commit ', 'assigned'), 'hash') // hex without a secret name
  assert.equal(excludedBecause(h, 'TOKEN=', 'secret'), undefined)
  assert.equal(excludedBecause('12345678901234567890123', 'TOKEN=', 'secret'), 'number')
  assert.equal(excludedBecause('getUserAccountSettingsHandler', 'TOKEN=', 'secret'), 'word-like')
  assert.equal(excludedBecause('handleClick2FactorAuthentication', 'TOKEN=', 'secret'), 'word-like')
  assert.equal(excludedBecause('aB3' + 'q'.repeat(6) + v.slice(0, 15), 'TOKEN=', 'secret'), 'repetition')
  assert.equal(excludedBecause('aB3' + 'xY'.repeat(5) + v.slice(0, 15), 'TOKEN=', 'secret'), 'repetition')
  assert.equal(excludedBecause('aB1cD2eF3gH4iJ5kL6mN7oP8', 'TOKEN=', 'secret'), undefined)
  assert.equal(excludedBecause('a1b2a1b2c3a1b2c3a1b2c3d4', 'TOKEN=', 'secret'), 'low-entropy')
  assert.equal(excludedBecause(v.slice(0, 24), 'see ', 'none'), 'no-context')
  assert.equal(excludedBecause(v, 'see ', 'none'), undefined) // long enough for a hint
})

test('wordiness separates identifiers from random strings', () => {
  assert.ok(wordiness('getUserAccountSettingsHandler') > 0.9)
  assert.ok(wordiness('node_modules/typescript/lib') > 0.8)
  assert.ok(wordiness(make(prng(3), ALPHABETS.b62, 64)) < ENTROPY_DEFAULTS.wordiness)
})

test('generated files are excluded by name', () => {
  for (const f of ['package-lock.json', 'web/yarn.lock', 'pnpm-lock.yaml', 'go.sum', 'Cargo.lock', 'dist/app.min.js', 'x/y.min.css', 'app.js.map', 'SHA256SUMS', 'sub\\poetry.lock'])
    assert.ok(isGeneratedFile(f), f)
  for (const f of ['src/config.js', '.env.example', 'lock.md', 'README.md']) assert.ok(!isGeneratedFile(f), f)
})

test('corpus: at least 90 % found, at most 2 false alarms', t => {
  const pos = positiveCorpus()
  const neg = negativeCorpus()
  assert.ok(pos.length >= 40 && neg.length >= 40, `${pos.length} / ${neg.length}`)
  // invented values must not look like any real key format
  for (const { value } of pos) for (const [kind, re] of SECRET_PATTERNS) assert.ok(!re.test(value), `${kind}: ${mask(value)}`)
  const hits = pos.filter(p => found(p.line)).length
  const alarms = neg.filter(found)
  const rate = Math.round(100 * hits / pos.length)
  t.diagnostic(`Korpus: ${hits}/${pos.length} gefunden (${rate} %), ${alarms.length}/${neg.length} Fehlalarme`)
  assert.ok(hits / pos.length >= 0.9, `only ${hits}/${pos.length} found`)
  for (const a of alarms) t.diagnostic(`Fehlalarm in Zeile ${neg.indexOf(a) + 1} des Negativ-Korpus`)
  assert.ok(alarms.length <= 2, `false alarms: ${alarms.length}`)
  // found secrets in the corpus are strong findings (after a secret name), not just hints
  const strong = pos.filter(p => lineCandidates(p.line).some(c => c.strong)).length
  assert.ok(strong / pos.length >= 0.9)
})

test('the value never appears in a finding, only 4 characters and the length', () => {
  const { line, value } = positiveCorpus()[0]
  const [f] = scanEntropyText(`a\n${line}`)
  assert.deepEqual(Object.keys(f).sort(), ['line', 'masked', 'strong'])
  assert.equal(f.line, 2)
  assert.equal(f.masked, `${value.slice(0, 4)}… (${value.length} characters)`)
  assert.ok(!JSON.stringify(f).includes(value.slice(4)))
})

test('hash words count only as whole parts of a name', () => {
  const v = make(prng(21), ALPHABETS.b62, 32)
  const strong = name => scanEntropyText(`${name}="${v}"`).filter(f => f.strong).length
  for (const name of ['SHARED_SECRET', 'SHAREPOINT_CLIENT_SECRET', 'sharedAccessKey', 'SharedAccessKey', 'HASHICORP_TOKEN', 'hashicorp.token', 'SHADOW_TOKEN', 'COMMITTEE_KEY', 'publicationToken'])
    assert.equal(strong(name), 1, name)
  for (const name of ['password_hash', 'passwordHash', 'PASSWORD_HASHES', 'tokenSha256', 'TOKEN_SHA256', 'SHA256Key', 'commit_sha', 'gitCommitKey', 'token.digest', 'key-fingerprint', 'cookie_checksum',
    'PUBLIC_KEY', 'publicKey', 'publickey', 'STRIPE_PUBLISHABLE_KEY', 'commithash', 'keyhash', 'keysha256sums'])
    assert.deepEqual(scanEntropyText(`${name}="${v}"`), [], name)
})

test('PEM blocks and allow marks are skipped', () => {
  const rand = prng(11)
  const body = Array.from({ length: 5 }, () => make(rand, ALPHABETS.b64, 64))
  const cert = ['-----BEGIN CERTIFICATE-----', ...body, '-----END CERTIFICATE-----'].join('\n')
  assert.deepEqual(scanEntropyText(cert), [])
  const after = `${cert}\nTOKEN=${make(rand, ALPHABETS.b62, 30)}`
  assert.equal(scanEntropyText(after).length, 1)
  const marked = `TOKEN=${make(rand, ALPHABETS.b62, 30)} # waechter:erlaubt`
  assert.equal(scanEntropyText(marked, { allowMarks: ALLOW_MARKS }).length, 0)
  assert.equal(scanEntropyText(marked).length, 1)
})

test('a PEM block that ends on its own line, or is only mentioned, does not hide what follows', () => {
  const rand = prng(12)
  const v = make(rand, ALPHABETS.b62, 32)
  const body = Array.from({ length: 3 }, () => make(rand, ALPHABETS.b64, 64))
  const [begin, end] = ['-----BEGIN CERTIFICATE-----', '-----END CERTIFICATE-----']
  const secret = `CLIENT_SECRET="${v}"`
  const lines = text => scanEntropyText(text).map(f => f.line)
  // one-line block with escaped line breaks, as in .env and JSON
  const oneLine = `CERT="${[begin, ...body, end].join('\\n')}\\n"`
  assert.deepEqual(lines(oneLine), [])
  assert.deepEqual(lines(`${oneLine}\n${secret}`), [2])
  assert.deepEqual(lines(`{${oneLine}, ${secret}}`), [1], 'on the same line')
  assert.deepEqual(lines(`${secret} ${oneLine}`), [1], 'before it')
  // code that only mentions the marker
  assert.deepEqual(lines(`if (s.startsWith('${begin}')) ok()\nconst apiKey = "${v}"`), [2])
  assert.deepEqual(lines(`if (s.includes('${begin}')) use("${v}", 'token')`), [1])
  // a block that is cut off, and one with the end marker in the middle of a line
  assert.deepEqual(lines(`${begin}\n${body[0]}\n${secret}`), [3])
  assert.deepEqual(lines(`${begin}\n${body[0]}\n${body[1]}${end} ${secret}`), [3])
  // still skipped: quoted, indented, commented and concatenated blocks, header lines, PGP checksum
  const still = [
    [begin, ...body, end],
    ['  cert: |', ...[begin, ...body, end].map(l => `    ${l}`)],
    [begin, ...body, end].map(l => `# ${l}`),
    [`const c = '${begin}\\n' +`, ...body.map(l => `  '${l}\\n' +`), `  '${end}'`],
    [`"${begin}",`, ...body.map(l => `"${l}",`), `"${end}"`],
    [begin.replace('CERTIFICATE', 'PGP PUBLIC KEY BLOCK'), 'Version: GnuPG v2', '', ...body, '=aB3d', end.replace('CERTIFICATE', 'PGP PUBLIC KEY BLOCK')],
    [`CERT="${begin}\\n${body[0]}`, body[1], `${end}"`],
  ]
  for (const block of still) {
    assert.deepEqual(lines(block.join('\n')), [], block[0])
    assert.deepEqual(lines([...block, secret].join('\n')), [block.length + 1], block[0])
    assert.deepEqual(lines([...block, secret].join('\r\n')), [block.length + 1], 'CRLF')
  }
})

test('diff: added lines only, line numbers from the hunk, generated files skipped', () => {
  const rand = prng(5)
  const a = make(rand, ALPHABETS.b62, 32)
  const b = make(rand, ALPHABETS.b62, 32)
  const diff = [
    'diff --git a/src/conf.js b/src/conf.js',
    '--- a/src/conf.js',
    '+++ b/src/conf.js',
    '@@ -10,0 +11,2 @@',
    '+const x = 1',
    `+const token = "${a}"`,
    `-const old_token = "${b}"`,
    'diff --git a/package-lock.json b/package-lock.json',
    '--- a/package-lock.json',
    '+++ b/package-lock.json',
    '@@ -1,0 +1 @@',
    `+  "token": "${b}"`,
  ].join('\n')
  assert.deepEqual(scanEntropyDiff(diff), [{ file: 'src/conf.js', strong: true, line: 12, masked: mask(a) }])
  assert.equal(scanEntropyDiff(diff, { ignore: () => false }).length, 2)
})

test('options from the config', () => {
  assert.deepEqual(entropyOptions({}), {
    hexThreshold: 3, base64Threshold: 4.8, minLength: 20, hintLength: 32,
  })
  const o = entropyOptions({ entropyHexThreshold: 3.5, entropyBase64Threshold: 'x', entropyMinLength: 30, entropyHintLength: -1 })
  assert.equal(o.hexThreshold, 3.5)
  assert.equal(o.base64Threshold, 4.8)
  assert.equal(o.minLength, 30)
  assert.equal(o.hintLength, 32)
  const v = make(prng(9), ALPHABETS.b62, 25)
  assert.equal(lineCandidates(`TOKEN=${v}`, o).length, 0) // shorter than minLength 30
  assert.equal(lineCandidates(`TOKEN=${v}`, { base64Threshold: 6 }).length, 0) // threshold too high
})

test('a large diff stays fast', () => {
  const rand = prng(99)
  const lines = ['+++ b/big.js', '@@ -0,0 +1,20001 @@']
  for (let i = 0; i < 20000; i++) {
    lines.push(i % 3 ? `+  const value${i} = computeSomething(${i}, "${make(rand, ALPHABETS.b62, 12)}")` : `+  // ${hex40(rand)} ${'word '.repeat(10)}`)
  }
  lines.push(`+SECRET=${make(rand, ALPHABETS.b62, 40)}`)
  const start = performance.now()
  const findings = scanEntropyDiff(lines.join('\n'))
  const ms = performance.now() - start
  assert.equal(findings.length, 1)
  assert.ok(ms < 2000, `${ms.toFixed(0)} ms`)
})
const hex40 = rand => make(rand, ALPHABETS.hex, 40)

test('scanLines takes [line, text] pairs', () => {
  const v = make(prng(13), ALPHABETS.url, 36)
  assert.deepEqual(scanLines([[7, `api_key: ${v}`]]), [{ strong: true, line: 7, masked: mask(v) }])
})

test('long lines stay linear (no backtracking on spaces, bounded context)', () => {
  const rand = prng(17)
  const spaces = 'x' + ' '.repeat(4000) + '| ' + Array.from({ length: 40 }, () => make(rand, ALPHABETS.b62, 24)).join(' ')
  const commas = Array.from({ length: 8000 }, () => make(rand, ALPHABETS.b62, 21)).join(',')
  const start = performance.now()
  scanEntropyText(spaces)
  scanEntropyText(commas)
  const ms = performance.now() - start
  assert.ok(ms < 2000, `${ms.toFixed(0)} ms`)
})

test('diff: added content that looks like a +++ header stays content', () => {
  const v = make(prng(19), ALPHABETS.b62, 40)
  const diff = ['+++ b/src/a.js', '@@ -0,0 +1,3 @@', '+x', '+++ dist/x.lock', `+const apiToken = "${v}"`].join('\n')
  assert.deepEqual(scanEntropyDiff(diff), [{ file: 'src/a.js', strong: true, line: 3, masked: mask(v) }])
})

test('diff: quoted and tab-terminated file names', () => {
  const v = make(prng(23), ALPHABETS.b62, 40)
  const body = ['@@ -0,0 +1 @@', `+token: "${v}"`]
  assert.deepEqual(scanEntropyDiff(['+++ b/my dir/yarn.lock\t', ...body].join('\n')), [])
  assert.deepEqual(scanEntropyDiff(['+++ "b/\\303\\244.lock"', ...body].join('\n')), [])
  assert.equal(scanEntropyDiff(['+++ "b/\\303\\244.js"', ...body].join('\n'))[0].file, 'ä.js')
})
