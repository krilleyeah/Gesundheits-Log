2.62.25
- Update-Reload speichert die aktuell ausgewählte Seite parallel in sessionStorage und localStorage. Falls sessionStorage nach dem Reload nicht verfügbar ist, wird der lokale Fallback ausschließlich für einen bestätigten Update-Reload verwendet; normale Starts übernehmen keine alte Ansicht.

2.62.24
- Update-Prüfung erfolgt beim Start sowie nach Rückkehr in den Vordergrund. Nur eine vom Server bestätigte abweichende version.json löst einen Reload aus; bei fehlgeschlagener Prüfung bleibt die aktuelle Ansicht geöffnet.
- Der neue Service Worker wird nach erfolgreicher Datenbankinitialisierung über SKIP_WAITING aktiviert.
- Begrüßungsbildschirm zeigt nach abgeschlossener Initialisierung „Weiter“ statt „Trotzdem weiter“; ein Umgehen einer fehlgeschlagenen Datenbankinitialisierung ist nicht mehr möglich.
- iOS-Export übergibt ausschließlich die JSON-Datei ohne zusätzlichen Share-Titel.

2.62.23
- Beim Zurückkehren aus dem Hintergrund wird nur noch dann neu geladen, wenn version.json tatsächlich eine andere veröffentlichte Version meldet. Bei normalem App-Wechsel bleibt die aktuelle Ansicht unverändert. Die Navigation wird nur für einen bestätigten Update-Reload wiederhergestellt; alte gespeicherte Ansichten werden nicht bei jedem normalen Start angewendet.
- Ereignisse zeigen statt ausgeschriebener Typ-Bezeichnung ein dezentes grünes Plus bzw. rotes Minus mit zugänglicher Beschriftung. Die Werte „Positive Wirkung“ und „Negative Belastung“ bleiben erhalten.

2.62.22
- Letzte geöffnete Navigation wird bei jedem Seitenwechsel gespeichert und nach einem Reload bzw. Neustart wiederhergestellt. Temporärer sessionStorage-Eintrag plus dauerhafter localStorage-Fallback; Update- und Reload-Sperrlogik bleibt unverändert.

2.62.21
- Ereignisbewertung eindeutig beschriftet: „Negative Belastung“ bei negativen und „Positive Wirkung“ bei positiven Ereignissen – auch in der Ereignisliste.


2.62.20
- iOS-Export teilt nur die JSON-Datei über das systemeigene Teilen-Menü; dadurch kann „In Dateien sichern“ mit Zielauswahl verwendet werden. Kein zusätzlicher Textanhang. In Browsern ohne Datei-Freigabe bleibt der normale Download als Fallback erhalten.

2.62.18
- JSON-Import validiert die Datentypen der vier Datenbereiche vor jeder Datenbankänderung. Ungültige Datensätze werden vor dem Löschen oder Ersetzen vorhandener Daten abgewiesen.
- Zusätzliche Prüfungen für Medikamenten-, Krankheits- und Ereigniseinträge sowie für optionale Tagebuchfelder.

2.62.17
- Eine bewusst mit „0“ zurückgestellte Integritätswarnung erscheint für denselben unveränderten Datenbestand nicht bei jedem Start erneut. Die Entscheidung verändert oder bestätigt die Daten nicht.
- Nach einer erfolgreichen internen Wiederherstellung wird der Integritätsprüfpunkt unmittelbar aktualisiert.


Zweck und Verwendung
--------------------
Gesundheits-Log ist ein persönliches Tagebuch für Stimmung, Wohlbefinden,
Medikamente, Krankheiten und Ereignisse. Die Anwendung wird über eine
Webadresse in einem aktuellen Browser geöffnet. Eine Installation ist für
die Nutzung nicht erforderlich.

Die Anwendung speichert Gesundheitsdaten lokal im Browserprofil auf dem
jeweiligen Gerät. Es gibt keine automatische Cloud-Synchronisierung und
keinen zentralen Gesundheitsdaten-Server.

Technische Architektur
----------------------
- index.html enthält die Anwendungsoberfläche, CSS und den aktiven
  JavaScript-Anwendungscode.
