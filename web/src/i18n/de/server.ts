// Fixed messages returned by the server (src/**/*.rs). The frontend passes them through t().
export default {
  // Generic
  Unauthorized: 'Nicht angemeldet',
  'Not found': 'Nicht gefunden',
  Forbidden: 'Zugriff verweigert',
  'Database error': 'Datenbankfehler',
  'Shutting down': 'Wird heruntergefahren',

  // Query parameters (src/api/analytics.rs, events.rs, filters.rs, goals.rs)
  'Missing type': 'Typ fehlt',
  'Unknown type': 'Unbekannter Typ',
  'Missing propertyName': 'propertyName fehlt',
  'Either startAt+endAt, startDate+endDate, or period must be provided':
    'Es muss entweder startAt+endAt, startDate+endDate oder period angegeben werden',
  'Unknown breakdown': 'Unbekannte Aufschlüsselung',

  // Auth / profile (src/api/auth.rs)
  'Password must be at least 8 characters.': 'Das Passwort muss mindestens 8 Zeichen lang sein.',
  'Current password is incorrect.': 'Das aktuelle Passwort ist falsch.',

  // Users (src/api/users.rs)
  'Username is required': 'Benutzername ist erforderlich',
  'Password must be at least 8 characters': 'Das Passwort muss mindestens 8 Zeichen lang sein',
  'Invalid role': 'Ungültige Rolle',
  'User already exists': 'Der Benutzer existiert bereits',
  'You cannot remove your own admin role': 'Sie können sich die Admin-Rolle nicht selbst entziehen',
  'You cannot delete yourself': 'Sie können sich nicht selbst löschen',

  // Websites (src/api/websites.rs)
  'Name is required': 'Name ist erforderlich',
  'Invalid website id': 'Ungültige Website-ID',
  'A website with this id already exists': 'Eine Website mit dieser ID existiert bereits',
  'Use 3–64 letters, digits, - or _ for the link': 'Verwenden Sie für den Link 3–64 Buchstaben, Ziffern, - oder _',
  'This link name is reserved for the demo dashboard': 'Dieser Linkname ist für das Demo-Dashboard reserviert',
  'This link is already used by another website': 'Dieser Link wird bereits von einer anderen Website verwendet',
  'Please enter a Bing Webmaster API key.': 'Bitte geben Sie einen Bing-Webmaster-API-Schlüssel ein.',
  'Enter a valid Bing site URL (http:// or https://)': 'Geben Sie eine gültige Bing-Website-URL ein (http:// oder https://)',

  // Goals (src/api/goals.rs)
  'A website can have at most 50 goals': 'Eine Website kann höchstens 50 Ziele haben',
  'This goal already exists': 'Dieses Ziel existiert bereits',

  // Monitoring and alerts (src/api/monitoring.rs, src/monitor.rs)
  'Enter a full URL, e.g. https://example.com': 'Geben Sie eine vollständige URL ein, z. B. https://example.com',
  'Save the monitoring settings first': 'Speichern Sie zuerst die Monitoring-Einstellungen',
  'Webhook must be an http(s) URL': 'Der Webhook muss eine http(s)-URL sein',
  'Add a webhook URL or e-mail recipients first': 'Fügen Sie zuerst eine Webhook-URL oder E-Mail-Empfänger hinzu',
  'No response (timeout or connection error)': 'Keine Antwort (Zeitüberschreitung oder Verbindungsfehler)',
  'PageSpeed API error': 'Fehler der PageSpeed-API',
  'PageSpeed returned no Lighthouse result': 'PageSpeed hat kein Lighthouse-Ergebnis geliefert',
  'API key not valid': 'API-Schlüssel ungültig',

  // Branding (src/api/settings.rs)
  'Invalid email address': 'Ungültige E-Mail-Adresse',
  'Logo must be a PNG, JPEG, WebP, GIF or SVG image under 300 KB':
    'Das Logo muss ein PNG-, JPEG-, WebP-, GIF- oder SVG-Bild unter 300 KB sein',

  // E-mail (src/api/email.rs, src/mail.rs)
  'Enter a recipient': 'Geben Sie einen Empfänger ein',
  'SMTP is not configured (Settings → Email)': 'SMTP ist nicht eingerichtet (Einstellungen → E-Mail)',

  // Umami import (src/import/mod.rs)
  'Already imported earlier.': 'Wurde bereits früher importiert.',

  // Journeys (src/api/journeys.rs)

  // Tracker endpoint (src/ingest/collect.rs)
  'Missing website.': 'Website fehlt.',
  'Website not found.': 'Website nicht gefunden.',
  'Invalid JSON.': 'Ungültiges JSON.',
  'Invalid payload.': 'Ungültige Nutzdaten.',
  'Expected an array.': 'Array erwartet.',
} as Record<string, string>;
