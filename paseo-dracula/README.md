# Dracula for [Paseo](https://paseo.sh)

> Dracula Classic and Alucard Classic app themes for Paseo.

## Demo

https://github.com/user-attachments/assets/1550750c-b921-44a4-8ba8-668f3fb27510

## Screenshots

Both theme previews come from an isolated Paseo test daemon at 2× pixel density. Browser DevTools
replaces the local host label and verifies that no private organization names remain before capture.
They predate the 0.20 contrast adjustments to `border`, `mutedForeground`, and Dracula's `ring`.

### Dracula Classic

![Dracula Classic selected in Paseo Appearance settings](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/paseo-dracula/screenshot.png)

### Alucard Classic

![Alucard Classic selected in Paseo Appearance settings](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/paseo-dracula/screenshot-alucard.png)

## Install

Install from npm and update with Paseo's update command. See
[INSTALL.md](./INSTALL.md) for commands, activation, and removal.

## Themes

This minimal, data-only plugin contributes both variants defined by the
[official Dracula specification](https://draculatheme.com/spec):

- **Dracula**: the original dark theme.
- **Alucard**: the complementary light theme.

The plugin registers no surfaces, commands, RPCs, filesystem access, process access, or network
behavior.

Paseo expands each contributed seed palette into app surfaces, panels, menus, diffs, status colors,
terminal colors, focus treatment, and shadows. Both themes also appear in the Command Center themes
list. Syntax highlighting is a separate Paseo preference. For Dracula, select **Dracula** under
**Settings → Appearance → Highlight theme** for matching code colors. For Alucard, use one of
Paseo's light-capable syntax themes.

## Requirements and limits

- Requires Paseo `>=0.20.0` (daemon and app). Contrast is checked against the 0.20 seed expansion.
- The plugin contains no daemon-side behavior and does not read or change application state.

## Palette mapping

Most seeds come straight from the official Dracula Classic and Alucard Classic palette or UI
palette. `border`, `mutedForeground` and Dracula's `ring` are adjusted for contrast.

| Paseo seed | Dracula Classic | Alucard Classic | Official role |
| --- | --- | --- | --- |
| `background` | `#282A36` | `#FFFBEB` | Background |
| `foreground` | `#F8F8F2` | `#1F1F1F` | Foreground |
| `raised` | `#343746` | `#EFEDDC` | Floating interactive elements |
| `control` | `#44475A` | `#CFCFDE` | Selection |
| `border` | `#4B4D58` | `#D8D5CC` | Background Lighter, adjusted |
| `accent` | `#BD93F9` | `#644AC9` | Purple |
| `mutedForeground` | `#BCC2D3` | `#55513E` | Between Foreground and Comment |
| `ring` | `#7482AD` | `#6C664B` | Comment, Dracula lightened |

Paseo uses `mutedForeground` for metadata and control labels, including on the `control` surface
and Alucard's sidebar. The official Comment colors reach only 1.94:1 and 3.75:1 there, so the muted
tones sit between Foreground and Comment and keep at least 5:1 on every surface (Dracula 5.14:1,
Alucard 5.18:1 on `control`). The official Background Lighter borders measured 1.47:1 and 1.17:1
against the background and almost vanished on raised panels, so they now measure 1.70:1 and 1.42:1,
in line with Paseo's built-in themes. Dracula's Comment ring is lightened to 3.76:1 on the
background and 3.11:1 on raised panels to meet the 3:1 focus indicator minimum. The tests enforce
the text and focus ratios.

## Develop

```bash
bun install
bun run check
bun run typecheck
bun run test
bun run test:coverage
```

Release Please maintains versions, changelog entries, component tags, and GitHub releases from
Conventional Commits in the monorepo.

## Team

This theme is maintained by the following person and a group of
[contributors](https://github.com/omercnet/paseo-plugins/graphs/contributors).

| [![Omer Cohen](https://github.com/omercnet.png?size=100)](https://github.com/omercnet) |
| --- |
| [Omer Cohen](https://github.com/omercnet) |

## Community

- [Dracula Theme](https://draculatheme.com) - Official themes and documentation.
- [GitHub Discussions](https://github.com/dracula/dracula-theme/discussions) - Questions and theme
  discussions.
- [Discord](https://draculatheme.com/discord-invite) - Dracula community chat.
- [Paseo Discord](https://discord.gg/zQAGHFpD8T) - Paseo community support.

## License

[MIT License](./LICENSE). Palette values and token names come from the
[official Dracula Theme specification](https://draculatheme.com/spec).
