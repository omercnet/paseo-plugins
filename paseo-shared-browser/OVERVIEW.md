Shared Browser runs one real Chromium browser per workspace on the daemon host and shows that same live page to every connected Paseo client, so viewers and agents act on one page with one set of cookies and logins. Many viewers can watch, and one human at a time holds control. Open it with Mod+Alt+B, from the Command Center, the **Shared Browser** composer pill, the sidebar footer, or `/browse <url>` in a composer.

## How it works

- Chromium runs on the daemon host and uses that host's network, including local development servers. Clients receive streamed frames and send input. Phone and tablet presets emulate the screen size and user agent in Chromium, and do not run Safari.
- Control is taken and released explicitly (Mod+Alt+K in a focused panel), and agents cannot take control from a human who holds it.
- Each workspace keeps a private browser profile in the Paseo data directory, so logins survive disconnects and reloads. It is kept when a workspace is archived and must be deleted by hand if no longer wanted. It does not use your personal browser profiles.
- Closing a panel keeps the browser running, and archiving the workspace closes it.

## Agent access

New agents whose provider accepts external MCP servers receive a local MCP server with tools to check status, capture the page, take and release control, navigate, send input and set the viewport. It offers no JavaScript evaluation, profile access or file access, and only opens `http`, `https` and `about:blank` addresses. Agents can visit any address the host can reach, so use it with agents you trust. Choose which agents get it under the **Agent access** item of the browser menu.

Paseo's own browser tools (Settings, Enable tools) drive the desktop app's browser on your device; these tools drive the shared browser on the daemon host. An agent can have both, so name the one you want when it matters.

## Setup

- Paseo >=0.20.0 for the daemon and the app, and Node.js 24 or newer on the daemon host.
- Chromium is downloaded when the plugin is installed and stored in the Paseo data directory. On Linux ARM64 nothing is downloaded, and you install a non-Snap Chromium at `/usr/bin/chromium` first. `PASEO_SHARED_BROWSER_CHROMIUM_EXECUTABLE` points the plugin at a different Chromium.

## Limits

Downloads, uploads, clipboard sync, media and other permission requests (denied without a prompt), extensions and passkeys are not available. Viewers who are paired with the same daemon can see and control the browser, and the browser runs with the daemon user's file and network access.
