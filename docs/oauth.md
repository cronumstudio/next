# Built-in OAuth for the MCP

> In [Cronum Work](https://github.com/cronumstudio/work), which is how Next is self-hosted,
> accounts, sign-in and the MCP connection are Work's: these settings go in Work's `.env`.

Claude (Code, Desktop, claude.ai), ChatGPT and other MCP clients connect to Next by pasting
its MCP URL, `https://your-domain/mcp`. The client discovers the authorization server, opens a
consent screen where the user signs in with their usual account and allows access, and
receives tokens. No token has to be copied by hand.

Manual tokens (Settings → Your AI) keep working alongside, for clients that can't sign
in, such as scripts.

## Configuration

Nothing is needed beyond what a normal install already has:

| Variable | What for |
| --- | --- |
| `BASE_URL` | The public URL of the app, with `https://`. It is the OAuth issuer, and `BASE_URL/mcp` is the resource tokens are bound to, so it has to be exactly the address people paste. |
| `MCP_OAUTH` | `off` switches the built-in OAuth off and leaves only manual tokens. Anything else, or nothing, leaves it on. |
| `CIMD_ALLOW_PRIVATE_HOSTS` | Tests only. Lets the server read client metadata documents from local, plain-http addresses. Never in production. |

Behind a reverse proxy, the `/.well-known/…` and `/oauth/…` paths have to reach the app, like
everything else.

## How it works

The code lives in `server/suite/oauth.js`, shared by all the apps of the suite, and imports
nothing from Next. suite-core sets it up with Next's database, accounts, sessions and
brute-force brake (`server/platform.js`); Next hands in its texts (`oauth.*` in `public/i18n/`)
and its colour (`app.color` in `server/suite.config.js`), which the suite's consent screen
takes for its buttons, over the Cronum Studio yolk.

- **Discovery.** An MCP request without a valid token gets a `401` whose `WWW-Authenticate`
  header points to `/.well-known/oauth-protected-resource/mcp` (RFC 9728). That document names
  this same server as the authorization server, whose metadata is at
  `/.well-known/oauth-authorization-server` (RFC 8414).
- **Clients.** Two ways, both without the user doing anything:
  - **CIMD**: the `client_id` is an https URL serving the client's metadata document, which is
    what Claude prefers. The document is only fetched from public addresses and only trusted if
    it claims that very `client_id`; then its domain is shown on the consent screen.
  - **Dynamic registration** (RFC 7591) at `/oauth/register`, as a fallback. The name such a
    client gives itself is shown as not verified. Registrations are rate-limited per IP.
- **Authorization.** Only the authorization code grant with PKCE `S256`, at
  `/oauth/authorize`. The consent screen says who asks and where it goes back to, warns about
  loopback redirects and unverified names, and asks for the password unless a session is
  already open (then a CSRF value ties the form to that session and request). Redirect URIs
  must be https, loopback (any port, RFC 8252) or a native app scheme.
- **Tokens**, at `/oauth/token`: opaque, stored only as a SHA-256 hash, bound to `BASE_URL/mcp`.
  Access tokens (`mcpat_…`) last one hour; refresh tokens (`mcprt_…`) last 60 days and rotate on
  every use. A code exchanged twice, or a used refresh token showing up again, revokes the
  whole grant. `/oauth/revoke` (RFC 7009) revokes a grant from a token.
- **Grants** are listed in Settings → Your AI under *Connected applications*, each one
  with a *Disconnect* button that takes its access away at once.
- **Cleanup**, every hour: expired tokens, grants with no live token, forgotten codes and
  registered clients never used.

## Tables

`oauth_clients` (registered clients), `oauth_grants` (who allowed which application) and
`oauth_tokens` (hashes of access and refresh tokens). The schema is `OAUTH_SCHEMA` in
`server/suite/oauth.js`; Next's first migration creates it (`server/migrations.js`).
