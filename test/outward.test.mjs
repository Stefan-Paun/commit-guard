// outwardActions: publishing without `git push`, and new addresses for a remote. No command runs, no network.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, logDecision, DEFAULT_CONFIG } from '../waechter.mjs'
import { validateConfig } from '../setup.mjs'

const dir = mkdtempSync(join(tmpdir(), 'waechter-outward-'))
after(() => rmSync(dir, { recursive: true, force: true }))
execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main'])

const on = { ...DEFAULT_CONFIG, outwardActions: true, trustedRemotePatterns: ['^(https://|git@)github\\.com[:/]example/'] }
const run = (command, config = on) => check({ tool_name: 'Bash', tool_input: { command }, cwd: dir }, config)

const ASKS = [
  ['gh pr create --title "x" --body "y"', 'gh pr create'],
  ['gh pr new --fill', 'gh pr create'],
  ['gh pr -R example/other create --fill', 'example/other'],
  ['gh pr create --title --help', 'gh pr create'],
  ['gh release create v1.0 --notes "text"', 'gh release create'],
  ['gh release create v1.0 --repo=example/other', 'example/other'],
  ['gh gist create notes.md', 'gh gist create'],
  ['gh repo create example/new --public --source=.', 'target: example/new.'],
  ['gh repo edit --visibility public', 'target: the repo of this folder.'],
  ['gh repo edit example/a --visibility=public --accept-visibility-change-consequences', 'example/a'],
  ['npm publish', 'npm publish'],
  ['npm --workspace pkg publish --access public', 'npm publish'],
  ['npm publish ./dist --dry-run=false', './dist'],
  ['npm run build && npm publish', 'npm publish'],
  ['bash -c "gh release create v1"', 'gh release create'],
  ['NODE_ENV=production npm publish', 'npm publish'],
  ['git remote add origin https://example.invalid/x.git', 'https://example.invalid/x.git'],
  ['git remote add -t main -f backup https://example.invalid/x.git', 'git remote add backup'],
  ['git remote set-url --push origin https://example.invalid/x.git', 'git remote set-url origin'],
  ['git remote set-url origin https://github.com/other/x.git', 'github.com/other'],
  ['gh repo edit --visibility public example/a', 'target: example/a.'],
  ['gh repo edit --visibility "$V"', '$V'],
  ['gh repo edit --template --visibility public', 'gh repo edit'],
  ['gh repo create example/a --template example/t --public', 'target: example/a.'],
  ['gh repo create --description "code name" -s . --public example/a', 'target: example/a.'],
  ['GH_REPO=example/other gh pr create --fill', 'target: example/other.'],
  ['gh pr create --body "-Random text"', 'target: the repo of this folder.'],
  ['npm publish --dry-run false', 'npm publish'],
  ['npm publish --dry-run --no-dry-run', 'npm publish'],
  ['npm --scope @a publish', 'npm publish'],
  ['npm --some-option value publish', 'npm publish'],
  ['npm pu', 'npm publish'],
  ['npm publish --auth-type web ./dist', 'target: ./dist.'],
  ['npm.cmd publish', 'npm publish'],
  ['git remote add $ARGS', 'unknown (a variable)'],
  ['git remote $ACTION x https://example.invalid/x.git', 'example.invalid'],
  ['git remote add x https://github.com/example/../other/x', '../other/x'],
  ['git remote add x https://github.com/example/%2E%2e/other/x', 'other/x'],
  ['git remote add origin "https://github.com/example/$NAME"', '$NAME'],
]
for (const [command, text] of ASKS) {
  test(`on: asks: ${command}`, () => {
    const v = run(command)
    assert.equal(v?.decision, 'ask')
    assert.ok(v.reason.includes(text), v.reason)
  })
  test(`off (default): nothing: ${command}`, () => assert.equal(run(command, DEFAULT_CONFIG), undefined))
}

