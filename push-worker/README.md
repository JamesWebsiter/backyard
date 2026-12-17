# Backyard-Push (Cloudflare Worker)

Kleiner Gratis-Server, der echte Push-Nachrichten aufs **gesperrte Handy** schickt.
Nötig, weil Apple/Google Push-Anfragen direkt aus einer Webseite ablehnen.

- Läuft auf dem Gratis-Plan von Cloudflare Workers (keine Kreditkarte).
- Speichert Abos, geplante Nachrichten und Rennzeiten in **D1** (Gratis-Datenbank).
- Läuft jede Minute (Cron) für den Nickerchen-Wecker und die Startglocke
  (3 und 1 Minute vor jedem Start, **nur an die Crew**, nie an den Läufer).
- Bekommt nie den Team-Code, nur einen SHA-256-Hash davon.
- Inhalt der Nachrichten ist verschlüsselt (Web Push, aes128gcm, VAPID).

## Einrichten (einmal)

Im Ordner `push-worker`:

```powershell
npm install
npx wrangler login                       # öffnet den Browser, mit dem Cloudflare-Konto anmelden
npx wrangler d1 create backyard-push     # zeigt eine database_id
```

Die angezeigte `database_id` in `wrangler.toml` eintragen. Dann:

```powershell
npx wrangler d1 execute backyard-push --remote --file=schema.sql
npx wrangler deploy                      # beim ersten Mal: workers.dev-Subdomain wählen
```

Schlüssel als Geheimnis hinterlegen (Werte aus `vapid.json`, liegt NICHT im Repo):

```powershell
npx wrangler secret put VAPID_PUBLIC     # Wert einfügen
npx wrangler secret put VAPID_PRIVATE    # Wert einfügen
npx wrangler secret put VAPID_SUBJECT    # https://jameswebsiter.github.io/backyard/
```

Prüfen: `https://backyard-push.<subdomain>.workers.dev/` im Browser öffnen.
Es muss `{"ok":true,...,"key":"BChep..."}` kommen, mit demselben Schlüssel wie
`VAPID_PUB` in `index.html`.

Zum Schluss in `index.html` die Zeile `const PUSH_URL=...` auf die echte
Worker-Adresse ändern und die App wie immer auf GitHub Pages hochladen.

## Endpunkte

| Methode | Pfad | Inhalt |
|---|---|---|
| POST | `/sub` | `{team, role:'crew'\|'runner', sub}` Abo speichern/erneuern |
| POST | `/unsub` | `{team, endpoint}` |
| POST | `/send` | `{team, role, title, body, tag?, at?, id?, only?}` sofort oder geplant (`at` in ms, max. 48 h) |
| POST | `/cancel` | `{team, id}` geplante Nachricht löschen (z.B. Nickerchen früher beendet) |
| POST | `/race` | `{team, rid, start, end?}` Rennzeiten für die Startglocke |
| GET | `/last?team&role` | letzte Nachricht (Reserve für den Service-Worker) |

`team` = SHA-256 (hex) von `Team-Code + ":push"`, im Browser berechnet.

Grenzen gegen Missbrauch: Titel 80 / Text 400 Zeichen, max. 30 Abos und
100 geplante Nachrichten pro Team, nur Rollen `crew` und `runner`.
Abos, die der Push-Dienst mit 404/410 ablehnt, werden gelöscht.

## Lokal testen (ohne Konto)

Datei `.dev.vars` anlegen (steht in `.gitignore`) mit `VAPID_PUBLIC=…`,
`VAPID_PRIVATE=…`, `VAPID_SUBJECT=…`, dann:

```powershell
npx wrangler d1 execute backyard-push --local --file=schema.sql
npx wrangler dev --local --test-scheduled --port 8787
# Cron von Hand auslösen:
curl "http://127.0.0.1:8787/__scheduled?cron=*+*+*+*+*"
```

In der App auf `http://127.0.0.1:…` kann man mit
`localStorage.setItem('byu-pushurl','http://127.0.0.1:8787')` (und
`byu-pushkey` = öffentlicher Test-Schlüssel) auf den lokalen Worker umstellen.
