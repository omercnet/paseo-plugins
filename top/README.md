# Top

A Paseo plugin that shows CPU, memory, disk and disk I/O of a host in the sidebar footer, and which agent sessions are responsible, with a notification when one turns heavy. Requires Paseo >=0.20.3. See [OVERVIEW.md](OVERVIEW.md) for behavior.

## Screenshots

![Top screen with host resource gauges and per-session load](https://raw.githubusercontent.com/omercnet/paseo-plugins/pr-assets-top/top-screen.jpg)

## Develop

```sh
bun install
cd top
npm run check && npm run typecheck && npm test
```

Verify against an isolated daemon, never the default one:

```sh
.agents/skills/deliver/scripts/dev-daemon.sh up top
.agents/skills/deliver/scripts/dev-daemon.sh down top
```

## Layout

- `shared/usage.ts`: the `top.usage` RPC contract and history constants.
- `shared/settings.ts`: the host settings document (heavy rule, notifications, list length).
- `shared/format.ts`: number and name formatting used by both runtimes.
- `server/usage.ts`: CPU, memory, disk and I/O readers, and the sampler with its history ring.
- `shared/fleet.ts`, `client/fleet.ts`, `client/hosts.tsx`: the all-hosts screen. Paseo runs one copy of the bundle per host; each registers how to read its host, and the screen polls them all.
- `server/host-id.ts`: which host a reading belongs to.
- `server/processes.ts`: `/proc` scan, attribution of processes to agent sessions, the session tracker, and the heavy rule.
- `server/platform.ts`: the macOS (`ps`) and Windows (PowerShell, PEB environment read) process listers.
- `server/names.ts`: joins agent, workspace and provider names onto sessions, and caps the list.
- `server/heavy.ts`: picks sessions that just turned heavy and builds their notification.
- `index.server.ts`: wires settings, the sampler, the RPC and the heavy-session notifications.
- `client/`, `index.client.tsx`: footer row and its popover, Top screen and workspace panel, chat footer line, settings screen, dials and session list.
- `tests/`: unit tests; Linux process tests run against a fake `/proc` tree. `npm run test:platform` also runs on macOS and Windows runners in CI, including a live process tree.
