# Wie der Wächter Befehle liest

[English version](commands.md) · [Zurück zum README](../README.de.md)

Der Wächter führt den Befehl nie aus und wertet nichts aus. Er zerlegt den Text, sucht darin die Aufrufe von `git commit` und `git push` und fragt git nach dem Repo, in dem sie laufen würden.

## Was der Zerleger versteht

Ein kleiner eigener Zerleger (`shell.mjs`, keine Abhängigkeiten) liest:

- Anführungszeichen, Backslashes, `&&` `||` `;` `|` `&`, Zeilenumbrüche, `( ... )`, `$( ... )`, Backticks, Heredocs und Umleitungen
- `VAR=x` vor einem Befehl, `export VAR=x` und `cd`, auch in Unterkontexten
- Wrapper, die er auspackt: `env`, `command`, `sudo`, `time`, `nohup`, `nice`, `timeout`, `xargs`, `exec`, `caffeinate`, `arch`
- `bash -c '...'`, `sh -c` und `zsh -c`, bis zu 8 Ebenen tief

`gitargs.mjs` liest danach die globalen Optionen von git: `-C <Pfad>` (mehrfach und in Anführungszeichen), `-c k=v`, `--git-dir`, `--work-tree`, `GIT_DIR=...`, `GIT_INDEX_FILE=...`, `--no-pager`, `-p`, `--exec-path`. So wird das Repo geprüft, das git benutzen würde. Lange Optionen dürfen abgekürzt sein (`--mir`, `--force-w`); es zählt das eindeutige Präfix, ein mehrdeutiges ist unklar.

Er kennt die übliche Shell-Syntax, nicht die ganze. Ein Befehl, der einen git-Aufruf absichtlich versteckt, kann an ihm vorbeikommen. Skripte, die git aufrufen, liest er nicht, ebenso wenig Heredoc-Inhalte oder Aliase und Funktionen aus dem Shell-Profil.

## Frühere Schritte im selben Befehl

Der Hook läuft vor dem Befehl; was ein früherer Schritt tun wird, ist also noch nicht passiert. Diese Schritte verfolgt der Wächter:

- `cd` und `export`. Ein `cd` in einen vorhandenen Ordner gilt als ausgeführt, auch hinter einer Bedingung.
- `git add`: Die genannten Dateien werden so geprüft, wie sie auf der Platte liegen, neue eingeschlossen. Sind die Pfade nicht zu erkennen (Variable, `xargs`, `{a,b}`), zählt jede geänderte Datei, und die Meldung sagt das. Was schon gestagt ist, zählt ebenfalls, denn das `add` kann scheitern; in der Meldung steht dann `(staged earlier)`. Neue Dateien werden gelesen, bevor ein Clean-Filter auf ihnen gelaufen ist.
- `git switch` und `git checkout`: Ein Push wird für den alten und den neuen Branch geprüft.
- `git tag`: Ein Tag, das der Befehl erst anlegt, zählt mit der Adresse, die es bekommen wird.
- `git remote add`/`set-url` und die Einstellungen für Identität und Push aus `git config`.

Was andere Schritte tun, sieht er nicht, zum Beispiel einen Build, der Dateien ändert, oder die Commits, die `git merge` hereinholt.

## Wohin ein Push geht

- Ein leerer Push oder `HEAD` meint den aktuellen Branch.
- Nennt der Befehl kein Remote, schlägt der Wächter das nach, das git nehmen würde: `branch.<name>.pushRemote`, `remote.pushDefault`, `branch.<name>.remote`, das einzige Remote, `origin`.
- Nennt er ein anderes als `origin` (Name, `--repo` oder URL), zählt dessen URL zusätzlich für `publicRepoPatterns` und `alwaysAskRepoPatterns`. Eigene Push-URLs (`pushurl`) zählen mit.
- `remote.<name>.mirror=true` wirkt wie `--mirror`. `remote.<name>.push` liefert die Refspecs, wenn der Befehl keine nennt, und das Ziel, wenn er einen Branch ohne Ziel nennt.
- Sonst zählt `push.default`: `matching` wirkt wie der Refspec `:`, und bei `upstream` wird der Branch aus `branch.<name>.merge` als Ziel geprüft.

## Unklare Befehle

Was der Wächter als unlesbar erkennt, gilt als **unklar**: im öffentlichen Repo blockiert, sonst Rückfrage, immer mit Grund. Das gilt nur, wenn `git` oder etwas im Spiel ist, das es verstecken könnte.

