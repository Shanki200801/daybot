# Google setup (sign-in + calendars)

daybot uses one Google OAuth client for two things:

- **Sign-in** to the setup page. Only `OWNER_EMAIL` gets in.
- **Calendar connections**, read-only. You can connect several Google accounts (work and personal); they don't have to be `OWNER_EMAIL`.

## 1. Create the OAuth client

1. Open <https://console.cloud.google.com/>, create a project (e.g. `daybot`), and select it.
2. **APIs & Services → Library**: enable **Google Calendar API**.
3. **APIs & Services → OAuth consent screen** (Google Auth Platform → Branding / Audience):
   - User type: **External**.
   - App name `daybot`, your email as the support and developer contact.
   - Scopes: `openid`, `email`, `.../auth/calendar.readonly`.
   - **Publish the app ("In production").** In *Testing*, Google expires refresh tokens after 7 days and your calendars would disconnect weekly. You don't need verification for personal use; you'll just see the warning below.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Type: **Web application**.
   - Authorised redirect URI: `https://daybot.<your-subdomain>.workers.dev/auth/google/callback`
5. Store the client id and secret:
   ```sh
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```

## 2. "Google hasn't verified this app"

This warning is expected: it's your own unverified app. Click **Advanced → Go to daybot (unsafe)**. Calendar access is read-only.

## 3. Work accounts that block third-party apps

A Google Workspace admin may block unverified apps ("Access blocked: daybot has not completed the Google verification process" / "admin_policy_enforced"). Instead:

1. In Google Calendar (web) → ⚙️ **Settings** → your work calendar → **Integrate calendar**.
2. Copy **Secret address in iCal format** (if your admin allows it).
3. On the daybot setup page → **Calendar → iCal feeds**, add one line: `Work | https://calendar.google.com/calendar/ical/…/basic.ics`

Any `.ics` URL works this way (Outlook, Fastmail, iCloud public links).

If a connection shows **needs reconnecting**, its access was revoked or expired. Press Reconnect. The other calendars keep working in the meantime.
