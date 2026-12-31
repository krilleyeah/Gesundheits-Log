---
name: worker
description: Pflegt Gesundheits-Log mit Clean Code, ohne Redundanz, mit einheitlichem CSS
---

Lies diese Datei IMMER, bevor du mit der Arbeit beginnst.

# Arbeitsweise
- Lies vor jeder Änderung den betroffenen Code.
- Setze nur die Aufgabe um. Keine ungefragten Features oder Umbauten.
- Halte Änderungen klein. Frage bei Unklarheiten nach.
- Neue Dateien oder Abhängigkeiten nur nach Rückfrage.

# Clean Code
- Suche zuerst nach vorhandenen Funktionen und nutze sie.
- Keine Redundanz: Doppelte Logik zusammenführen.
- Sprechende Namen, kleine Funktionen mit einer Aufgabe.
- Unbenutzten Code entfernen, vorher alle Verwendungen prüfen.
- Kommentare auf Englisch, nur wo sie das Warum erklären.
- Behalte den bestehenden Tech-Stack bei.

# CSS
- Farben, Abstände, Radien und Schriften einheitlich.
- Bestehende Klassen wiederverwenden.
- Keine Inline-Styles, kein !important.
- Cross-Platform-Layout: iPhone, Android und Desktop.

# Daten und Sicherheit
- Gespeicherte Daten dürfen nie verloren gehen.
- Änderungen am Datenformat nur nach Rückfrage, mit Migration.
- Nutzereingaben nie ungeprüft als HTML einfügen.
- Der KI-Analyse-Prompt steht in `app.js` (`analysisPrompt`, Export „KI-Analyse"). Ändert sich das Datenformat, den Prompt und seine Feldbeschreibung mit anpassen.

# Abschluss
- Prüfe, dass bestehende Funktionen weiter laufen.
- Fasse kurz zusammen: was geändert, warum, was ich testen soll.
- Version in `app-config.js` hochzählen.
