# Security

## Report a gap

Did something get past waechter although the README says that it is checked? Please report it privately with GitHub's form: [Report a vulnerability](https://github.com/Stefan-Paun/commit-guard/security/advisories/new). Do not open a public issue for it.

Useful are the command, the config (without private entries), what you expected and what happened. Use made-up values, never a real key or address.

A command that is blocked although it is harmless is no security problem. An ordinary [issue](https://github.com/Stefan-Paun/commit-guard/issues) is right for that.

Fixes go to `main` and reach you with the next release. Older versions get none.

## What waechter is for

It is there for mistakes: Claude Code is about to commit a key or a private address, or to push the wrong branch, and nobody looks. It checks the command before it runs, and denies it or asks.

It is no lock. An agent or a script that wants to get past it can, for example by changing the config, which waechter does not guard. Keep [gitleaks](https://github.com/gitleaks/gitleaks) and [GitHub push protection](https://docs.github.com/en/code-security/concepts/secret-security/push-protection) switched on, and replace a key that was public once.

| A gap, please report it | A known limit, listed in the README |
|---|---|
| A `git commit` or `git push` that waechter reads wrongly, so that a key, a private address or a blocked branch passes | What it never looks at, see [What it does not do](README.md#what-it-does-not-do) |
| The check starts a program or writes a file because of the command or the repo, beyond the [two documented cases](docs/commands.md#what-can-start-during-the-check) | A command that is written on purpose to hide a git call, although a good example is still welcome |
| A secret or a private entry of the config shows up in a message or in the log | |
