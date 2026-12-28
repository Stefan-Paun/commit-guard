// What the check looks at must be what git acts on: all staged files, the real push target, the real directory.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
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
  g(dir, 'config', 'user.name', 't'); g(dir, 'config', 'user.email', 't@users.noreply.github.com')
  g(dir, 'config', 'commit.gpgsign', 'false'); g(dir, 'config', 'tag.gpgsign', 'false')
  g(dir, 'config', 'core.excludesFile', join(root, 'none')) // the ignore list of the developer must not hide files here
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
test('skipScanPaths: a leading slash or an unusable entry never switches the scan off', () => {
  const d = mk(PUBLIC)
  stage(d, 'top.txt', 'key ' + fakeKey)
  for (const glob of ['/dist/**', '../x/**', '', '  ', '/', '//']) {
    assert.equal(decision('git commit -m x', d, skip(glob)), 'deny', JSON.stringify(glob))
    assert.equal(decision('cd sub && git commit -m x', d, skip(glob)), 'deny', JSON.stringify(glob))
  }
  const e = mk(PUBLIC)
  stage(e, 'dist/x.js', 'key ' + fakeKey)
  assert.equal(run('git commit -m x', e, skip('/dist/**')), undefined, 'a leading slash means the top of the repo, like in .gitignore')
})
test('a diff that git cannot produce asks, and findings from the readable part still count', () => {
  const d = mk(PUBLIC)
  assert.equal(run('git commit -m x', d), undefined)
  const outside = `git commit -m x ${join(root, 'outside.txt')}` // git: "is outside repository"
  assert.equal(decision(outside, d), 'ask')
  assert.match(run(outside, d).reason, /could not read the diff/)
  stage(d, 'top.txt', 'key ' + fakeKey)
  assert.equal(decision(outside, d), 'deny')
  writeFileSync(join(d, '.git', 'index'), 'broken')
  assert.equal(decision('git commit -m x', d), 'ask')
})
test('first commit with -a and with paths does not count as unreadable', () => {
  const d = join(root, String(++counter))
  mkdirSync(d)
  g(d, 'init', '-q', '-b', 'main')
  g(d, 'remote', 'add', 'origin', PRIVATE)
  stage(d, 'a.txt', 'fine')
  for (const cmd of ['git commit -m x', 'git commit -am x', 'git commit -m x a.txt']) assert.equal(run(cmd, d, skip('**/*.min.js')), undefined, cmd)
})

// ---- push: the remote git would really use
test('push without a remote follows pushRemote, pushDefault and the branch remote', () => {
  const d = mk(PRIVATE)
  g(d, 'remote', 'add', 'pub', PUBLIC)
  g(d, 'remote', 'add', 'costly', 'git@github.com:example/costly.git')
  assert.equal(run('git push --all', d), undefined, 'origin is private')
  const settings = [['branch.main.remote', 'pub'], ['remote.pushDefault', 'pub'], ['branch.main.pushRemote', 'pub']]
  for (const [key, value] of settings) {
    g(d, 'config', key, value)
    assert.equal(decision('git push --all', d), 'deny', key)
    g(d, 'config', '--unset', key)
    assert.equal(decision(`git -c ${key}=${value} push --all`, d), 'deny', `-c ${key}`)
  }
  // order: branch.*.pushRemote beats remote.pushDefault beats branch.*.remote
  g(d, 'config', 'branch.main.remote', 'pub')
  g(d, 'config', 'remote.pushDefault', 'costly')
  assert.equal(decision('git push --all', d), 'ask')
  g(d, 'config', 'branch.main.pushRemote', 'origin')
  assert.equal(run('git push --all', d), undefined)
  // a tag with the name of the branch does not confuse the lookup
  g(d, 'update-ref', 'refs/tags/main', 'HEAD')
  assert.equal(run('git push --all', d), undefined)
  // the remote belongs to the current branch
  g(d, 'config', '--unset', 'remote.pushDefault')
  g(d, 'config', 'branch.old.remote', 'pub')
  g(d, 'checkout', '-q', 'old')
  assert.match(run('git push', d)?.reason ?? '', /blocked list/)
})
test('push without a remote uses the only remote even if it is not called origin', () => {
  const d = mk(PUBLIC)
  g(d, 'remote', 'rename', 'origin', 'upstream')
  assert.equal(decision('git push --all', d), 'deny')
})
test('push counts every pushurl, also for origin', () => {
  const d = mk(PRIVATE)
  g(d, 'remote', 'set-url', '--push', 'origin', PRIVATE)
  assert.equal(run('git push --all origin', d), undefined)
  g(d, 'remote', 'set-url', '--add', '--push', 'origin', PUBLIC)
  for (const cmd of ['git push --all origin', 'git push --all', 'git push origin old']) assert.equal(decision(cmd, d), 'deny', cmd)
})

test('push honours remote.<name>.mirror and remote.<name>.push of the target', () => {
  const d = mk(PUBLIC)
  g(d, 'remote', 'add', 'backup', PRIVATE)
  assert.equal(run('git push', d), undefined)
  g(d, 'config', 'remote.origin.mirror', 'yes')
  assert.match(run('git push', d)?.reason ?? '', /mirror/)
  g(d, 'config', 'remote.origin.mirror', 'false')
  assert.equal(run('git push', d), undefined)
  assert.match(run('git -c remote.origin.mirror=true push', d)?.reason ?? '', /mirror/)
  for (const [value, reason] of [['refs/heads/*:refs/heads/*', /wildcard/], ['refs/heads/old', /blocked list/], ['main:old', /blocked list/]]) {
    g(d, 'config', 'remote.origin.push', value)
    for (const cmd of ['git push', 'git push origin']) assert.match(run(cmd, d)?.reason ?? '', reason, `${value}: ${cmd}`)
    for (const cmd of ['git push origin main', 'git push --tags', 'git push backup']) assert.equal(run(cmd, d), undefined, `${value}: ${cmd}`) // git ignores the setting here
  }
  g(d, 'config', 'remote.origin.push', 'main')
  g(d, 'config', '--add', 'remote.origin.push', '+main')
  assert.equal(run('git push', d), undefined)
  assert.match(run('git push', d, { ...cfg, blockForcePush: true })?.reason ?? '', /force push/)
})

