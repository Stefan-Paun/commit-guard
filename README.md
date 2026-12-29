# waechter

[Deutsche Fassung](README.de.md) · [![test](https://github.com/Stefan-Paun/commit-guard/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/Stefan-Paun/commit-guard/actions/workflows/test.yml)

Claude Code commits and pushes for you. If a key, your private email address or the wrong branch slips in, it is in the history, and in a public repo everybody can read it. waechter looks at every `git commit` and `git push` **before Claude runs it**, and stops it or asks you first.

It is a [Claude Code](https://claude.com/claude-code) hook in plain JavaScript without dependencies. (*Wächter* is German for guard. Only this repository is called `commit-guard`; the plugin, the command and the config are all called `waechter`.)

**A real block.** Claude wants to commit a file with a key to a public repo. This is the answer of the hook, and Claude Code does not run the command:

```
waechter: AWS access key in settings.txt. Public repo, commit blocked.
```

<details>
<summary>Try it in a terminal, without Claude Code</summary>

Recorded with a made-up repo and AWS's documentation example key; run it in any empty folder. The `echo` line hands the hook what Claude Code would send it, and `deny` means that Claude Code does not run the command:

```console
$ git clone -q https://github.com/Stefan-Paun/commit-guard.git
$ git init -q demo && cd demo
$ git config user.email "1+demo@users.noreply.github.com" && git config user.name "Demo"
$ git remote add origin https://github.com/your-user/your-public-repo.git
$ printf 'aws_key=AKIA%s\n' IOSFODNN7EXAMPLE > settings.txt && git add settings.txt
$ echo '{"tool_name":"Bash","tool_input":{"command":"git commit -m \"Add settings\""}}' | WAECHTER_CONFIG=../commit-guard/config.example.json node ../commit-guard/waechter.mjs
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"waechter: AWS access key in settings.txt. Public repo, commit blocked."}}
```

</details>

**Install** in Claude Code (needs Node 18+ and git), then restart it:

```
/plugin marketplace add Stefan-Paun/commit-guard
/plugin install waechter@waechter
```

Then create `~/.config/waechter/config.json` and list your public repos in it. Without that every repo counts as private: a key in the diff makes Claude Code ask you instead of blocking, and the push rules are off.

```json
{ "publicRepoPatterns": ["your-user/your-public-repo"] }
```

More settings: [Configure](#configure). Other ways to install: [`waechter init` or by hand](#install).

### What it does not do

waechter is there for mistakes. It is no lock against an agent or a script that wants to get past it: the parser knows the usual shell syntax, not all of it, and Claude can edit the config like any other file.

- **It only sees Claude's Bash commands** (and file writes, with the [write check](#write-check-optional)). Commands you type yourself, scripts that call git (`./release.sh`, `npm run release`), code in a heredoc for another program and MCP tools pass unseen.
- **Commands from Claude Code's [PowerShell tool](https://code.claude.com/docs/en/tools-reference#powershell-tool) are not checked** either. On Windows that tool is usually on: see [Windows](#windows).
- **The push check does not read content.** It looks at branches, flags and addresses. A key that is already in a commit, for example one you made by hand, goes through on push. Commits in submodules that a push uploads along (`--recurse-submodules`) are not looked at at all.
- **Commits made without `git commit` are not scanned**: `git merge`, `git rebase`, `git cherry-pick`, `git revert` and `git am`, also with `--continue`.
- **Publishing without `git push` is not checked by default**: `gh repo create --push`, `gh repo edit --visibility public`, `gh gist create`. With [`outwardActions`](#other-actions-optional) waechter asks before the most common ones. The text of tags and pull requests is never scanned.
- **It looks before the command runs.** Files count as they are at that moment: in `npm run build && git add -A && git commit …` waechter does not see what the build changes. Nor does it see most other steps of the same line, for example the author addresses in `git merge x && git push`. [These it follows](docs/commands.md#steps-earlier-in-the-same-command).
- **Repos that you have not listed as public** get no push rules, and a finding only asks.
- **It knows 10 key formats.** Other secrets are only found by the [entropy check](#entropy-check-optional), which is off by default.
- **An ignore list in a repo that you cloned counts**, although somebody else wrote it. Read its `.waechter-ignore` before you rely on the check.
- **If the hook cannot start** (no `node` on the `PATH`, a wrong path) or runs into the time limit, Claude Code [carries on without it](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails). [By hand](#manually) you can change that.

Found another gap? [SECURITY.md](SECURITY.md) says how to report it.

### Next to gitleaks and GitHub push protection

waechter adds to a secret scanner and does not replace one. Use [gitleaks](https://github.com/gitleaks/gitleaks) and [GitHub push protection](https://docs.github.com/en/code-security/concepts/secret-security/push-protection) too: both know far more key formats.

| | gitleaks | GitHub push protection | waechter |
|---|---|---|---|
| **When it checks** | when you run it, or as a [pre-commit hook](https://github.com/gitleaks/gitleaks#pre-commit) on every commit | [on GitHub, during the push](https://docs.github.com/en/code-security/concepts/secret-security/push-protection) | [before Claude Code runs the command](https://code.claude.com/docs/en/hooks#pretooluse); not for commands you type yourself |
| **Known key formats** | [222 rules](https://github.com/gitleaks/gitleaks/blob/v8.30.1/config/gitleaks.toml) (default config, v8.30.1) | [long provider list](https://docs.github.com/en/code-security/reference/secret-security/supported-secret-scanning-patterns) | [10 patterns](#what-it-checks) |
| **Keys in commits that already exist** | yes, [scans the history](https://github.com/gitleaks/gitleaks#git) | yes, [blocks the push](https://docs.github.com/en/code-security/concepts/secret-security/push-protection) for the formats it supports | **no** |
| **Your own email, phone number, home path in the diff** | not in the [default rules](https://github.com/gitleaks/gitleaks/blob/v8.30.1/config/gitleaks.toml); possible with [your own rules](https://github.com/gitleaks/gitleaks#configuration) | not in the [pattern list](https://docs.github.com/en/code-security/reference/secret-security/supported-secret-scanning-patterns); possible with [custom patterns](https://docs.github.com/en/code-security/how-tos/secure-your-secrets/customize-leak-detection/define-custom-patterns) (needs Secret Protection) | yes, [once you list them](#configure) |
| **Author address of the commits** | [rules](https://github.com/gitleaks/gitleaks#configuration) match content and paths, not the author | not part of it; a separate [account setting](https://docs.github.com/en/account-and-profile/how-tos/email-preferences/blocking-command-line-pushes-that-expose-your-personal-email-address) checks the latest commit | yes, every unpushed commit (repos you list as public) |
| **`push --all`, `--mirror`, blocked branches** | does not look at the push command | not part of it; [rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) can restrict branches and force pushes | yes (repos you list as public) |

## What it checks

**On `git commit`** it scans the added lines of the staged diff (or `HEAD` diff with `-a` or `-p`). If the same command runs `git add` first, the files that it names count too, as they are on disk, new ones included. The commit message counts too if it is written out in the command (`-m`, `--trailer`) or in a file that exists already (`-F`); what a variable or `$(…)` puts into it is not seen. It looks for the same patterns everywhere:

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

In a public repo the addresses of author and committer must match `requiredEmailPattern` (default: GitHub `noreply` address).

A finding is **denied** in a public repo; in any other repo Claude Code **asks** you.

**On `git push`** to a public repo:

| What it finds | Verdict |
|---|---|
| `--all`, `--mirror`, a refspec with a wildcard, the refspec `:` (every branch that exists on both sides) | denied |
| a branch on `blockedBranches`, as source or destination: `old`, `HEAD:old`, `+old`, `:old`, `--delete origin old`, or an empty push while it is checked out | denied |
| a force push, if you set `blockForcePush` to `true` (**off by default**): `--force`, `-f`, `--force-with-lease`, `--force-if-includes`, `+ref` | denied |
| unpushed commits, also with `--tags`, whose author or committer address does not match `requiredEmailPattern` | denied; asks if another remote that is not listed as public already has them (a private backup, or the upstream of a fork) |
| an annotated tag whose tagger address does not match | denied if the push names the tag; asks if the tag carries somebody else's name |
| the same with `--tags`, `--follow-tags` or `push.followTags` | asks about your own tags (your current name, or an address from `privateEmailPatterns`), because waechter cannot see which ones the remote already has |
| commits or tags that git cannot read | asks |

A remote on `alwaysAskRepoPatterns` always asks, public or not. If the command names no branch or no remote, waechter looks up what git would use, [settings of the remote included](docs/commands.md#where-a-push-goes).

**Commands it cannot read** are unclear: denied in a public repo, asked about anywhere else, always with the reason. Examples are `eval`, a variable as the command or in a push argument, `xargs git push`, and a commit after `git add` of a file that the same command only creates. In a public repo this also stops commands that have nothing to do with git, such as `eval "$(ssh-agent)"`. The whole list, how aliases and other programs are treated, and what can start during the check: [How waechter reads commands](docs/commands.md).

If the check itself fails, waechter asks and names the cause.

### Other actions (optional)

Things can get public without `git push`, and a new remote can send the next push somewhere else. With `"outwardActions": true` (**off by default**) waechter asks before these commands, in every repo, and names the command and its target:

| Command | Asks |
|---|---|
| `gh pr create`, `gh release create`, `gh gist create` | always (everybody who has the link can read a secret gist) |
| `gh repo create` | with `--public` |
| `gh repo edit` | with `--visibility public` or a variable |
| `npm publish` | unless `--dry-run` is given |
| `git remote add <name> <url>`, `git remote set-url <name> <url>` | if the URL matches none of `trustedRemotePatterns`, or contains a variable |

`trustedRemotePatterns` (default empty: every new address asks) is a list of regexes that are searched in the URL. Write the host and your account, starting at the beginning: `"^(https://|git@)github\\.com[:/]your-user/"`. A login in the URL (`https://user:token@…`) does not count for the match and is not shown.

waechter only asks here; it does not read what would be published. Other ways are not covered, for example `gh api`, other package managers, `npx npm publish`, `find -exec`, a `git push` straight to a URL, `gh repo create --private --push`, a script that calls these commands, or an address set with `git config`. While the config is broken, this check is off.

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
- `writeCheck`: `"off"` (default), `"ask"` (Claude Code asks you), `"block"` (denied, Claude sees the reason). The older German names `"aus"`, `"warnen"` and `"blocken"` stay valid; versions before 0.3.0 know only those. Without the plugin you also have to add `Write|Edit|MultiEdit|NotebookEdit` to the hook matcher.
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

## Measured

`npm run messen` sends a fixed list of made-up commands ([`messung/korpus.json`](messung/korpus.json)) through the check, once in a public and once in a private temporary repo. They are never executed. Measured with waechter 0.3.0, Node 22.24.0, Linux and git 2.43.0:

| | Public repo | Private repo |
|---|---|---|
| Cases that this README says it must find | 54 of 54 (52 denied, 2 asked) | 32 of 32 (all asked) |
| False alarms on 154 everyday commands | **6 (all denied)** | **6 (all asked)** |

| Time for the whole hook | Median | 95 % |
|---|---|---|
| Command without git | 40 ms | 44 ms |
| `git commit` | 72 ms | 75 ms |
| `git push` | 83 ms | 87 ms |

The hook starts before every Bash command, so the first row is added to each of them. The six false alarms:

- `git push -u origin "$(git branch --show-current)"`, and the same with the branch in a variable
- `cd "$(git rev-parse --show-toplevel)" && git add -A && git commit …`
- `npm test -- --grep "git commit"` and `python3 -c "print('git commit, then git push')"`
- `eval "$(ssh-agent)"`

The list was written for this project, with the documented cases in mind: it shows that waechter keeps its promises, not how many real leaks it would catch. The times come from a small demo repo (40 runs each) and grow with the size of the diff. Your own numbers: `npm run messen` in a clone, `npm run -s messen -- --json` for machines. It needs no network and does not read your config.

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

**If the hook cannot start** (no `node` on the `PATH`, a wrong path) or runs into the time limit, Claude Code carries on without it and only shows a notice. With `"onFailure": "block"` next to `"command"` it [refuses the command instead](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails); that needs Claude Code 2.1.295 or later, according to its docs. Neither the plugin nor `init` sets it, because without `node` every Bash command would then be blocked. After moving the folder, run `waechter doctor`: it finds a wrong path.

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

Modules: `shell.mjs` (tokenizer), `gitargs.mjs` (git options, push, refspecs), `entropy.mjs` (entropy check), `outward.mjs` (other actions), `waechter.mjs` (checks and hook), `audit.mjs` (log), `report.mjs` (`waechter report`), `setup.mjs` (merging the hook into settings, config validation, no file access) and `cli.mjs` (`init`, `doctor`). Tests: `test/shell.test.mjs`, `test/gitargs.test.mjs`, `test/check.test.mjs` and `test/scope.test.mjs` (temporary repos, made-up data), `test/waechter.test.mjs`, `test/setup.test.mjs`, `test/cli.test.mjs` (home folder bent to a temporary folder, never the real `~/.claude`), `test/entropy.test.mjs` and `test/entropy-check.test.mjs` (entropy check with corpus), `test/audit.test.mjs` (log and report, always in a temp folder), `test/outward.test.mjs` (other actions), `test/messung.test.mjs` ([measurement](#measured), without the times). A CI matrix (ubuntu/macos/windows x Node 18/20/22) is in `.github/workflows/test.yml`.

## License

MIT
