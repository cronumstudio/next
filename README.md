# Next

Next is a log of where each of your projects stands. Every time you work on something, usually
with an AI assistant, you log an entry: **what you did** and **what the next step is**. Next shows
every open project as a line of steps that ends in a card with its next step, so you can pick any
project up without digging through its history. It is a web app (an installable PWA that keeps
working offline) and an MCP server, so assistants such as Claude or ChatGPT can read the log when
they resume work and add to it at each milestone.

## Part of Cronum Work

Next is one of the four modules of [Cronum Work](https://github.com/cronumstudio/work), with Tasks,
Projects and Notes: one app, one account, one sign-in and one MCP connection for all of them. In
Work, Next is mounted at `/next/` and uses Work's database, sessions, accounts and administration;
its MCP tools are offered there as `next_…` beside the other modules' tools. The code every module
shares (accounts, sessions, OAuth, the web kit, the MCP plumbing) is
[suite-core](https://github.com/cronumstudio/suite-core), checked out here as the `server/suite`
submodule.

**To self-host, run Cronum Work, which includes this module.** This repository can also start Next
on its own, which is how it is developed and tested, but that standalone setup (the `Dockerfile`
and `docker-compose.dev.yml`) is a development tool, not a supported way to deploy Next.

## Status

Next is at version 0.x (see `package.json`). It is in use as part of Cronum Work, but its HTTP
API, its MCP tools and its database schema can still change between minor versions. The schema
changes only through numbered migrations that run at start-up, and a database that a newer
version has migrated can't be opened by an older one.

## Features

- **One line per project**, a dot per step, and at the end of each line a card with the next
  step. Tap a card to read the step and say how it ended: done, partly done, a new branch
  alongside it, abandoned, or the project's last. Each asks only for what it needs.
- **Short next steps.** A step's title is a few words ("Publish on GitHub"), which is all the
  card shows; the instructions to pick it up go in a summary and a detail, shown when you open it.
- **Branches, like git.** When the next step is blocked but you can move forward some other way,
  branch off: the original path keeps its pending step, the new one gets its own. Branches are
  never merged: a branch ends done (✓) or abandoned (✕) and stays where it ended, drawn as a chip.
  A finished project's line ends in a flag.
- **Overview** of all open projects on a real time axis: where things are stuck (colour-coded by
  how long each path has been waiting), and every step taken in the period, day by day.
- **Groups and search.** The sidebar lists every open project, loose or in groups of your own,
  and its search finds projects, branches and steps.
- **Sharing.** A project can be offered by email, to view or to edit, and given a public
  read-only link that shows where it stands without an account.
- **MCP server** with nine tools designed for resuming, doing and closing an AI work session:
  `list_projects`, `project_history`, `start_step`, `log_progress`, `edit_step`, `set_status`,
  `fork_branch`, `share_project` and `session_review`. Names can be approximate: an ambiguous
  reference comes back as options, each with its `#id`, instead of a guess. The tools that write
  accept only a clear match: "Cronum" finds "Cronum Studio", but "Cronum web" gets a question
  back, and so does "Google Ads" when there is a project called "Go".
- **Who is on it.** An assistant takes a step before working on it (`start_step`), and the card
  says so ("Claude Code on it"), so another session or person doesn't start it too. Each
  milestone it logs while going on renews it; the last one frees it. A step left without news
  for a working day turns grey, and the next assistant may take it, saying from whom; it can
  also be freed from its card.
- **Offline.** Installable PWA, mobile first, with the last data loaded on the device. Without
  signal, steps logged, edited or deleted, branches opened, closed or reopened and projects made
  or changed are kept on the device and sent once when the signal comes back. Live updates when
  an AI logs something.
- **Accounts and administration**, from suite-core: `/admin` (Settings → Administration) for
  accounts, invitations by email, plans and an audit log of who did what (never what anybody
  wrote); password recovery by email; two-step verification with an authenticator app; local
  accounts, or accounts from an OpenID Connect provider or WorkOS AuthKit.
- Interface in **English, Spanish, French, German and Italian**.
- Zero npm dependencies: Node 24 with the built-in SQLite. No build step.

## Connecting an AI (MCP)

Add a remote MCP server (a *custom connector* in claude.ai) pointing to the MCP endpoint: in
Cronum Work, Work's own; with Next on its own, `BASE_URL/mcp`. The client opens a window where
you sign in and allow access. Connected applications are listed in **Settings → Your AI**, where
each one can be disconnected. How it works: [docs/oauth.md](docs/oauth.md). Accounts can
also come from WorkOS AuthKit ([docs/workos.md](docs/workos.md)) or from your own OpenID Connect
provider such as Authentik or Keycloak ([docs/oidc.md](docs/oidc.md)).

For clients that can't sign in, create a token in **Settings → Your AI** and send it with
the header `Authorization: Bearer <token>` (or `X-MCP-Token: <token>`), never in the URL.

The server tells the AI how to use it: check `list_projects` or `project_history` when
resuming, and at every milestone offer to log it with `log_progress`, or log it if you said so.
The first time, it may also offer once to save a standing instruction in its memory; if you
agree, later sessions keep the log without asking you each time.

It also publishes three prompts, which Claude Code shows as slash commands
(`/mcp__next__close_session`) and Claude Desktop and claude.ai offer from the connector menu:

- **`close_session`**: before you archive a conversation, checks what it leaves open (steps
  taken and not logged, branches touched, uncommitted or unpushed work, tasks finished but not
  marked), shows what it would log and close and does it on your OK, and ends with a verdict:
  the session can be archived, or what is left, whose it is and a line to resume it in a new
  session. It uses `session_review`, which lists the steps still taken and every branch touched
  in the last hours. Archiving stays up to you.
- **`update_next`**: reviews a project's log against what was really done (the conversation,
  the commits) and proposes missing steps, branches to close or open, and its status. It changes
  nothing until you approve.
- **`setup_next`**: saves that standing instruction whenever you want, for example on another
  device or with another AI.

## Development

You need Node.js 24 or later and git. Next has no npm dependencies, so there is nothing to
install (`npm ci` is not needed):

```bash
git clone --recurse-submodules https://github.com/cronumstudio/next.git
cd next
npm test       # the tests in test/, then the end-to-end smoke test on a throwaway database
npm run dev    # http://localhost:3458, user admin / password development, data in data-dev/
```

`--recurse-submodules` also brings `server/suite` (suite-core). GitHub's *Download ZIP* leaves
that folder empty, so clone instead; if you already cloned without it, run
`git submodule update --init`. `server/suite` is a checkout of suite-core: a change to it is made
and tested there, and this repository then moves its pointer.

`npm test` starts real servers on temporary databases and random ports, and includes the check
that every interface text exists in every language (`npm run i18n` runs that check alone). New
behaviour comes with its check.

To run the checkout in a container instead, with `server/` and `public/` mounted so a change
needs no rebuild (a change in `server/` restarts it in about 2 s, one in `public/` needs a page
reload):

```bash
cp .env.example .env      # optional: Compose reads it, the defaults work without it
docker compose -f docker-compose.dev.yml up --build
```

On its first start the container prints a random admin password once in its log, unless
`ADMIN_PASSWORD` is set; to start over with a new one, stop it and empty `data/`. Data lives in
`data/next.db`. Never point `npm run dev` at `data/` while the container runs: two processes on
one SQLite file can corrupt it.

### Configuration for development

Next reads its settings from the environment. `npm run dev` sets its own defaults (`PORT`,
`ADMIN_USER`, `ADMIN_PASSWORD`, `BASE_URL`, `DATA_DIR`, `SECURE_COOKIES`), which variables set
in your shell override. `docker-compose.dev.yml` takes its values from `.env`. The ones that
matter most:

| Variable | What it does |
| --- | --- |
| `BASE_URL` | The address the app is reached at. With `https://`, cookies are secure; MCP OAuth needs it to be exactly the address clients use ([docs/oauth.md](docs/oauth.md)) |
| `HOST_PORT` | The port published on the host by the dev compose (3458 inside the container) |
| `DATA_PATH`, `PROJECT_PATH` | Dev compose: the data folder and the checkout to mount (default `./data` and `.`) |
| `HOT_RELOAD` | `true` restarts the server when something in `server/` changes |
| `TZ` | The server's timezone (default `UTC`) |
| `AUTH_PROVIDER` | Empty for local accounts; `oidc` or `workos` (see `docs/`) |
| `SIGNUP` | Who gets a new account: `admin` (the default: the admin adds or invites people), `invite` or `open` (anyone). With `oidc` too: unless it is `open`, the provider letting someone in is not enough ([docs/oidc.md](docs/oidc.md)) |
| `MAIL_PROVIDER` | Empty or `log` writes mail (invitations, password links) to the server's log; `smtp` sends it |
| `PLANS` | Empty: no plans and no limits |

`.env.example` documents the settings this setup uses; suite-core's
[`CONVENTIONS.md`](https://github.com/cronumstudio/suite-core/blob/main/CONVENTIONS.md) (§5)
describes the ones every app of the suite shares. Behind a reverse proxy, don't buffer
responses: live updates and the MCP channel are long-lived streams (Server-Sent Events). Next
sends `X-Accel-Buffering: no` on them, which nginx follows; with another proxy, turn buffering
off for them and let the connections stay open.

### Icons

The icons in `public/icons/` are generated from Cronum Studio's brand sources and are not edited
by hand here; please don't send changes to them. They are brand files, not under the AGPL: see
[NOTICE.md](NOTICE.md). After they are replaced, `VERSION` in
`public/sw.js` goes up so installed apps drop the cached ones.

## Contributing

Contributions are welcome: read the
[contributing guide](https://github.com/cronumstudio/.github/blob/main/CONTRIBUTING.md) first.
Pull requests can only be merged once their author has signed the
[Contributor License Agreement](https://github.com/cronumstudio/.github/blob/main/CLA.md); a bot
asks for it on your first pull request. Report security problems privately, as the
[security policy](https://github.com/cronumstudio/.github/blob/main/SECURITY.md) explains, never in
a public issue.

The architecture, the rules the code follows and how to test it are in [CLAUDE.md](CLAUDE.md),
written for AI agents and useful to people too.

## License

Copyright (C) 2026 Martin Andersen (Cronum Studio).

The code of Next is free software: you can use, study, change and share it under the
GNU Affero General Public License, version 3 only (AGPL-3.0-only), as published by the Free
Software Foundation. The full text is in [LICENSE](LICENSE). It comes without any warranty and
without liability for damages, to the extent the law allows (sections 15 and 16 of the licence).

In short, if you share it, changed or not, the licence asks you to pass it on under the same terms
with its source code; and if you run a changed version for other people over a network, to offer
them the source code of that version (section 13). The licence itself is what counts.

Third-party material in this repository (two icons) keeps its own licence: see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

**Names and logos.** The AGPL covers the code, not Cronum Studio's names and logos. As
[NOTICE.md](NOTICE.md) sets out under section 7 of the licence, it grants no trademark rights in
them, and a version that you change and make available to others needs its own name and logos. The
app icons in `public/icons/` aren't under the AGPL either: keep them in unmodified copies, and
replace them in a changed version that you make available to others. How you may use the names and
logos is explained in our
[trademark policy](https://github.com/cronumstudio/.github/blob/main/TRADEMARKS.md). Other product
names mentioned here are trademarks of their respective owners.

Contributions are accepted under the
[Contributor License Agreement](https://github.com/cronumstudio/.github/blob/main/CLA.md).