- app-config.js ist die zentrale Quelle der sichtbaren Versionsnummer.
- sw.js implementiert den Service Worker und den Cache für den App-Shell.
- manifest.webmanifest enthält die Web-App-Metadaten und Symbolreferenzen.
- datenschutz.html und impressum.html enthalten die rechtlichen Informationen.
- _headers enthält HTTP-Cache-Regeln für das statische Hosting.

Die Anwendung verwendet moderne Browserfunktionen, insbesondere IndexedDB,
Service Worker, Web Crypto (SHA-256), TextEncoder und die Fetch API.
Für Service Worker ist eine sichere Verbindung (HTTPS) erforderlich;
localhost ist für lokale Entwicklung ebenfalls zulässig.

Lokale Datenspeicherung
-----------------------
Die Hauptdatenbank ist eine IndexedDB-Datenbank:
- Datenbank: gesundheitstagebuch
- Datenbankversion: 3
- Object Store entries: Tagebucheinträge
- Object Store meds: Medikamentenliste
- Object Store conditions: Krankheiten
- Object Store events: Ereignisse

Die interne Sicherung liegt in einer separaten IndexedDB-Datenbank:
- Datenbank: gesundheitstagebuch-interne-sicherung
- Object Store: snapshots
- Es werden höchstens zwei jüngste gültige Sicherungsrevisionen behalten.
- Sicherungen enthalten Revision, Zeitstempel, Daten und – bei neuen
  Sicherungsständen – eine SHA-256-Prüfsumme.
- Vorhandene Sicherungen werden strukturell und, sofern vorhanden, anhand
  ihrer Prüfsumme geprüft.

Zusätzliche lokale Statusinformationen und Integritätsmarker werden in
localStorage gespeichert. Sie enthalten keine Cloud-Synchronisierung.

Internes Backup und Wiederherstellung
-------------------------------------
Reguläre Datenbankänderungen werden über den zentralen Mutationsablauf
gekennzeichnet und nach erfolgreichem Abschluss in einem Integritätsprüfpunkt
festgehalten. Interne Sicherungen werden zeitversetzt geschrieben und vor
Übernahme geprüft. Die vorherigen Sicherungsstände bleiben bis zum
erfolgreichen Abschluss der neuen Sicherung erhalten.

Ein vollständig leerer Datenbestand ist ein gültiger Zustand. Eine bewusste
vollständige Löschung wird separat markiert. Bei einer unklaren Abweichung
zwischen Hauptdatenbank und Integritätsprüfpunkt überschreibt die Anwendung
die Hauptdatenbank nicht automatisch. Stattdessen kann der Benutzer den
aktuellen Datenbestand behalten oder eine der verfügbaren intakten internen
Sicherungsrevisionen auswählen.

Interne Sicherungen liegen im selben Browser-Speicherbereich wie die
Hauptdatenbank. Sie sind deshalb kein Ersatz für ein extern gespeichertes
JSON-Backup. Das Löschen der Website-Daten, ein Browserprofilverlust oder
eine Speicherbereinigung kann sowohl Hauptdaten als auch interne Sicherungen
entfernen.

JSON-Import und -Export
-----------------------
- Das Exportformat verwendet format "gesundheitstagebuch-backup" und
  Formatversion 3.
- Der Export erstellt eine einzelne JSON-Datei mit Datum und Uhrzeit im
  Dateinamen.
- Der Export enthält alle vier Datenbereiche als Arrays, auch wenn einzelne
  Bereiche leer sind.
- Beim Import ist entries (Tagebucheinträge) ein Pflichtbereich: Er muss als
  Array vorhanden sein und mindestens einen gültigen Tagebucheintrag enthalten.
  Fehlt der Bereich oder ist das Array leer, wird ein externer JSON-Import
  abgewiesen. Interne Wiederherstellungen dürfen weiterhin einen bewusst leeren
  Datenbestand wiederherstellen.
  medications, conditions und events sind optional. Fehlt einer dieser Bereiche,
  wird er beim Import als leerer Bereich behandelt. Ist ein optionaler Bereich
  vorhanden, muss er ein Array sein.
- Der Import akzeptiert ausschließlich das Format
  gesundheitstagebuch-backup mit Formatversion 3 und schreibt alle vier
  Datenbereiche innerhalb einer IndexedDB-Transaktion.
