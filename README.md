# waechter

A dependency-free [Claude Code](https://claude.com/claude-code) `PreToolUse` hook that checks `git commit` and `git push` commands before Claude runs them.

> Catches common mistakes, not a full secret scanner. Use [gitleaks](https://github.com/gitleaks/gitleaks) too.

## What it checks

**On `git commit`** it scans the added lines of the staged diff (or `HEAD` diff with `-a`):

| # | Pattern | Source |
|---|---------|--------|
| 1 | Anthropic API key | built in |
| 2 | OpenAI API key | built in |
| 3 | ElevenLabs key | built in |
| 4 | GitHub token | built in |
| 5 | AWS access key ID | built in |
| 6 | Twilio SID | built in |
| 7 | Private key block | built in |
| 8 | Private email addresses | `privateEmailPatterns` |
| 9 | Phone numbers | `phonePatterns` |
| 10 | Private paths (public repos only) | `privatePathPatterns` |

In a public repo it also requires the author to match `requiredEmailPattern` (default: GitHub `noreply` address).

**On `git push`**: in public repos it denies `--all`/`--mirror`, wildcard refspecs, branches on `blockedBranches` (checked for the source **and** the destination of every refspec: `HEAD:old`, `HEAD:refs/heads/old`, `+old`, `:old`, `--delete origin old`; an empty push or `HEAD` means the current branch), and unpushed commits (including `--tags`) whose author or committer email does not match `requiredEmailPattern`. Remotes on `alwaysAskRepoPatterns` always ask first. If you push to a remote other than `origin` (by name, `--repo` or URL), that URL counts for `publicRepoPatterns`/`alwaysAskRepoPatterns` too.

**Force push** (`blockForcePush`, **off by default**): when `true`, public repos deny `--force`, `-f` (also in clusters like `-uf`), `--force-with-lease`, `--force-if-includes` and `+ref` refspecs.

**How commands are read.** A small built-in shell parser (`shell.mjs`, no dependencies) replaces the old regex. It understands quotes and backslashes, `&&` `||` `;` `|` `&` and newlines, `( ... )`, `$( ... )`, backticks, heredocs, redirections, leading `VAR=x`, `env`, `command`, `sudo`, `time`, `nohup`, `nice`, `timeout`, `xargs`, `cd` (also inside subshells) and `bash -c '...'` / `sh -c` / `zsh -c` (nested up to 8 levels). `gitargs.mjs` then reads global git options (`-C <path>` repeated and quoted, `-c k=v`, `--git-dir`, `--work-tree`, `GIT_DIR=...`, `--no-pager`, `-p`, `--exec-path`) so the check inspects exactly the repository git would use.

Anything it cannot read safely is **unclear**: an open quote, `eval`, a variable or substitution as the command name, a variable in a push argument, `cd "$X"`, `cd -`, a shell reading from stdin, `git -c alias.*`. Unclear commands are treated strictly with an explanatory message: **deny** in a public repo, **ask** otherwise (and only when `git` or something that could hide it is involved).

Note that "unclear -> deny" in public repos also hits commands that are not git at all: while the current directory is a public repo, something like `eval "$(ssh-agent)"` (or any `eval`, `bash` reading stdin, variable as command name) is blocked too, because waechter cannot rule out that it hides a push. Rewrite such a command as plain steps, or run it from a directory that is not a public repo.

**Other programs and aliases.** Known wrappers are unpacked and checked as git (`env`, `command`, `sudo`, `time`, `nohup`, `nice`, `timeout`, `xargs`, `exec`, `caffeinate`, `arch`). A program other than git (except text-only ones such as `echo`, `grep`, `cat`) whose arguments contain the word `git` followed by `push` or `commit` (`find . -exec git push ... \;`, `python3 -c "os.system('git push ...')"`, `ssh host git push`) is **denied** in a public repo and **asks** elsewhere; this also hits harmless commands that merely mention it, such as `gh pr create --body "... git push ..."`. Heredoc bodies are not read. Long git options may be abbreviated (`--mir`, `--force-w`): waechter matches them by unique prefix; an ambiguous prefix is unclear. An unknown subcommand is looked up as an alias (`git config --get alias.<name>`) and the expansion is checked; if it cannot be resolved it is unclear. waechter's own git calls are hardened: of the `-c` options of the checked command only `user.*`, `author.*`, `committer.*`, `url.*`, `remote.*` are passed on, `core.fsmonitor=false` and `core.hooksPath=/dev/null` are always set, diffs run with `--no-ext-diff --no-textconv`, and variables such as `GIT_EXTERNAL_DIFF` and `GIT_PAGER` are removed, so no code from the checked command or the repo config runs inside the hook.

**Changes to earlier behaviour** (things that used to slip through are now found): `git -C` with quotes or several times, `git -c k=v push`, `bash -c 'git push'`, `VAR=x git push`, `$(git push)`, `git push origin HEAD:old`, `+old`, `old:other` and the destination of a refspec; `git commit -am`, `git commit <paths>` and `-c user.email=...`, `GIT_AUTHOR_EMAIL=...`, `--author=...`; the committer address is now checked on commit as well. The directory of an earlier `cd` is followed. If the commits to push cannot be read, waechter asks instead of silently passing.

Findings in a public repo are **denied**; in any other repo Claude Code **asks** you. If the hook itself fails, it asks.

Limitations: it parses the command string (it never executes or evaluates anything), so `git add && git commit` in one command sees the old stage (run them separately); aliases and scripts that call git are not detected.

## Write check (optional)

With `writeCheck` set, the hook also looks at `Write`, `Edit`, `MultiEdit` and `NotebookEdit` calls and scans only the **new** content (for edits: each inserted text on its own) with the same patterns as the commit check, *before* the file is written.

- Applies only to files inside a git repo that counts as public (`publicRepoPatterns`) and that are **not** git-ignored (`git check-ignore`), so a `.env` listed in `.gitignore` is fine. No repo or a private repo: nothing happens.
- `writeCheck`: `"aus"` (default, off), `"warnen"` (Claude Code asks you), `"blocken"` (denied, Claude sees the reason). **The default is `aus`, so existing installs do not get stricter**; you also have to add `Write|Edit|MultiEdit|NotebookEdit` to the hook matcher.
- Skipped: obvious placeholders (`xxx`, `example`, `changeme`, `<...>`, long runs of one character), paths matching `writeCheckIgnorePaths` (regexes on the repo-relative path, e.g. test fixtures), lines containing `waechter:erlaubt` (or `waechter:allow`), binary content and content larger than `writeCheckMaxBytes` (default 1000000).
- The message names the pattern and line; the value is never printed or logged, only masked (first 4 characters + length). It tells the agent to use an environment variable, a git-ignored file or the keychain instead.

Matcher for the hook: `"matcher": "Bash|Write|Edit|MultiEdit|NotebookEdit"`.

## Entropy check (optional)

The fixed patterns only know known key formats. With `entropyCheck` the hook also looks for **unknown secrets**: long random strings (`entropy.mjs`, no dependencies). It runs on the added lines of `git commit` and, when `writeCheck` is on, on the new content of `Write`/`Edit`.

- **Candidates:** runs of at least `entropyMinLength` (20) characters from the base64/hex/URL-safe alphabet. Shannon entropy is compared with a threshold per alphabet: `entropyHexThreshold` (3.0 bits) for hex, `entropyBase64Threshold` (4.8 bits) for everything else; shorter strings cannot reach the full entropy, so the threshold is scaled by `log2(min(length, alphabet)) / log2(alphabet)`.
- **Context decides:** a finding is a *possible secret* only after a name such as `key`, `token`, `secret`, `passw`, `auth`, `credential`, `session`, `cookie`, `salt` (`TOKEN=…`, `"client_secret": "…"`, `--token …`, `<password>…`, `Authorization: Bearer …`). Anything else is only a *hint*: a random string in another assignment, or one of at least `entropyHintLength` (32) characters without any context. Hex strings only count after a secret name.
- **Not reported:** git hashes and checksums (hex without a secret name, names like `sha`, `commit`, `hash`, `digest`, `integrity`, `etag`), `sha512-…` integrity values, UUIDs, data URLs and base64 images/fonts, placeholders (`example`, `changeme`, `your-…`, `xxx`, `<…>`), identifiers, words and paths (mostly word-like runs), repetitive strings, OpenSSH public keys, `PUBLIC_KEY`/`publishable` names, the inside of PEM blocks (certificates; private keys are found by the fixed pattern), lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `go.sum`, `*.lock`, …), `*.min.js`/`*.min.css`, `*.map`, paths matching `entropyIgnorePaths` and lines with `waechter:erlaubt`/`waechter:allow`.
- **Levels:** `"aus"` (**default**, nothing changes for existing installs), `"warnen"` (every finding asks), `"blocken"` (a possible secret counts like a fixed pattern: denied in a public repo, asked elsewhere; for writes it follows `writeCheck`). Hints only ever ask.
- The message names file and line and masks the value (first 4 characters + length); the value itself is never printed.
- **Measured:** the test corpus (`test/entropy.test.mjs`) has 50 made-up secrets in realistic assignments (base62, base64, base64url and hex, 20 to 64 characters, generated at run time) and 44 lines that must not alarm (git hashes, checksums, integrity values, lockfile lines, UUIDs, base64 images, long words, identifiers, paths, an SSH public key, placeholders, numbers). Result: **50/50 found (100 %), 0/44 false alarms**; the test requires at least 90 % and at most 2. On random strings of 20 characters about 3 % are missed (mostly because they look like words); from 32 characters on less than 1 %.

## Install

Requires Node 18+. Clone this repo, then add to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [{ "type": "command", "command": "node $HOME/path/to/waechter/waechter.mjs" }]
      }
    ]
  }
}
```

## Configure

Copy `config.example.json` to `~/.config/waechter/config.json` (or point `WAECHTER_CONFIG` at it) and edit. All keys are optional (lists of regex strings, plus the boolean `blockForcePush`); without a config only the 7 built-in secret patterns run and no repo counts as public.

Large diffs: if the staged diff (or the push log) is bigger than `maxDiffMegabytes` (default 20) or git takes longer than 10 s, waechter does not pass silently but asks: "diff too large or too slow to scan, check manually". To keep big commits scannable, `skipScanPaths` (default empty, opt-in) takes git globs such as `**/package-lock.json` or `**/*.min.js` that are excluded from the commit scan. Skipped paths are not checked at all, so use it sparingly.

### Windows

Claude Code runs Bash commands through Git Bash on Windows, so the parser reads POSIX shell syntax. Quote Windows paths (`git -C "C:\work\repo" push`) or use Git-Bash style (`/c/work/repo`, converted automatically). Hook entry in `%USERPROFILE%\.claude\settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [{ "type": "command", "command": "node \"%USERPROFILE%\\tools\\waechter\\waechter.mjs\"" }]
      }
    ]
  }
}
```

The default config path is `%USERPROFILE%\.config\waechter\config.json`; set `XDG_CONFIG_HOME` or `WAECHTER_CONFIG` to use another place.

## Test

```
npm test
```

Modules: `shell.mjs` (tokenizer), `gitargs.mjs` (git options, push, refspecs), `entropy.mjs` (entropy check), `waechter.mjs` (checks and hook). Tests: `test/shell.test.mjs`, `test/gitargs.test.mjs`, `test/check.test.mjs` (temporary repos, made-up data), `test/waechter.test.mjs`, `test/entropy.test.mjs` and `test/entropy-check.test.mjs` (entropy check with corpus). A CI matrix (ubuntu/macos/windows x Node 18/20/22) is in `.github/workflows/test.yml`.

## License

MIT
