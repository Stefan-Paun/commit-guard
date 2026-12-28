# How waechter reads commands

[Deutsche Fassung](commands.de.md) · [Back to the README](../README.md)

waechter never runs or evaluates the command. It takes the text apart, finds the `git commit` and `git push` calls in it, and asks git about the repo they would run in.

## What the parser understands

A small tokenizer of its own (`shell.mjs`, no dependencies) reads:

- quotes, backslashes, `&&` `||` `;` `|` `&`, line breaks, `( ... )`, `$( ... )`, backticks, heredocs and redirections
- `VAR=x` in front of a command, `export VAR=x`, and `cd`, also inside subshells
- wrappers, which it unpacks: `env`, `command`, `sudo`, `time`, `nohup`, `nice`, `timeout`, `xargs`, `exec`, `caffeinate`, `arch`
- `bash -c '...'`, `sh -c` and `zsh -c`, nested up to 8 levels

`gitargs.mjs` then reads git's global options: `-C <path>` (repeated and quoted), `-c k=v`, `--git-dir`, `--work-tree`, `GIT_DIR=...`, `GIT_INDEX_FILE=...`, `--no-pager`, `-p`, `--exec-path`. So the check looks at the repository that git would use. Long options may be abbreviated (`--mir`, `--force-w`); they are matched by unique prefix, and an ambiguous prefix is unclear.

It knows the usual shell syntax, not all of it. A command that is written to hide a git call can get past it. Scripts that call git are not read, and neither are the bodies of heredocs, or aliases and functions from your shell profile.

## Steps earlier in the same command

The hook runs before the command, so what an earlier step will do has not happened yet. waechter follows these steps:

- `cd` and `export`. A `cd` to an existing folder counts as done, even behind a condition.
- `git add`: the files that it names are checked as they are on disk, new ones included. If the paths cannot be known (a variable, `xargs`, `{a,b}`), every changed file counts, and the message says so. What is staged already counts as well, because the `add` may fail; the message then says `(staged earlier)`. New files are read before any clean filter has run on them.
- `git switch` and `git checkout`: a push is checked for the old and the new branch.
- `git tag`: a tag that the command makes first counts with the address it will get.
- `git remote add`/`set-url`, and the identity and push settings of `git config`.

It does not see what other steps do, for example a build that changes files, or the commits that `git merge` brings in.

## Where a push goes

- An empty push or `HEAD` means the current branch.
- If the command names no remote, waechter looks up the one git would use: `branch.<name>.pushRemote`, `remote.pushDefault`, `branch.<name>.remote`, the only remote, `origin`.
- If it names another remote than `origin` (by name, `--repo` or URL), the URL of that one counts for `publicRepoPatterns` and `alwaysAskRepoPatterns` too. Separate push URLs (`pushurl`) count as well.
- `remote.<name>.mirror=true` acts like `--mirror`. `remote.<name>.push` supplies the refspecs when the command names none, and the destination when it names a branch without one.
- Otherwise `push.default` counts: `matching` acts like the refspec `:`, and with `upstream` the branch in `branch.<name>.merge` is checked as the destination.

## Unclear commands

What waechter recognises as unreadable is **unclear**: denied in a public repo, asked about anywhere else, always with the reason. This applies only if `git`, or something that could hide it, is involved.

- an open quote, `eval`, a shell that reads from stdin, a variable or substitution as the command name
- a variable in a push argument, `{a,b}` or `{1..3}` in a push argument or commit path (write the names out)
- a push or commit started by `xargs`: the branches or paths that it appends cannot be seen
- `cd "$X"` and `cd -`
- a commit or push in a folder or repo that does not exist yet (`git init && git add . && git commit`, `git worktree add ../wt && cd ../wt && git push`), and a commit after `git add` of a file that does not exist yet: run the commit or push as its own command
- a commit or push in a folder that cannot be entered (after a `cd` that fails, the shell stays where it was) or in a repo that git cannot read
- a commit or push that takes identity or target from a variable or another file (`--config-env`, `include.path`, `GIT_CONFIG_GLOBAL=...`, `HOME=...`)
- `git -c alias.*`, and an unknown subcommand that is no alias either

In a public repo this also stops commands that have nothing to do with git, such as `eval "$(ssh-agent)"`, because waechter cannot rule out that they hide a push. Write such a command as plain steps, or run it from a folder that is not a public repo.

## Other programs and aliases

If the arguments of a program other than git contain the word `git` followed by `push` or `commit` (`find . -exec git push ... \;`, `python3 -c "os.system('git push ...')"`, `ssh host git push`), the command is denied in a public repo and asked about elsewhere. The same goes for `git submodule foreach` and `git bisect run`.

Not affected are programs that only handle text (`echo`, `grep`, `cat` and others), commands of the GitHub CLI whose arguments are text for GitHub (`gh pr`, `gh issue`, `gh release`, `gh api` and others), and paths and addresses such as `src/git/push.js`. A harmless command that merely mentions it is still stopped, for example `npm test -- --grep "git commit"`.

The commands of `git rebase --exec` are checked like typed ones, `git subtree push` like a push of `HEAD` (or the source it names) to its target branch. An unknown subcommand is looked up as an alias (`git config --get alias.<name>`), and what it expands to is checked.

## What can start during the check

waechter's own git calls are hardened, so that the command, the repo or the environment cannot use them to start a program:

- Of the `-c` options of the checked command, and of the settings in Claude Code's own environment (`GIT_CONFIG_COUNT`), only these are passed on: `user.*`, `author.*`, `committer.*`, `url.*`, `branch.*`, `push.default`, `push.followTags`, `remote.pushDefault`, and the `url`, `pushurl`, `push` and `mirror` of a remote. From the environment `safe.directory` too.
- `core.fsmonitor=false`, `core.hooksPath=/dev/null`, `diff.submodule=short` and `log.showSignature=false` are always set, and diffs run with `--no-ext-diff --no-textconv`.
- Hooks from the git config (`hook.<name>.command`, git 2.54+) are off while the working tree is read.
- Variables such as `GIT_EXTERNAL_DIFF` and `GIT_PAGER` are removed.

This is no sandbox. Two kinds of programs from the repo's own `.git/config` can still start, as they would for `git status`, `git diff` or the commit itself:

- clean filters (`filter.<name>.clean`/`process`, e.g. git-lfs) with `git commit -a`, `-p` or paths and after a `git add` in the same command, because waechter compares what would really be committed
- in a partial clone, the transport that git uses to fetch missing objects

A normal `git clone` does not bring a `.git/config` along. Be careful with an unpacked archive that contains a `.git` folder.