- Für Bedarfsmedikamente gelten ausschließlich die aktuellen Felder
  asNeededMedication und asNeededMedicationDetails. Der JSON-Import und -Export
  übernimmt ausschließlich die unterstützten aktuellen Tagebuchfelder; frühere
  oder unbekannte Zusatzfelder werden nicht weitergeführt.
- JSON-Dateien sind nicht verschlüsselt. Bewahre exportierte Sicherungen
  geschützt und getrennt vom Gerät auf.

Browser- und Plattformhinweise
------------------------------
Verwende einen aktuellen Browser mit Unterstützung für IndexedDB und die
oben genannten Web-APIs. Die Anwendung ist als Webseite nutzbar; eine
Installation auf dem Startbildschirm ist nicht erforderlich. Die konkrete
Darstellung und Speicherverfügbarkeit können je nach Browser, Betriebssystem,
Privatmodus und Geräteeinstellungen variieren. Es wurde keine vollständige
Browser-/Betriebssystem-Kompatibilitätsmatrix für Version 2.62.17 durchgeführt.

Hinweis zum aktuellen Projektstand: Die unveränderte Ausgangsversion 2.60.2
enthält noch ein Web-App-Manifest, einen Service Worker und einen optionalen
Installationsbereich. Diese Bestandteile wurden in Phase 3 nicht funktional
verändert, weil die Phase ausdrücklich die Oberfläche und den Service Worker
von Änderungen ausnimmt. Die Entscheidung, Gesundheits-Log als Webseite zu
verwenden, erfordert keine Installation.

Aktualisierung
--------------
Neue Projektdateien werden auf dem statischen Hosting veröffentlicht. Die
Versionsnummer wird zentral in app-config.js gepflegt. Der Service Worker
leitet daraus seinen Cache-Namen ab und prüft beim Start auf eine neue
Veröffentlichung. Für die Aktualisierungsprüfung ist eine Internetverbindung
notwendig. Bereits geladene App-Shell-Dateien können über den Service Worker
offline verfügbar bleiben.

Datenschutz und Datensicherheit
-------------------------------
- Es gibt keine automatische Cloud-Synchronisierung.
- Lokale Daten sind an das jeweilige Browserprofil und die Website-Origin
  gebunden; sie werden nicht automatisch zwischen Browsern oder Geräten
  übertragen.
- Die internen Sicherungen liegen lokal im selben Browser-Speicherbereich.
- Exportierte JSON-Dateien sind unverschlüsselt.
- Regelmäßige externe JSON-Sicherungen sind wichtig, insbesondere vor
  Browserwechsel, Gerätewechsel oder dem Löschen von Website-Daten.

Versionshistorie (jüngere technische Änderungen)
------------------------------------------------
2.60.0
- Einführung von zwei internen Sicherungsständen mit Revisionen und
  Zeitstempeln.
- Berücksichtigung von Löschungen und vollständig leeren Datenbeständen.
- Interne Umbenennung der Tagebuchfelder auf asNeededMedication und
  asNeededMedicationDetails.
- JSON-Formatversion 3 bleibt erhalten.

2.60.1
- Trennung des Markers für bewusstes vollständiges Löschen vom Marker für
  eine laufende reguläre Datenbankänderung.
- Integritätsprüfpunkt über alle vier Datenbereiche und SHA-256-Prüfung
  neuer interner Sicherungsstände.
- Bei unklarer oder teilweiser Abweichung keine automatische Überschreibung;
  Benutzerentscheidung zwischen aktuellem Datenbestand und intakten Revisionen.
- Wiederherstellung innerhalb einer geprüften IndexedDB-Transaktion.

2.60.2
- getAll(store) wartet auf den Abschluss der Readonly-Transaktion.
- clearStore(store) wartet auf den Abschluss der Schreibtransaktion.
- Fehler und Transaktionsabbrüche werden als Fehler gemeldet.

2.61.0
- Entfernen nachweislich nicht eingebundener JavaScript-Altdateien und
  einer nicht referenzierten SVG-Ressource.
- Entfernen eines ungenutzten Recovery-Overlay-HTML-Elements und ungenutzter
  CSS-Textrollen beziehungsweise CSS-Regeln.
- Keine Änderungen an Backup-, Wiederherstellungs-, IndexedDB-, Import-/Export-,
  Datenmodell-, Service-Worker- oder Anwendungsfunktionen.


