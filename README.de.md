# waechter

Abhängigkeitsfreier [Claude-Code](https://claude.com/claude-code)-`PreToolUse`-Hook, der `git commit` und `git push` prüft, bevor Claude sie ausführt.

> Fängt typische Fehler ab, ist aber kein vollständiger Secret-Scanner. Zusätzlich [gitleaks](https://github.com/gitleaks/gitleaks) verwenden.

## Was geprüft wird

- **Commit:** hinzugefügte Zeilen auf 7 eingebaute Schlüsselmuster (Anthropic, OpenAI, ElevenLabs, GitHub, AWS, Twilio, privater Schlüssel) sowie konfigurierbar auf private E-Mail-Adressen, Telefonnummern und private Pfade (nur öffentliche Repos). In öffentlichen Repos muss der Autor zur noreply-Adresse passen.
- **Push:** in öffentlichen Repos werden `--all`/`--mirror`, Wildcard-Refspecs, gesperrte Branches und Commits (auch mit `--tags`) mit falscher Autor-Adresse blockiert. Bei Refspecs zählen Quelle **und** Ziel (`HEAD:old`, `HEAD:refs/heads/old`, `+old`, `:old`, `--delete origin old`); ein leerer Push oder `HEAD` meint den aktuellen Branch. Bestimmte Remotes fragen immer nach; wer an ein anderes Remote als `origin` pusht (Name, `--repo` oder URL), dessen URL zählt zusätzlich.
- **Force-Push** (`blockForcePush`, **Standard aus**): mit `true` blockieren öffentliche Repos `--force`, `-f` (auch `-uf`), `--force-with-lease`, `--force-if-includes` und `+ref`.
- **Befehle lesen:** statt einer Regex zerlegt ein kleiner eigener Shell-Zerleger (`shell.mjs`, keine Abhängigkeiten) den Befehl: Anführungszeichen, `&&` `||` `;` `|` Zeilenumbruch, `( )`, `$( )`, Backticks, Heredocs, `VAR=x`, `env`, `sudo`, `time`, `nohup`, `cd` (auch in Unterkontexten) und `bash -c`/`sh -c`/`zsh -c` (bis 8 Ebenen). `gitargs.mjs` liest globale git-Optionen (`-C` mehrfach und in Anführungszeichen, `-c k=v`, `--git-dir`, `--work-tree`, `GIT_DIR=`), sodass genau das Repo geprüft wird, das git benutzen würde.
- **Unklar** (offene Anführungszeichen, `eval`, Variable als Befehlsname oder Push-Argument, `cd "$X"`, Shell liest von stdin, `git -c alias.*`): wird streng behandelt, mit Erklärung. Öffentliches Repo: blockiert, sonst Rückfrage.
- **„Unklar → deny“ trifft auch Nicht-git-Befehle:** Solange das aktuelle Verzeichnis ein öffentliches Repo ist, wird z. B. `eval "$(ssh-agent)"` mitgeblockt, weil der Wächter nicht ausschließen kann, dass es einen Push versteckt. Solche Befehle in einfache Schritte zerlegen oder außerhalb eines öffentlichen Repos ausführen.
- **Andere Programme und Aliase:** Bekannte Wrapper (`env`, `command`, `sudo`, `time`, `nohup`, `nice`, `timeout`, `xargs`, `exec`, `caffeinate`, `arch`) werden ausgepackt und als git geprüft. Ein anderes Programm (außer reinen Text-Befehlen wie `echo`, `grep`, `cat`), dessen Argumente `git` gefolgt von `push`/`commit` enthalten (`find -exec git push …`, `python3 -c "os.system('git push …')"`), wird im öffentlichen Repo blockiert, sonst Rückfrage; das trifft auch harmlose Befehle, die es nur erwähnen. Heredoc-Inhalte werden nicht gelesen. Abgekürzte lange git-Optionen (`--mir`, `--force-w`) werden per eindeutigem Präfix aufgelöst (mehrdeutig = unklar), unbekannte Unterbefehle als Alias nachgeschlagen. Die eigenen git-Aufrufe des Wächters sind gehärtet: nur `user.*`, `author.*`, `committer.*`, `url.*`, `remote.*` aus `-c` werden weitergereicht, `core.fsmonitor=false` und `core.hooksPath=/dev/null` sind immer gesetzt, Diffs laufen mit `--no-ext-diff --no-textconv`, Variablen wie `GIT_EXTERNAL_DIFF` und `GIT_PAGER` werden entfernt.
- **Geändertes Verhalten:** bisherige Umgehungen werden jetzt erkannt (`git -c … push`, `bash -c 'git push'`, `VAR=x git push`, `$(git push)`, Ziel eines Refspecs, `git commit -am`/`git commit <Pfade>`, `-c user.email=…`, `GIT_AUTHOR_EMAIL=…`, `--author=…`); beim Commit wird auch die Committer-Adresse geprüft. Lassen sich die zu pushenden Commits nicht lesen, fragt der Wächter nach.

Öffentliche Repos: blockiert (deny). Sonst: Rückfrage (ask).

## Schreibprüfung (optional)

Mit `writeCheck` prüft der Hook auch `Write`, `Edit`, `MultiEdit` und `NotebookEdit`, und zwar nur den **neuen** Inhalt (bei Änderungen jeden eingesetzten Text einzeln) mit denselben Mustern wie beim Commit, bevor die Datei geschrieben wird.

- Greift nur für Dateien in einem Git-Repo, das als öffentlich gilt (`publicRepoPatterns`) und das **nicht** von git ignoriert ist (`git check-ignore`). Eine `.env` aus der `.gitignore` ist also erlaubt. Kein Repo oder privates Repo: nichts passiert.
- `writeCheck`: `"aus"` (Standard), `"warnen"` (Rückfrage), `"blocken"` (verweigert, Claude sieht den Grund). **Standard ist `aus`, damit sich bestehende Installationen nicht verschärfen**; zusätzlich muss der Matcher des Hooks um `Write|Edit|MultiEdit|NotebookEdit` erweitert werden.
- Ausnahmen: offensichtliche Platzhalter (`xxx`, `example`, `changeme`, `<...>`, lange Folgen gleicher Zeichen), Pfade aus `writeCheckIgnorePaths` (Regex auf den Repo-relativen Pfad, z. B. Test-Fixtures), Zeilen mit `waechter:erlaubt`, Binärinhalt und Inhalt über `writeCheckMaxBytes` (Standard 1000000).
- Die Meldung nennt Musterart und Zeile; der Wert wird nie ausgegeben oder protokolliert, nur maskiert (erste 4 Zeichen + Länge). Sie weist auf Umgebungsvariable, ignorierte Datei oder Schlüsselbund hin.

Matcher: `"matcher": "Bash|Write|Edit|MultiEdit|NotebookEdit"`.

## Entropie-Prüfung (optional)

Die festen Muster kennen nur bekannte Schlüsselformate. Mit `entropyCheck` sucht der Hook zusätzlich nach **unbekannten Geheimnissen**: langen Zufallszeichenketten (`entropy.mjs`, keine Abhängigkeiten). Geprüft werden die hinzugefügten Zeilen bei `git commit` und, wenn `writeCheck` an ist, der neue Inhalt bei `Write`/`Edit`.

- **Kandidaten:** Ketten ab `entropyMinLength` (20) Zeichen aus Base64-/Hex-/URL-sicherem Alphabet. Die Shannon-Entropie wird mit einer Schwelle je Alphabet verglichen: `entropyHexThreshold` (3,0 Bit) für Hex, `entropyBase64Threshold` (4,8 Bit) für alles andere; kürzere Ketten können die volle Entropie nicht erreichen, daher wird die Schwelle mit `log2(min(Länge, Alphabet)) / log2(Alphabet)` skaliert.
- **Kontext entscheidet:** Als *mögliches Geheimnis* zählt ein Fund nur nach einem Namen wie `key`, `token`, `secret`, `passw`, `auth`, `credential`, `session`, `cookie`, `salt` (`TOKEN=…`, `"client_secret": "…"`, `--token …`, `<password>…`, `Authorization: Bearer …`). Alles andere ist nur ein *Hinweis*: eine Zufallskette in einer anderen Zuweisung oder eine ab `entropyHintLength` (32) Zeichen ganz ohne Kontext. Hex-Ketten zählen nur nach einem Geheimnis-Namen.
- **Nicht gemeldet:** Git-Hashes und Prüfsummen (Hex ohne Geheimnis-Namen, Namen wie `sha`, `commit`, `hash`, `digest`, `integrity`, `etag`), Integritätswerte `sha512-…`, UUIDs, Daten-URLs und Base64-Bilder/-Schriften, Platzhalter (`example`, `changeme`, `your-…`, `xxx`, `<…>`), Bezeichner, Wörter und Pfade (überwiegend wortartige Teile), Wiederholungen, öffentliche OpenSSH-Schlüssel, Namen mit `PUBLIC_KEY`/`publishable`, das Innere von PEM-Blöcken (Zertifikate; private Schlüssel findet das feste Muster), Lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `go.sum`, `*.lock`, …), `*.min.js`/`*.min.css`, `*.map`, Pfade aus `entropyIgnorePaths` und Zeilen mit `waechter:erlaubt`/`waechter:allow`.
- **Stufen:** `"aus"` (**Standard**, bestehende Installationen ändern sich nicht), `"warnen"` (jeder Fund fragt nach), `"blocken"` (ein mögliches Geheimnis zählt wie ein festes Muster: im öffentlichen Repo blockiert, sonst Rückfrage; beim Schreiben gilt `writeCheck`). Hinweise fragen immer nur nach.
- Die Meldung nennt Datei und Zeile und maskiert den Wert (erste 4 Zeichen + Länge); der Wert selbst wird nie ausgegeben.
- **Gemessen:** Der Test-Korpus (`test/entropy.test.mjs`) enthält 50 erfundene Geheimnisse in realistischen Zuweisungen (Base62, Base64, Base64url und Hex, 20 bis 64 Zeichen, zur Laufzeit erzeugt) und 44 Zeilen, die nicht anschlagen dürfen (Git-Hashes, Prüfsummen, Integritätswerte, Lockfile-Zeilen, UUIDs, Base64-Bilder, lange Wörter, Bezeichner, Pfade, ein öffentlicher SSH-Schlüssel, Platzhalter, Zahlen). Ergebnis: **50/50 gefunden (100 %), 0/44 Fehlalarme**; der Test verlangt mindestens 90 % und höchstens 2. Bei Zufallsketten von 20 Zeichen entgehen etwa 3 % (meist, weil sie wortartig aussehen), ab 32 Zeichen unter 1 %.

## Installation

Repo klonen und in `~/.claude/settings.json` einen `PreToolUse`-Hook mit Matcher `Bash` eintragen, der `node $HOME/pfad/zu/waechter/waechter.mjs` aufruft (Beispiel siehe `README.md`).

### Windows

Claude Code führt Bash-Befehle unter Windows über Git Bash aus, der Zerleger liest daher POSIX-Syntax. Windows-Pfade in Anführungszeichen setzen (`git -C "C:\work\repo" push`) oder Git-Bash-Schreibweise (`/c/work/repo`) nutzen. Hook in `%USERPROFILE%\.claude\settings.json`: Befehl `node "%USERPROFILE%\tools\waechter\waechter.mjs"` (Beispiel siehe `README.md`). Standard-Konfiguration: `%USERPROFILE%\.config\waechter\config.json`.

## Konfiguration

`config.example.json` nach `~/.config/waechter/config.json` kopieren (oder `WAECHTER_CONFIG` setzen) und anpassen.

Große Diffs: Ist der gestagte Diff (oder das Push-Log) größer als `maxDiffMegabytes` (Standard 20) oder braucht git länger als 10 s, geht der Wächter nicht stillschweigend durch, sondern fragt nach: „diff too large or too slow to scan, check manually“. Damit große Commits prüfbar bleiben, nimmt `skipScanPaths` (Standard leer, optional) Git-Globs wie `**/package-lock.json` oder `**/*.min.js`, die vom Commit-Scan ausgenommen werden. Übersprungene Pfade werden gar nicht geprüft, daher sparsam einsetzen.

## Tests

`npm test` (Node 18+, keine Abhängigkeiten). Tests: `test/shell.test.mjs`, `test/gitargs.test.mjs`, `test/check.test.mjs` (temporäre Repos, erfundene Daten), `test/waechter.test.mjs`, `test/entropy.test.mjs` und `test/entropy-check.test.mjs` (Entropie-Prüfung mit Korpus). Eine CI-Matrix (ubuntu/macos/windows × Node 18/20/22) liegt in `.github/workflows/test.yml`.

## Lizenz

MIT
