# MDR Pferdedatenbank – Hinweise für Claude

Statische Web-App (kein Build-Schritt, GitHub Pages) mit Supabase-Backend. Dazu
`discord-bot/` (Node.js). Schwesterprojekt: `mdr-planer` (Planer-Werkzeuge) –
beide nutzen **dasselbe** Supabase-Projekt und dasselbe Egress-Kontingent.

## Zusammenarbeit
- Antworten auf Deutsch, kurz. Nichts behaupten, was nicht geprüft wurde; Annahmen als solche benennen.
- Tests: `node --test tests/parser.test.js` (reine Funktionen aus `js/parser.js`). Seiten lassen sich mit Playwright/Chromium und einem Supabase-Mock prüfen (CDN-Skript per Route ersetzen).
- In `vm`-Tests sind top-level `let`/`const` nicht von außen setzbar – per `vm.runInContext('name = wert;')` im selben Kontext zuweisen.

## Deploy
- Entwicklung auf dem Arbeitsbranch, dann nach `main` bringen (z.B. temp-Branch von `origin/main`, `git cherry-pick`, `git push origin temp:main`). `main` = live (GitHub Pages).
- Datenbank-Migrationen (`supabase/migration_*.sql`) führt der Nutzer **manuell** im Supabase-SQL-Editor aus – immer dazusagen, wenn eine neu ist (offen: `migration_045_app_settings.sql`, `migration_046_updated_at_nur_bei_echten_aenderungen.sql` (ausgeführt), `migration_047_relatedness_gezielt_markieren.sql` (ausgeführt), `migration_048_hintergrund_updates_guenstig.sql` (ausgeführt), `migration_049_pferdebilder_speicher.sql` (ausgeführt), `migration_050_bildspeicher_lesen_fuer_eingeloggte.sql` (neu, offen – ohne sie löscht `storage.remove()` nichts und `list()` bleibt leer, siehe 037), `migration_051_besitzerwechsel_setzt_user_id.sql` (neu, offen – Besitzerwechsel setzt horses.user_id auf den Account des neuen Besitzers; Besitzername = Account-Name), `migration_052_ehemalige_eltern_ansicht.sql` (ausgeführt – Ansicht für die Werte gelöschter Eltern), `migration_053_referenzkopien_schutz_und_geloeschte_pferde.sql` (neu, offen – Referenzkopien nur noch von Admins änderbar/löschbar + Ansicht `geloeschte_pferde`)).
- Discord-Bot-Änderungen greifen erst nach `git pull` + Neustart auf dem Server (per SSH, vom Nutzer).
- Edge Function `supabase/functions/recompute-relatedness`: Änderungen greifen erst nach `supabase functions deploy recompute-relatedness` (vom Nutzer, nicht von `main`/GitHub Pages).
- Edge Function `supabase/functions/store-horse-image` (Pferdebilder in den eigenen Speicher): braucht `migration_049` und `supabase functions deploy store-horse-image` (vom Nutzer). Bis dahin bleibt beim Speichern der Spiel-Link stehen (Hinweis im Formular, kein Fehler).
- Supabase-Domain ist aus der Claude-Sitzung nicht erreichbar (Netzwerk-Policy) – keine Live-Daten abrufbar; bei Datenfragen den Nutzer um Beispieltext/Screenshot bitten.