2.62.17
- Entfernen der früheren Alias-Zuordnung für Bedarfsmedikament-Felder. Die
  aktuellen Felder asNeededMedication und asNeededMedicationDetails bleiben
  unverändert erhalten. Veraltete Alias-Felder werden weder importiert noch
  exportiert.
- Importvalidierung präzisiert: entries ist erforderlich und muss mindestens
  einen gültigen Tagebucheintrag enthalten; medications, conditions und events
  sind optionale Bereiche und werden bei Abwesenheit als leere Arrays behandelt.
  Vorhandene optionale Bereiche müssen Arrays sein.
- Import prüft das Format und die exakte Formatversion 3 vor jeder Änderung.

Prüfstatus Phase 3
------------------
Statisch und syntaktisch geprüft wurden die aktiven JavaScript-Blöcke in
index.html, app-config.js und sw.js. Zusätzlich wurden die HTML-Dateiverweise,
Script-Einbindungen, Manifest-JSON, Service-Worker-App-Shell, CSS-Syntax,
doppelte HTML-IDs und Referenzen auf entfernte Dateien geprüft.
Die aktiven Inline-JavaScript-Blöcke sowie sw.js und die rechtlichen Seiten
blieben gegenüber 2.60.2 unverändert; die einzige Laufzeit-Konfigurations-
änderung ist die Versionsnummer in app-config.js.

Es wurden keine Browser-Laufzeittests durchgeführt. Die statischen und
syntaktischen Prüfungen ersetzen keine Tests in Safari, Chrome, Firefox oder
anderen Browsern.


Prüfstatus Phase 4
------------------
Die Phase-4-Änderungen wurden statisch und syntaktisch geprüft. Dazu gehörten
die Inline-JavaScript-Blöcke, app-config.js, sw.js, CSS-Syntax, HTML-Struktur,
doppelte IDs, lokale Ressourcenverweise, Manifest-JSON und die Service-Worker-
App-Shell. Der vorgesehene Importvertrag lautet: entries ist erforderlich und muss
mindestens einen gültigen Tagebucheintrag enthalten; medications, conditions
und events sind optional. Ungültige optionale Datentypen, falsches Format und
eine nicht unterstützte Formatversion werden abgewiesen. Die aktuellen Felder
asNeededMedication und asNeededMedicationDetails bleiben erhalten.

Ein vollständiger Browser-Laufzeittest mit IndexedDB, Backup-Wiederherstellung,
Import-/Export-Roundtrip, Service Worker und Offline-Verhalten wurde in dieser
Arbeitsumgebung nicht durchgeführt. Der gestartete Chromium-Test wurde durch
die Laufzeitumgebung mit ERR_BLOCKED_BY_ADMINISTRATOR blockiert. Insbesondere
Safari/iOS und eine Home-Screen-Installation wurden nicht getestet. Diese
statischen und isolierten Regeltests ersetzen keine vollständige Freigabeprüfung.

Aktualisierung der Anwendung
----------------------------
- Beim Öffnen der App wird einmal die Service-Worker-Registrierung aktualisiert
  und auf einen neu installierten Worker geprüft.
- Bei Rückkehr aus dem Hintergrund wird nach 1,5 Sekunden erneut geprüft.
  visibilitychange ist das primäre Ereignis; pageshow wird nur für eine
  Wiederherstellung aus dem Back/Forward-Cache berücksichtigt.
- Es gibt kein Prüfintervall und kein dauerhaftes Polling.
- Ein laufender Update-Check wird von weiteren Lifecycle-Ereignissen gemeinsam
  genutzt. Ein installierter neuer Worker wird erst nach abgeschlossener
  Datenbankinitialisierung und dem Leeren ausstehender lokaler Schreibvorgänge
  mit SKIP_WAITING aktiviert.
- Bei einem Wechsel des Controllers wird die Seite höchstens einmal neu
  geladen. Ohne verfügbares Update erfolgt keine sichtbare Reaktion.
- Die Cache-Namen des Service Workers werden weiterhin aus APP_CONFIG.VERSION
  gebildet. Die IndexedDB-Datenbanken und Stores werden durch die Update-Logik
  nicht verändert.
\nPK            X5    