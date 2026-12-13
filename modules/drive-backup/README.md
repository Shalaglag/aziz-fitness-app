# Google Drive backup (modules/drive-backup)

Opt-in weekly backup to the person's own Google Drive (Aziz, Dec 13 2026, idea 9). Settings › Data and backup.

- Turning it on shows Google's consent sheet once (scope `drive.file`: Mizan can see only files it created). Then the same JSON as **Save backup** (`DataIO.makeBackup`) is uploaded to a "Mizan backups" folder as `Mizan backup YYYY-MM-DD.json` whenever the last Drive backup is 7+ days old (checked 8 s after start and when Mizan goes to the background). The newest 4 are kept; older Mizan backups in that folder are deleted. Success stamps `prefs/main.lastBackup`, so the Today backup nudge counts it.
- Native: `android/DriveBackupPlugin.kt` (plugin `DriveBackup`: `authorize({interactive})`, `upload({name, text, keep})`, `revoke()`), Identity AuthorizationClient, no client secret. Requests drive.file **only** (`setOptOutIncludingGrantedScopes(true)`, play-services-auth 21.6.0): otherwise Google adds the earlier Google Health nutrition grant, which can't be combined (Error 400 invalid_request, Dec 13 2026). Needs the **Google Drive API enabled** in the Google Cloud project of the app's Android OAuth client (same project as Google sign-in).
- Per phone: localStorage `mizan-drive-backup = {on, last, lastError, count}`. Switching off revokes the access.

Tests: `node --test modules/drive-backup/drive-backup.test.js`.
