# waechter

[English version](README.md)

Abhängigkeitsfreier [Claude-Code](https://claude.com/claude-code)-Hook, der `git commit` und `git push` prüft, **bevor Claude sie ausführt**: auf Schlüssel, auf private Daten und auf den falschen Branch oder die falsche Autor-Adresse. (Nur dieses Repo heißt `commit-guard`; Plugin, Befehl und Konfiguration heißen alle `waechter`.)

Er ergänzt einen Secret-Scanner und ersetzt ihn nicht. Zusätzlich [gitleaks](https://github.com/gitleaks/gitleaks) und die [GitHub Push Protection](https://docs.github.com/en/code-security/concepts/secret-security/push-protection) verwenden: Beide kennen weit mehr Schlüsselformate.

| | gitleaks | GitHub Push Protection | waechter |
|---|---|---|---|
| **Wann geprüft wird** | wenn man es startet, oder als [Pre-Commit-Hook](https://github.com/gitleaks/gitleaks#pre-commit) bei jedem Commit | [auf GitHub, beim Push](https://docs.github.com/en/code-security/concepts/secret-security/push-protection) | [bevor Claude Code den Befehl ausführt](https://code.claude.com/docs/en/hooks#pretooluse); nicht bei selbst getippten Befehlen |
| **Bekannte Schlüsselformate** | [222 Regeln](https://github.com/gitleaks/gitleaks/blob/v8.30.1/config/gitleaks.toml) (Standard-Konfiguration, v8.30.1) | [lange Anbieterliste](https://docs.github.com/en/code-security/reference/secret-security/supported-secret-scanning-patterns) | [10 Muster](#was-geprüft-wird) |
| **Schlüssel in schon vorhandenen Commits** | ja, [durchsucht den Verlauf](https://github.com/gitleaks/gitleaks#git) | ja, [blockiert den Push](https://docs.github.com/en/code-security/concepts/secret-security/push-protection) bei den unterstützten Formaten | **nein** |
| **Eigene E-Mail, Telefonnummer, Heimatordner im Diff** | nicht in den [Standardregeln](https://github.com/gitleaks/gitleaks/blob/v8.30.1/config/gitleaks.toml); mit [eigenen Regeln](https://github.com/gitleaks/gitleaks#configuration) möglich | nicht in der [Musterliste](https://docs.github.com/en/code-security/reference/secret-security/supported-secret-scanning-patterns); mit [eigenen Mustern](https://docs.github.com/en/code-security/how-tos/secure-your-secrets/customize-leak-detection/define-custom-patterns) möglich (braucht Secret Protection) | ja, [sobald man sie einträgt](#konfiguration) |
| **Autor-Adresse der Commits** | [Regeln](https://github.com/gitleaks/gitleaks#configuration) treffen Inhalt und Pfade, nicht den Autor | nicht Teil davon; eine eigene [Kontoeinstellung](https://docs.github.com/en/account-and-profile/how-tos/email-preferences/blocking-command-line-pushes-that-expose-your-personal-email-address) prüft den neuesten Commit | ja, jeder noch nicht gepushte Commit (als öffentlich eingetragene Repos) |
| **`push --all`, `--mirror`, gesperrte Branches** | sieht den Push-Befehl nicht an | nicht Teil davon; [Rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) können Branches und Force-Pushes einschränken | ja (als öffentlich eingetragene Repos) |

**Ein echter Block.** Aufgezeichnet mit einem erfundenen Repo und dem Beispielschlüssel aus der AWS-Doku; läuft in jedem leeren Ordner. Die `echo`-Zeile gibt dem Hook, was Claude Code ihm schicken würde; `deny` heißt, dass Claude Code den Befehl nicht ausführt:

```console
$ git clone -q https://github.com/Stefan-Paun/commit-guard.git
$ git init -q demo && cd demo
$ git config user.email "1+demo@users.noreply.github.com" && git config user.name "Demo"
$ git remote add origin https://github.com/your-user/your-public-repo.git
$ printf 'aws_key=AKIA%s\n' IOSFODNN7EXAMPLE > settings.txt && git add settings.txt
$ echo '{"tool_name":"Bash","tool_input":{"command":"git commit -m \"Add settings\""}}' | WAECHTER_CONFIG=../commit-guard/config.example.json node ../commit-guard/waechter.mjs
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"waechter: AWS access key in settings.txt. Public repo, commit blocked."}}
```

**Installation** in Claude Code (braucht Node 18+ und git), danach neu starten:

```
/plugin marketplace add Stefan-Paun/commit-guard
/plugin install waechter@waechter
```

Ohne Konfiguration gilt jedes Repo als privat: Bei einem Schlüssel im Diff fragt Claude Code nach, statt zu blockieren. Für Blocks und die Push-Regeln die öffentlichen Repos eintragen: [Konfiguration](#konfiguration). Andere Wege: [`waechter init` oder von Hand](#installation).

**Was er nicht tut**

- **Die Push-Prüfung liest keinen Inhalt.** Sie sieht Branches, Optionen und Autor-Adressen an. Ein Schlüssel, der schon in einem Commit steckt, etwa in einem von Hand gemachten, geht beim Push durch.
- **Er schaut hin, bevor der Befehl läuft.** Dateien zählen so, wie sie in diesem Moment sind: Bei `npm run build && git add -A && git commit …` sieht der Wächter nicht, was der Build ändert. Auch die meisten anderen Schritte derselben Zeile sieht er nicht, zum Beispiel die Autor-Adressen bei `git merge x && git push`. Er verfolgt nur `cd`, `export`, `git add`, `git switch`/`git checkout`, `git tag`, `git remote add`/`set-url` und die Einstellungen für Identität und Push aus `git config`. Ein `cd` in einen vorhandenen Ordner gilt als ausgeführt, auch hinter einer Bedingung.
- **Befehle aus dem [PowerShell-Werkzeug](https://code.claude.com/docs/en/tools-reference#powershell-tool) von Claude Code werden nicht geprüft**, nur Bash-Befehle. Unter Windows ist dieses Werkzeug meist an: siehe [Windows](#windows).

## Was geprüft wird

- **Commit:** hinzugefügte Zeilen auf 10 eingebaute Schlüsselmuster (Anthropic, OpenAI, ElevenLabs, GitHub, AWS, Twilio, privater Schlüssel auch PGP, Slack, Stripe live, Google API; `sk-` mitten in Wörtern wie `disk-encryption-…` zählt nicht) sowie konfigurierbar auf private E-Mail-Adressen, Telefonnummern und private Pfade (nur öffentliche Repos). Steht im selben Befehl vorher `git add`, zählen auch die Dateien, die es nennt, so wie sie auf der Platte liegen, neue eingeschlossen. Die Commit-Nachricht (`-m`, `--trailer`, `-F` mit einer schon vorhandenen Datei) wird auf dieselben Muster geprüft. In öffentlichen Repos muss der Autor zur noreply-Adresse passen.
- **Sensible Dateinamen** (`sensitiveFilePatterns`, **Standard aus**): ganze Dateien, die ein Inhaltsmuster nicht trifft. Gestagte Namen (mit `-a` oder Pfaden: die geänderten Dateien) werden gegen Regexe geprüft und als `Sensitive file: <Pfad>` gemeldet; gelöschte Dateien zählen nicht. `"sensitiveFilePatterns": "default"` nimmt die empfohlene Liste (`.env` und `.env.*` außer `.example`/`.sample`/`.template`, `id_rsa`/`id_ed25519`/`id_ecdsa`/`id_dsa`, `*.pem`, `*.p12`, `*.pfx`, `*.keychain`, `*.kdbx`, `.npmrc`, `.netrc`, `credentials.json`), eine eigene Regex-Liste geht auch, `[]` schaltet ab.
- **Fehlalarme / Allowlist:** `allowPaths` in der Config (Regexe auf den Repo-Pfad) und `.waechter-ignore` in der Repo-Wurzel (je Zeile ein Glob wie `test/fixtures/**` – `**` beliebig tief, `*` ein Ordner, ohne `/` in jedem Ordner – oder `pattern:<Name>@<Glob>` für ein Muster, z. B. `pattern:Twilio SID@docs/*.md`; die Entropie-Prüfung heißt `High entropy`; `#` = Kommentar). Es zählt nur die **committete** Fassung von `.waechter-ignore`, und ein `git commit`, der sie anlegt oder ändert, fragt vorher nach (`ignore list changed`). Steht `git add` im selben Befehl, vergleicht der Wächter die Datei selbst und fragt ebenfalls (`ignore list may change`), genauso, wenn der Befehl die Datei irgendwo außerhalb der Commit-Nachricht nennt. Er sieht keinen Schritt im selben Befehl, der die Datei ändert, ohne sie zu nennen (ein Skript, `git stash pop`), und keine Liste, die mit `git merge`, `git pull`, `git cherry-pick` oder `git rebase` hereinkommt. `git log -- .waechter-ignore` zeigt, wann sie geändert wurde.
- **Push:** in öffentlichen Repos werden `--all`/`--mirror`, Wildcard-Refspecs, der Refspec `:` (alle Branches, die es auf beiden Seiten gibt), gesperrte Branches und Commits (auch mit `--tags`) mit falscher Autor-Adresse blockiert. Bei Refspecs zählen Quelle **und** Ziel (`HEAD:old`, `HEAD:refs/heads/old`, `+old`, `:old`, `--delete origin old`); ein leerer Push oder `HEAD` meint den aktuellen Branch und nach `git switch` oder `git checkout` im selben Befehl auch den neuen. Sind solche Commits für das Ziel neu, liegen aber schon auf einem anderen, nicht als öffentlich eingetragenen Remote (privates Backup, Upstream eines Forks), fragt der Wächter stattdessen nach. Ein annotiertes Tag trägt eine eigene Adresse, die des Erstellers. Passt sie nicht, wird ein Push blockiert, der das Tag nennt; steht im Tag ein fremder Name, fragt er nur nach. Bei `--tags` oder `--follow-tags` (auch `push.followTags`) fragt der Wächter bei eigenen Tags nach, die nicht passen (erkannt am aktuellen eigenen Namen oder einer Adresse aus `privateEmailPatterns`), denn welche es am Ziel schon gibt, sieht er nicht; ein Tag, das derselbe Befehl erst anlegt, zählt dabei mit der Adresse, die es bekommen wird. Bestimmte Remotes fragen immer nach; wer an ein anderes Remote als `origin` pusht (Name, `--repo` oder URL), dessen URL zählt zusätzlich. Ohne Angabe schlägt der Wächter das Remote nach, das git nehmen würde (`branch.<name>.pushRemote`, `remote.pushDefault`, `branch.<name>.remote`, das einzige Remote, `origin`); eigene Push-URLs (`pushurl`) zählen mit. Ebenso die Einstellungen des Remotes: `remote.<name>.mirror=true` wirkt wie `--mirror`, und `remote.<name>.push` liefert die Refspecs, wenn der Befehl keine nennt, und das Ziel, wenn er einen Branch ohne Ziel nennt. Sonst zählt `push.default`: `matching` wirkt wie `:`, und bei `upstream` wird der Branch aus `branch.<name>.merge` als Ziel geprüft.
- **Force-Push** (`blockForcePush`, **Standard aus**): mit `true` blockieren öffentliche Repos `--force`, `-f` (auch `-uf`), `--force-with-lease`, `--force-if-includes` und `+ref`.
- **Befehle lesen:** statt einer Regex zerlegt ein kleiner eigener Shell-Zerleger (`shell.mjs`, keine Abhängigkeiten) den Befehl: Anführungszeichen, `&&` `||` `;` `|` Zeilenumbruch, `( )`, `$( )`, Backticks, Heredocs, `VAR=x`, `export VAR=x`, `env`, `sudo`, `time`, `nohup`, `cd` (auch in Unterkontexten) und `bash -c`/`sh -c`/`zsh -c` (bis 8 Ebenen). `gitargs.mjs` liest globale git-Optionen (`-C` mehrfach und in Anführungszeichen, `-c k=v`, `--git-dir`, `--work-tree`, `GIT_DIR=`, `GIT_INDEX_FILE=`), sodass genau das Repo geprüft wird, das git benutzen würde.
- **Unklar** (offene Anführungszeichen, `eval`, Variable als Befehlsname oder Push-Argument, `{a,b}` oder `{1..3}` in Push-Argument oder Commit-Pfad (Namen ausschreiben), Push oder Commit über `xargs`, `cd "$X"`, Commit oder Push, bevor es den Ordner oder das Repo gibt (`git init && git add . && git commit`, `git worktree add ../wt && cd ../wt && git push`; Commit oder Push als eigenen Befehl ausführen), Commit nach `git add` einer Datei, die es noch nicht gibt (`echo x > neu.txt && git add neu.txt && git commit …`), Commit oder Push in einem Ordner ohne Zutritt (nach einem gescheiterten `cd` bleibt die Shell, wo sie war) oder in einem Repo, das git nicht lesen kann, Commit oder Push mit Identität oder Ziel aus einer Variable oder einer anderen Datei (`--config-env`, `include.path`, `GIT_CONFIG_GLOBAL=…`, `HOME=…`), Shell liest von stdin, `git -c alias.*`): wird streng behandelt, mit Erklärung. Öffentliches Repo: blockiert, sonst Rückfrage.
- **„Unklar → deny“ trifft auch Nicht-git-Befehle:** Solange das aktuelle Verzeichnis ein öffentliches Repo ist, wird z. B. `eval "$(ssh-agent)"` mitgeblockt, weil der Wächter nicht ausschließen kann, dass es einen Push versteckt. Solche Befehle in einfache Schritte zerlegen oder außerhalb eines öffentlichen Repos ausführen.
- **Andere Programme und Aliase:** Bekannte Wrapper (`env`, `command`, `sudo`, `time`, `nohup`, `nice`, `timeout`, `xargs`, `exec`, `caffeinate`, `arch`) werden ausgepackt und als git geprüft. Bei `xargs` gilt ein Push oder Commit zusätzlich als unklar, weil die Branches oder Pfade, die es aus seiner Eingabe anhängt, nicht zu sehen sind. Ein anderes Programm (außer reinen Text-Befehlen wie `echo`, `grep`, `cat` und Befehlen wie `gh pr`, `gh issue` und `gh release`, deren Argumente Text für GitHub sind), dessen Argumente `git` gefolgt von `push`/`commit` enthalten (`find -exec git push …`, `python3 -c "os.system('git push …')"`), wird im öffentlichen Repo blockiert, sonst Rückfrage, ebenso `git submodule foreach` und `git bisect run` mit so einem Befehl. Das trifft auch harmlose Befehle, die es nur erwähnen (`npm test -- --grep "git commit"`), aber keine Pfade und Adressen wie `src/git/push.js`. Die Befehle aus `git rebase --exec` werden geprüft wie selbst getippte, `git subtree push` wie ein Push von `HEAD` (oder der genannten Quelle) auf den Zielbranch. Heredoc-Inhalte werden nicht gelesen. Abgekürzte lange git-Optionen (`--mir`, `--force-w`) werden per eindeutigem Präfix aufgelöst (mehrdeutig = unklar), unbekannte Unterbefehle als Alias nachgeschlagen. Skripte, die git aufrufen, erkennt der Wächter nicht, ebenso wenig Aliase und Funktionen aus dem Shell-Profil. Die eigenen git-Aufrufe des Wächters sind gehärtet: nur `user.*`, `author.*`, `committer.*`, `url.*`, `branch.*`, `push.default`, `push.followTags`, `remote.pushDefault` und `url`, `pushurl`, `push` und `mirror` eines Remotes werden weitergereicht, aus `-c` und aus der Umgebung von Claude Code (`GIT_CONFIG_COUNT`, von dort auch `safe.directory`), `core.fsmonitor=false`, `core.hooksPath=/dev/null`, `diff.submodule=short` und `log.showSignature=false` sind immer gesetzt, Hooks aus der git-Konfiguration (`hook.<name>.command`, ab git 2.54) sind aus, während der Arbeitsbaum gelesen wird, Diffs laufen mit `--no-ext-diff --no-textconv`, Variablen wie `GIT_EXTERNAL_DIFF` und `GIT_PAGER` werden entfernt. Das hält diese Programme aus dem Hook heraus, ist aber keine Sandbox. Zwei Arten von Programmen aus der `.git/config` des Repos können während der Prüfung trotzdem starten, wie auch bei `git status`, `git diff` oder dem Commit selbst: Clean-Filter (`filter.<name>.clean`/`process`, z. B. git-lfs) bei `git commit -a`, `-p` oder mit Pfaden und nach `git add` im selben Befehl, weil der Wächter vergleicht, was wirklich committet würde (nur neue Dateien liest er so, wie sie auf der Platte liegen), und in einem Partial Clone der Transport, mit dem git fehlende Objekte nachlädt. Ein normales `git clone` bringt keine `.git/config` mit; Vorsicht bei entpackten Archiven mit `.git`-Ordner.
- **Geändertes Verhalten:** bisherige Umgehungen werden jetzt erkannt (`git -c … push`, `bash -c 'git push'`, `VAR=x git push`, `$(git push)`, Ziel eines Refspecs, `git commit -am`/`git commit <Pfade>`, `-c user.email=…`, `GIT_AUTHOR_EMAIL=…`, `--author=…`); beim Commit wird auch die Committer-Adresse geprüft. Lassen sich die zu pushenden Commits nicht lesen, fragt der Wächter nach.

Öffentliche Repos: blockiert (deny). Sonst: Rückfrage (ask).

## Schreibprüfung (optional)

Mit `writeCheck` prüft der Hook auch `Write`, `Edit`, `MultiEdit` und `NotebookEdit`, und zwar nur den **neuen** Inhalt (bei Änderungen jeden eingesetzten Text einzeln) mit denselben Mustern wie beim Commit, bevor die Datei geschrieben wird.

- Greift nur für Dateien in einem Git-Repo, das als öffentlich gilt (`publicRepoPatterns`) und das **nicht** von git ignoriert ist (`git check-ignore`). Eine `.env` aus der `.gitignore` ist also erlaubt. Kein Repo oder privates Repo: nichts passiert.
- `writeCheck`: `"off"` (Standard), `"ask"` (Rückfrage), `"block"` (verweigert, Claude sieht den Grund). Die älteren deutschen Namen `"aus"`, `"warnen"` und `"blocken"` gelten weiter; Versionen vor 0.2.2 kennen nur sie. Ohne das Plugin muss zusätzlich der Matcher des Hooks um `Write|Edit|MultiEdit|NotebookEdit` erweitert werden.
- Ausnahmen: offensichtliche Platzhalter (`xxx`, `example`, `changeme`, `<...>`, lange Folgen gleicher Zeichen), Pfade aus `writeCheckIgnorePaths` (Regex auf den Repo-relativen Pfad, z. B. Test-Fixtures), Zeilen mit `waechter:erlaubt`, Binärinhalt und Inhalt über `writeCheckMaxBytes` (Standard 1000000).
- Die Meldung nennt Musterart und Zeile; der Wert wird nie ausgegeben oder protokolliert, nur maskiert (erste 4 Zeichen + Länge). Sie weist auf Umgebungsvariable, ignorierte Datei oder Schlüsselbund hin.

Matcher: `"matcher": "Bash|Write|Edit|MultiEdit|NotebookEdit"`.

## Entropie-Prüfung (optional)

Die festen Muster kennen nur bekannte Schlüsselformate. Mit `entropyCheck` sucht der Hook zusätzlich nach **unbekannten Geheimnissen**: langen Zufallszeichenketten (`entropy.mjs`, keine Abhängigkeiten). Geprüft werden die hinzugefügten Zeilen bei `git commit` und, wenn `writeCheck` an ist, der neue Inhalt bei `Write`/`Edit`.

- **Kandidaten:** Ketten ab `entropyMinLength` (20) Zeichen aus Base64-/Hex-/URL-sicherem Alphabet. Die Shannon-Entropie wird mit einer Schwelle je Alphabet verglichen: `entropyHexThreshold` (3,0 Bit) für Hex, `entropyBase64Threshold` (4,8 Bit) für alles andere; kürzere Ketten können die volle Entropie nicht erreichen, daher wird die Schwelle mit `log2(min(Länge, Alphabet)) / log2(Alphabet)` skaliert.
- **Kontext entscheidet:** Als *mögliches Geheimnis* zählt ein Fund nur nach einem Namen wie `key`, `token`, `secret`, `passw`, `auth`, `credential`, `session`, `cookie`, `salt` (`TOKEN=…`, `"client_secret": "…"`, `--token …`, `<password>…`, `Authorization: Bearer …`). Alles andere ist nur ein *Hinweis*: eine Zufallskette in einer anderen Zuweisung oder eine ab `entropyHintLength` (32) Zeichen ganz ohne Kontext. Hex-Ketten zählen nur nach einem Geheimnis-Namen.
- **Nicht gemeldet:** Git-Hashes und Prüfsummen (Hex ohne Geheimnis-Namen, Namen mit einem Teil wie `sha`, `commit`, `hash`, `digest`, `integrity`, `etag`: `password_hash` oder `commitSha`, aber nicht `SHARED_SECRET`), Integritätswerte `sha512-…`, UUIDs, Daten-URLs und Base64-Bilder/-Schriften, Platzhalter (`example`, `changeme`, `your-…`, `xxx`, `<…>`), Bezeichner, Wörter und Pfade (überwiegend wortartige Teile), Wiederholungen, öffentliche OpenSSH-Schlüssel, Namen mit dem Teil `public` oder `publishable` (`PUBLIC_KEY`, aber auch `PUBLIC_API_SECRET`), das Innere von PEM-Blöcken (Zertifikate; private Schlüssel findet das feste Muster), Lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `go.sum`, `*.lock`, …), `*.min.js`/`*.min.css`, `*.map`, Pfade aus `entropyIgnorePaths` und Zeilen mit `waechter:erlaubt`/`waechter:allow`.
- **Stufen**, benannt wie bei der Schreibprüfung: `"off"` (**Standard**), `"ask"` (jeder Fund fragt nach), `"block"` (ein mögliches Geheimnis zählt wie ein festes Muster: im öffentlichen Repo blockiert, sonst Rückfrage; beim Schreiben gilt `writeCheck`). Hinweise fragen immer nur nach.
- Die Meldung nennt Datei und Zeile und maskiert den Wert (erste 4 Zeichen + Länge); der Wert selbst wird nie ausgegeben.
- **Gemessen:** Der Test-Korpus (`test/entropy.test.mjs`) enthält 50 erfundene Geheimnisse in realistischen Zuweisungen (Base62, Base64, Base64url und Hex, 20 bis 64 Zeichen, zur Laufzeit erzeugt) und 44 Zeilen, die nicht anschlagen dürfen (Git-Hashes, Prüfsummen, Integritätswerte, Lockfile-Zeilen, UUIDs, Base64-Bilder, lange Wörter, Bezeichner, Pfade, ein öffentlicher SSH-Schlüssel, Platzhalter, Zahlen). Ergebnis: **50/50 gefunden (100 %), 0/44 Fehlalarme**; der Test verlangt mindestens 90 % und höchstens 2. Bei Zufallsketten von 20 Zeichen entgehen etwa 3 % (meist, weil sie wortartig aussehen), ab 32 Zeichen unter 1 %.

## Protokoll und `waechter report`

Der Wächter führt ein kleines lokales Protokoll seiner Entscheidungen, damit man sieht, ob er etwas bringt und wo er nervt.

- **Was protokolliert wird:** je Warnung (`ask`) oder Block (`deny`) eine JSON-Zeile mit genau fünf Feldern: `zeit` (ISO-Zeit), `entscheidung` (`geblockt`, `gewarnt`, mit `auditAllowed` auch `erlaubt`), `regel` (feste Liste, z. B. `gesperrter-branch`, `geheimnis`, `force-push`, `unklarer-befehl`), `repo` (Ordnername des Repos, voller Pfad nur mit `auditFullPath`) und `befehl` (nur die Art: `git push`, `git commit`, `Write`, `anderes Programm`, …).
- **Was nie protokolliert wird:** der Befehl selbst, Commit-Nachrichten, Dateinamen oder -inhalte, der Meldungstext, Geheimniswerte (auch nicht maskiert), Remote-URLs. Die Felder kommen aus einer Zulassungsliste und sind in der Länge begrenzt.
- **Wo:** `auditDir`, sonst `$XDG_DATA_HOME/waechter/audit.jsonl`, sonst `~/.local/share/waechter/audit.jsonl` (Windows: `%USERPROFILE%\.local\share\waechter`). Ordner `0700`, Datei `0600`. Ab `auditMaxBytes` (Standard 1 MB) wird rotiert, drei Generationen (`.1`–`.3`) bleiben.
- **Robust:** geschrieben wird erst nach der Antwort des Hooks; ein Fehler ändert oder blockiert die Entscheidung nie und wird einmal auf stderr gemeldet. Parallele Hooks hängen ganze Zeilen an (rotieren zwei Hooks im selben Moment, kann eine alte Generation durcheinandergeraten; die aktuellen Zeilen bleiben ganz). Ohne lesbare Konfiguration wird nichts protokolliert.
- **Abschalten:** `"auditLog": false`.

```
node waechter.mjs report [--tage 7] [--repo NAME] [--format text|json|md]
node waechter.mjs report --leeren
```

In einem Klon dieses Repos ausführen; auch beim Plugin liest er dasselbe Protokoll. `--days` und `--clear` heißen dasselbe wie `--tage` und `--leeren`. Gekürztes Beispiel:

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

Der Bericht zeigt Summen je Entscheidung, Regel und Repo, eine kleine Textgrafik je Tag, die letzten 10 Fälle und Regeln, die besonders oft warnen (mindestens 5 Warnungen und ein Viertel aller Warnungen: Kandidaten für eine Ausnahme). Kaputte Zeilen werden übersprungen und gezählt. `--tage 0` nimmt alles. `--leeren` verschiebt das Protokoll (alle Generationen) nach `audit.jsonl….sicherung-<Zeit>`, statt es zu löschen.

## Installation

Benötigt Node 18+ (`node` im `PATH`) und git. Der Wächter ist nicht auf npm: Das Paket namens `waechter` dort ist ein anderes Projekt, den Hook also nicht mit `npx waechter` starten.

### Als Plugin

In Claude Code:

```
/plugin marketplace add Stefan-Paun/commit-guard
/plugin install waechter@waechter
```

Danach Claude Code neu starten (oder `/reload-plugins`) und mit `/hooks` prüfen, ob der `PreToolUse`-Hook erscheint. Der Matcher des Plugins enthält bereits `Write|Edit|MultiEdit|NotebookEdit`, für die Schreibprüfung genügt also `writeCheck` in der Konfiguration; solange er auf `off` steht (Standard), gehen Schreibzugriffe unverändert durch. Eine Ausnahme: Lässt sich die Konfigurationsdatei nicht lesen, fragt der Wächter auch bei Schreibzugriffen nach.

Die Konfiguration gehört **nicht** zum Plugin: Sie bleibt unter `~/.config/waechter/config.json`. Wer den Hook vorher von Hand eingetragen hat, entfernt diesen Eintrag aus `settings.json`, sonst wird jeder Befehl doppelt geprüft.

Updates kommen erst an, wenn sich die Version in `.claude-plugin/plugin.json` ändert: `/plugin marketplace update waechter` ausführen, dann das Plugin in `/plugin` aktualisieren.

### Mit `waechter init`

```
git clone https://github.com/Stefan-Paun/commit-guard.git
node commit-guard/waechter.mjs init     # zeigt die Änderung an ~/.claude/settings.json, fragt nach, legt eine Sicherung an
node commit-guard/waechter.mjs doctor   # prüft alles und macht einen Selbsttest
```

**`waechter init`** trägt den Hook in die `settings.json` von Claude Code ein und legt eine Start-Konfiguration `{ "publicRepoPatterns": [] }` an, falls noch keine da ist (nichts über den Standard hinaus; alle Schlüssel zeigt `config.example.json`).

- Zeigt zuerst genau, was sich ändern würde (Diff), und schreibt erst nach Bestätigung oder mit `--yes` (`--ja`). `--dry-run` (`--trocken`) schreibt nie.
- Vor der Änderung liegt eine Kopie daneben (`settings.json.waechter-backup-<Zeit>`).
- Andere Hooks, ihre Reihenfolge und unbekannte Felder bleiben, wie sie sind. Ein vorhandener Wächter-Eintrag wird erkannt (kein Doppel; es zählt nur ein Eintrag, der genau `node "…/waechter.mjs"` oder `waechter` lautet). Eine verlinkte `settings.json` bleibt ein Symlink. Kaputtes JSON führt zum Abbruch mit klarer Meldung statt zum Überschreiben.
- `waechter init --remove` (`--entfernen`) nimmt genau den eigenen Eintrag wieder heraus.
- Einstellungsordner: `--target <ordner>` (`--ziel`), sonst `WAECHTER_CLAUDE_DIR`, sonst `CLAUDE_CONFIG_DIR`, sonst `~/.claude`. Konfiguration: `--config <datei>`, sonst der übliche Pfad (siehe unten). Der Pfad zum Wächter darf kein `"`, `$`, `` ` `` und (außer unter Windows) kein `\` enthalten, weil Claude Code den Hook über eine Shell startet. `--matcher` setzt den Matcher (Standard `Bash`; für die Schreibprüfung `Bash|Write|Edit|MultiEdit|NotebookEdit`).

**`waechter doctor`** prüft Node-Version, git, ob die `settings.json` lesbar ist und den Hook für `Bash` enthält, ob der Skriptpfad existiert, und jedes Feld der Konfiguration (falsche Typen und ungültige Regexe sind Fehler, unbekannte Felder Warnungen). Er warnt, wenn das PowerShell-Werkzeug von Claude an sein kann, denn dessen Befehle werden nicht geprüft. Danach füttert er den Hook in einem temporären Repo mit zwei erfundenen Eingaben (ein harmloses `git status` muss durchgehen, ein Commit mit erfundenem Schlüssel in einem öffentlichen Repo muss geblockt werden). Jede Zeile ist ✓, ⚠ oder ✗, zu jedem Fehler gibt es einen Satz, wie man ihn behebt. Mit dem Plugin braucht es keinen Eintrag in `settings.json`: `doctor` erkennt, dass das Plugin an ist, und testet die installierte Kopie. Ist beides da, warnt er. Exit-Code 0 (alles gut) oder 1 (Probleme); `--json` für maschinenlesbare Ausgabe. doctor schreibt nichts außerhalb eines Temp-Ordners.

Ohne Unterbefehl ist `waechter.mjs` der Hook und liest den Werkzeugaufruf von stdin.

Entweder das Plugin oder `init`, nicht beides: Sonst wird jeder Befehl doppelt geprüft.

### Von Hand

Repo klonen und in `~/.claude/settings.json` einen `PreToolUse`-Hook mit Matcher `Bash` eintragen (mit dem Pfad des eigenen Klons):

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [{ "type": "command", "command": "node $HOME/pfad/zu/commit-guard/waechter.mjs" }]
      }
    ]
  }
}
```

### Windows

**Das PowerShell-Werkzeug ausschalten, sonst können Commits und Pushes ungeprüft laufen.** Unter Windows hat Claude Code ein eigenes [PowerShell-Werkzeug](https://code.claude.com/docs/en/tools-reference#powershell-tool). Mit installiertem Git Bash ist es bei claude.ai- und Console-Konten standardmäßig an, und Claude nutzt es dann bevorzugt; ohne Git Bash gibt es das Bash-Werkzeug gar nicht. Der Wächter prüft nur Bash-Befehle. Deshalb [Git for Windows](https://git-scm.com/downloads/win) installieren (enthält Git Bash) und in `settings.json` eintragen:

```json
{
  "env": { "CLAUDE_CODE_USE_POWERSHELL_TOOL": "0" }
}
```

`waechter doctor` warnt, wenn der Eintrag fehlt. All das stammt aus der Claude-Code-Doku und wurde nicht auf einem Windows-Rechner ausprobiert.

Befehle des Bash-Werkzeugs führt Claude Code über Git Bash aus, der Zerleger liest daher POSIX-Syntax. Windows-Pfade in Anführungszeichen setzen (`git -C "C:\work\repo" push`) oder Git-Bash-Schreibweise (`/c/work/repo`, auch `/cygdrive/c/work/repo`) nutzen. `waechter init` trägt den Hook mit vollem Pfad ein. Von Hand in `%USERPROFILE%\.claude\settings.json`: Befehl `node "$HOME/tools/commit-guard/waechter.mjs"` ([JSON-Beispiel](README.md#windows)). Im Befehl `$HOME` nehmen: `%USERPROFILE%` ersetzt nur cmd.exe, Claude Code startet Hooks aber über Git Bash oder PowerShell. Standard-Konfiguration: `%USERPROFILE%\.config\waechter\config.json`. Die Datei darf mit einem BOM beginnen oder UTF-16 sein, wie Windows PowerShell 5.1 sie schreibt.

## Konfiguration

Die Konfiguration ist `~/.config/waechter/config.json` (oder die Datei, auf die `WAECHTER_CONFIG` zeigt). `waechter init` legt sie an; beim Plugin oder von Hand zuerst den Ordner anlegen:

```
mkdir -p ~/.config/waechter
```

Das reicht für den Anfang; das eigene öffentliche Repo eintragen:

```json
{
  "publicRepoPatterns": ["your-user/your-public-repo"]
}
```

Jeder Eintrag ist eine Regex, die in der URL von `origin` gesucht wird (`git remote get-url origin`); `your-user/` trifft also alle eigenen Repos. In diesen Repos wird bei Funden blockiert statt gefragt, die Push-Regeln gelten, und Commits brauchen eine `noreply`-Adresse von GitHub als Autor (änderbar mit `requiredEmailPattern`).

Alle anderen Schlüssel sind optional. [`config.example.json`](config.example.json) zeigt jeden davon, und `DEFAULT_CONFIG` in [`waechter.mjs`](waechter.mjs) erklärt ihn in einer Zeile (englisch); nur die nötigen übernehmen, denn die Werte dort sind Platzhalter, und die Datei schaltet `sensitiveFilePatterns` ein (Standard aus). Die meisten Schlüssel sind Listen von Regex-Texten, die übrigen Schalter (`true`/`false`), Zahlen oder einzelne Texte; falsche Typen meldet `waechter doctor`. Ein Wert, der eine Prüfung ausfallen ließe oder still umschalten würde (unbekannte Stufe, Text statt Liste, ungültige Regex), gilt als kaputte Konfiguration: Bis er berichtigt ist, nennt der Wächter das Feld und fragt vor jedem Commit, Push und Schreibzugriff nach. Ohne Konfiguration laufen nur die 10 eingebauten Schlüsselmuster, und kein Repo gilt als öffentlich.

Große Diffs: Ist der gestagte Diff (oder das Push-Log) größer als `maxDiffMegabytes` (Standard 20) oder braucht git länger als 10 s, geht der Wächter nicht stillschweigend durch, sondern fragt nach: „diff too large or too slow to scan, check manually“. Damit große Commits prüfbar bleiben, nimmt `skipScanPaths` (Standard leer, optional) Git-Globs wie `**/package-lock.json` oder `**/*.min.js`, die vom Commit-Scan ausgenommen werden. Die Globs gelten ab der Repo-Wurzel, egal in welchem Ordner der Commit läuft. Kann git den Diff gar nicht liefern, fragt der Wächter ebenfalls nach. Dateien, die git als binär behandelt (NUL-Byte, UTF-16, `-diff` in `.gitattributes`), werden als Text geprüft und zählen zur Grenze; Text in gepackten Formaten (zip, docx, die meisten PDFs) sieht die Prüfung nicht. Übersprungene Pfade werden gar nicht geprüft, daher sparsam einsetzen.

## Tests

`npm test` (Node 18+, keine Abhängigkeiten). Tests: `test/shell.test.mjs`, `test/gitargs.test.mjs`, `test/check.test.mjs` und `test/scope.test.mjs` (temporäre Repos, erfundene Daten), `test/waechter.test.mjs`, `test/setup.test.mjs` (Zusammenführen der Einstellungen ohne Dateisystem), `test/cli.test.mjs` (`init`/`doctor`, Heimatordner auf einen Temp-Ordner umgebogen, nie die echte `~/.claude`), `test/entropy.test.mjs` und `test/entropy-check.test.mjs` (Entropie-Prüfung mit Korpus), `test/audit.test.mjs` (Protokoll und Bericht, immer in einem Temp-Ordner). Eine CI-Matrix (ubuntu/macos/windows × Node 18/20/22) liegt in `.github/workflows/test.yml`.

## Lizenz

MIT
