# Connected hosts

A Paseo plugin that manages the hosts saved on a daemon from the app: add, edit, disable, enable and remove, with live connection status, a per-host detail screen and keyboard shortcuts. This is the daemon's own registry, not Settings → Hosts (the app's saved hosts) or Settings → Devices. See [OVERVIEW.md](OVERVIEW.md) for behavior.

Requires Paseo >=0.20.0, for both the daemon and the app.

## Screenshots

![Connected hosts screen with an online and an unreachable host](https://raw.githubusercontent.com/omercnet/paseo-plugins/pr-assets-connected-hosts/connected-hosts-screen.jpg)

![Edit host form with a write-only connection field](https://raw.githubusercontent.com/omercnet/paseo-plugins/pr-assets-connected-hosts/connected-hosts-edit.jpg)

It is client only. Everything goes through `usePaseo().hosts` (`list`, `observe`, `add`, `update`, `remove`), so there is no server entry and no plugin RPC.

## Develop

```sh
bun install
cd connected-hosts
npm run check && npm run typecheck && npm test
```

Verify against an isolated daemon, never the default one:

```sh
.agents/skills/deliver/scripts/dev-daemon.sh up connected-hosts
.agents/skills/deliver/scripts/dev-daemon.sh down connected-hosts
```

## Layout

- `index.client.tsx`: registers the two screens, the sidebar row, the actions and their Command Center rows, and the Mod+Shift+H binding.
- `client/hosts.ts`: screen and action IDs, metadata parsing, connection paste normalization, add and update builders (an update sends only changed fields), and the live directory hook.
- `client/commands.ts`: one Command Center row per saved host, following the directory.
- `client/parts.tsx`: shared styles, the host header (status dot, chips, via line) and the add and edit form.
- `client/screen.tsx`: the host list and the add modal.
- `client/host-screen.tsx`: one host's details, the inline edit form and the remove confirmation.
- `client/sidebar.tsx`: the sidebar row.
- `tests/`: unit tests for the builders, paste normalization, the directory message handling, the per-host rows and the entry.
