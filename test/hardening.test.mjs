// The hook must never run code that comes from the command it checks (or from its environment):
// own git calls are hardened. All repos and marker files live in temp folders.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, existsSync, chmodSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, DEFAULT_CONFIG } from '../waechter.mjs'

for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL', 'GIT_DIR', 'GIT_WORK_TREE']) delete process.env[k]

const posix = process.platform !== 'win32' // the marker scripts are POSIX shell
const cfg = { ...DEFAULT_CONFIG, publicRepoPatterns: ['example/public'] }
const root = mkdtempSync(join(tmpdir(), 'waechter-hard-'))
let n = 0

function mk(remote = 'git@github.com:example/public.git') {
  const dir = join(root, `r${++n}`)
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' })
  execFileSync('git', ['init', '-q', '-b', 'main', dir])
  g('remote', 'add', 'origin', remote)
  g('config', 'user.name', 't'); g('config', 'user.email', 't@users.noreply.github.com'); g('config', 'commit.gpgsign', 'false')
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  g('add', 'a.txt'); g('commit', '-q', '-m', 'init')
  writeFileSync(join(dir, 'a.txt'), 'two\n')
  g('add', 'a.txt')
  return { dir, g }
}
const marker = name => join(root, `marker-${++n}-${name}`)
const run = (command, cwd, config = cfg) => check({ tool_name: 'Bash', tool_input: { command }, cwd }, config)

