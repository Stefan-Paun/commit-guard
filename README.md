# waechter

[Deutsche Fassung](README.de.md)

A dependency-free [Claude Code](https://claude.com/claude-code) hook that checks `git commit` and `git push` **before Claude runs them**: for keys, for your private data, and for the wrong branch or author address. (*Wächter* is German for guard. Only this repository is called `commit-guard`; the plugin, the command and the config are all called `waechter`.)

It adds to a secret scanner and does not replace one. Use [gitleaks](https://github.com/gitleaks/gitleaks) and [GitHub push protection](https://docs.github.com/en/code-security/concepts/secret-security/push-protection) too: both know far more key formats.

| | gitleaks | GitHub push protection | waechter |
|---|---|---|---|
| **When it checks** | when you run it, or as a [pre-commit hook](https://github.com/gitleaks/gitleaks#pre-commit) on every commit | [on GitHub, during the push](https://docs.github.com/en/code-security/concepts/secret-security/push-protection) | [before Claude Code runs the command](https://code.claude.com/docs/en/hooks#pretooluse); not for commands you type yourself |
| **Known key formats** | [222 rules](https://github.com/gitleaks/gitleaks/blob/v8.30.1/config/gitleaks.toml) (default config, v8.30.1) | [long provider list](https://docs.github.com/en/code-security/reference/secret-security/supported-secret-scanning-patterns) | [10 patterns](#what-it-checks) |
| **Keys in commits that already exist** | yes, [scans the history](https://github.com/gitleaks/gitleaks#git) | yes, [blocks the push](https://docs.github.com/en/code-security/concepts/secret-security/push-protection) for the formats it supports | **no** |
| **Your own email, phone number, home path in the diff** | not in the [default rules](https://github.com/gitleaks/gitleaks/blob/v8.30.1/config/gitleaks.toml); possible with [your own rules](https://github.com/gitleaks/gitleaks#configuration) | not in the [pattern list](https://docs.github.com/en/code-security/reference/secret-security/supported-secret-scanning-patterns); possible with [custom patterns](https://docs.github.com/en/code-security/how-tos/secure-your-secrets/customize-leak-detection/define-custom-patterns) (needs Secret Protection) | yes, [once you list them](#configure) |
| **Author address of the commits** | [rules](https://github.com/gitleaks/gitleaks#configuration) match content and paths, not the author | not part of it; a separate [account setting](https://docs.github.com/en/account-and-profile/how-tos/email-preferences/blocking-command-line-pushes-that-expose-your-personal-email-address) checks the latest commit | yes, every unpushed commit (repos you list as public) |
| **`push --all`, `--mirror`, blocked branches** | does not look at the push command | not part of it; [rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) can restrict branches and force pushes | yes (repos you list as public) |

**A real block.** Recorded with a made-up repo and AWS's documentation example key; run it in any empty folder. The `echo` line hands the hook what Claude Code would send it; `deny` means Claude Code does not run the command:

```console
$ git clone -q https://github.com/Stefan-Paun/commit-guard.git
$ git init -q demo && cd demo
$ git config user.email "1+demo@users.noreply.github.com" && git config user.name "Demo"
$ git remote add origin https://github.com/your-user/your-public-repo.git
$ printf 'aws_key=AKIA%s\n' IOSFODNN7EXAMPLE > settings.txt && git add settings.txt
$ echo '{"tool_name":"Bash","tool_input":{"command":"git commit -m \"Add settings\""}}' | WAECHTER_CONFIG=../commit-guard/config.example.json node ../commit-guard/waechter.mjs
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"waechter: AWS access key in settings.txt. Public repo, commit blocked."}}
```

**Install** in Claude Code (needs Node 18+ and git), then restart it:

```
/plugin marketplace add Stefan-Paun/commit-guard
/plugin install waechter@waechter
```

Without a config, every repo counts as private: a key in the diff makes Claude Code ask you instead of blocking. List your public repos to get blocks and the push rules: [Configure](#configure). Other ways to install: [`waechter init` or by hand](#install).

**What it does not do**

- **The push check does not read content.** It looks at branches, flags and author addresses. A key that is already in a commit, for example one you made by hand, goes through on push.
- **It looks before the command runs.** Files count as they are at that moment: in `npm run build && git add -A && git commit …` waechter does not see what the build changes. Nor does it see most other steps of the same line, for example the author addresses in `git merge x && git push`. It only follows `cd`, `export`, `git add`, `git switch`/`git checkout`, `git tag`, `git remote add`/`set-url` and the identity and push settings of `git config`. A `cd` to an existing folder counts as done, even behind a condition.
- **Commands from Claude Code's [PowerShell tool](https://code.claude.com/docs/en/tools-reference#powershell-tool) are not checked**, only Bash commands. On Windows that tool is usually on: see [Windows](#windows).

## What it checks

**On `git commit`** it scans the added lines of the staged diff (or `HEAD` diff with `-a` or `-p`). If the same command runs `git add` first, the files that it names count too, as they are on disk, new ones included. The commit message (`-m`, `--trailer`, `-F` with a file that exists already) is checked for the same patterns:

| # | Pattern | Source |
|---|---------|--------|
| 1 | Anthropic API key | built in |
| 2 | OpenAI API key | built in |
| 3 | ElevenLabs key | built in |
| 4 | GitHub token | built in |
| 5 | AWS access key ID | built in |
| 6 | Twilio SID | built in |
| 7 | Private key block (also PGP) | built in |
| 8 | Slack token (`xox…`) | built in |
| 9 | Stripe live key (`sk_live_`, `rk_live_`) | built in |
| 10 | Google API key (`AIza…`) | built in |
| 11 | Private email addresses | `privateEmailPatterns` |
| 12 | Phone numbers | `phonePatterns` |
| 13 | Private paths (public repos only) | `privatePathPatterns` |

The OpenAI pattern ignores `sk-` inside words and slugs (`disk-encryption-…`).

**Sensitive file names** (`sensitiveFilePatterns`, **off by default**): whole files that a content pattern misses. Staged names (with `-a` or paths: the changed files) are matched against regexes and reported as `Sensitive file: <path>` (deleted files are not). Set `"sensitiveFilePatterns": "default"` for the recommended list (`.env` and `.env.*` except `.example`/`.sample`/`.template`, `id_rsa`/`id_ed25519`/`id_ecdsa`/`id_dsa`, `*.pem`, `*.p12`, `*.pfx`, `*.keychain`, `*.kdbx`, `.npmrc`, `.netrc`, `credentials.json`) or give your own regex list; `[]` switches it off.

In a public repo it also requires the author to match `requiredEmailPattern` (default: GitHub `noreply` address).

**On `git push`**: in public repos it denies `--all`/`--mirror`, wildcard refspecs, the refspec `:` (every branch that exists on both sides), branches on `blockedBranches` (checked for the source **and** the destination of every refspec: `HEAD:old`, `HEAD:refs/heads/old`, `+old`, `:old`, `--delete origin old`; an empty push or `HEAD` means the current branch, and after `git switch` or `git checkout` in the same command the new one too), and unpushed commits (including `--tags`) whose author or committer email does not match `requiredEmailPattern`. If such commits are new for the target but already on another remote that is not listed as public (a private backup, or the upstream of a fork), it asks instead. An annotated tag carries an address of its own, the tagger's. If it does not match, a push that names the tag is denied; it only asks if the tag carries somebody else's name. With `--tags` or `--follow-tags` (also `push.followTags`) waechter asks about your own tags that do not match (they carry your current name or an address from `privateEmailPatterns`), because it cannot see which ones the remote already has; a tag that the same command makes first counts there with the address it will get. Remotes on `alwaysAskRepoPatterns` always ask first. If you push to a remote other than `origin` (by name, `--repo` or URL), that URL counts for `publicRepoPatterns`/`alwaysAskRepoPatterns` too. If you name none, waechter looks up the one git would use (`branch.<name>.pushRemote`, `remote.pushDefault`, `branch.<name>.remote`, the only remote, `origin`); separate push URLs (`pushurl`) count as well. So do the remote's settings: `remote.<name>.mirror=true` acts like `--mirror`, and `remote.<name>.push` supplies the refspecs when the command names none, and the destination when it names a branch without one. Otherwise `push.default` counts: `matching` acts like `:`, and with `upstream` the branch in `branch.<name>.merge` is checked as the destination.

**Force push** (`blockForcePush`, **off by default**): when `true`, public repos deny `--force`, `-f` (also in clusters like `-uf`), `--force-with-lease`, `--force-if-includes` and `+ref` refspecs.

**How commands are read.** A small built-in shell parser (`shell.mjs`, no dependencies) replaces the old regex. It understands quotes and backslashes, `&&` `||` `;` `|` `&` and newlines, `( ... )`, `$( ... )`, backticks, heredocs, redirections, leading `VAR=x`, `export VAR=x`, `env`, `command`, `sudo`, `time`, `nohup`, `nice`, `timeout`, `xargs`, `cd` (also inside subshells) and `bash -c '...'` / `sh -c` / `zsh -c` (nested up to 8 levels). `gitargs.mjs` then reads global git options (`-C <path>` repeated and quoted, `-c k=v`, `--git-dir`, `--work-tree`, `GIT_DIR=...`, `GIT_INDEX_FILE=...`, `--no-pager`, `-p`, `--exec-path`) so the check inspects exactly the repository git would use.

Anything it cannot read safely is **unclear**: an open quote, `eval`, a variable or substitution as the command name, a variable in a push argument, `{a,b}` or `{1..3}` in a push argument or commit path (write the names out), a push or commit started by `xargs`, `cd "$X"`, `cd -`, a commit or push in a folder or repo that does not exist yet (`git init && git add . && git commit`, `git worktree add ../wt && cd ../wt && git push`; run the commit or push as its own command), one that cannot be entered or read (after a `cd` that fails, the shell stays where it was), a commit or push that takes identity or target from a variable or another file (`--config-env`, `include.path`, `GIT_CONFIG_GLOBAL=...`, `HOME=...`), a shell reading from stdin, `git -c alias.*`. Unclear commands are treated strictly with an explanatory message: **deny** in a public repo, **ask** otherwise (and only when `git` or something that could hide it is involved).

Note that "unclear -> deny" in public repos also hits commands that are not git at all: while the current directory is a public repo, something like `eval "$(ssh-agent)"` (or any `eval`, `bash` reading stdin, variable as command name) is blocked too, because waechter cannot rule out that it hides a push. Rewrite such a command as plain steps, or run it from a directory that is not a public repo.

**Other programs and aliases.** Known wrappers are unpacked and checked as git (`env`, `command`, `sudo`, `time`, `nohup`, `nice`, `timeout`, `xargs`, `exec`, `caffeinate`, `arch`). With `xargs` a push or commit is also unclear, because the branches or paths it appends from its input cannot be seen. A program other than git (except text-only ones such as `echo`, `grep`, `cat`, and commands like `gh pr`, `gh issue` and `gh release`, whose arguments are text for GitHub) whose arguments contain the word `git` followed by `push` or `commit` (`find . -exec git push ... \;`, `python3 -c "os.system('git push ...')"`, `ssh host git push`) is **denied** in a public repo and **asks** elsewhere, and so are `git submodule foreach` and `git bisect run` with such a command. This also hits harmless commands that merely mention it, such as `npm test -- --grep "git commit"`, but not paths and addresses such as `src/git/push.js`. The commands of `git rebase --exec` are checked like typed ones, `git subtree push` like a push of `HEAD` (or the source it names) to its target branch. Heredoc bodies are not read. Long git options may be abbreviated (`--mir`, `--force-w`): waechter matches them by unique prefix; an ambiguous prefix is unclear. An unknown subcommand is looked up as an alias (`git config --get alias.<name>`) and the expansion is checked; if it cannot be resolved it is unclear. waechter's own git calls are hardened: of the `-c` options of the checked command, and of the settings in Claude Code's own environment (`GIT_CONFIG_COUNT`, there `safe.directory` too), only `user.*`, `author.*`, `committer.*`, `url.*`, `branch.*`, `push.default`, `push.followTags`, `remote.pushDefault` and the `url`, `pushurl`, `push` and `mirror` of a remote are passed on, `core.fsmonitor=false`, `core.hooksPath=/dev/null`, `diff.submodule=short` and `log.showSignature=false` are always set, hooks from the git config (`hook.<name>.command`, git 2.54+) are off while the working tree is read, diffs run with `--no-ext-diff --no-textconv`, and variables such as `GIT_EXTERNAL_DIFF` and `GIT_PAGER` are removed. That keeps these programs out of the hook, but it is no sandbox. Two kinds of programs from the repo's own `.git/config` can still start during the check, as they would for `git status`, `git diff` or the commit itself: clean filters (`filter.<name>.clean`/`process`, e.g. git-lfs) with `git commit -a`, `-p` or paths and after a `git add` in the same command, because waechter compares what would really be committed (only new files are read as they are on disk), and in a partial clone the transport git uses to fetch missing objects. A normal `git clone` does not bring a `.git/config` along; be careful with an unpacked archive that contains a `.git` folder.

**Changes to earlier behaviour** (things that used to slip through are now found): `git -C` with quotes or several times, `git -c k=v push`, `bash -c 'git push'`, `VAR=x git push`, `$(git push)`, `git push origin HEAD:old`, `+old`, `old:other` and the destination of a refspec; `git commit -am`, `git commit <paths>` and `-c user.email=...`, `GIT_AUTHOR_EMAIL=...`, `--author=...`; the committer address is now checked on commit as well. The directory of an earlier `cd` is followed. If the commits to push cannot be read, waechter asks instead of silently passing.

Findings in a public repo are **denied**; in any other repo Claude Code **asks** you. If the hook itself fails, it asks.

Limitations: it parses the command string and never executes or evaluates anything. A file that `git add` names but that does not exist yet makes the command unclear (`echo x > new.txt && git add new.txt && git commit …`; run the commit as its own command). Scripts that call git are not detected, nor are aliases and functions from your shell profile; git's own aliases are (see above).

## False positives (allow list)

Fixtures with fake keys would block you again and again. Two ways to make exceptions, both for the **commit** check:

- `allowPaths` in the config: list of regexes on the repo-relative path; findings in matching files are ignored.
- `.waechter-ignore` in the repo root, one entry per line: a glob (`test/fixtures/**`; `**` any depth, `*` one folder, without `/` it matches in every folder) or `pattern:<Name>@<glob>` for one pattern only (`pattern:Twilio SID@docs/*.md`; the entropy check is called `High entropy`). `#` starts a comment.

Safety: only the **committed** version of `.waechter-ignore` counts, and a `git commit` that adds or changes it asks first (`ignore list changed`). If `git add` runs in the same command, waechter compares the file itself and asks as well (`ignore list may change`); so it does when the command names the file anywhere outside the commit message. It does not see a step of the same command that changes the file without naming it (a script, `git stash pop`), nor a list that comes in with `git merge`, `git pull`, `git cherry-pick` or `git rebase`. `git log -- .waechter-ignore` shows when the list was changed.

```
# .waechter-ignore
test/fixtures/**
pattern:Twilio SID@docs/*.md
```

## Write check (optional)

With `writeCheck` set, the hook also looks at `Write`, `Edit`, `MultiEdit` and `NotebookEdit` calls and scans only the **new** content (for edits: each inserted text on its own) with the same patterns as the commit check, *before* the file is written.

- Applies only to files inside a git repo that counts as public (`publicRepoPatterns`) and that are **not** git-ignored (`git check-ignore`), so a `.env` listed in `.gitignore` is fine. No repo or a private repo: nothing happens.
- `writeCheck`: `"off"` (default), `"ask"` (Claude Code asks you), `"block"` (denied, Claude sees the reason). The older German names `"aus"`, `"warnen"` and `"blocken"` stay valid; versions before 0.2.2 know only those. Without the plugin you also have to add `Write|Edit|MultiEdit|NotebookEdit` to the hook matcher.
- Skipped: obvious placeholders (`xxx`, `example`, `changeme`, `<...>`, long runs of one character), paths matching `writeCheckIgnorePaths` (regexes on the repo-relative path, e.g. test fixtures), lines containing `waechter:allow` (or `waechter:erlaubt`), binary content and content larger than `writeCheckMaxBytes` (default 1000000).
- The message names the pattern and line; the value is never printed or logged, only masked (first 4 characters + length). It tells the agent to use an environment variable, a git-ignored file or the keychain instead.

Matcher for the hook: `"matcher": "Bash|Write|Edit|MultiEdit|NotebookEdit"`.

## Entropy check (optional)

The fixed patterns only know known key formats. With `entropyCheck` the hook also looks for **unknown secrets**: long random strings (`entropy.mjs`, no dependencies). It runs on the added lines of `git commit` and, when `writeCheck` is on, on the new content of `Write`/`Edit`.

- **Candidates:** runs of at least `entropyMinLength` (20) characters from the base64/hex/URL-safe alphabet. Shannon entropy is compared with a threshold per alphabet: `entropyHexThreshold` (3.0 bits) for hex, `entropyBase64Threshold` (4.8 bits) for everything else; shorter strings cannot reach the full entropy, so the threshold is scaled by `log2(min(length, alphabet)) / log2(alphabet)`.
- **Context decides:** a finding is a *possible secret* only after a name such as `key`, `token`, `secret`, `passw`, `auth`, `credential`, `session`, `cookie`, `salt` (`TOKEN=…`, `"client_secret": "…"`, `--token …`, `<password>…`, `Authorization: Bearer …`). Anything else is only a *hint*: a random string in another assignment, or one of at least `entropyHintLength` (32) characters without any context. Hex strings only count after a secret name.
- **Not reported:** git hashes and checksums (hex without a secret name, names with a part like `sha`, `commit`, `hash`, `digest`, `integrity`, `etag`: `password_hash` or `commitSha`, but not `SHARED_SECRET`), `sha512-…` integrity values, UUIDs, data URLs and base64 images/fonts, placeholders (`example`, `changeme`, `your-…`, `xxx`, `<…>`), identifiers, words and paths (mostly word-like runs), repetitive strings, OpenSSH public keys, names with the part `public` or `publishable` (`PUBLIC_KEY`, but also `PUBLIC_API_SECRET`), the inside of PEM blocks (certificates; private keys are found by the fixed pattern), lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `go.sum`, `*.lock`, …), `*.min.js`/`*.min.css`, `*.map`, paths matching `entropyIgnorePaths` and lines with `waechter:erlaubt`/`waechter:allow`.
- **Levels**, named like those of the write check: `"off"` (**default**), `"ask"` (every finding asks), `"block"` (a possible secret counts like a fixed pattern: denied in a public repo, asked elsewhere; for writes it follows `writeCheck`). Hints only ever ask.
- The message names file and line and masks the value (first 4 characters + length); the value itself is never printed.
- **Measured:** the test corpus (`test/entropy.test.mjs`) has 50 made-up secrets in realistic assignments (base62, base64, base64url and hex, 20 to 64 characters, generated at run time) and 44 lines that must not alarm (git hashes, checksums, integrity values, lockfile lines, UUIDs, base64 images, long words, identifiers, paths, an SSH public key, placeholders, numbers). Result: **50/50 found (100 %), 0/44 false alarms**; the test requires at least 90 % and at most 2. On random strings of 20 characters about 3 % are missed (mostly because they look like words); from 32 characters on less than 1 %.

## Audit log and `waechter report`

waechter keeps a small local log of its decisions so you can see whether it helps and where it gets in the way.

- **What is logged:** one JSON line per warning (`ask`) or block (`deny`) with exactly five fields: `zeit` (ISO time), `entscheidung` (`geblockt`, `gewarnt`, with `auditAllowed` also `erlaubt`), `regel` (fixed list, e.g. `gesperrter-branch`, `geheimnis`, `force-push`, `unklarer-befehl`), `repo` (folder name of the repo, the full path only with `auditFullPath`) and `befehl` (kind only: `git push`, `git commit`, `Write`, `anderes Programm`, …).
- **What is never logged:** the command itself, commit messages, file names or contents, the reason text, secret values (not even masked), remote URLs. Fields come from an allow list and are length-capped.
- **Where:** `auditDir`, else `$XDG_DATA_HOME/waechter/audit.jsonl`, else `~/.local/share/waechter/audit.jsonl` (Windows: `%USERPROFILE%\.local\share\waechter`). Folder `0700`, file `0600`. After `auditMaxBytes` (default 1 MB) the file is rotated; three generations (`.1`–`.3`) are kept.
- **Robust:** the log is written after the hook has answered; a failure never changes or blocks the decision, it is reported once on stderr. Parallel hooks append whole lines (two hooks rotating at the same moment may mix up an old generation; the current lines stay intact). Without a readable config nothing is logged.
- **Switch off:** `"auditLog": false`.

```
node waechter.mjs report [--days 7] [--repo NAME] [--format text|json|md]
node waechter.mjs report --clear
```

Run it in a clone of this repo; it reads the same log if you installed the plugin. `--days` and `--clear` are the English names of `--tage` and `--leeren`. **The report itself is in German**, like the words in the log: `geblockt` = blocked, `gewarnt` = asked, `erlaubt` = allowed, `Fälle` = cases, `geheimnis` = secret, `identitaet` = author address. Shortened example:

```
waechter-Bericht: letzte 7 Tage (alle Repos)
Fälle: 5 (geblockt 4, gewarnt 1, erlaubt 0)

Nach Regel:
  geheimnis   3
  all-mirror  1
  identitaet  1
…
Letzte 5 Fälle:
  2026-12-27 16:46  geblockt  identitaet  demo  git commit
  2026-12-27 16:46  geblockt  all-mirror  demo  git push
…
```

The report shows sums per decision, rule and repo, a small text chart per day, the last 10 cases and rules that warn especially often (at least 5 warnings and a quarter of all warnings: candidates for an exception). Broken lines are skipped and counted. `--days 0` covers everything. `--clear` moves the log (all generations) to `audit.jsonl….sicherung-<time>` instead of deleting it.

## Install

Requires Node 18+ (`node` on your `PATH`) and git. waechter is not on npm: the package called `waechter` there is a different project, so do not start the hook with `npx waechter`.

### As a plugin

In Claude Code:

```
/plugin marketplace add Stefan-Paun/commit-guard
/plugin install waechter@waechter
```

Then restart Claude Code (or run `/reload-plugins`) and check with `/hooks` that the `PreToolUse` hook is listed. The plugin's matcher already includes `Write|Edit|MultiEdit|NotebookEdit`, so the [write check](#write-check-optional) only needs `writeCheck` in the config; while it is `off` (default), writes pass untouched. One exception: if the config file cannot be parsed, waechter asks on writes as well as on commands.

The config is **not** part of the plugin: it stays in `~/.config/waechter/config.json` (see [Configure](#configure)). If you installed the hook by hand before, remove that `settings.json` entry, otherwise every command is checked twice.

Updates arrive only when the version in `.claude-plugin/plugin.json` changes: run `/plugin marketplace update waechter`, then update the plugin in `/plugin`.

### With `waechter init`

```
git clone https://github.com/Stefan-Paun/commit-guard.git
node commit-guard/waechter.mjs init     # shows the change to ~/.claude/settings.json, asks, keeps a backup
node commit-guard/waechter.mjs doctor   # checks everything and runs a self-test
```

**`waechter init`** adds the hook to Claude Code's `settings.json` and creates a starter config `{ "publicRepoPatterns": [] }` if there is none (nothing beyond the defaults; `config.example.json` shows all keys).

- It first prints exactly what would change (a diff) and writes only after you confirm, or with `--yes`. `--dry-run` never writes.
- Before changing the file it keeps a copy next to it (`settings.json.waechter-backup-<time>`).
- Other hooks, their order and unknown fields stay as they are. An existing waechter entry is recognised (no duplicate; only an entry that is exactly `node "…/waechter.mjs"` or `waechter` counts). A symlinked `settings.json` stays a symlink. Broken JSON stops it with a clear message instead of overwriting.
- `waechter init --remove` takes exactly its own entry out again.
- Settings folder: `--target <dir>`, else `WAECHTER_CLAUDE_DIR`, else `CLAUDE_CONFIG_DIR`, else `~/.claude`. Config file: `--config <file>`, else the usual config path (see below). The path to waechter must not contain `"`, `$`, `` ` `` or (outside Windows) `\`, because Claude Code runs the hook through a shell. `--matcher` sets the hook matcher (default `Bash`; for the write check use `Bash|Write|Edit|MultiEdit|NotebookEdit`).

**`waechter doctor`** checks the Node.js version, git, that `settings.json` is readable and contains the hook for `Bash`, that the script path exists, and every config field (wrong types and invalid regexes are errors, unknown fields are warnings). It warns if Claude's PowerShell tool may be on, because its commands are not checked. Then it feeds the hook two made-up inputs in a temporary repo (a harmless `git status` must pass, a commit with a made-up key in a public repo must be denied). Each line is ✓, ⚠ or ✗, failed checks come with one sentence on how to fix them. With the plugin no entry in `settings.json` is needed: `doctor` sees that the plugin is switched on and tests the installed copy. If both are there, it warns. Exit code 0 (fine) or 1 (problems); `--json` for machine-readable output. doctor writes nothing outside a temporary folder.

Without a subcommand, `waechter.mjs` is the hook and reads the tool call from stdin.

Use either the plugin or `init`, not both: otherwise every command is checked twice.

### Manually

Clone this repo, then add to `~/.claude/settings.json` (with the path of your clone):

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [{ "type": "command", "command": "node $HOME/path/to/commit-guard/waechter.mjs" }]
      }
    ]
  }
}
```

## Configure

The config is `~/.config/waechter/config.json` (or the file `WAECHTER_CONFIG` points at). `waechter init` creates it; with the plugin or a manual install, create the folder first:

```
mkdir -p ~/.config/waechter
```

This is enough to start; put in your own public repo:

```json
{
  "publicRepoPatterns": ["your-user/your-public-repo"]
}
```

Each entry is a regex that is searched in the URL of `origin` (`git remote get-url origin`), so `your-user/` covers all your repos. In these repos findings are blocked instead of asked, the push rules apply, and commits need a GitHub `noreply` author address (`requiredEmailPattern` changes that).

All other keys are optional. [`config.example.json`](config.example.json) shows every one of them, and `DEFAULT_CONFIG` in [`waechter.mjs`](waechter.mjs) explains each in one line; take over only the keys you need, because its values are placeholders and it switches on `sensitiveFilePatterns`, which is off by default. Most keys are lists of regex strings, the others are switches (`true`/`false`), numbers or single strings; `waechter doctor` reports wrong types. A value that would break a check or silently change it (an unknown level, a text where a list belongs, an invalid regex) counts as a broken config: until it is fixed, waechter names the field and asks before every commit, push and file write. Without a config only the 10 built-in secret patterns run and no repo counts as public.

Large diffs: if the staged diff (or the push log) is bigger than `maxDiffMegabytes` (default 20) or git takes longer than 10 s, waechter does not pass silently but asks: "diff too large or too slow to scan, check manually". To keep big commits scannable, `skipScanPaths` (default empty, opt-in) takes git globs such as `**/package-lock.json` or `**/*.min.js` that are excluded from the commit scan. The globs count from the top of the repo, wherever the commit runs. If git cannot produce the diff at all, waechter asks as well. Files git treats as binary (a NUL byte, UTF-16, `-diff` in `.gitattributes`) are scanned as text and count towards the limit; text inside compressed formats (zip, docx, most PDFs) is not visible to the scan. Skipped paths are not checked at all, so use it sparingly.

### Windows

**Turn the PowerShell tool off, otherwise commits and pushes can run unchecked.** On Windows Claude Code has its own [PowerShell tool](https://code.claude.com/docs/en/tools-reference#powershell-tool). With Git Bash installed it is on by default for claude.ai and Console accounts, and Claude then prefers it; without Git Bash there is no Bash tool at all. waechter only checks Bash commands. So install [Git for Windows](https://git-scm.com/downloads/win) (it includes Git Bash) and add this to `settings.json`:

```json
{
  "env": { "CLAUDE_CODE_USE_POWERSHELL_TOOL": "0" }
}
```

`waechter doctor` warns if it is missing. All of this comes from the Claude Code docs and has not been tried on a Windows machine.

Claude Code runs commands of the Bash tool through Git Bash, so the parser reads POSIX shell syntax. Quote Windows paths (`git -C "C:\work\repo" push`) or use Git-Bash style (`/c/work/repo`, converted automatically; `/cygdrive/c/work/repo` too). `waechter init` writes the hook entry with the full path. By hand, in `%USERPROFILE%\.claude\settings.json` (use `$HOME` in the command: `%USERPROFILE%` is only expanded by cmd.exe, and Claude Code runs hooks through Git Bash or PowerShell):

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [{ "type": "command", "command": "node \"$HOME/tools/commit-guard/waechter.mjs\"" }]
      }
    ]
  }
}
```

The default config path is `%USERPROFILE%\.config\waechter\config.json`; set `XDG_CONFIG_HOME` or `WAECHTER_CONFIG` to use another place. The file may start with a byte order mark or be UTF-16, which is what Windows PowerShell 5.1 writes.

## Test

```
npm test
```

Modules: `shell.mjs` (tokenizer), `gitargs.mjs` (git options, push, refspecs), `entropy.mjs` (entropy check), `waechter.mjs` (checks and hook), `audit.mjs` (log), `report.mjs` (`waechter report`), `setup.mjs` (merging the hook into settings, config validation, no file access) and `cli.mjs` (`init`, `doctor`). Tests: `test/shell.test.mjs`, `test/gitargs.test.mjs`, `test/check.test.mjs` and `test/scope.test.mjs` (temporary repos, made-up data), `test/waechter.test.mjs`, `test/setup.test.mjs`, `test/cli.test.mjs` (home folder bent to a temporary folder, never the real `~/.claude`), `test/entropy.test.mjs` and `test/entropy-check.test.mjs` (entropy check with corpus), `test/audit.test.mjs` (log and report, always in a temp folder). A CI matrix (ubuntu/macos/windows x Node 18/20/22) is in `.github/workflows/test.yml`.

## License

MIT