const SILENT = [
  'gh pr list', 'gh pr view 3 --comments', 'gh pr create --help', 'gh release view v1', 'gh gist list', 
  'gh repo create example/new --private', 'gh repo create x --public=false', 'gh repo edit --description "public"', 'gh repo edit --visibility private', 'gh repo view',
  'npm publish --dry-run', 'npm publish --dry-run true', 'npm --silent test', 'npm test', 'npm run publish-docs', 'npm pack', 'npm view publish', 'npm',
  'echo "gh pr create"', 'grep -r "npm publish" docs',
  'git remote -v', 'git remote remove origin', 'git remote get-url origin', 'git remote set-url --delete origin https://example.invalid/x.git',
  'git remote add origin git@github.com:example/x.git', 'git remote set-url origin https://github.com/example/x.git',
]
for (const command of SILENT) test(`on: silent: ${command}`, () => assert.equal(run(command), undefined))

test('without trusted addresses every new remote asks', () => {
  assert.equal(run('git remote add origin git@github.com:example/x.git', { ...on, trustedRemotePatterns: [] })?.decision, 'ask')
})

test('a login in the address is not shown and does not make it trusted', () => {
  const secret = ['not', 'a', 'real', 'one'].join('-')
  const config = { ...on, trustedRemotePatterns: ['github\\.com[:/]example'] }
  const v = run(`git remote add x https://github.com:example${secret}@example.invalid/x.git`, config)
  assert.equal(v?.decision, 'ask')
  assert.ok(!v.reason.includes(secret))
  assert.ok(v.reason.includes('***@example.invalid'))
  assert.equal(run('git remote add x ssh://git@github.com:example@example.invalid/x.git', config)?.decision, 'ask')
  assert.equal(run('git remote add x ssh://git@github.com/example/x.git', config), undefined)
  assert.equal(run(`git remote add x https://me:${secret}@github.com/example/x.git`, config), undefined)
})

test('logins, query values and keys are not shown, wherever they stand', () => {
  const secret = ['not', 'a', 'real', 'one'].join('-')
  const key = ['ghp', 'aB3dE6gH9'.repeat(4)].join('_')
  for (const command of [
    `git remote add x ${secret}@github.com:other/x`,
    `git remote add x http::https://me:${secret}@example.invalid/x`,
    `git remote add x "https://example.invalid/?private_token=${secret}"`,
    `git remote add x https://example.invalid/${key}/x`,
    `git remote add ${key} https://example.invalid/x`,
    `npm publish https://me:${secret}@example.invalid/x.tgz`,
    `gh pr create -R https://me:${secret}@github.com/example/x`,
  ]) {
    const v = run(command)
    assert.equal(v?.decision, 'ask', command)
    assert.ok(!v.reason.includes(secret) && !v.reason.includes(key), v.reason)
  }
})

test('a remote helper is never trusted', () => {
  assert.equal(run('git remote add x "ext::sh -c x github.com/example/"', { ...on, trustedRemotePatterns: ['github\\.com/example/'] })?.decision, 'ask')
})

test('one question names every action of the command', () => {
  const { reason } = run('gh pr create --fill && git remote add x https://example.invalid/x.git && npm publish')
  for (const text of ['gh pr create', 'git remote add x', 'npm publish']) assert.ok(reason.includes(text), reason)
})

test('a harder verdict for the same command wins', () => {
  const blocked = { ...on, publicRepoPatterns: ['example/public'] }
  const v = run('git remote add origin git@github.com:example/public.git && git push --all origin && gh pr create --fill', blocked)
  assert.equal(v?.decision, 'deny')
  assert.equal(v.rule, 'all-mirror')
})

test('audit log: own rule and kind, never the address', () => {
  const config = { ...on, auditDir: join(dir, 'log') }
  logDecision(run('git remote add x https://example.invalid/x.git', config), {}, config)
  logDecision(run('npm publish', config), {}, config)
  const text = readFileSync(join(dir, 'log', 'audit.jsonl'), 'utf8')
  const lines = text.trim().split('\n').map(l => JSON.parse(l))
  assert.deepEqual(lines.map(l => [l.regel, l.befehl]), [['fremdes-remote', 'git remote'], ['veroeffentlichen', 'npm publish']])
  assert.ok(!text.includes('example.invalid'))
})

test('config: both keys are known and their types are checked', () => {
  assert.deepEqual(validateConfig({ outwardActions: true, trustedRemotePatterns: ['x'] }), { errors: [], warnings: [] })
  assert.equal(validateConfig({ outwardActions: 'yes', trustedRemotePatterns: ['('] }).errors.length, 2)
})