test('push of a branch that has the name of a folder', () => {
  const d = mk(PUBLIC)
  stage(d, 'docs/a.md', 'x')
  g(d, 'commit', '-q', '-m', 'docs')
  g(d, 'branch', 'docs')
  assert.equal(run('git push origin docs', d), undefined)
  g(d, 'checkout', '-q', 'docs')
  g(d, 'commit', '-q', '--allow-empty', '-m', 'x', '--author=T <private@example.test>')
  assert.equal(decision('git push origin docs', d), 'deny')
})
test('push: remote.<name>.push also decides where a branch without a destination goes', () => {
  const d = mk(PUBLIC)
  g(d, 'config', 'remote.origin.push', 'refs/heads/main:refs/heads/old')
  for (const cmd of ['git push origin main', 'git push origin refs/heads/main', 'git push origin gh-pages:x main']) assert.match(run(cmd, d)?.reason ?? '', /blocked list/, cmd)
  for (const cmd of ['git push origin main:main', 'git push origin +main', 'git push origin HEAD', `git push ${PUBLIC} main`]) assert.equal(run(cmd, d), undefined, `${cmd}: git ignores the setting here`)
  g(d, 'config', 'remote.origin.push', '+refs/heads/*:refs/heads/x/*')
  assert.equal(run('git push origin main', d), undefined)
  assert.match(run('git push origin main', d, { ...cfg, blockForcePush: true })?.reason ?? '', /force push/)
  assert.match(run('git push origin main', d, { ...cfg, blockedBranches: ['x/main'] })?.reason ?? '', /blocked list/)
  g(d, 'update-ref', 'refs/tags/v1', 'HEAD')
  assert.equal(run('git push origin tag v1', d, { ...cfg, blockForcePush: true }), undefined, 'a tag is no branch')
  // a rule for another branch: push.default decides
  g(d, 'config', 'remote.origin.push', 'refs/heads/other:refs/heads/a')
  g(d, 'config', 'push.default', 'upstream')
  g(d, 'config', 'branch.main.merge', 'refs/heads/old')
  assert.match(run('git push origin main', d)?.reason ?? '', /blocked list/)
})
test('push to a remote whose name contains a slash', () => {
  const d = mk(PRIVATE)
  g(d, 'remote', 'add', 'team/pub', PUBLIC)
  assert.equal(decision('git push --all team/pub', d), 'deny')
  assert.equal(run('git push --all', d), undefined)
  g(d, 'config', 'remote.pushDefault', 'team/pub')
  assert.equal(decision('git push --all', d), 'deny')
})

test('push: ":" and push.default=matching upload every branch both sides have, not just the current one', () => {
  const d = mk(PUBLIC)
  for (const cmd of ['git push origin :', 'git push origin +:', 'git push origin main :', 'git -c push.default=matching push']) {
    const v = run(cmd, d)
    assert.equal(v?.decision, 'deny', cmd)
    assert.match(v.reason, /name the branch/, cmd)
  }
  assert.match(run('git push origin :old', d)?.reason ?? '', /blocked list/)
  assert.equal(run('git push origin :main', d), undefined, 'deleting an ordinary branch')
  g(d, 'config', 'push.default', 'matching')
  for (const cmd of ['git push', 'git push origin']) assert.equal(decision(cmd, d), 'deny', cmd)
  for (const cmd of ['git push origin main', 'git push --tags', 'git -c push.default=current push']) assert.equal(run(cmd, d), undefined, `${cmd}: git ignores matching here`)
  g(d, 'config', 'remote.origin.push', 'main') // beats push.default
  assert.equal(run('git push', d), undefined)
  g(d, 'config', 'remote.origin.push', ':')
  assert.equal(decision('git push', d), 'deny')
  const priv = mk(PRIVATE)
  assert.equal(run('git push origin :', priv), undefined)
})
test('push.default=upstream: the branch that git writes to is checked', () => {
  for (const value of ['upstream', 'tracking']) {
    const d = mk(PUBLIC)
    g(d, 'config', 'push.default', value)
    assert.equal(run('git push', d), undefined, 'no upstream: git refuses by itself')
    g(d, 'config', 'branch.main.merge', 'refs/heads/main')
    assert.equal(run('git push', d), undefined)
    g(d, 'config', 'branch.main.merge', 'refs/heads/old')
    for (const cmd of ['git push', 'git push origin', 'git push origin main', 'git push origin refs/heads/main']) assert.match(run(cmd, d)?.reason ?? '', /blocked list/, `${value}: ${cmd}`)
    assert.equal(run('git push origin main:main', d), undefined, 'the target is given')
    assert.equal(run('git -c push.default=simple push origin main', d), undefined)
    g(d, 'update-ref', 'refs/tags/main', 'HEAD') // a tag of the same name does not confuse the lookup
    assert.match(run('git push', d)?.reason ?? '', /blocked list/)
  }
})