test('-c core.fsmonitor from the checked command does not run code in the hook', { skip: !posix }, () => {
  const { dir } = mk()
  const m = marker('fsmonitor')
  run(`git -c core.fsmonitor="touch ${m}" commit -m x`, dir)
  run(`git -c core.fsmonitor="touch ${m}" commit -a -m x`, dir)
  assert.equal(existsSync(m), false)
})
test('-c core.hooksPath / -c diff.external from the command are not passed on either', { skip: !posix }, () => {
  const { dir } = mk()
  const m = marker('external')
  const script = join(root, 'ext.sh')
  writeFileSync(script, `#!/bin/sh\ntouch ${m}\n`)
  chmodSync(script, 0o755)
  run(`git -c diff.external=${script} -c core.hooksPath=${root} commit -a -m x`, dir)
  assert.equal(existsSync(m), false)
})
test('-c remote.<name>.uploadpack from the command does not start a program when an object is missing', { skip: !posix }, () => {
  const { dir } = mk()
  const m = marker('uploadpack')
  const script = join(root, 'up.sh')
  writeFileSync(script, `#!/bin/sh\ntouch ${m}\n`)
  chmodSync(script, 0o755)
  run(`git -c remote.x.promisor=true -c remote.x.url=${dir} -c remote.x.uploadpack=${script} push origin ${'1'.repeat(40)}:refs/heads/x`, dir)
  assert.equal(existsSync(m), false)
})
test('a refspec that looks like an option is none for the own git log call (--output would write a file)', { skip: !posix }, () => {
  const { dir } = mk()
  const m = marker('output')
  const v = run(`git push origin -- '--output=${m}:refs/heads/x'`, dir)
  assert.equal(existsSync(m), false)
  assert.equal(v?.decision, 'ask')
})
test('core.fsmonitor and diff.external in the repo config do not run code either', { skip: !posix }, () => {
  const { dir, g } = mk()
  const m1 = marker('cfg-fsmonitor')
  const m2 = marker('cfg-external')
  const script = join(root, 'ext2.sh')
  writeFileSync(script, `#!/bin/sh\ntouch ${m2}\n`)
  chmodSync(script, 0o755)
  g('config', 'core.fsmonitor', `touch ${m1}`)
  g('config', 'diff.external', script)
  writeFileSync(join(dir, 'new.txt'), 'new\n')
  for (const c of ['git commit -a -m x', 'git add -A && git commit -m x']) {
    run(c, dir)
    assert.equal(existsSync(m1), false, c)
    assert.equal(existsSync(m2), false, c)
  }
})
test('hooks set up in the git config (git 2.54+) do not run either: core.hooksPath does not cover them', { skip: !posix }, t => {
  const { dir, g } = mk()
  writeFileSync(join(dir, 'b.txt'), 'same\n')
  g('add', 'b.txt'); g('commit', '-q', '-m', 'b')
  const m = marker('cfg-hook')
  for (const name of ['z', 'a=b c']) {
    g('config', `hook.${name}.event`, 'post-index-change')
    g('config', `hook.${name}.command`, `touch '${m}'`)
  }
  // new time, same content: `git diff HEAD` refreshes the index and tells the hooks
  let time = 1_600_000_000
  const stale = () => { time += 1000; utimesSync(join(dir, 'b.txt'), time, time) }
  stale(); g('diff', 'HEAD')
  if (!existsSync(m)) return t.skip('this git knows no hooks in the config')
  for (const c of ['git commit -am x', 'git commit -m x b.txt', 'git add b.txt && git commit -m x']) {
    rmSync(m, { force: true })
    stale(); run(c, dir)
    assert.equal(existsSync(m), false, c)
  }
})
test('diff.submodule=diff does not start a second git that follows the config of the submodule', { skip: !posix }, () => {
  const { dir, g } = mk()
  const sub = mk().dir
  g('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'sub')
  g('commit', '-q', '-m', 'sub')
  const inSub = (...a) => g('-C', 'sub', '-c', 'user.name=t', '-c', 'user.email=t@users.noreply.github.com', '-c', 'commit.gpgsign=false', ...a)
  writeFileSync(join(dir, 'sub', 'a.txt'), 'three\n')
  inSub('commit', '-q', '-am', 'three')
  g('add', 'sub')
  const m = marker('submodule')
  const script = join(root, 'ext4.sh')
  writeFileSync(script, `#!/bin/sh\ntouch ${m}\n`)
  chmodSync(script, 0o755)
  inSub('config', 'diff.external', script)
  g('config', 'diff.submodule', 'diff')
  g('diff', '--cached', '--no-ext-diff')
  assert.equal(existsSync(m), true, 'plain git does start it')
  for (const c of ['git commit -m x', 'git commit -am x', 'git add -A && git commit -m x']) {
    rmSync(m, { force: true })
    run(c, dir)
    assert.equal(existsSync(m), false, c)
  }
})
test('GIT_EXTERNAL_DIFF / GIT_PAGER in the hook environment are cleaned', { skip: !posix }, () => {
  const { dir } = mk()
  const m = marker('env')
  const script = join(root, 'ext3.sh')
  writeFileSync(script, `#!/bin/sh\ntouch ${m}\n`)
  chmodSync(script, 0o755)
  const saved = { ...process.env }
  process.env.GIT_EXTERNAL_DIFF = script
  process.env.GIT_PAGER = `touch ${m}`
  process.env.GIT_CONFIG_COUNT = '1'
  process.env.GIT_CONFIG_KEY_0 = 'core.fsmonitor'
  process.env.GIT_CONFIG_VALUE_0 = `touch ${m}`
  try { run('git commit -a -m x', dir) } finally {
    for (const k of ['GIT_EXTERNAL_DIFF', 'GIT_PAGER', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']) {
      if (k in saved) process.env[k] = saved[k]; else delete process.env[k]
    }
  }
  assert.equal(existsSync(m), false)
})
test('harmless -c keys (identity) still count: -c user.email makes the author wrong in a public repo', () => {
  const { dir } = mk()
  assert.equal(run('git -c user.email=bad@example.org commit -m x', dir)?.decision, 'deny')
  assert.equal(run('git -c user.email=t@users.noreply.github.com commit -m x', dir), undefined)
})
test('log.showSignature in the repo config does not start gpg.program during the push check', { skip: !posix }, () => {
  const { dir, g } = mk()
  const m = marker('gpg')
  const script = join(root, 'gpg.sh')
  writeFileSync(script, `#!/bin/sh\ntouch ${m}\n`)
  chmodSync(script, 0o755)
  // a commit with a (made-up) signature header, so git has something to verify
  const raw = execFileSync('git', ['-C', dir, 'cat-file', 'commit', 'HEAD'], { encoding: 'utf8' })
  const signed = raw.replace('\n\n', '\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n made up\n -----END PGP SIGNATURE-----\n\n')
  const id = execFileSync('git', ['-C', dir, 'hash-object', '-t', 'commit', '-w', '--stdin'], { input: signed, encoding: 'utf8' }).trim()
  g('update-ref', 'refs/heads/main', id)
  g('config', 'gpg.program', script)
  g('config', 'log.showSignature', 'true')
  g('log', '-1')
  assert.equal(existsSync(m), true, 'plain git log does start it')
  rmSync(m)
  assert.equal(run('git push origin main', dir), undefined)
  assert.equal(existsSync(m), false)
})
