# Accounts from an OpenID Connect provider

> In [Cronum Work](https://github.com/cronumstudio/work), which is how Next is self-hosted,
> accounts, sign-in and the MCP connection are Work's: these settings go in Work's `.env`.

For self-hosted installs that already have an identity provider — Authentik, Keycloak, Zitadel,
Google, Microsoft Entra — Next can take its accounts from it (`AUTH_PROVIDER=oidc`). People sign in
on the provider's page, with whatever it offers (2FA, passkeys, social sign-in), and the same
account opens every app of the suite installed next to it.

- Next keeps no passwords in this mode: the password form and the password change in Settings are
  hidden, and `POST /api/auth/login` answers `password_login_disabled`.
- The provider letting someone in is not enough for a new account: `SIGNUP` decides, as with local
  accounts (a Google client, or a realm open to self-registration, lets anyone in). With `admin`
  (the default) or `invite`, a first sign-in makes a new account only for `ADMIN_EMAIL`, or for a
  verified email with an invitation waiting (one made while the install had local accounts; it is
  used up and gives its role). To let someone else in, the administrator adds their account in
  Settings → Administration with their email, and their first sign-in is linked to it. Anyone
  else returns to the sign-in page with `?auth_error=signup_closed`, which says accounts are made
  by invitation only. With `SIGNUP=open`, everyone the provider lets in gets an account on their
  first sign-in.
- Someone who already had a Next account is linked to it by their email, but only when the
  provider says that email is verified. `ADMIN_EMAIL` decides who administers: in an install that
  already existed, that person takes over the first administrator's account, with all its data.
- AI clients (Claude, ChatGPT) keep connecting to Next's own OAuth by pasting the `/mcp` URL: the
  consent screen sends whoever isn't signed in to the provider and back. Tokens from Settings keep
  working.
- Signing out of Next also signs out of the provider when it publishes an `end_session_endpoint`.

The code is suite-core's (`server/suite/oidc.js`, with the token checks in `server/suite/jwt.js`),
set up from the environment in `server/platform.js`.

## Setting it up

1. In the provider, create an OAuth2/OpenID application (in Authentik, a *Provider* of type
   *OAuth2/OpenID* plus an *Application*):
   - Client type: confidential (with a secret) or public (PKCE only; leave the secret empty).
   - Redirect URI: `https://next.example.com/auth/callback`
   - Post-logout redirect URI: `https://next.example.com/`
   - Scopes: `openid email profile`, with the email reported as verified.
2. In Next's `.env`:

   ```bash
   AUTH_PROVIDER=oidc
   OIDC_ISSUER=https://auth.example.com/application/o/next/
   OIDC_CLIENT_ID=...
   OIDC_CLIENT_SECRET=...        # empty for a public client
   OIDC_NAME=Authentik           # the button says "Sign in with Authentik"
   ADMIN_EMAIL=you@example.com
   # SIGNUP=open                 # anyone the provider lets in gets an account
   # OIDC_SCOPES=openid email profile
   ```

   Leave `SIGNUP` out to keep new accounts to the administrator and the people they add (see
   above); set `SIGNUP=open` when the provider alone decides who may use Next.
3. Restart the container. If something is missing Next doesn't start, and its log says which
   variable.

Before Next 0.119.3 (suite-core 0.355.0), an install with OIDC made an account for anyone the
provider let in. Since then `SIGNUP` holds here too: set `SIGNUP=open` to keep that, or leave it
out and add people's accounts in Settings → Administration. Accounts made before keep signing in.

`OIDC_ISSUER` is the provider's issuer exactly as its discovery document
(`<issuer>/.well-known/openid-configuration`) states it; Next refuses a document that names
another issuer. People are linked to the provider by its host (`oidc:auth.example.com`): moving to
another provider links them again by their verified email.
