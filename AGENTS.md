# Anweisungen für die Entwicklung (Gesundheits-Log)

## Projekt
- Vanilla-JS-PWA ohne Build-Schritt: `index.html`, `app.js`, `styles.css`, `sw.js`, `crypto-worker.js`, `welcome-init.js`, `app-config.js`.
- Unterseiten (Datenschutz, Impressum, Tests, Diagnose) nutzen `styles.css` mit `<body class="doc-page">`.
- Alle Daten liegen lokal im Browser (IndexedDB, verschlüsselt mit PIN-abgeleitetem Schlüssel).

## Arbeitsweise
- Antworten auf Deutsch, kurz und knapp.
- Direkt auf `main` arbeiten, committen und pushen.
- Code-Kommentare immer auf Englisch, nur wo sie etwas klären.

## Version (wichtig)
- Bei JEDER Änderung `VERSION` in `app-config.js` hochzählen (z. B. v2.113 → v2.114).
- Das löst den Update-Check aus und benennt den Service-Worker-Cache um. Ohne Bump kommt das Update nicht an.

## Technische Regeln
- CSP (`_headers`): keine Inline-Styles und keine Inline-Scripts (`script-src 'self'`, `style-src 'self'`).
- Schriftgrößen fest (22/19/18/15 px), keine variablen Größen.
- Nach Änderungen `node --check` auf alle JS-Dateien ausführen.
- App-Sperre: nach 15 Minuten Inaktivität (`SESSION_TTL_MS`), Zeitstempel in `localStorage`.
- Medikamente: Dosisänderungen stehen in `doseHistory`, die aktuelle Dosis wird daraus abgeleitet.
- Neue Gefühlskategorien: nach `renderFeelingCategories()` immer `fill(activeEntryDate)` aufrufen.