- offene Anführungszeichen, `eval`, eine Shell, die von stdin liest, eine Variable oder Ersetzung als Befehlsname
- eine Variable in einem Push-Argument, `{a,b}` oder `{1..3}` in Push-Argument oder Commit-Pfad (Namen ausschreiben)
- ein Push oder Commit über `xargs`: Die Branches oder Pfade, die es anhängt, sind nicht zu sehen
- `cd "$X"` und `cd -`
- ein Commit oder Push, bevor es den Ordner oder das Repo gibt (`git init && git add . && git commit`, `git worktree add ../wt && cd ../wt && git push`), und ein Commit nach `git add` einer Datei, die es noch nicht gibt: Commit oder Push als eigenen Befehl ausführen
- ein Commit oder Push in einem Ordner ohne Zutritt (nach einem gescheiterten `cd` bleibt die Shell, wo sie war) oder in einem Repo, das git nicht lesen kann
- ein Commit oder Push mit Identität oder Ziel aus einer Variable oder einer anderen Datei (`--config-env`, `include.path`, `GIT_CONFIG_GLOBAL=...`, `HOME=...`)
- `git -c alias.*` und ein unbekannter Unterbefehl, der auch kein Alias ist

Im öffentlichen Repo trifft das auch Befehle, die nichts mit git zu tun haben, etwa `eval "$(ssh-agent)"`, weil der Wächter nicht ausschließen kann, dass sie einen Push verstecken. So einen Befehl in einfache Schritte zerlegen oder in einem Ordner ausführen, der kein öffentliches Repo ist.

## Andere Programme und Aliase

Enthalten die Argumente eines anderen Programms das Wort `git` und danach `push` oder `commit` (`find . -exec git push ... \;`, `python3 -c "os.system('git push ...')"`, `ssh host git push`), wird der Befehl im öffentlichen Repo blockiert, sonst fragt der Wächter nach. Dasselbe gilt für `git submodule foreach` und `git bisect run`.

Nicht betroffen sind Programme, die nur Text verarbeiten (`echo`, `grep`, `cat` und andere), Befehle der GitHub-CLI, deren Argumente Text für GitHub sind (`gh pr`, `gh issue`, `gh release`, `gh api` und andere), sowie Pfade und Adressen wie `src/git/push.js`. Ein harmloser Befehl, der es nur erwähnt, wird trotzdem angehalten, zum Beispiel `npm test -- --grep "git commit"`.

Die Befehle aus `git rebase --exec` werden geprüft wie selbst getippte, `git subtree push` wie ein Push von `HEAD` (oder der genannten Quelle) auf den Zielbranch. Ein unbekannter Unterbefehl wird als Alias nachgeschlagen (`git config --get alias.<name>`) und das Ergebnis geprüft.

## Was während der Prüfung starten kann

Die eigenen git-Aufrufe des Wächters sind gehärtet, damit weder der Befehl noch das Repo noch die Umgebung darüber ein Programm starten:

- Von den `-c`-Optionen des geprüften Befehls und den Einstellungen aus der Umgebung von Claude Code (`GIT_CONFIG_COUNT`) werden nur diese weitergereicht: `user.*`, `author.*`, `committer.*`, `url.*`, `branch.*`, `push.default`, `push.followTags`, `remote.pushDefault` sowie `url`, `pushurl`, `push` und `mirror` eines Remotes. Aus der Umgebung auch `safe.directory`.
- `core.fsmonitor=false`, `core.hooksPath=/dev/null`, `diff.submodule=short` und `log.showSignature=false` sind immer gesetzt, Diffs laufen mit `--no-ext-diff --no-textconv`.
- Hooks aus der git-Konfiguration (`hook.<name>.command`, ab git 2.54) sind aus, während der Arbeitsbaum gelesen wird.
- Variablen wie `GIT_EXTERNAL_DIFF` und `GIT_PAGER` werden entfernt.

Eine Sandbox ist das nicht. Zwei Arten von Programmen aus der `.git/config` des Repos können trotzdem starten, wie auch bei `git status`, `git diff` oder dem Commit selbst:

- Clean-Filter (`filter.<name>.clean`/`process`, z. B. git-lfs) bei `git commit -a`, `-p` oder mit Pfaden und nach `git add` im selben Befehl, weil der Wächter vergleicht, was wirklich committet würde
- in einem Partial Clone der Transport, mit dem git fehlende Objekte nachlädt

Ein normales `git clone` bringt keine `.git/config` mit. Vorsicht bei entpackten Archiven mit einem `.git`-Ordner.
