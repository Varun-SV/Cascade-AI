# GitHub Copilot on your own server

"Continue with GitHub Copilot" lets each person on your server use the models of their own Copilot plan. It is off until your server is registered with GitHub.

1. On GitHub: **Settings → Developer settings → GitHub Apps → New GitHub App**.
   - **Redirect URI** (or Callback URL): `<OAUTH_REDIRECT_BASE_URL>/auth/copilot/callback`
   - Leave **Expire user authorization tokens** on. Switch **Webhook → Active** off.
   - **Permissions:** none, but **Account permissions → Copilot Requests** if GitHub lists it.
   - **Where can this GitHub App be installed:** any account, unless only you use the server.
2. Create a **client secret** and set, on the server:

   ```bash
   GITHUB_COPILOT_CLIENT_ID=Iv...
   GITHUB_COPILOT_CLIENT_SECRET=...
   APP_PROVIDER_KEYS_SECRET=...   # at least 32 characters: what GitHub gives is encrypted with it
   ```

3. Restart the server. The button is under **Settings → API keys**.

What to know:

- When the first person connects, the server fetches GitHub's kit from `registry.npmjs.org`, about 110 MB (275 MB unpacked, 450 MB of room while it does so), into the system's temporary folder, and again when that was emptied. Set `COPILOT_KIT_DIR` to keep it elsewhere, but not on a small disk that the database is on. It needs to reach `github.com`, `api.github.com` and `api.githubcopilot.com` as well.
- The kit runs as one process beside the server, some 120 MB of memory, for all people together. Ten minutes after its last use it ends.
- It is a program of its own that needs the system's certificates and OpenSSL 3. Both Dockerfiles install them.
- A new `APP_PROVIDER_KEYS_SECRET` makes the kept sign-ins unreadable: people connect again.

The terminal and the desktop app don't use your server for this. They sign in with Cascade's own registration, or with yours if `CASCADE_COPILOT_CLIENT_ID` is set there (switch **Enable Device Flow** on in the GitHub App).
