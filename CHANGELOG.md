# Changelog

## Unreleased

### Added
- `outwardActions` (off by default): asks before `gh pr create`, `gh release create`, `gh gist create`, `gh repo create --public`, `gh repo edit --visibility public` and `npm publish`, and before `git remote add`/`set-url` with an address that matches none of `trustedRemotePatterns` (#9).
- `npm run messen`: hit rate, false alarms and run time, measured with a fixed list of made-up commands. The READMEs show the numbers, bad ones included (#21).

## 0.3.0

### Upgrading from 0.2.1
- waechter asks more often, for example when one command creates a file and commits it. Run the commit or push as its own command.
- A value of `writeCheck` or `entropyCheck` that waechter does not know (such as `false`) counts as a broken config now: it asks before every commit, push and file write until the value is fixed. `"off"`, `"ask"`, `"block"` and the German names are valid.
- If your hook entry is `npx waechter`, replace it: that npm package is a different project. On Windows, replace `%USERPROFILE%` in the hook command with `$HOME`.

### Fixed
- `git add … && git commit …` in one command was checked against the stage before the `add`, so a key in a file added there passed. The files that the `add` names are checked now as they are on disk, new ones included. If one of them does not exist yet, the command is unclear (deny in a public repo, ask otherwise): run the commit as its own command.
- The commit message was not checked. It is now, for the same patterns as the content (`-m`, `--trailer` and `-F` with a file that exists already).
- An unknown value of `writeCheck` or `entropyCheck` switched the check on or off without a word (`"writeCheck": "off"` turned it on, `"entropyCheck": "block"` left it off). `"off"`, `"ask"` and `"block"` are valid now, next to the German names `"aus"`, `"warnen"` and `"blocken"`; anything else counts as a broken config, and so does a text where `skipScanPaths` or `blockedBranches` needs a list.
- Pull requests, issues and releases whose text mentions `git … push` or `git … commit` (`gh pr create --body "…"`) were denied in public repos. The arguments of `gh pr`, `gh issue`, `gh release`, `gh api`, `gh gist`, `gh label`, `gh project` and `gh search` count as text now; `gh alias`, `gh codespace` and extensions are still checked. For other programs the message says what to do if it is only text.
- `waechter doctor` reported a missing hook and exit code 1 for everybody who uses the plugin. It sees now that the plugin is switched on, runs its self-test with the installed copy, and warns if there is an entry in `settings.json` as well.
- `init` and `doctor` took a hook command `npx waechter` for this hook, and the README spoke of an install via npm. This project is not on npm; the package of that name belongs to somebody else. Such an entry counts as foreign now. If you have one, replace it.
- The README said that waechter asks if the hook itself fails. That is only true for an error in the running script, and the question names its cause now. If the hook cannot start or runs into the time limit, Claude Code carries on without it; the README says so and names the setting `onFailure` that changes it.
- The messages of the write check are in English like all others. `waechter init` and its help name the English options first (`--target`, `--dry-run`, `--yes`, `--remove`); the German ones stay valid.
- Audit log: a key found in a file such as `entropy.mjs` was logged under the rule `entropie` instead of `geheimnis`.
- With `skipScanPaths` set, a commit from a subfolder scanned only that subfolder; `diff.relative=true` in the git config had the same effect. The whole index is scanned now, and the globs count from the top of the repo.
- `skipScanPaths` entries such as `/dist/**` or an empty string switched the content scan off silently. A leading slash now means the top of the repo, empty entries are ignored, and `waechter doctor` reports entries that are empty or point outside the repo.
- Files that git treats as binary (a NUL byte, UTF-16, `-diff` or `binary` in `.gitattributes`) were committed unchecked and without a message. They are scanned now, UTF-16 included, and count towards `maxDiffMegabytes`: a commit with very large binary files asks, unless `skipScanPaths` names them.
- If git cannot produce the diff, waechter asks instead of treating it as empty.
- `git push` without a remote is checked against the remote git would use (`branch.<name>.pushRemote`, `remote.pushDefault`, `branch.<name>.remote`, the only remote, `origin`), and push URLs (`pushurl`) count, also for `origin`.
- `remote.<name>.mirror=true` counts like `--mirror`, and a `git push` without refspecs is checked against `remote.<name>.push`. Both used to be ignored.
- `git push origin :` and `push.default=matching` upload every branch that exists on both sides, blocked ones included, and used to pass. They are denied in public repos now; name the branch instead (`git push origin main`). With `push.default=upstream` the branch git really writes to (`branch.<name>.merge`) is checked.
- `git commit src/{a,b}.js` passed although waechter had not looked at the files. Braces that the shell expands are unclear now, in commit paths and push arguments: deny in a public repo, ask otherwise. `git commit --pathspec-from-file` scans the working tree like `-a`.
- With `log.showSignature=true` in the git config, the push check started `gpg.program`. It no longer does. The README claimed that no program from the repo config runs inside the hook; it now names the two exceptions (clean filters, partial clones).
- The address check on `git push` skipped every commit that any remote already had, so commits pushed to a private backup first went to the public repo unchecked. Now only the push target and remotes that are public themselves count; for commits another remote has, waechter asks (they may be other people's, such as a fork's upstream).
- The address check on `git push` did not look at annotated tags, which carry the address of the person who made them. A tag that the push names is denied now if that address does not match (waechter asks if the tag carries somebody else's name). With `--tags`, `--follow-tags` or `push.followTags` it asks about your own tags that do not match, and a tag made in the same command counts with the address it will get.
- A commit or push in a folder that does not exist yet when the hook runs (`mkdir x && cd x && git commit`, a fresh `git worktree add`, a typo in `cd`) used to pass unchecked. It is unclear now: deny in a public repo, ask otherwise. Run the commit or push as its own command. The same goes for a folder that cannot be entered and a repo that git cannot read.
- Windows: the README example for `settings.json` used `%USERPROFILE%`, which neither Git Bash nor PowerShell expands, so the hook never started. It uses `$HOME` now, and `waechter doctor` reports `%VAR%` in the hook command as an error instead of expanding it. If you copied the old example, change it.
- Steps earlier in the same command are taken into account. After `git switch` or `git checkout` a push is checked for the new branch too (name, author addresses, remote); `export VAR=x` counts like `VAR=x` in front of git, and so do `git remote add`/`set-url` and the identity and push settings of `git config`. A commit or push after `git init` or `git clone` in the same command asks. The README says which steps are still not followed (`git merge`, for example).
- `xargs git push` and `xargs git commit` are unclear now (deny in a public repo, ask otherwise), because waechter cannot see the branches or paths that xargs adds. So is a push or commit in a shell script that contains the placeholder of `xargs -I`.
- `git commit` with `GIT_INDEX_FILE` is checked against that index. A commit or push that takes its identity or push settings from somewhere waechter does not read (`--config-env`, `include.path`, `GIT_CONFIG_…`, another `HOME`) is unclear; both used to pass. Settings that Claude Code's own environment gives git (`GIT_CONFIG_COUNT`, as in some containers) count now.
- Commands that only contain a path or address such as `src/git/push.js` or `git+https://…/push.git` were denied in public repos. They pass now. In the other direction, `git submodule foreach` and `git bisect run` with a push or commit are treated like other programs that run git, the commands of `git rebase --exec` are checked like typed ones, and `git subtree push` like a push.
- `git push origin main` is checked against the destination that `remote.<name>.push` gives that branch, and a remote whose name contains a slash (`team/public`) is looked up instead of being taken for a path.
- Pushing a branch that has the name of a folder (`docs`) asked every time, because `git log` could not tell them apart.
- Entropy check: names that merely contain `sha` or `hash`, such as `SHARED_SECRET`, no longer count as checksums, and a one-line certificate or code that only mentions `BEGIN CERTIFICATE` no longer hides the rest of the file.
- Hardening: of the `remote.*` settings given with `-c` only the push settings reach waechter's own git calls; others could start a program there. A refspec that begins with `-` is no longer handed to `git log`, which would take it as an option.
- A config saved with a byte order mark or as UTF-16 (Windows editors, PowerShell 5.1) counted as broken, so its rules were off. It is read now; `waechter init` and `doctor` read `settings.json` the same way.
- The README promised that a commit which adds or changes `.waechter-ignore` always asks. With `git add` in the same command it did not. It asks now, also when the command names the file outside the commit message, and the README says what is still not seen.
- `git commit -p` and `--interactive` are checked like `-a`, because they can commit changes that are not staged yet.
- Hardening: hooks from the git config (`hook.<name>.command`, git 2.54+) and, with `diff.submodule=diff`, programs from the config of a submodule could start during the commit check. They no longer do.
- Windows: `/cygdrive/c/…` is read as a drive path like `/c/…`.
- The README said that aliases are not detected; that is only true for aliases of your shell, git's own are resolved. `config.example.json` shows the keys, it does not explain them: `DEFAULT_CONFIG` in `waechter.mjs` does.
- The READMEs now say that commands of Claude Code's PowerShell tool (usually on under Windows) are not checked and how to turn it off; `waechter doctor` warns about it. With warnings, `doctor` ends with “No errors, 1 warning.” instead of “All good.”

### Documentation
- The most important known limits are in one list near the top of the README, some of them for the first time (commits made without `git commit`, publishing without `git push`, submodule commits, MCP tools, the ignore list of a cloned repo).
- How commands are read moved to `docs/commands.md`, in English and German. The push rules are a table.
- New: `SECURITY.md` says how to report a gap privately.

## 0.2.1

### Fixed
- A broken config no longer turns every command into a question. waechter now names the file and the field, still asks before every `git push`, `git commit` and file write, and leaves other commands alone (#1).

## 0.2.0

### Upgrading from 0.1.0
- Existing configs keep working; every new check is off until you turn it on.
- New by default: warnings and blocks are written to a local audit log. Nothing leaves your computer. Set `auditLog: false` to switch it off.
- More commands are recognised than before, so waechter can now ask or deny where 0.1.0 let a command pass (see “Changed”).

### Fixed
- Started through a symlinked path, the hook did nothing and let every command pass.
- Windows: the write check skipped files when the path contained a short name (`RUNNER~1`), because it did not match the long path git reports. Secrets were let through silently.
- Windows: `cd /c/dir` (Git Bash) is resolved to `C:\dir`; `writeCheckIgnorePaths` always sees forward slashes.
- Files whose name starts with two dots (`..name`) are no longer treated as outside the repo.

### Added
- Installable as a Claude Code plugin (`.claude-plugin/`, `hooks/hooks.json`).
- Secret patterns: Slack (`xox[abprs]-`), Stripe live (`sk_live_`/`rk_live_`), Google API (`AIza…`), PGP private key blocks; the OpenAI pattern no longer matches `sk-` inside words/slugs (`disk-…`).
- `sensitiveFilePatterns` (default off; `"default"` = recommended list): staged file names such as `.env`, `id_rsa`, `*.pem` are findings.
- `allowPaths` and `.waechter-ignore` (globs, `pattern:<Name>@<glob>`): exceptions for the commit scan. Only the committed ignore file counts; changing it always asks.
- `waechter init` (`--ziel`, `--config`, `--matcher`, `--trocken`, `--ja`, `--entfernen`): adds the hook to Claude Code's `settings.json` after showing a diff, with a backup, without touching other hooks; creates a starter config with only `publicRepoPatterns: []`. `waechter doctor` (`--json`): checks Node, git, settings, hook, script path and config fields, then self-tests the hook in a temporary repo. New modules `setup.mjs` (pure merge/validation) and `cli.mjs`.
- Entropy check (`entropy.mjs`, `entropyCheck`: `aus` (default) | `warnen` | `blocken`): finds unknown secrets as long random strings after a secret name, with exclusions for hashes, integrity values, UUIDs, data URLs, placeholders, identifiers, public keys, PEM blocks and lockfiles; thresholds and `entropyIgnorePaths` configurable.
- Audit log (`audit.mjs`, default on, `auditLog: false` switches it off): one JSON line per warning/block with time, decision, rule, repo folder name and kind of command only; rotation after `auditMaxBytes`, three generations, user-only file rights. `auditAllowed`, `auditFullPath`, `auditDir` are opt-in.
- `waechter report [--tage N] [--repo NAME] [--format text|json|md]` and `waechter report --leeren` (moves the log aside).
- Shell parser (`shell.mjs`) and git argument parser (`gitargs.mjs`) replace the `git push|commit` regex.
- `blockForcePush` (default `false`): deny `--force`, `-f`, `--force-with-lease`, `--force-if-includes` and `+ref` in public repos.
- Push: refspecs are split into source and destination, both are checked against `blockedBranches` (`refs/heads/` removed, `+` recognised, `HEAD`/empty push = current branch); wildcard refspecs are denied in public repos; `--tags` commits are author-checked.
- CI matrix workflow (ubuntu/macos/windows x Node 18/20/22) and a Windows example in the README.

### Changed (earlier bypasses are now found; defaults otherwise unchanged)
- `git -C` with quotes/spaces/several times, `--git-dir`, `--work-tree`, `GIT_DIR=`, `-c k=v`, `--no-pager` and other global options are understood; the repository git would use is inspected (`cd` is followed, also in subshells).
- Commands inside `bash -c`, `$( )`, backticks, `( )`, after `VAR=x`, `env`, `sudo`, `time`, `nohup`, `command` are checked.
- Commands that cannot be read (open quotes, `eval`, variable command names, variable push arguments) are treated strictly: deny in public repos, ask otherwise.
- Pushing to a remote other than `origin` (name, `--repo`, URL) also checks that remote's URL against `publicRepoPatterns`/`alwaysAskRepoPatterns`.
- Commit: `-a` is found inside flag clusters only when it is a flag (not in a message), `git commit <paths>` scans those files' working-tree content, `-c user.email=`, `GIT_AUTHOR_EMAIL=`, `--author=` are checked, the committer address is checked too, `-a` also works before the first commit.
- Push: if the commits to push cannot be read, waechter asks instead of silently passing.
- `npm test` now runs all test files.
- `waechter init`/`doctor`: hints name the full command (`node "…/waechter.mjs" init`), which also works from a clone. `waechter report` also accepts `--days` and `--clear` for `--tage` and `--leeren`.
