# Accounts with WorkOS

> In [Cronum Work](https://github.com/cronumstudio/work), which is how Next is self-hosted,
> accounts, sign-in and the MCP connection are Work's: these settings go in Work's `.env`.

By default Next keeps its own accounts: the admin user comes from `.env`, passwords are hashed
with scrypt, and AI clients connect through the built-in OAuth ([oauth.md](oauth.md)) or with
tokens from Settings. That is the right shape for a server at home.

For a hosted service where people sign up on their own, set `AUTH_PROVIDER=workos` and accounts
move to [WorkOS AuthKit](https://workos.com/docs/authkit):

- **Web sign-in** goes through AuthKit's hosted page: sign-up, passwords, 2FA, account recovery,
  "Sign in with Google". Next never sees a password. The sign-in screen shows *Sign in* and
  *Create an account*, and signing out also closes the AuthKit session.
- **Claude and ChatGPT connect with OAuth**, pasting `https://your-domain/mcp`. AuthKit is the
  authorization server —client registration (CIMD and DCR), consent, token signing, refresh— and
  Next only checks the signature of what arrives. The built-in OAuth is off in this mode.
- Manual tokens from Settings → Your AI **keep working**.

The code is shared by every app of the suite: `server/suite/workos.js` and
`server/suite/workos-accounts.js` (suite-core), set up from the environment in
`server/platform.js`: WorkOS accounts are linked to Next's as identities.

## Setting it up

### 1. In the WorkOS dashboard

1. Create an account and an environment (staging is free and fine for testing).
2. **API Keys**: copy the secret key (`sk_…`) and the client ID (`client_…`).
3. **Applications → your application → Redirects**:
   - Redirect URI: `https://your-domain/auth/callback`
   - Initiate login URI: `https://your-domain/auth/login`
   - Sign-out URI: `https://your-domain/`
4. **Domains**: note your AuthKit domain, `https://<something>.authkit.app`.
5. **Connect → Configuration**: enable **Client ID Metadata Document** and **Dynamic Client
   Registration**. Next caches AuthKit's metadata for an hour, so restart it if you enable these
   after it started.
6. Decide who can sign up (AuthKit → Authentication) and which methods are allowed.

### 2. In `.env`

```bash
BASE_URL=https://your-domain            # the public https URL
AUTH_PROVIDER=workos
WORKOS_API_KEY=sk_live_…
WORKOS_CLIENT_ID=client_…
WORKOS_AUTHKIT_DOMAIN=https://<something>.authkit.app
ADMIN_EMAIL=you@example.com             # this account becomes the admin
```

If any of the three `WORKOS_*` values is missing, the server refuses to start and says which.
`ADMIN_USER` and `ADMIN_PASSWORD` are not used in this mode. Restart the server after changing
`.env` (in a container, recreate it: a restart keeps the old environment).

### 3. Optional: bind MCP tokens to this app

By default AuthKit issues tokens with an audience shared by the whole environment, so a token
for one app on that environment would be accepted by any other. To bind them:

1. **Connect → Configuration → Resource Indicators**: add `https://your-domain/mcp` and make it
   the default.
2. Set `WORKOS_MCP_AUDIENCE=https://your-domain/mcp` and restart.
3. Reconnect the AI clients: tokens issued before carry the old audience.

With several apps of the suite on one environment, each adds its own `/mcp` URL and its own
`WORKOS_MCP_AUDIENCE`; people keep a single account for all of them.

## Moving an existing install

Nothing is lost. On the first sign-in with WorkOS:

- The person signing in with `ADMIN_EMAIL` (verified) takes over the existing admin account, with
  all its projects.
- An account whose **verified** email matches a local user's `email` is linked to it.
- Everyone else gets a new, empty account.

Only a verified email links to an existing account; otherwise signing up in AuthKit with someone
else's address would be enough to take their projects. Old password hashes stay unused, so going
back to local accounts is possible.

## Endpoints

| Path | What it is |
| --- | --- |
| `GET /auth/login` | Redirects to AuthKit with PKCE (S256) and a `state` held in an `HttpOnly` cookie limited to `/auth`. `?signup=1` opens the sign-up screen |
| `GET /auth/callback` | Checks the `state`, exchanges the code server to server with the secret key and opens the session. On failure, `/?auth_error=failed` or `unavailable` |
| `GET /.well-known/oauth-protected-resource[/mcp]` | RFC 9728 metadata: the resource is `BASE_URL/mcp`, the authorization server is AuthKit |
| `GET /.well-known/oauth-authorization-server` | AuthKit's metadata, relayed for clients that look for it on the MCP host |
| `POST /mcp` without a valid token | `401` with `WWW-Authenticate: Bearer resource_metadata="…"`, which makes Claude start the OAuth flow |

MCP tokens are verified locally: RS256 only, against AuthKit's public keys (cached for an hour,
fetched again at most every five minutes when an unknown key shows up), issuer equal to the
AuthKit domain, `exp` and `nbf` with 30 s of clock skew, and optionally the audience. If AuthKit
can't be reached to check a token, the MCP answers `503`, not `401`. The first time someone
connects an AI client without ever opening the web app, their account is created from WorkOS's
user record.

## Limits, for now

- Deleting or blocking someone in WorkOS doesn't end a web session already open here: it lasts
  up to 30 days without use, and up to a year while it keeps being used (suite-core's
  `sessions.idleDays` and `sessions.maxDays`). A WorkOS webhook for `user.deleted` would close
  that gap.