test('push: commits that only another remote has are still checked for their address', () => {
  const d = mk(PUBLIC)
  const oid = () => execFileSync('git', ['-C', d, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const clean = oid()
  g(d, 'remote', 'add', 'backup', PRIVATE)
  g(d, 'commit', '-q', '--allow-empty', '-m', 'x', '--author=T <private@example.test>')
  g(d, 'update-ref', 'refs/remotes/origin/main', clean)
  assert.equal(decision('git push origin main', d), 'deny', 'on no remote yet')
  g(d, 'update-ref', 'refs/remotes/backup/main', oid()) // as after `git push backup main`
  const v = run('git push origin main', d)
  assert.equal(v?.decision, 'ask', 'could also be fetched commits of other people')
  assert.match(v.reason, /private@example\.test/)
  assert.equal(decision('git push', d), 'ask')
  assert.equal(run('git push backup main', d), undefined, 'nothing new for the target')
  // already on another public remote: nothing new becomes public
  g(d, 'remote', 'set-url', 'backup', PUBLIC)
  assert.equal(run('git push origin main', d), undefined)
  g(d, 'remote', 'set-url', 'backup', PRIVATE)
  // already on the target
  g(d, 'update-ref', 'refs/remotes/origin/main', oid())
  assert.equal(run('git push origin main', d), undefined)
  // one more commit that is on no remote: deny again
  g(d, 'commit', '-q', '--allow-empty', '-m', 'y', '--author=T <other@example.test>')
  assert.equal(decision('git push origin main', d), 'deny')
})

// An annotated tag carries an address of its own, the tagger's.
const tag = (dir, name, email, ...a) => g(dir, '-c', `user.email=${email}`, ...a, 'tag', '-a', '-f', '-m', name, name)
test('push: a tag whose tagger address does not match is denied when the command names it', () => {
  const d = mk(PUBLIC)
  g(d, 'update-ref', 'refs/tags/light', 'HEAD')
  tag(d, 'good', 't@users.noreply.github.com')
  tag(d, 'v1', 'private@example.test')
  const oid = execFileSync('git', ['-C', d, 'rev-parse', 'v1'], { encoding: 'utf8' }).trim()
  for (const cmd of ['git push origin v1', 'git push origin tag v1', 'git push origin refs/tags/v1', 'git push origin main v1', 'git push origin v1:refs/tags/x', `git push origin ${oid}:refs/tags/x`]) {
    const v = run(cmd, d)
    assert.equal(v?.decision, 'deny', cmd)
    assert.match(v.reason, /tagger address.*private@example\.test/, cmd)
  }
  for (const cmd of ['git push origin main', 'git push', 'git push origin light', 'git push origin good', 'git push origin :v1', 'git push origin v1~0:refs/heads/x']) assert.equal(run(cmd, d), undefined, cmd)
  // re-tagging the tag instead of its commit keeps the old one inside, and it goes out too
  g(d, 'tag', '-a', '-m', 'v2', 'v2', 'v1')
  assert.equal(decision('git push origin v2', d), 'deny')
  assert.equal(run('git push origin v1', mk(PRIVATE)), undefined)
})
test('push: --tags and --follow-tags ask about own tags that do not match, the remote may have them already', () => {
  const d = mk(PUBLIC)
  const all = ['git push --tags', 'git push origin main --tags', 'git push --follow-tags', 'git push --follow-tags origin main', 'git -c push.followTags=true push', 'git config push.followTags true && git push']
  tag(d, 'good', 't@users.noreply.github.com')
  for (const cmd of all) assert.equal(run(cmd, d), undefined, cmd)
  tag(d, 'v1', 'private@example.test')
  for (const cmd of all) {
    const v = run(cmd, d)
    assert.equal(v?.decision, 'ask', cmd)
    assert.match(v.reason, /tagger address of v1 \(private@example\.test\).*already/, cmd)
  }
  g(d, 'config', 'push.followTags', 'true')
  assert.equal(decision('git push', d), 'ask')
  assert.equal(run('git push --no-follow-tags', d), undefined)
  assert.equal(decision('git push --follow-tags origin main~0:refs/heads/x', d), 'ask')
  g(d, 'checkout', '-q', '--orphan', 'other')
  g(d, 'commit', '-q', '-m', 'other')
  assert.equal(run('git push origin other', d), undefined, 'git adds only tags on the commits it pushes')
  tag(d, 'v1', 't@users.noreply.github.com')
  tag(d, 'in', 'private@example.test')
  g(d, 'tag', '-a', '-f', '-m', 'in', 'in', 'in')
  assert.equal(decision('git push --tags', d), 'ask', 'a tag inside a tag')
  writeFileSync(join(d, '.git', 'refs', 'tags', 'broken'), 'd'.repeat(40) + '\n')
  assert.match(run('git push --tags', d)?.reason ?? '', /could not read the (commits|tags)/, 'a tag that points nowhere')
})
test('push: tags that somebody else made', () => {
  const d = mk(PUBLIC)
  tag(d, 'theirs', 'maintainer@example.test', '-c', 'user.name=Someone Else')
  assert.equal(decision('git push origin theirs', d), 'ask', 'for example the upstream of a fork')
  for (const cmd of ['git push --tags', 'git push --follow-tags', 'git push']) assert.equal(run(cmd, d), undefined, cmd)
  const own = { ...cfg, privateEmailPatterns: ['maintainer@example\\.test'] } // listed as private: then it is an own address
  assert.equal(decision('git push origin theirs', d, own), 'deny')
  assert.equal(decision('git push --tags', d, own), 'ask')
})

// ---- a directory that does not exist yet when the hook runs
test('commit/push in a directory that does not exist yet is unclear, not allowed', () => {
  const d = mk(PUBLIC)
  const priv = mk(PRIVATE)
  stage(d, 'k.txt', 'key ' + fakeKey)
  const commands = [
    'mkdir -p new && cd new && git commit -m x',
    'cd typo; git push origin old',
    'git worktree add ../wt old && cd ../wt && git push origin old',
    'git worktree add ../wt old && git -C ../wt push origin old',
    'git --git-dir=../wt/.git push origin old',
    'GIT_DIR=../wt/.git git commit -m x',
    'git --work-tree=../wt commit -m x',
  ]
  for (const c of commands) {
    const v = run(c, d)
    assert.equal(v?.decision, 'deny', c)
    if (!c.includes('work-tree')) assert.match(v.reason, /does not exist yet.*own command/, c)
    assert.equal(decision(c, priv), 'ask', c)
  }
  assert.equal(run('mkdir -p new && cd new && ls', d), undefined, 'only commit and push matter')
  assert.equal(run('cd sub && git push origin main', d), undefined)
})

test('commit/push after a cd that cannot work is unclear: the shell stays in the repo', () => {
  const d = mk(PUBLIC)
  writeFileSync(join(d, 'file.txt'), 'x\n')
  const targets = ['file.txt']
  if (process.platform !== 'win32' && process.getuid() !== 0) { // no permission to enter; Windows and root have none of this
    mkdirSync(join(d, 'locked'), { mode: 0 })
    targets.push('locked')
  }
  for (const target of targets) {
    for (const cmd of [`cd ${target}; git push --all origin`, `cd ${target}\ngit push origin old`, `cd ${target}; git commit -m x`, `git -C ${target} push origin old`]) {
      const v = run(cmd, d)
      assert.equal(v?.decision, 'deny', cmd)
      assert.match(v.reason, /cannot be entered/, cmd)
    }
  }
  assert.equal(run('cd file.txt; git status', d), undefined)
})
test('commit/push in a repo that git cannot read for the hook asks, unlike a folder without a repo', () => {
  const d = mk(PUBLIC)
  rmSync(join(d, '.git', 'HEAD')) // stands for a wrong owner or missing rights, too
  for (const cmd of ['git push --all origin', 'cd sub && git commit -m x', `GIT_DIR='${join(d, '.git')}' git push`]) {
    const v = run(cmd, d)
    assert.equal(v?.decision, 'ask', cmd)
    assert.match(v.reason, /cannot read the repository/, cmd)
  }
  assert.equal(run('git status', d), undefined)
})
test('commit/push in a repo that git init or git clone creates in the same command asks', () => {
  const none = mkdtempSync(join(tmpdir(), 'waechter-none-')) // an ordinary folder outside of any repo
  for (const cmd of ['git init && git add -A && git commit -m x', `git init -q .\ngit remote add origin ${PUBLIC}\ngit push -u origin main`, 'git clone https://host.invalid/x.git . && git push --all']) {
    const v = run(cmd, none)
    assert.equal(v?.decision, 'ask', cmd)
    assert.match(v.reason, /does not exist yet.*own command/, cmd)
  }
  assert.equal(run('git init && npm install', none), undefined)
  assert.equal(run('git commit -m x', none), undefined, 'git refuses by itself')
  assert.equal(run('git init && git push origin main', mk(PUBLIC)), undefined, 'the repo is there already')
})

// ---- content that git treats as binary is still content
test('commit: keys in files git calls binary are found (-diff, NUL byte, UTF-16)', () => {
  const utf16be = s => Buffer.from(s, 'utf16le').swap16()
  const line = `first\nkey=${fakeKey}\nlast\n`
  const cases = {
    'NUL byte at the end': `${line}\0`,
    'NUL right after the key': `a\0${fakeKey}\0B`,
    'UTF-16 LE': Buffer.from('\ufeff' + line, 'utf16le'),
    'UTF-16 BE': utf16be('\ufeff' + line),
    'UTF-16 LE without line break': Buffer.from(fakeKey, 'utf16le'),
  }
  for (const [name, content] of Object.entries(cases)) {
    const d = mk(PUBLIC)
    writeFileSync(join(d, 'x.txt'), content)
    g(d, 'add', 'x.txt')
    const v = run('git commit -m x', d)
    assert.equal(v?.decision, 'deny', name)
    assert.match(v.reason, /AWS access key in x\.txt/, name)
  }
  const d = mk(PUBLIC)
  stage(d, '.gitattributes', '*.lock -diff')
  stage(d, 'x.lock', 'fine')
  g(d, 'commit', '-q', '-m', 'lock')
  writeFileSync(join(d, 'x.lock'), 'key ' + fakeKey)
  assert.equal(decision('git commit -am x', d), 'deny', '-a')
  g(d, 'add', 'x.lock')
  assert.equal(decision('git commit -m x', d), 'deny', 'staged')
})
test('commit: an ordinary binary file passes, one over the limit asks', () => {
  const d = mk(PUBLIC)
  const bytes = Buffer.alloc(2_000_000)
  for (let i = 0, x = 1; i < bytes.length; i++) { x = (x * 48271) % 2147483647; bytes[i] = x >> 8 }
  writeFileSync(join(d, 'photo.bin'), bytes)
  g(d, 'add', 'photo.bin')
  assert.equal(run('git commit -m x', d, { ...cfg, entropyCheck: 'warnen' }), undefined)
  assert.match(run('git commit -m x', d, { ...cfg, maxDiffMegabytes: 1 })?.reason ?? '', /too large/)
  assert.equal(run('git commit -m x', d, { ...skip('**/*.bin'), maxDiffMegabytes: 1 }), undefined)
})

// ---- commit: paths the shell or git expands later
const editedKey = () => { // a.js is tracked and clean in the index, the key is only in the working tree
  const d = mk(PUBLIC)
  for (const f of ['src/a.js', 'src/b.js']) stage(d, f, 'fine')
  g(d, 'commit', '-q', '-m', 'src')
  writeFileSync(join(d, 'src/a.js'), `key ${fakeKey}\n`)
  return d
}
test('commit/push with {a,b} or {1..3} is unclear, because only the shell knows the names', () => {
  const d = editedKey()
  assert.equal(decision('git commit -m x src/a.js', d), 'deny')
  for (const cmd of ['git commit -m x src/{a,b}.js', 'git commit -m x -- src/{a,b{1..3}}.js', 'git commit -m x src/{a..c}.js', 'git push origin {old,main}']) {
    const v = run(cmd, d)
    assert.equal(v?.decision, 'deny', cmd)
    assert.match(v.reason, /braces/, cmd)
  }
  assert.equal(decision('git commit -m x src/{a,b}.js', mk(PRIVATE)), 'ask')
  for (const cmd of ['git commit -m "use {a,b}"', 'git commit -m "fix {1..3}" src/b.js', 'git push origin HEAD@{0}:main']) assert.equal(run(cmd, d), undefined, cmd)
})
test('commit --pathspec-from-file scans the working tree like -a', () => {
  const d = editedKey()
  writeFileSync(join(d, 'list'), 'src/a.js\n')
  assert.equal(run('git commit -m x', d), undefined, 'nothing staged')
  for (const o of ['--pathspec-from-file=list', '--pathspec-from-file list', '--pathspec-fr=list', '--pathspec-from-file=-']) assert.equal(decision(`git commit -m x ${o}`, d), 'deny', o)
})

test('commit -p scans the working tree like -a: the answers can come from a pipe', () => {
  const d = editedKey()
  for (const cmd of ['yes | git commit -p -m x', 'yes | git commit --patch -m x', 'git commit -pm x']) assert.equal(decision(cmd, d), 'deny', cmd)
})

test('xargs git push/commit is unclear, because the words from its input are unknown', () => {
  const d = editedKey()
  g(d, 'branch', 'xargs')
  g(d, 'config', 'alias.po', 'push origin')
  g(d, 'config', 'alias.sh', '!git push origin')
  for (const cmd of ["git for-each-ref --format='%(refname:short)' refs/heads | xargs git push origin", 'git branch | xargs -n1 git push origin', 'echo --all | xargs git push', 'echo push --all origin | xargs git',
    'echo src/a.js | xargs git commit -m x', 'echo x src/a.js | xargs git commit -m', 'echo old | sudo xargs git push origin', 'echo old | /usr/bin/xargs git push origin', 'echo old | \\xargs git push origin',
    "bash -c 'echo old | xargs git push origin'", 'echo old | xargs git po', 'echo old | xargs git sh', 'echo old | xargs -I{} git push origin {}', "echo old | xargs -I{} sh -c 'git push origin {}'", "echo src/a.js | xargs -I{} sh -c 'git commit {} -m x'"]) {
    const v = run(cmd, d)
    assert.equal(v?.decision, 'deny', cmd)
    assert.match(v.reason, /cannot read this command safely.*xargs/i, cmd)
  }
  for (const cmd of ['git branch | xargs git push origin', 'echo a.txt | xargs git commit -m x']) assert.equal(decision(cmd, mk(PRIVATE)), 'ask', cmd)
  assert.match(run('echo x | xargs git push origin old', d)?.reason ?? '', /blocked list/)
  for (const cmd of ['git ls-files -m | xargs git add', 'git branch | xargs git log --oneline && git push origin main', "git ls-files '*.md' | xargs grep -l 'git commit'", 'ls | xargs rm; git push origin main', 'git push origin xargs', 'man xargs && git commit -m xargs'])
    assert.equal(run(cmd, d), undefined, cmd)
})

test('xargs with a placeholder: a shell script that contains it is unclear, whatever the placeholder looks like', () => {
  const d = editedKey()
  const commit = 'git commit -m x'
  for (const cmd of [`xargs -I % sh -c '${commit} %'`, `xargs -I% sh -c '${commit} "%"'`, `xargs -n1 -I FILE bash -c '${commit} FILE'`, `xargs -0I % sh -c '${commit} %'`, `xargs --replace=% sh -c '${commit} %'`, `xargs --replace sh -c '${commit} {}'`,
    `xargs -i sh -c '${commit} {}'`, `xargs -i% sh -c '${commit} %'`, `xargs -J % sh -c '${commit} %'`, `sudo xargs -I % env A=1 sh -c '${commit} %'`, `xargs -I % sh -c "bash -c '${commit} %'"`, "xargs -I % sh -c 'git push origin %'"]) {
    const v = run(`echo src/a.js | ${cmd}`, d)
    assert.equal(v?.decision, 'deny', cmd)
    assert.match(v.reason, /cannot read this command safely.*xargs/i, cmd)
  }
  for (const cmd of ["ls | xargs -I % sh -c 'cd % && git push origin main'", "ls | xargs -I % sh -c 'git % origin main'"]) assert.equal(decision(cmd, d), 'deny', cmd)
  for (const cmd of ["ls | xargs -I % sh -c 'echo %; git status'", "ls | xargs -I % sh -c 'echo %' && git push origin main", "ls | xargs sh -c 'git push origin main'", "ls | xargs -I % sh -c 'git push origin main'", 'git push origin main^{}:refs/heads/x'])
    assert.equal(run(cmd, d), undefined, cmd)
})

// ---- git add in the same command has not run yet: what it is about to take counts
test('git add before the commit: what it takes is scanned, new files included', () => {
  const d = mk(PUBLIC)
  const priv = mk(PRIVATE)
  for (const r of [d, priv]) {
    writeFileSync(join(r, 'k.txt'), `first\nkey ${fakeKey}\n`) // new and not staged
    g(r, 'config', 'alias.all', 'add -A'); g(r, 'config', 'alias.wip', '!git add -A && git commit -m wip')
  }
  for (const cmd of ['git add k.txt && git commit -m x', 'git add . && git commit -m x', 'git add -A; git commit -m x; git push origin main', 'git add --all\ngit commit -m x', 'git stage k.txt && git commit -m x', 'git add *.txt && git commit -m x',
    'git add a.txt k.txt && git commit -m x', 'git add -vf -- k.txt && git commit -m x', 'cd sub && git add ../k.txt && git commit -m x', 'cd sub && git add -A && git commit -m x', 'git -C sub add :/ && git commit -m x',
    'git add k.txt && git commit -am x', 'git add k.txt && git commit -m x a.txt', 'git commit -m a a.txt; git add k.txt; git commit -m b', 'git all && git commit -m x', 'git wip', "bash -c 'git add k.txt && git commit -m x'"]) {
    const v = run(cmd, d)
    assert.equal(v?.decision, 'deny', cmd)
    assert.match(v.reason, /AWS access key in k\.txt\. /, cmd)
  }
  // the paths are not known here, so everything that could be added counts, and the message says so
  for (const cmd of ['git add "$F" && git commit -m x', 'for f in *.txt; do git add "$f"; done; git commit -m x', 'git add {a,k}.txt && git commit -m x', 'git add --pathspec-from-file=list && git commit -m x', 'git ls-files -o | xargs git add && git commit -m x',
    'git --icase-pathspecs add K.TXT && git commit -m x', '(cd "$X" && git add .); git commit -m x']) {
    assert.equal(decision(cmd, d), 'deny', cmd)
    assert.match(run(cmd, d).reason, /AWS access key in k\.txt; which files git add takes cannot be read.*every changed file counts/, cmd)
  }
  assert.doesNotMatch(run('git add "$F" && git -c user.email=bad@example.test commit -m x', mk(PUBLIC)).reason, /every changed file/, 'only if the finding is in a file')
  for (const cmd of ['git add k.txt && git commit -m x', 'git add -A && git commit -m x']) assert.equal(decision(cmd, priv), 'ask', cmd)
  // these leave it out
  for (const cmd of ['git commit -m x', 'git add a.txt && git commit -m x', 'git add sub && git commit -m x', 'cd sub && git add . && git commit -m x', 'git add -u && git commit -m x', 'git add -p && git commit -m x', 'git add -n . && git commit -m x',
    'git add && git commit -m x', "git add . ':!k.txt' && git commit -m x", 'git commit -m x && git add -A', 'git add -A && git status', `git -C '${priv}' add -A && git commit -m x`]) assert.equal(run(cmd, d), undefined, cmd)

  const first = join(root, String(++counter)) // before the first commit there is no HEAD to compare with
  mkdirSync(first)
  g(first, 'init', '-q', '-b', 'main'); g(first, 'remote', 'add', 'origin', PUBLIC); g(first, 'config', 'user.name', 't'); g(first, 'config', 'user.email', 't@users.noreply.github.com')
  writeFileSync(join(first, 'k.txt'), fakeKey)
  assert.equal(decision('git add -A && git commit -m init', first), 'deny')
})
test('git add of a changed file: the text on disk counts, and what is staged already', () => {
  const d = editedKey()
  for (const cmd of ['git add src/a.js && git commit -m x', 'git add -u && git commit -m x', 'git add -p && git commit -m x', 'cd src && git add . && git commit -m x']) assert.match(run(cmd, d)?.reason ?? '', /AWS access key in src\/a\.js\. /, cmd)
  assert.equal(run('git add src/b.js && git commit -m x', d), undefined)
  // repaired on disk, but the stage still has the key. The add may fail, so that counts too, and the message says where the key is
  g(d, 'add', 'src/a.js')
  writeFileSync(join(d, 'src/a.js'), 'repaired\n')
  assert.match(run('git add src/a.js && git commit -m x', d)?.reason ?? '', /AWS access key in src\/a\.js \(staged earlier\)/)
  g(d, 'add', 'src/a.js')
  assert.equal(run('git add src/a.js && git commit -m x', d), undefined)
})
test('git add before the commit: .gitignore, allow list, skipScanPaths, file names, entropy check and limit hold for new files', () => {
  const both = (what = '-A') => `git add ${what} && git commit -m x`
  const d = mk(PUBLIC)
  stage(d, '.gitignore', 'local/'); stage(d, '.waechter-ignore', 'fixtures/**')
  g(d, 'commit', '-q', '-m', 'lists')
  for (const dir of ['local', 'fixtures', 'dist']) { mkdirSync(join(d, dir)); writeFileSync(join(d, dir, 'k.txt'), fakeKey) }
  assert.equal(run(both(), d, skip('dist/**')), undefined)
  assert.match(run(both(), d)?.reason ?? '', /in dist\/k\.txt\. /)
  assert.match(run(both('-f local/k.txt'), d)?.reason ?? '', /in local\/k\.txt\. /)

  const e = mk(PUBLIC)
  writeFileSync(join(e, '.env'), 'fine\n')
  writeFileSync(join(e, 'conf.js'), `// config\nconst token = "${'aB3dE5fG7hJ9' + 'kL1mN3pQ5rS7tU9vW1xY3zA5'}"\n`)
  assert.equal(run(both(), e), undefined)
  const v = run(both(), e, { ...cfg, sensitiveFilePatterns: 'default', entropyCheck: 'blocken' })
  assert.equal(v?.decision, 'deny')
  assert.match(v.reason, /Sensitive file: \.env;.*high entropy\) in conf\.js:2/)
  writeFileSync(join(e, 'wide.txt'), Buffer.from(`\ufeffkey ${fakeKey}\n`, 'utf16le'))
  assert.match(run(both(), e)?.reason ?? '', /in wide\.txt/)
  writeFileSync(join(e, 'big.bin'), Buffer.alloc(1_500_000, 'a'))
  assert.match(run(both(), e, { ...cfg, maxDiffMegabytes: 1 })?.reason ?? '', /too large/)

  const f = mk(PUBLIC)
  g(f, 'init', '-q', 'other') // a repo inside: git would record only its commit
  writeFileSync(join(f, 'other', 'k.txt'), fakeKey)
  g(join(f, 'other'), 'add', 'k.txt'); g(join(f, 'other'), '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'x')
  assert.equal(run(both(), f), undefined)
  if (process.platform === 'win32') return // no such names and links there
  writeFileSync(join(f, 'a "b"\nü.txt'), fakeKey)
  assert.match(run(both(), f)?.reason ?? '', /AWS access key in a "b"\\nü\.txt\. /)
  symlinkSync('/home/someone/x', join(f, 'link'))
  assert.match(run(both('link'), f, { ...cfg, privatePathPatterns: ['/home/someone'] })?.reason ?? '', /Private path in link\. /)
  if (process.getuid() === 0) return
  writeFileSync(join(f, 'locked.txt'), fakeKey, { mode: 0 })
  assert.match(run(both('locked.txt'), f)?.reason ?? '', /could not read the diff/)
})
test('git add of a file that only an earlier step creates is unclear', () => {
  const d = mk(PUBLIC)
  for (const cmd of ['echo x > new.txt && git add new.txt && git commit -m x', 'cp a.txt b.txt; git add a.txt b.txt; git commit -m x', 'cd sub && git add new.txt && git commit -m x', 'rm a.txt; mkdir a.txt; mv x a.txt/new.txt; git add a.txt/new.txt; git commit -m x']) {
    const v = run(cmd, d)
    assert.equal(v?.decision, 'deny', cmd)
    assert.match(v.reason, /(new|b)\.txt does not exist yet.*own command/, cmd)
    assert.equal(decision(cmd, mk(PRIVATE)), 'ask', cmd)
  }
  rmSync(join(d, 'a.txt')) // tracked, so this is a deletion
  for (const cmd of ['git add a.txt && git commit -m x', "git add 'docs/*.md' && git commit -m x", 'echo x > new.txt && git add new.txt']) assert.equal(run(cmd, d), undefined, cmd)
})
test('the commit message is checked like the content, it becomes public with the commit', () => {
  const d = mk(PUBLIC)
  const priv = mk(PRIVATE)
  const c = { ...cfg, privateEmailPatterns: ['me@mailbox\\.test'], phonePatterns: ['555 \\d{4}'], privatePathPatterns: ['/home/someone'] }
  const key = 'AKIA' + 'Q7XK2MPD4ZRT9WNB' // made up; a row of the same letter would count as a placeholder
  for (const r of [d, priv]) writeFileSync(join(r, 'msg.txt'), 'Fix\n\nCo-Authored-By: Me <me@mailbox.test>\n')
  for (const [cmd, what] of [['git commit -m "Ask me@mailbox.test"', 'Private email address'], ["git commit -m \"$(cat <<'EOF'\nFix\n\nCo-Authored-By: Me <me@mailbox.test>\nEOF\n)\"", 'Private email address'],
    ['git commit -m x --trailer "Reviewed-by: Me <me@mailbox.test>"', 'Private email address'], ['git commit -F msg.txt', 'Private email address'], ['cd sub && git commit --file=../msg.txt', 'Private email address'],
    ["git commit -am 'call 555 1234'", 'Phone number'], [`git commit -m x --message="key ${key}"`, 'AWS access key']]) {
    const v = run(cmd, d, c)
    assert.equal(v?.decision, 'deny', cmd)
    assert.match(v.reason, new RegExp(`${what} in the commit message`), cmd)
    assert.doesNotMatch(v.reason, /mailbox|555 1234|AKIA/, 'the value is not repeated')
    assert.equal(decision(cmd, priv, c), 'ask', cmd)
  }
  assert.match(run('git commit -m "see /home/someone/x"', d, c)?.reason ?? '', /Private path in the commit message/)
  for (const cmd of ['git commit -m "Fix" -m "Co-Authored-By: Bot <noreply@example.test>"', `git commit -m "see AKIA${'IOSFODNN7'}EXAMPLE"`, 'git commit -F later.txt', 'git commit -F - < msg.txt', 'git commit --amend --no-edit']) assert.equal(run(cmd, d, c), undefined, cmd)
  assert.equal(run('git commit -m "see /home/someone/x"', priv, c), undefined, 'like in files: only in public repos')
})

// ---- what earlier commands of the same line change
test('export holds for later git calls of the same shell, like VAR=x in front of them', () => {
  const d = mk(PUBLIC)
  const bad = 'GIT_AUTHOR_EMAIL=bad@example.test'
  g(d, 'config', 'alias.ci', '!git commit')
  for (const cmd of [`export ${bad} && git commit -m x`, 'export A=1 GIT_COMMITTER_EMAIL=bad@example.test; ls; git commit -m x', `export ${bad}; (git commit -m x)`, `export ${bad}; bash -c 'git commit -m x'`,
    `bash -c 'export ${bad}; git commit -m x'`, `declare -x ${bad}; git commit -m x`, `${bad}; export GIT_AUTHOR_EMAIL; git commit -m x`, `export ${bad}; git ci -m x`, `${bad} git ci -m x`])
    assert.match(run(cmd, d)?.reason ?? '', /does not match/, cmd)
  assert.match(run(`export GIT_DIR='${join(d, '.git')}'; git push origin old`, mk(PRIVATE))?.reason ?? '', /blocked list/)
  for (const cmd of [`(export ${bad}); git commit -m x`, `bash -c 'export ${bad}'; git commit -m x`, `git commit -m x; export ${bad}`, `export ${bad}; GIT_AUTHOR_EMAIL=t@users.noreply.github.com git commit -m x`, 'export FOO=1 && git commit -m x'])
    assert.equal(run(cmd, d), undefined, cmd)
})

test('commit with GIT_INDEX_FILE: the index that gets committed is scanned', () => {
  const d = mk(PUBLIC)
  const other = join(root, `index-${++counter}`)
  writeFileSync(join(d, 'k.txt'), `key ${fakeKey}\n`)
  for (const file of [other, 'sub/index']) { // git counts a relative path from the top of the repo
    for (const a of [['read-tree', 'HEAD'], ['add', 'k.txt']]) execFileSync('git', ['-C', d, ...a], { stdio: 'ignore', env: { ...process.env, GIT_INDEX_FILE: file } })
  }
  assert.equal(run('git commit -m x', d), undefined)
  for (const cmd of [`GIT_INDEX_FILE='${other}' git commit -m x`, `export GIT_INDEX_FILE='${other}'; git commit -m x`, `env GIT_INDEX_FILE='${other}' git commit -m x`, 'GIT_INDEX_FILE=sub/index git commit -m x', 'cd sub && GIT_INDEX_FILE=sub/index git commit -m x'])
    assert.match(run(cmd, d)?.reason ?? '', /AWS access key in k\.txt/, cmd)
  for (const cmd of ['GIT_INDEX_FILE=$(mktemp) git commit -m x', 'export GIT_INDEX_FILE="$I"; git commit -m x', 'GIT_INDEX_FILE=new git read-tree HEAD && GIT_INDEX_FILE=new git commit -m x']) {
    const v = run(cmd, d)
    assert.equal(v?.decision, 'deny', cmd)
    assert.match(v.reason, /does not exist yet.*own command/, cmd)
  }
  for (const cmd of ['GIT_INDEX_FILE=.git/index git commit -m x', 'GIT_INDEX_FILE=$(mktemp) git status', 'GIT_INDEX_FILE=$(mktemp) git push origin main']) assert.equal(run(cmd, d), undefined, cmd)
})
test('commit/push with settings from a variable or another file is unclear: they may change identity or target', () => {
  const d = mk(PUBLIC)
  const priv = mk(PRIVATE)
  for (const r of [d, priv]) g(r, 'config', 'alias.ci', 'commit')
  for (const cmd of ['git --config-env=user.email=E commit -m x', 'E=bad@example.test git --config-env user.email=E commit -m x', 'git --config-env=user.email=E ci -m x', 'git --config-env=remote.origin.pushurl=U push',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=user.email GIT_CONFIG_VALUE_0=bad@example.test git commit -m x', 'GIT_CONFIG_GLOBAL=other.cfg git commit -m x', 'export GIT_CONFIG_GLOBAL=other.cfg; git push', 'HOME=/x git commit -m x',
    'git -c include.path=other.cfg commit -m x', "git -c 'includeIf.onbranch:main.path=other.cfg' commit -m x", 'git config include.path ../other.cfg && git commit -m x']) {
    const v = run(cmd, d)
    assert.equal(v?.decision, 'deny', cmd)
    assert.match(v.reason, /settings/, cmd)
    assert.doesNotMatch(v.reason, /bad@example|other\.cfg/, 'names only, no values')
    assert.equal(decision(cmd, priv), 'ask', cmd)
  }
  for (const cmd of ['git --config-env=http.extraHeader=H push origin main', 'GIT_SSH_COMMAND="ssh -i key" git push origin main', 'GIT_EDITOR=true git commit --amend', 'GIT_CONFIG_NOSYSTEM=1 git commit -m x', 'GIT_CONFIG_GLOBAL=other.cfg git log', 'git --config-env=user.email=E status'])
    assert.equal(run(cmd, d), undefined, cmd)
})

test('settings that the environment of the session gives git (GIT_CONFIG_COUNT) count as well', () => {
  const d = mk(PUBLIC)
  const withSetting = (key, value, command) => {
    const env = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: key, GIT_CONFIG_VALUE_0: value }
    Object.assign(process.env, env)
    try { return decision(command, d) } finally { for (const k of Object.keys(env)) delete process.env[k] }
  }
  assert.equal(withSetting('user.email', 'bad@example.test', 'git commit -m x'), 'deny')
  assert.equal(withSetting('user.email', 'bad@example.test', 'git -c user.email=t@users.noreply.github.com commit -m x'), undefined, '-c wins, as in git')
  assert.equal(withSetting('remote.origin.url', PRIVATE, 'git push origin old'), 'deny', 'the check gets no weaker')
  // a container often trusts a repo of another owner this way; without it git does not read the repo
  process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = '1'
  try { assert.equal(withSetting('safe.directory', '*', 'git push origin old'), 'deny') } finally { delete process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER }
})
test('commit with paths that ignore upper and lower case is unclear: waechter would look at other files', () => {
  const d = editedKey()
  assert.equal(decision('git commit -m x src/a.js', d), 'deny')
  for (const cmd of ['git --icase-pathspecs commit -m x SRC/A.JS', 'GIT_ICASE_PATHSPECS=1 git commit -m x SRC/A.JS']) assert.match(run(cmd, d)?.reason ?? '', /cannot read this command safely.*icase/i, cmd)
})

test('push after git switch/checkout in the same command: the new branch counts too', () => {
  const d = mk(PUBLIC)
  const other = mk(PRIVATE)
  g(d, 'config', 'alias.co', 'checkout')
  g(d, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  g(d, 'checkout', '-q', 'old'); g(d, 'checkout', '-q', 'main') // so that "-" means old
  for (const cmd of ['git switch old && git push', 'git checkout old && git push origin HEAD', 'git checkout old; git push -u origin HEAD', 'git checkout old -- && git push', 'git co old && git push',
    'git checkout main -B old && git push', 'git checkout -Bold && git push origin @', 'git switch --orphan=old; git push', 'git checkout --track origin/old && git push', 'git checkout --conflict diff3 old && git push',
    'git checkout old~1 && git push origin HEAD~1:x', 'git switch - && git push', 'git checkout @{-1} && git push', 'git switch main; cd sub; git switch old; git push'])
    assert.match(run(cmd, d)?.reason ?? '', /blocked list/, cmd)
  assert.match(run(`git -C '${d}' switch old && cd '${d}' && git push`, other)?.reason ?? '', /blocked list/)
  for (const cmd of ['git switch main && git push', 'git checkout -b new && git push -u origin HEAD', 'git switch -c new origin/main && git push', 'git switch old && git push origin main', `git -C '${other}' switch old && git push`,
    'git checkout old -- a.txt && git push', 'git checkout old a.txt && git push', 'git checkout a.txt && git push', 'git switch && git push', 'git push && git switch old'])
    assert.equal(run(cmd, d), undefined, cmd)
  assert.equal(run('git switch old && git push', other), undefined)
  // which branch a variable names is unknown; that matters only for a push of the current branch
  for (const cmd of ['git checkout "$B" && git push', 'git switch "$B"; git push origin HEAD:x', 'git switch -c new "$B" && git push origin HEAD']) {
    assert.match(run(cmd, d)?.reason ?? '', /cannot read this command safely.*git (switch|checkout)/, cmd)
    assert.equal(decision(cmd, other), 'ask', cmd)
  }
  for (const cmd of ['git checkout "$B" && git push origin main', 'git checkout "$B" && npm test', 'git checkout "$B" -- a.txt && git push']) assert.equal(run(cmd, d), undefined, cmd)
})
test('push after git switch/checkout: addresses and remote of the new branch', () => {
  const d = mk(PUBLIC)
  g(d, 'checkout', '-q', '-b', 'feature')
  g(d, 'commit', '-q', '--allow-empty', '-m', 'x', '--author=T <private@example.test>')
  g(d, 'checkout', '-q', 'main')
  assert.equal(run('git push origin HEAD', d), undefined)
  for (const cmd of ['git switch feature && git push origin HEAD', 'git checkout feature && git push', 'git switch -c copy feature && git push -u origin HEAD', 'git checkout --detach feature && git push origin HEAD:x'])
    assert.match(run(cmd, d)?.reason ?? '', /private@example\.test/, cmd)
  assert.equal(run('git checkout feature~1 && git push origin HEAD:x', d), undefined)
  assert.match(run('git fetch origin; git checkout -b new origin/later && git push origin HEAD', d)?.reason ?? '', /could not read the commits/, 'the start point does not exist yet')
  const p = mk(PRIVATE)
  g(p, 'remote', 'add', 'pub', PUBLIC)
  g(p, 'config', 'branch.old.remote', 'pub')
  assert.equal(run('git push --all', p), undefined)
  assert.equal(decision('git switch old && git push --all', p), 'deny')
})

test('push --tags after git tag -a in the same command: the new tag will carry the committer address', () => {
  const d = mk(PUBLIC)
  const other = mk(PRIVATE)
  tag(d, 'good', 't@users.noreply.github.com')
  for (const cmd of ['git tag -a v1 -m x && git push --tags', 'git tag -fam x good && git push -f origin good']) assert.equal(run(cmd, d), undefined, cmd)
  assert.equal(decision('git config user.email bad@example.test; git tag -a v1 -m x; git push --tags', d), 'deny')
  assert.equal(decision('git config user.email bad@example.test; git tag -fam x good; git push -f origin good', d), 'deny', 'made anew before it goes out')
  g(d, 'config', 'user.email', 'bad@example.test')
  for (const cmd of ['git tag -a v1 -m x && git push --tags', 'git tag -s v1 -m x && git push --follow-tags origin main', 'git tag -m x v1; git push --tags', 'git tag -fam x v1 HEAD; git push --tags', 'git tag --annotate --message=x v1; git push --tags'])
    assert.match(run(cmd, d)?.reason ?? '', /tag that this command makes.*does not match/, cmd)
  for (const cmd of ['git tag v1 && git push --tags', 'git tag -l "v*" && git push --tags', 'git tag -a v1 -m x && git push origin main', 'git push --tags && git tag -a v1 -m x', `git -C '${other}' tag -a v1 -m x && git push --tags`]) assert.equal(run(cmd, d), undefined, cmd)
  assert.equal(run('git tag -a v1 -m x && git push --tags', other), undefined)
  g(d, 'config', 'tag.gpgSign', 'true') // then every new tag is an annotated one
  assert.equal(decision('git tag v1 && git push --tags', d), 'deny')
  for (const cmd of ['git tag && git push --tags', 'git tag -l v1 && git push --tags', 'git tag --no-sign v1 && git push --tags']) assert.equal(run(cmd, d), undefined, cmd)
})

test('git config and git remote add/set-url earlier in the same command count too', () => {
  const d = mk(PUBLIC)
  for (const cmd of ['git config user.email bad@example.test && git commit -m x', 'git config --global user.email bad@example.test; git commit -m x', 'git config set user.email bad@example.test && git -C sub commit -m x'])
    assert.match(run(cmd, d)?.reason ?? '', /does not match/, cmd)
  assert.match(run('git config push.default matching && git push', d)?.reason ?? '', /name the branch/)
  for (const cmd of ['git config user.email && git commit -m x', 'git config --get user.email bad@example.test; git commit -m x', 'git config -f other.cfg user.email bad@example.test; git commit -m x', 'git config core.editor vim && git commit -m x', 'git commit -m x && git config user.email bad@example.test'])
    assert.equal(run(cmd, d), undefined, cmd)
  g(d, 'config', 'user.email', 'bad@example.test')
  assert.equal(decision('git -C ../other config user.email t@users.noreply.github.com; git commit -m x', d), 'deny', 'a setting never makes the check weaker')

  const p = mk(PRIVATE)
  for (const cmd of [`git remote add pub ${PUBLIC} && git push --all pub`, `git remote add -f -t main pub ${PUBLIC} && git push pub old`, `git remote set-url origin ${PUBLIC} && git push --all`, `git remote set-url --push origin ${PUBLIC}; git push origin old`,
    `git remote add pub ${PUBLIC} && git config remote.pushDefault pub && git push --all`, `git -c remote.pub.url=${PUBLIC} push --all pub`])
    assert.equal(decision(cmd, p), 'deny', cmd)
  for (const cmd of [`git remote add pub ${PUBLIC} && git push origin old`, `git remote add pub ${PUBLIC} && git push pub main`, `git remote set-url --delete origin ${PUBLIC}; git push --all`, 'git remote -v && git push --all'])
    assert.equal(run(cmd, p), undefined, cmd)
  assert.match(run('git remote add new "$URL" && git push new main', p)?.reason ?? '', /address of the remote is a variable/)
  assert.equal(run('git remote add new "$URL" && git push origin main', p), undefined)
  // the usual line to publish a repo for the first time
  g(p, 'remote', 'remove', 'origin')
  g(p, 'commit', '-q', '--allow-empty', '-m', 'x', '--author=T <private@example.test>')
  assert.match(run(`git remote add origin ${PUBLIC} && git push -u origin main`, p)?.reason ?? '', /private@example\.test/)
})

// ---- git push/commit inside the arguments of something else
test('paths and addresses that contain git and push/commit are no hidden git call', () => {
  const d = mk(PUBLIC)
  for (const cmd of ['ls src/git/push.js', 'sed -n 1,20p src/git/push.js', 'npx prettier --check src/git/commit.ts', 'node --test test/git/push.test.mjs', 'mkdir -p docs/git/commit', 'python3 "C:\\src\\git\\push.py"',
    'pip install "git+https://github.com/example/push-notifications.git"', 'npm i git+ssh://git@github.com/example/push.git', 'curl git://host.invalid/push', 'vim git push.md', 'cp -r git old/push', 'npx tool git commit-msg'])
    assert.equal(run(cmd, d), undefined, cmd)
  for (const cmd of ['ssh host /usr/bin/git push', 'ssh host "cd x; git push; ls"', 'ssh host "git.exe push"', 'node -e "run([\'git\', \'push\'])"', 'npm run git:push', 'make x="$(which git) push"', 'watch "git -C src/git/push commit"', 'foo "git push."',
    'python3 -c "import git; git.Repo(\'.\').git.push(\'origin\', \'old\')"'])
    assert.equal(decision(cmd, d), 'deny', cmd)
})
test('gh: the text of a pull request, issue or release may talk about git, commands that gh can run may not', () => {
  const d = mk(PUBLIC)
  for (const cmd of ['gh pr create --title "Fix" --body "Uses git to look up the last commit"', "gh pr create --title Fix --body \"$(cat <<'EOF'\n- git add before a commit counts\n- then git push\nEOF\n)\"", 'gh pr comment 3 -b "run git push again"', 'gh issue create --title "git commit hangs"',
    'gh release create v1 --notes "git push is checked"', 'gh api repos/x/y/issues -f body="git push fails"', 'GH_PAGER= gh search issues "git commit"']) assert.equal(run(cmd, d), undefined, cmd)
  for (const cmd of ["gh alias set up '!git push'", 'gh codespace ssh -- git push', 'gh my-extension git push', 'gh pr create --body "$(git push origin old)"', 'gh pr view 3; ssh host git push']) assert.equal(decision(cmd, d), 'deny', cmd)
  assert.match(run('npm test -- --grep "git commit"', d)?.reason ?? '', /if it is only text, put it into a file/)
})
test('git submodule foreach and git bisect run are searched for git push/commit', () => {
  const d = mk(PUBLIC)
  const priv = mk(PRIVATE)
  for (const cmd of ['git submodule foreach git push origin old', "git submodule foreach --recursive 'git commit -am x'", 'git bisect run git push']) {
    const v = run(cmd, d)
    assert.equal(v?.decision, 'deny', cmd)
    assert.match(v.reason, /git (submodule|bisect) gets/, cmd)
    assert.equal(decision(cmd, priv), 'ask', cmd)
  }
  assert.equal(decision(`git -C '${d}' submodule foreach git push`, priv), 'deny', 'the repo that -C names counts')
  for (const cmd of ['git submodule foreach git pull', 'git submodule update --init', 'git submodule add git@github.com:example/push.git', 'git bisect run npm test', 'git log --grep "git push"'])
    assert.equal(run(cmd, d), undefined, cmd)
})
test('git rebase --exec: its commands are checked like typed ones', () => {
  const d = mk(PUBLIC)
  for (const cmd of ["git rebase -x 'git push origin old' HEAD~1", 'git rebase --exec="make && git push origin old" main', "git rebase --exec 'npm test' --exec 'git push origin old' main", "git rebase -ix 'git push origin old' main", "cd sub && git rebase '-xgit push origin old' main"])
    assert.match(run(cmd, d)?.reason ?? '', /blocked list/, cmd)
  assert.equal(decision("git rebase -x 'git push origin old' main", mk(PRIVATE)), undefined)
  // the usual way to repair author addresses stays open, a wrong address does not
  assert.equal(run("git rebase -x 'git commit --amend --no-edit --reset-author' main", d), undefined)
  assert.equal(decision("git rebase -x 'git commit --amend --no-edit --author=\"T <private@example.test>\"' main", d), 'deny')
  for (const cmd of ["git rebase -x 'npm test' main", 'git rebase main', 'git rebase --onto main old', 'git rebase -X theirs main']) assert.equal(run(cmd, d), undefined, cmd)
})
test('git subtree push is checked like a push', () => {
  const d = mk(PUBLIC)
  for (const cmd of ['git subtree push --prefix=sub origin old', 'git subtree push -P sub origin old', 'git subtree --prefix sub push origin old', 'git subtree push --prefix=sub origin main:old', 'git subtree push --prefix=sub origin old:x'])
    assert.match(run(cmd, d)?.reason ?? '', /blocked list/, cmd)
  assert.equal(decision('git subtree push --prefix=sub origin "$B"', d), 'deny')
  for (const cmd of ['git subtree push --prefix=sub origin gh-pages', 'git subtree push --prefix=old origin gh-pages', 'git subtree split --prefix=sub -b old', 'git subtree pull --prefix=sub origin old'])
    assert.equal(run(cmd, d), undefined, cmd)
  assert.equal(decision('git subtree push --prefix=sub origin +gh-pages', d, { ...cfg, blockForcePush: true }), 'deny')
  assert.equal(run('git subtree push --prefix=sub origin old', mk(PRIVATE)), undefined)
  g(d, 'commit', '-q', '--allow-empty', '-m', 'x', '--author=T <private@example.test>')
  assert.equal(decision('git subtree push --prefix=sub origin gh-pages', d), 'deny', 'author address')
})
