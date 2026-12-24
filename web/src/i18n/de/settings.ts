export default {
  // Navigation
  Settings: 'Einstellungen',
  Websites: 'Websites',
  Users: 'Benutzer',
  Monitoring: 'Monitoring',
  Alerts: 'Benachrichtigungen',
  Email: 'E-Mail',
  Branding: 'Branding',
  Profile: 'Profil',

  // Roles
  Admin: 'Admin',
  User: 'Benutzer',

  // Website form
  Name: 'Name',
  Domain: 'Domain',
  'Website ID': 'Website-ID',
  '(optional — paste an existing Umami website ID to keep your tracking code)':
    '(optional – fügen Sie eine bestehende Umami-Website-ID ein, um Ihren Tracking-Code zu behalten)',
  'auto-generated': 'wird automatisch erzeugt',
  'Allowed domains': 'Erlaubte Domains',
  '(optional — one per line; use *.example.com for subdomains)':
    '(optional – eine pro Zeile; *.example.com für Subdomains)',
  "When set, events are only accepted if the page hostname (and the browser's Origin header) matches. Protects against a leaked website ID being used on other sites. Leave empty to accept all.":
    'Wenn gesetzt, werden Events nur angenommen, wenn der Hostname der Seite (und der Origin-Header des Browsers) übereinstimmt. Das verhindert, dass eine bekannt gewordene Website-ID auf fremden Seiten verwendet wird. Leer lassen, um alle anzunehmen.',
  Save: 'Speichern',
  'Add website': 'Website hinzufügen',
  'Saved.': 'Gespeichert.',

  // Websites list
  '+ Add website': '+ Website hinzufügen',
  'No websites yet.': 'Noch keine Websites.',
  'Restricted to': 'Beschränkt auf',
  'any domain': 'alle Domains',
  Edit: 'Bearbeiten',

  // Umami import / discovery
  '{websites} websites, {sessions} sessions, {events} events': '{websites} Websites, {sessions} Sitzungen, {events} Events',
  'Umami import': 'Umami-Import',
  'running ({step}) — {counts} so far…': 'läuft ({step}) – bisher {counts} …',
  'finished.': 'abgeschlossen.',
  'Imported {counts}.': 'Importiert: {counts}.',
  'failed: {message}': 'fehlgeschlagen: {message}',
  'Dismiss {label}? Its collected data is deleted and the ID is ignored from now on.':
    '{label} verwerfen? Die bisher erfassten Daten werden gelöscht und die ID wird künftig ignoriert.',
  'Discover website IDs': 'Website-IDs erkennen',
  'Accept events for unknown website IDs and list them below for approval. Turn this on while you point your old Umami domain at rustytracking; data is kept from the first request. Turn it off when you are done.':
    'Nimmt Events für unbekannte Website-IDs an und listet sie unten zur Freigabe auf. Aktivieren Sie dies, während Sie Ihre alte Umami-Domain auf rustytracking umstellen; die Daten bleiben ab der ersten Anfrage erhalten. Deaktivieren Sie es, sobald Sie fertig sind.',
  On: 'An',
  Off: 'Aus',
  'Discovered websites': 'Erkannte Websites',
  Hostname: 'Hostname',
  Visitors: 'Besucher',
  Events: 'Events',
  'Last seen': 'Zuletzt gesehen',
  unknown: 'unbekannt',
  Approve: 'Übernehmen',
  Dismiss: 'Verwerfen',
  'Approve website': 'Website übernehmen',
  'The {visitors} visitors and {events} events collected so far are kept.':
    'Die bisher erfassten {visitors} Besucher und {events} Events bleiben erhalten.',
  'Approve and track': 'Übernehmen und tracken',

  // Goals
  'Delete goal "{name}"? Collected data is kept; only the goal is removed.':
    'Ziel „{name}“ löschen? Die erfassten Daten bleiben erhalten; nur das Ziel wird entfernt.',
  'Mark custom events or pages as conversions. A visitor counts as converted when a visit reaches one of them. The Conversions page shows the conversion rate and which channels, referrers, campaigns and keywords bring converting visitors. Goals also apply to data collected before they were added.':
    'Markieren Sie eigene Events oder Seiten als Conversions. Ein Besucher gilt als konvertiert, wenn ein Besuch eines davon erreicht. Die Seite „Conversions“ zeigt die Conversion-Rate und welche Kanäle, Verweise, Kampagnen und Keywords konvertierende Besucher bringen. Ziele gelten auch für Daten, die vor dem Anlegen erfasst wurden.',
  Event: 'Event',
  Page: 'Seite',
  Delete: 'Löschen',
  'Add goal': 'Ziel hinzufügen',
  'Custom event': 'Eigenes Event',
  'Page visited': 'Seite besucht',
  'Event name, e.g. contact-submit': 'Event-Name, z. B. contact-submit',
  'Path, e.g. /thank-you or /booking/*': 'Pfad, z. B. /danke oder /buchung/*',
  'Name (optional)': 'Name (optional)',
  Add: 'Hinzufügen',

  // Site settings
  'Site settings': 'Website-Einstellungen',
  Details: 'Details',
  'Tracking code': 'Tracking-Code',
  Goals: 'Ziele',
  Data: 'Daten',
  'Custom events': 'Eigene Events',
  'Useful options': 'Nützliche Optionen',
  'only track on these hostnames (client side)': 'nur auf diesen Hostnamen tracken (clientseitig)',
  "respect the browser's Do Not Track setting": 'die Do-Not-Track-Einstellung des Browsers berücksichtigen',
  'tag events, e.g. for A/B tests': 'Events taggen, z. B. für A/B-Tests',
  'disable automatic page views': 'automatische Seitenaufrufe deaktivieren',
  'Reset website': 'Website zurücksetzen',
  'Delete all collected data for this website. The website and its ID stay.':
    'Löscht alle erfassten Daten dieser Website. Die Website und ihre ID bleiben bestehen.',
  Reset: 'Zurücksetzen',
  'Delete website': 'Website löschen',
  'Delete the website and all of its data.': 'Löscht die Website mit allen Daten.',
  Cancel: 'Abbrechen',

  // Users
  '+ Add user': '+ Benutzer hinzufügen',
  Username: 'Benutzername',
  Role: 'Rolle',
  Created: 'Erstellt',
  'Delete user {username}? Their websites are transferred to you.':
    'Benutzer {username} löschen? Seine Websites werden auf Sie übertragen.',
  'Edit user': 'Benutzer bearbeiten',
  'Add user': 'Benutzer hinzufügen',
  Password: 'Passwort',
  '(leave empty to keep)': '(leer lassen, um es beizubehalten)',
  'User — sees only own websites': 'Benutzer – sieht nur eigene Websites',
  'Admin — sees everything': 'Admin – sieht alles',

  // Profile
  Theme: 'Design',
  'Dark (default)': 'Dunkel (Standard)',
  Light: 'Hell',
  Language: 'Sprache',
  'Passwords do not match.': 'Die Passwörter stimmen nicht überein.',
  'Password changed.': 'Passwort geändert.',
  'Change password': 'Passwort ändern',
  'Current password': 'Aktuelles Passwort',
  'New password': 'Neues Passwort',
  'Confirm new password': 'Neues Passwort bestätigen',

  // Monitoring (per website)
  seconds: 'Sekunden',
  minutes: 'Minuten',
  hours: 'Stunden',
  days: 'Tage',
  every: 'alle',
  'every minute': 'jede Minute',
  'every hour': 'jede Stunde',
  'every day': 'jeden Tag',
  'Both are off by default, so drafts and demo sites are never checked. When on, the Uptime and Performance pages appear for this website and on its share link.':
    'Beides ist standardmäßig aus, damit Entwürfe und Demo-Seiten nie geprüft werden. Wenn aktiviert, erscheinen die Seiten „Verfügbarkeit“ und „Ladezeit“ für diese Website und auf ihrem Freigabelink.',
  'Both are off by default, so drafts and demo sites are never checked. When on, this website uses the platform-wide settings unless you optionally override them below.':
    'Beides ist standardmäßig aus, damit Entwürfe und Demo-Seiten nie geprüft werden. Wenn aktiviert, nutzt diese Website die plattformweiten Einstellungen, sofern Sie diese unten nicht optional überschreiben.',
  'Uses platform-wide setting ({interval}).': 'Nutzt plattformweite Einstellung ({interval}).',
  'Uses platform-wide setting ({interval} · {device}).': 'Nutzt plattformweite Einstellung ({interval} · {device}).',
  'Change default': 'Standard ändern',
  'Custom interval for this website (optional)': 'Eigenes Intervall für diese Website (optional)',
  'Custom settings for this website (optional)': 'Eigene Einstellungen für diese Website (optional)',
  'Platform default: {value}': 'Plattform-Standard: {value}',
  'URL to check': 'Zu prüfende URL',
  Uptime: 'Verfügbarkeit',
  'SSL valid': 'SSL gültig',
  'SSL invalid': 'SSL ungültig',
  'Checked {time}': 'Geprüft am {time}',
  'Request the URL regularly, record response time and outages':
    'Ruft die URL regelmäßig ab und erfasst Antwortzeit und Ausfälle',
  'Alerts are sent when the site fails two checks in a row, and again when it is back.':
    'Benachrichtigungen werden gesendet, wenn die Website zwei Prüfungen in Folge nicht besteht, und erneut, sobald sie wieder erreichbar ist.',
  'No alert channel set up yet.': 'Noch kein Benachrichtigungskanal eingerichtet.',
  'Add a webhook or e-mail': 'Webhook oder E-Mail hinzufügen',
  'Ask an admin to add a webhook or e-mail.': 'Bitten Sie einen Admin, einen Webhook oder eine E-Mail-Adresse hinzuzufügen.',
  'Google PageSpeed Insights scores and load times': 'Google-PageSpeed-Insights-Werte und Ladezeiten',
  Device: 'Gerät',
  Mobile: 'Mobil',
  Desktop: 'Desktop',
  'Mobile and desktop': 'Mobil und Desktop',
  'PageSpeed needs a Google API key (free); without one, requests usually fail because the shared quota is used up.':
    'PageSpeed benötigt einen (kostenlosen) Google-API-Schlüssel; ohne ihn schlagen Anfragen meist fehl, weil das gemeinsame Kontingent aufgebraucht ist.',
  'Add a PageSpeed API key': 'PageSpeed-API-Schlüssel hinzufügen',
  'Ask an admin to add a PageSpeed API key.': 'Bitten Sie einen Admin, einen PageSpeed-API-Schlüssel hinzuzufügen.',
  'Last run failed: {error}': 'Letzter Lauf fehlgeschlagen: {error}',

  // Monitoring (admin)
  'Default intervals': 'Standard-Intervalle',
  'Default check interval for websites without a custom override':
    'Standard-Prüfintervall für Websites ohne eigenes Intervall',
  'Default measurement interval and device for websites without a custom override':
    'Standard-Messintervall und Gerät für Websites ohne eigene Einstellungen',
  'Key removed.': 'Schlüssel entfernt.',
  'Site settings → Monitoring': 'Website-Einstellungen → Monitoring',
  'API key': 'API-Schlüssel',
  '•••••••• saved, type to replace': '•••••••• gespeichert – zum Ersetzen neu eingeben',
  'From the Google Cloud console (PageSpeed Insights API)': 'Aus der Google Cloud Console (PageSpeed Insights API)',
  'Free. Without a key, requests share Google’s anonymous quota and usually fail.':
    'Kostenlos. Ohne Schlüssel teilen sich Anfragen das anonyme Kontingent von Google und schlagen meist fehl.',
  'Remove key': 'Schlüssel entfernen',

  // Alerts
  'Test alert sent.': 'Test-Benachrichtigung gesendet.',
  'Sent for every website with uptime monitoring when it fails two checks in a row, and again when it is back.':
    'Wird für jede Website mit Verfügbarkeits-Monitoring gesendet, wenn sie zwei Prüfungen in Folge nicht besteht, und erneut, sobald sie wieder erreichbar ist.',
  'Webhook URL': 'Webhook-URL',
  'E-mail recipients': 'E-Mail-Empfänger',
  'set up e-mail': 'E-Mail einrichten',
  'Send test alert': 'Test-Benachrichtigung senden',

  // Email
  'Test e-mail sent to {to}.': 'Test-E-Mail an {to} gesendet.',
  'Sending failed': 'Senden fehlgeschlagen',
  'The SMTP server for every e-mail this instance sends, such as downtime alerts.':
    'Der SMTP-Server für alle E-Mails, die diese Instanz versendet, z. B. Ausfall-Benachrichtigungen.',
  'SMTP server': 'SMTP-Server',
  Encryption: 'Verschlüsselung',
  None: 'Keine',
  Port: 'Port',
  '•••••••• saved': '•••••••• gespeichert',
  Sender: 'Absender',
  Test: 'Test',
  'Send test e-mail': 'Test-E-Mail senden',

  // Branding
  'Contact in reports': 'Kontakt in Berichten',
  'Shown on the “Thank you” page of website reports. The e-mail address alone is enough. The company also stands on the cover and at the foot of every page if “My name and logo” is ticked in the report.':
    'Steht auf der Seite „Vielen Dank“ der Website-Berichte. Die E-Mail-Adresse allein reicht aus. Die Firma steht außerdem auf dem Deckblatt und unten auf jeder Seite, wenn im Bericht „Mein Name und Logo“ angehakt ist.',
  'E-mail address': 'E-Mail-Adresse',
  'Your name (optional)': 'Ihr Name (optional)',
  'Company (optional)': 'Firma (optional)',
  'Website (optional)': 'Website (optional)',
  'Invalid website address': 'Ungültige Website-Adresse',
  'Please use an image under 300 KB (SVG or PNG work best).':
    'Bitte verwenden Sie ein Bild unter 300 KB (SVG oder PNG eignen sich am besten).',
  'Replace the name and logo in the sidebar, on the login page and on public share links. Leave both empty to use the default.':
    'Ersetzt Name und Logo in der Seitenleiste, auf der Anmeldeseite und auf öffentlichen Freigabelinks. Lassen Sie beides leer, um die Standardwerte zu verwenden.',
  'Company name': 'Firmenname',
  'Hide the brand on shared dashboards': 'Branding auf geteilten Dashboards ausblenden',
  'e.g. Example Analytics': 'z. B. Example Analytics',
  Logo: 'Logo',
  Default: 'Standard',
  Remove: 'Entfernen',
  Preview: 'Vorschau',
  'Bot filter': 'Bot-Filter',
  'Default view for this website and its public share link': 'Standard-Ansicht für diese Website und ihren öffentlichen Freigabelink',
  'Uses platform-wide setting ({mode}).': 'Nutzt plattformweite Einstellung ({mode}).',
  'Custom setting for this website (optional)': 'Eigene Einstellung für diese Website (optional)',
  'Strict (recommended)': 'Streng (empfohlen)',
  'Strict (recommended) — only real visitors': 'Streng (empfohlen) — nur echte Besucher anzeigen',
  'Balanced — hide clear bots & mass requests': 'Ausgewogen — eindeutige Bots & Massenabrufe ausblenden',
  'Off — show all unfiltered visits': 'Aus — ungefiltert alle Aufrufe anzeigen',
  'Shows only real visitors — hides automated traffic and brief visits without any interaction.':
    'Zeigt nur echte Besucher – blendet automatische Zugriffe und kurze Aufrufe ohne jede Interaktion aus.',
  'Hides clearly recognizable bots and automated mass requests.':
    'Blendet eindeutig erkennbare Bots und automatische Massenabrufe aus.',
  'Shows all unfiltered visits including bots and automated checks.':
    'Zeigt ungefiltert alle Aufrufe inklusive Bots und automatischer Prüfprogramme.',
  'Site settings → Details': 'Website-Einstellungen → Details',

  // Sentences with embedded markup ({…} is filled with code, bold text or links)
  'Use {star} in paths as a wildcard. Clicks on phone or e-mail links can be goals too: add {attr} to the {link} link and use {call} as the event.':
    'Verwenden Sie {star} in Pfaden als Platzhalter. Auch Klicks auf Telefon- oder E-Mail-Links können Ziele sein: Ergänzen Sie {attr} im Link {link} und verwenden Sie {call} als Event.',
  'Add this snippet to the {head} of your website. It is compatible with the Umami tracker, so existing {data} options, {track} and {identify} work unchanged.':
    'Fügen Sie dieses Snippet in den {head} Ihrer Website ein. Es ist mit dem Umami-Tracker kompatibel: Vorhandene {data}-Optionen, {track} und {identify} funktionieren unverändert.',
  'This permanently deletes all data of {name} and cannot be undone. Type {name} to confirm.':
    'Damit werden alle Daten von {name} endgültig gelöscht. Das lässt sich nicht rückgängig machen. Geben Sie zur Bestätigung {name} ein.',
  'This permanently deletes {name} and cannot be undone. Type {name} to confirm.':
    'Damit wird {name} endgültig gelöscht. Das lässt sich nicht rückgängig machen. Geben Sie zur Bestätigung {name} ein.',
  'Uptime and PageSpeed are turned on per website under {where}. Websites without them (drafts, demos) are not checked at all.':
    'Verfügbarkeit und PageSpeed werden pro Website unter {where} aktiviert. Websites ohne diese Prüfungen (Entwürfe, Demos) werden gar nicht geprüft.',
  'Uptime and PageSpeed are turned on per website under {where}. By default, all enabled websites use the intervals below (individual websites can optionally override them).':
    'Verfügbarkeit und PageSpeed werden pro Website unter {where} ein- oder ausgeschaltet. Standardmäßig nutzen alle aktivierten Websites die unten festgelegten Intervalle (einzelne Websites können sie bei Bedarf optional überschreiben).',
  'Applies by default to all websites and public share links (unless a website sets its own override under {where}). Stored data is never deleted — you or your clients can switch modes anytime in the top-right bar.':
    'Gilt standardmäßig für alle Websites und öffentlichen Freigabelinks (sofern nicht unter {where} individuell überschrieben). Gespeicherte Daten werden nie gelöscht – Sie oder Ihre Kunden können oben rechts jederzeit umschalten.',
  'E-mail sending is not set up yet: {link}': 'Der E-Mail-Versand ist noch nicht eingerichtet: {link}',
} as Record<string, string>;