## Vorgaben des Nutzers (gelten dauerhaft)
- **Update-Texte** für Mitzüchter: Discord-Formatierung (`#`/`##`, `**fett**`, `-` Listen), im Kopierblock, auf Nachrichten à max. 2000 Zeichen verteilt, **ohne Admin-Themen** (Verwaltung, Migrationen, Cron, Egress, Bot-Technik, Admin-Schalter) und ohne Emojis.
- **Verwaltung**: Prüfungen laufen nur auf Klick auf „Erneut prüfen“, nie automatisch beim Öffnen; beim Öffnen wird keine Pferdeliste geladen.
- **Bilder** (Nutzerwunsch 14.10.2026, ersetzt die frühere Regel „nur Link“): Beim Speichern holt die Edge Function `store-horse-image` das Spielbild, verkleinert es (360 px, PNG bei Transparenz sonst JPEG, plus 96-px-Vorschau `_t`) und legt es im Bucket `horse-images` unter `<pferde-id>/<zeitstempel>.png|jpg` ab; `image_url` zeigt dann dorthin, `image_source_url` merkt die Spiel-Adresse (nur bei geänderter Adresse wird neu geholt). Beim Löschen eines Pferds und beim Ersetzen des Bilds werden die Dateien mitgelöscht – immer über `deleteHorsesAndImages`/`removeStoredHorseImage` in `js/parser.js`, nie per SQL (sonst bleiben Leichen im Speicher). Die Übersicht zeigt die Vorschau (`horseImageThumbUrl`).
- **Teilen/Kopieren** (Übersicht, Mehrfachauswahl, `js/shareHorses.js`): Text (Discord), Tabelle (Excel), Kachel-Bild per Canvas (kopieren/speichern/Teilen-Dialog) und „Bildlink“ (PNG kurz unter `shares/` im Bucket, wird nach 14 Tagen beim nächsten Erzeugen aufgeräumt). In Bilder lassen sich keine klickbaren Links einbetten – die Spiel-Links stehen daher als Text dazu. Echte Link-Vorschau (Open Graph) ist ohne eigenen Server nicht möglich (GitHub Pages statisch, Supabase Edge Functions liefern kein HTML). Spielbilder lassen sich wegen CORS nicht in den Canvas zeichnen – erst Bilder im eigenen Speicher erscheinen in der Kachel.
- **Besitzernamen**: einheitliche Schreibweise (häufigste vorhandene, `canonicalOwner` in `js/parser.js`), Besitzername = Account-Name (Login `<name>@benutzer.mdr-datenbank.local`). `horses.user_id` hängt per `on delete cascade` am Account – Pferde nie über einen Account-Löschvorgang "verlieren": erst Besitzer wechseln (Trigger aus Migration 051 zieht user_id mit), dann Account löschen.
- **Gelöschte Eltern**: Wird ein Pferd gelöscht, das noch Nachkommen hat, bleiben seine Werte (Ext/Int/Ext%/GP/Farbgenetik) für den Stammbaum erhalten: die Referenzkopie (`foal_reference_data`, hat keinen Bezug zu `horses` und bleibt beim Löschen) dient als Quelle. Übersicht: Ansicht `ehemalige_eltern` (Migration 052, über `loadWithCache` zwischengespeichert, fließt in `geneIndex` und die Bestes-Kind-Sterne ein); Stammbaum-Reiter und Farbhinweise im Formular sowie die Eltern-Zeilen im Bot (`fetchHorseOrArchivedByName`) fragen die Referenzkopie direkt ab. Anzeige mit „(ehemalig)" bzw. „nicht mehr in der Datenbank". Die Planer-Seiten nutzen das noch nicht. **Referenzkopien schützen** (Migration 053): direktes UPDATE/DELETE auf `foal_reference_data` nur für die beiden Admin-E-Mails (serverseitig per `auth.jwt()`), INSERT/Lesen für alle; der Kopier-Trigger `copy_horse_to_reference_data` läuft dafür als `security definer`. **Verwalten**: eigene Admin-Seite `geloeschte-pferde.html` (`js/geloeschtePferde.js`, Menüpunkt „🗑️ Gelöschte Pferde“ nur für Admins, lädt nur auf Klick): Liste, Wiederherstellen (neues Pferd aus der Kopie, alte Kopie entfernen), endgültig löschen. Ein Häkchen „Gelöschte Pferde“ in der Übersicht gibt es bewusst nicht.
- **Löschen in der Übersicht**: Mehrfach-Löschen per Popup für alle Konten, aber nur eigene Pferde (Besitzer = Konto); Admin-Konten dürfen alle. Der einzelne ✗-Button je Zeile bleibt Admin-only.
- Eingefügter Spieltext (`horses.raw_text`) wird gespeichert; global abschaltbar per Admin-Schalter in den Einstellungen (`app_settings.store_raw_text`).
- Discord-Bot: Farbe/Genetik so anzeigen wie die Übersicht (`presentGenesSummary` inkl. Eltern-Bezug) – nicht eigenständig neu erfinden.
- Filter mit Dreifach-Zustand (Klick = nur diese, 2. Klick = ausschließen, 3. = neutral) bei Schlagwörtern, Rassen, Farbwünschen.

## Technische Regeln
- **Egress sparen**: keine `select('*')` für Massenabrufe, explizite Spaltenlisten (ohne `raw_text`); Bestand einmal laden und im Speicher filtern/sortieren.
- Seitenweise Abrufe (`fetchAllRows`) immer mit stabiler Sortierung (macht die Funktion selbst per `id`).
- Geschlecht nie per exaktem Text vergleichen – `genderGroup()` nutzen.
- Stammbaum-Prüfung (`findPedigreeSuspects` in `js/parser.js`): Treffer nur, wenn Name = Rasse-Wert UND Rasse-Feld kein Rasse-Wert, mindestens 2 Treffer je Stammbaum; Rasse-Werte nur aus `horses.breed`, nie aus Vorfahren-Feldern.
- `discord-bot/src/mdrGenetics.js` ist ein manuell synchron zu haltender Port aus `js/parser.js`.
- `js/horsesCache.js` (IndexedDB-Zwischenspeicher, `loadWithCache`) existiert identisch in `mdr-planer/js/horsesCache.js` – Änderungen immer in beiden Repos spiegeln.
