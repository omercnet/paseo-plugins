# Shared Browser

A Paseo plugin that runs one real Chromium browser per workspace on the daemon host and shares its
pages with connected Paseo clients and workspace agents. Version 1.0 replaces the previous browser
runtime in place with a plugin-owned, pinned `agent-browser` runtime; existing installations keep
the `shared-browser` plugin ID and upgrade without installing a second plugin.

Each browser tab is a real page in the same Chromium profile, so tabs share site logins and cookies.
Each client and agent selects a tab independently. Viewers of the same tab share its live page,
navigation and control state. Human control remains server-authoritative and takes priority over
agent input on that tab.

## Demo

https://github.com/user-attachments/assets/37d09fff-0750-440d-983d-426150b0724d

## Screenshots

Both PNGs show the same isolated Chromium session from a dedicated Paseo test daemon. They were
captured at 2× pixel density after browser DevTools verified the rendered page contained no private
organization names.

### Wide desktop

![Shared Browser showing the same live Paseo page to two viewers on desktop](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/paseo-shared-browser/docs/images/shared-browser-wide.png)

### Compact client

![Shared Browser controls and the same canonical browser viewport on a compact client](https://raw.githubusercontent.com/omercnet/paseo-plugins/main/paseo-shared-browser/docs/images/shared-browser-compact.png)

## Runtime model

- The plugin server runs beside the Paseo daemon and starts one `agent-browser` session and Chromium
  process per open browser workspace. Browser execution, profiles, IPC, and network access are on the
  daemon host, not on the viewing phone, browser, or desktop app.
- A workspace can have up to eight tabs. Each tab has its own page, capture stream, viewport and
  controller. Selecting a tab affects only the selecting viewer or agent. Closing a tab removes it
  for every participant viewing it; the last tab stays open until the browser is closed.
- Viewers can select a browser action while observing. A dialog offers control, names the current
  controller when a takeover is needed, and continues the selected action after control is granted.
  Closing a tab or browser still requires its own confirmation. Actions that need a fresh frame wait
  for one before sending input.
- The plugin owns `agent-browser` version `0.45.0`, its IPC directory, and the Chromium executable.
  It strips inherited `AGENT_BROWSER_*` variables and sets `AGENT_BROWSER_SOCKET_DIR`,
  `AGENT_BROWSER_IDLE_TIMEOUT_MS=0`, `AGENT_BROWSER_STREAM_PORT=0`, and
  `AGENT_BROWSER_NO_AUTO_DIALOG=1` itself.
- By default every client receives JPEG frames from CDP `Page.startScreencast` or bounded
  screenshots, and no capture extension is loaded into Chromium. When **Encoded video** is turned
  on in the resolution menu (host-wide, any viewer can change it, open browsers restart to apply
  it) or the daemon is started with `PASEO_SHARED_BROWSER_VIDEO=1` (which forces it on),
  desktop/web clients with usable WebCodecs receive encoded
  workspace-tab video instead; other clients keep JPEG.
  Remote input supports mouse hover, wheel scrolling, continuous dragging, native touch pan/pinch,
  tap, double-tap, right-click, text, and special keys.
- Device presets for Desktop Chrome, iPhone 15 Pro, Pixel 7, and iPad Pro 11 change Chromium's
  viewport, device pixel ratio, touch behavior, platform, and user agent. A phone can view and
  control the shared browser, but the rendered browser remains Chromium. An iPhone preset is mobile
  emulation, not WebKit, iOS, or real Safari.

## Lifetime and persistence

The browser runtime is held by a detached supervisor rather than by a particular Paseo client or
plugin subprocess. Closing a panel, disconnecting a client, or losing the plugin bridge invalidates
that client's viewer/control tokens but does not immediately close Chromium. A replacement plugin
bridge can reclaim the existing workspace runtime. If no bridge reconnects, the supervisor closes
all orphaned runtimes after a 120-second grace period. A missed heartbeat fences the old bridge after
30 seconds; the bridge sends heartbeats every 10 seconds.

The browser actions menu has **Close shared browser**. After confirmation,
it stops that workspace's Chromium process and ends every viewer and agent connection to it, even
when their panels are active. Background reconnects cannot reopen a deliberately closed browser.
A person can select the prominent **Open shared browser** button in the closed panel to start a new runtime with the
retained profile. Closing the browser does not remove saved cookies or site data.

Each workspace gets a private profile under
`$PASEO_HOME/plugin-data/shared-browser/profiles/<workspace-id-sha256>`. Cookies and site login state
therefore survive viewer disconnects, plugin reloads, and Chromium process restarts while that
directory remains intact. Profiles are local to one daemon host: they are not synchronized between
hosts or Paseo clients, do not use a personal Chrome or Safari profile, and are not portable across
arbitrary Chromium versions.

When Paseo emits `workspace.archived` while the plugin server is active, the plugin fences that
workspace, expires its viewers and controller, and closes its browser runtime, including a runtime
whose creation raced the archive. The profile directory is retained. Archive events missed while
the plugin bridge is disconnected are not replayed or reconciled by the plugin; the orphan grace
still closes the runtime, but retained profile data must be removed manually if it is no longer
wanted.

## Install

Enable trusted plugins on the target Paseo daemon, then install from npm:

```bash
paseo plugin install npm:@omercnet/paseo-shared-browser
paseo plugin ls
```

When Paseo acquires the npm package, it runs the `npm run prepare:runtime` build hook automatically. The
hook installs the pinned browser runtime, builds both `supervisor.cjs` and `shared-browser-mcp.cjs`
under a versioned directory in `$PASEO_HOME/plugin-data/shared-browser`, then atomically updates the
`runtime-current` pointer. Existing processes keep using their immutable runtime during an update.

The build requires Node.js 24 or newer and npm on the daemon host. On Linux x64, macOS, and
Windows, runtime preparation installs and stages the platform's Chrome for Testing distribution. On
Linux ARM64, where that download is unavailable, the installer automatically uses native Chromium
from `/usr/bin/chromium`. Install a non-Snap Chromium build with the system package manager before
adding the plugin. Set `PASEO_SHARED_BROWSER_CHROMIUM_EXECUTABLE` to an absolute path when Chromium
is installed elsewhere. The plugin does not emulate x64 Chromium on Linux.

agent-browser 0.43 and newer ships its native binary in a per-platform optional package
(`@agent-browser/cli-<os>-<arch>`), and runtime preparation stages the host's package into the
runtime. Install the plugin's dependencies with scripts disabled (`npm install --ignore-scripts` or
`npm ci --ignore-scripts`, which is what Paseo and `scripts/prepare-dependencies.mjs` do). When the
platform package is missing, agent-browser's `postinstall` downloads a binary from GitHub releases
without an integrity check; with scripts disabled, runtime preparation fails instead and names the
missing package.

Runtime preparation keeps no Chrome download cache. When it uses the upstream installer (every
platform except Linux ARM64, unless `PASEO_SHARED_BROWSER_CHROMIUM_EXECUTABLE` is set), the
installer runs with a private home inside the staging directory, so each preparation downloads the
current Chrome for Testing archive (about 200 MiB) and deletes the installer's copy after staging
it. On a slow network that download can exceed the 180-second install timeout; set
`PASEO_SHARED_BROWSER_CHROMIUM_EXECUTABLE` to an existing Chromium to skip it. On Windows the
override is not staged into the runtime, so keep it set in the daemon environment as well.

Before upgrading the plugin on Windows, close active Shared Browser sessions and stop the Paseo
daemon; Windows does not allow the installer to replace runtime executables that are still running.

Open a workspace, search the Command Center for **Open Shared Browser**, or tap the **Shared
Browser** composer pill while a workspace session is open. A **Shared
Browser (n)** row in the sidebar footer appears while browser sessions are open; it lists them and
jumps to the chosen workspace's browser panel.

## Agent MCP access

The plugin automatically injects its stdio MCP adapter only when a new, non-internal agent is
created with a provider that accepts external MCP servers. Agents that already exist, resumed
sessions, imported sessions, and Paseo's internal agents are not modified (the one exception is "listed" mode, which is
applied at every interactive session open, resumed sessions included, to an agent that matches the provider, workspace,
project or labels list). Paseo's built-in OMP
provider accepts session MCP servers, so new OMP agents receive the adapter.
Pi agents also receive the adapter, but require Pi's optional MCP support to
launch it.

The injected MCP server exposes `shared_browser_status`, `shared_browser_capture`,
`shared_browser_acquire_control`, `shared_browser_release_control`,
`shared_browser_navigate`, `shared_browser_input`, `shared_browser_viewport`,
`shared_browser_tabs`, `shared_browser_tab_open`, `shared_browser_tab_select`,
`shared_browser_tab_close`, and the page-inspection tools below. It does not
expose arbitrary CDP commands, browser profile access, or filesystem access.

#### Page inspection tools

Agents can read and act on the page without screenshots:

- `shared_browser_snapshot` returns the accessibility tree (roles, names, values, states, link
  URLs) as text. Actionable elements and headings carry `[ref=eN]` handles. Refs stay stable across
  snapshots of the same document, and are dropped when the main document navigates. Options:
  `ref` scopes to a subtree, `interactiveOnly` lists only actionable elements, `maxChars` bounds
  the output. Cross-origin iframes are not included.
- `shared_browser_logs` returns buffered console messages, uncaught exceptions, browser log
  entries and network requests (method, URL, status, timing; never headers or bodies). `kind`
  filters (`errors` returns only failures); `sinceId` with the returned `latestId` reads only
  new entries. Capture starts when the tab is first attached, so requests made by a page that
  loaded earlier are not recorded. Each tab keeps its last 1,000 entries. `requestId` reads one
  request.
- `includeBodies` on `shared_browser_logs` adds the request and response bodies of finished
  network requests. A text body up to the **Inline body limit** setting (50,000 bytes by default,
  at most 1,000,000; 1,000,000 bytes per call in total) is returned in the result. A larger body,
  and every binary body, is written to a file instead: the entry carries `requestBodyFile` or
  `responseBodyFile` (an absolute path) and the size in bytes, and the agent reads the file with
  its own tools. Files live under `plugin-data/shared-browser/session-files/` in the Paseo home,
  readable only by the Paseo user, with no size limit beyond what the browser still holds for a
  request.
  They are deleted when the workspace's browser session ends (or its tab closes), and any left by
  a crashed supervisor are removed when the next one starts. A body the browser no longer holds is
  reported as `bodyUnavailable`. Settings, under Shared Browser, has **Allow network body
  capture** (off by default); until it is on, `includeBodies` does not exist on agents' tools.
  The limit is set there too and agents cannot change it. Bodies can contain credentials and
  personal data from any page in the shared browser, so enable it only when you want an agent to
  see them. Changes apply to adapters started afterwards.
- `shared_browser_har_start` and `shared_browser_har_stop` record the browser's network traffic as
  a HAR file, for a flow the user walks through themselves. Recording covers every tab of the
  workspace's browser and holds request and response headers, including cookies and tokens;
  response bodies are embedded as text only while **Allow network body capture** is on. Stop
  writes the file under `plugin-data/shared-browser/session-files/` and returns its absolute path
  and request count; the agent reads or copies it with its own tools. `name` sets the file name.
  One recording runs at a time, and the file is deleted when the browser session ends, like saved
  bodies. `shared_browser_trace_start` and `shared_browser_trace_stop` do the same for a Chrome
  DevTools performance trace (a `.json` file for DevTools or Perfetto). Settings, under Shared
  Browser, has **Allow HAR and trace recording** (off by default); until it is on, the four tools
  do not exist on agents' tools. Changes apply to adapters started afterwards.
- `shared_browser_click_ref` and `shared_browser_fill_ref` act on a snapshot ref. The ref is
  re-verified against the live element (role and name) and scrolled into view, then the click or
  text goes through the same trusted native input path as coordinate input. A stale ref or a
  navigation since the last observation is rejected; take a new snapshot. Both require browser
  control, like `shared_browser_input`, but not a prior capture.
- `shared_browser_hover_ref`, `shared_browser_select_ref`, `shared_browser_press_key` and
  `shared_browser_scroll` are further browser-control actions. Hover and scroll (over a ref, or
  the middle of the viewport) use the same native input path as click. `select_ref` chooses
  `<select>` options by value or visible label and fires the page's input and change events
  (a native dropdown does not take synthetic clicks). `press_key` presses one of Enter, Tab,
  Backspace, Delete, Escape, the arrows, Home, End, PageUp, PageDown or Space on the focused
  element; it takes no modifiers.
- `shared_browser_wait_for` waits until text appears (`text`), disappears (`textGone`), the URL
  contains a string (`urlContains`) or the network is idle (`networkIdle`: nothing in flight for
  500 ms), up to `timeoutMs` (10 s by default, 60 s at most). It reports what was still unmet when
  it gives up, needs no browser control, and polls in short steps so a human can keep using the
  browser while it waits.
- `shared_browser_dialog` reports (`status`), accepts or dismisses a JavaScript dialog (alert,
  confirm, prompt, beforeunload). A dialog blocks the page, so other tools can stall while one is
  open; `wait_for` returns early with the dialog. Accepting and dismissing need browser control.
- `shared_browser_screenshot` saves a PNG of the viewport, the whole page (`fullPage`, up to 16,384
  pixels per side) or one element (`ref`) under `plugin-data/shared-browser/session-files/` and
  returns its path; the file is deleted when the browser session ends.
- `shared_browser_performance` reports navigation timing, paint timings, Largest Contentful Paint,
  Cumulative Layout Shift, a resource summary and the browser's counters for the tab.
- `shared_browser_storage` reads the page's cookies (HttpOnly included), localStorage and
  sessionStorage. Cookies and storage often hold login tokens, so Settings, under Shared
  Browser, has **Allow cookie and storage access** (off by default); until it is on, the tool does
  not exist on agents' tools. Values over 4,000 characters are cut and each list stops at 200
  entries. It reads only; there is no tool to set cookies.
- `shared_browser_evaluate` runs a JavaScript expression in the page's main frame and returns the
  result as text (80,000 character cap, 10 second default timeout, promises awaited). It can read
  or change anything the page can, so it requires browser control and invalidates earlier
  captures. Settings, under Shared Browser, has **Allow JavaScript evaluation** (off by default,
  because page script can read the same cookies and storage that **Allow cookie and storage
  access** guards); until it is on, the tool does not exist on agents' tools.

Each adapter launch receives an opaque credential bound to its workspace. It cannot use that
credential to operate another workspace's browser. Agent input follows human-priority control: an
agent cannot force a takeover while a human viewer holds control of the same tab. The human must
release control or the lease must expire before agent input can proceed on that tab.

The provider launches the stdio adapter on the Paseo daemon host, beside the daemon-owned browser
runtime. Web, desktop, and mobile clients never own or host the adapter or Chromium, and a client
disconnect does not close or reset either process.

### Choosing which agents get the tool

By default every new agent gets the adapter. Settings, under Shared Browser, can restrict that:

- **Every new agent** (the default) injects the adapter into every new agent, as above.
- **Only the agents listed** injects it only into an agent whose provider id is listed, or whose
  workspace id or project id is listed, or that carries a listed label (below). A new agent that matches gets it
  when it is created; an agent that matches also gets it in every interactive session it opens later, so an agent
  that existed before it was listed is covered too (below). Separate entries with commas or new lines. An empty
  configuration means no agent.

**Every session.** In "listed" mode the session-open hook checks all four lists, not only labels. A server returned
from that hook lasts for that session only, while one added in `agent.create` is stored on the agent. So an agent that
matches gets the adapter in every interactive session it opens (a new agent, a resume, a refresh, an import), each time
with a fresh ticket bound to that agent and its workspace. Taking a provider, workspace, project or label off the list
stops the tool at that agent's next session; an agent that was given the tool in `agent.create` keeps it. The open
request carries the provider, the workspace id and the labels; only the project needs a lookup of the daemon's
workspaces, made when a project is listed and nothing else matched. A request that lacks one of these fields (older
Paseo releases send fewer) does not match on it. The provider, workspace, project and labels lists apply only when the request says
`background` is present and `false`; a host that omits the flag cannot say whether the agent is a background helper, so
those lists fail closed there. This is a behaviour change for labelled helpers on older hosts that do not send the flag:
an agent chosen by label no longer gets the tool there, where it used to unless the flag was `true`. The setting is read at every interactive session open of an agent that
has a workspace; in "Every new agent" mode this does nothing more.

**Labels.** An entry is a label key (`team`: any agent with that label) or `key=value` (`team=blue`:
that label with exactly that value). Matching is exact and case-sensitive. Labels are not on the
`agent.create` request, only on the session-open request, so a label is decided only there. The tickets are revoked together when the agent is
archived, and an agent keeps at most eight bound tickets (the oldest is dropped first, its viewer is detached, and the log gets one line). A bind for a ticket that was issued before the agent was revoked is refused, however late it arrives; a ticket issued after the revocation, for example by a restored agent, binds normally. Helper (background) agents, history sessions and sessions without a workspace are skipped. If
the ticket cannot be issued or bound the session opens without the tool and the log gets one line. In
"Every new agent" mode this does nothing, because every new agent already has the tool; an agent that
the create hook already gave a ticket is not given a second one.

Labels are a convenience for choosing agents, not a lock. Any connected client with write access, and any agent
that has Paseo tools, can set or delete labels on any agent, itself included, so a label does not keep an
untrusted agent away from the browser.

`agent.create` carries the provider and the working directory but no labels and no workspace id, so a
workspace or project is matched by directory: the workspace whose directory is the agent's directory or
the deepest one containing it. Both directories are normalized first (separators, `.` and `..` segments),
so a path that climbs out of a workspace does not match it. The lookup includes background workspaces. If
the list is longer than 20 pages of 200, or the lookup fails, those lists match nothing. Workspaces that
share a directory cannot be told apart, so listing any of them matches them all. Matching is lexical: nothing on disk is consulted, so symlinks are not resolved and letter case is not folded. A path is only compared when it starts at a root (`/` or a drive such as `C:`); a relative workspace or agent directory never matches. Backslashes are read as separators and only drive paths are modelled, so a UNC path is not recognized (`\\server\share` reads as `/server/share`, and a bare `C:` reads as `C:/`) and a literal backslash in a POSIX file name counts as a separator. The settings read has a 2 second deadline, and a read that is too slow is treated like an unreadable setting, so every new agent gets the tool. The workspace lookup has its own 2 second deadline, and a timeout there counts as no match. Either timeout logs one line, and a slow lookup never holds up agent creation. The check runs before the adapter, its credential or the supervisor are set up, so
an agent that is not allowed costs nothing. The check at creation applies to agents created after the setting is saved; the check at session open applies from an
agent's next session. A
setting that cannot be read or is invalid falls back to every new agent, and the plugin log gets one line
saying so. The settings screen reports an entry over 256 characters or a list over 200 entries instead of
cutting it off. Changing the mode in the settings screen also saves the list text as typed, and shows
the error instead of saving when a list does not parse.

## Runtime environment overrides

The plugin recognizes only these deployment overrides:

| Variable                                    | Meaning                                                                                                                                                                                                                                                               |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PASEO_HOME`                                | Paseo data root. Defaults to `~/.paseo`; browser runtime, supervisor IPC, and profiles live below `plugin-data/shared-browser`.                                                                                                                                       |
| `PASEO_SHARED_BROWSER_AGENT_BROWSER_BINARY` | Absolute path to the pinned `agent-browser` executable. Defaults to the active runtime's `node_modules/.bin/agent-browser` (`agent-browser.exe` on Windows). |
| `PASEO_SHARED_BROWSER_CHROMIUM_EXECUTABLE`  | Absolute path to Chromium. Defaults to the active runtime's `chromium/chrome` (`chrome.exe` on Windows). On Linux ARM64, installation automatically links `/usr/bin/chromium`; use this override for another compatible, non-Snap location. |
| `PASEO_SHARED_BROWSER_CHROMIUM_ARGS`        | Optional Chromium arguments passed through the managed runtime. Intended for host requirements such as `--no-sandbox` in an already-isolated CI runner; do not disable the browser sandbox on a general-purpose host.                                                 |

User-supplied `AGENT_BROWSER_*` variables are deliberately ignored.

## Controls

- Toolbar: back, forward, reload, address bar, a combined monitor menu, mobile emulation toggle
  and a vertical-dots browser actions menu. The controller can close the shared browser from that
  menu after confirmation. Icon controls expose their action name
  as a hover tooltip on desktop/web and retain native accessibility labels.
- Custom viewports support 320 to 3840 pixels wide and 480 to 3840 pixels high. Invalid sizes
  show their error inside the device dialog; a successful Apply closes it.
- Desktop presets also include 1280 × 800 (16:10) and 1280 × 1280 (1:1).
- Pixel 7 (high resolution) keeps the same 412 × 839 phone layout and input coordinates,
  with a sharper 824 × 1678 capture.
- Desktop presets include 1920 × 1080 and 2560 × 1440 (16:9), 1920 × 1200 and
  2560 × 1600 (16:10), and 1920 × 1920 and 2560 × 2560 (1:1).
- Desktop choices use height names such as 720p, 1080p, 1200p and 1440p, with
  dimensions shown alongside. Square choices name their width explicitly.
  The 1440-wide choices are 1440 × 810, 1440 × 900 and 1440 × 1440.
- The Resolution and quality menu groups desktop choices by 16:9, 16:10 and 1:1,
  then mobile. Each group sorts by width. Filled stars mark favorites; the monitor
  menu provides favorites in that same grouped order and access to the full
  resolution and quality list.
- **Fill viewport** resizes the shared browser to the visible panel and follows panel size
  changes while this viewer controls it. It preserves mobile behavior. Auto capture density
  adjusts detail for the screen as the panel grows or shrinks; manual density is retained.
  Following pauses when the panel is hidden, control is released, or its dimensions exceed
  the supported resolution at the current density. Choosing a preset or custom resolution
  stops following; a failed resize also stops it and displays an error.
- Monitor and browser actions open compact anchored menus rather than dialogs. Menus stay
  within the pane, scroll long lists, and dismiss with an outside press, Escape or native Back.
- The monitor menu offers **Fit to panel** (default) and **Actual size (100%)**. Actual size
  uses browser layout pixels, not the larger JPEG dimensions of sharper phone captures.
  This choice affects only the current viewer, without resizing the shared browser. Each
  Shared Browser tab remembers its choice and its selected browser page across app reloads;
  a remembered page that no longer exists falls back to the default page.
  Desktop local scrollbars reveal overflow while wheel events on a controlled frame go to
  the remote page. Phone viewers can pan while observing; controlling sends swipes to the
  page instead. Fitting images stay centered without empty scroll ranges; a scrollbar on
  one axis does not force one on the other. Returning to Fit resets local offsets without
  reloading the page or image.
- With **Encoded video** on (resolution menu toggle, or `PASEO_SHARED_BROWSER_VIDEO=1` in the
  daemon environment), desktop and web clients
  with WebCodecs play genuine encoded tab video (H264 when supported, otherwise VP8). The
  bundled capture helper, which holds `tabCapture` and `debugger` permissions, is then
  loaded into every workspace Chromium profile and captures the exact workspace tab, not a
  screenshot loop or title-selected window. When encoded video is off the helper is never
  materialized or loaded, and clients show a one-time disabled reply then use JPEG.
  Android and other native apps use JPEG: the plugin SDK this package targets publishes no
  encoded-video surface, so native video is deferred until the host ships one.
- The monitor menu's resolution and quality list separates JPEG quality (40%, 65%, 85%,
  or 100%), video bitrate (2, 5, 12, or 24 Mbps), and video frame rate (15, 30, or 60 FPS).
  Defaults are JPEG65 (Medium) and, when video is enabled, 12 Mbps at 30 FPS. Old saved quality choices keep their
  corresponding video bitrate when upgraded. These are encoder targets, not measured
  bandwidth or guaranteed frame rates. Large JPEGs may reduce quality to stay within
  the 800 KB frame bound. Preferences persist on the connected Paseo host.
  Capture density defaults to Auto for each viewer panel. While controlling, it selects
  1x or 2x from the displayed page size and screen pixel density, accounting for Fit's
  letterboxing and Actual size. Manual 1x/2x choices override Auto until Auto is selected
  again, the workspace changes, or the panel is reopened. Density raises real source
  pixel detail without changing page size, input mode, or user agent. The 2x option
  requires both page dimensions to be 1920 or less; larger pages use 1x. Fill viewport
  adjusts automatic density and layout size together. Hidden panels, observers, active
  gestures, and pending operations never trigger automatic density writes. A failed
  adjustment pauses automation until Auto is selected again. Higher density can increase
  processing and bandwidth substantially. Quality changes do not navigate or reload the page.
- Video packets travel through the existing authenticated Paseo RPC connection, including its
  relay. No extra video port or unauthenticated media server is opened. This is encoded video
  delivered in bounded request/reply batches, not WebRTC or a custom push subscription.
- Animated native capture supports a source ceiling of 60 frames per second. Ordinary
  frames follow each encoder's requested rate; a recovery keyframe can use the next
  eligible frame without waiting for that interval. Quiet tabs produce genuine frames
  around once per second; repeated packets never acquire a newer source capture timestamp.
  At most three bitrate/frame-rate cohorts share one source. Changing quality never evicts
  another active cohort. If all three are occupied, another profile uses JPEG fallback
  and retries video after 2.5 seconds while visible. Hiding or unmounting cancels
  that viewing-only retry; the soft error clears after a fresh video frame paints.
  Idle encoders release their buffers and codecs after two seconds without an active read;
  when no video consumer remains, the native track and helper also close. A returning video
  viewer can reacquire the source safely. Higher rates/bitrates and multiple encoders cost
  more host CPU and bandwidth; pixel density and the host's native codecs also affect cost.
- Hidden documents, page-cache suspension, inactive native AppState and panel unmount stop
  this viewer's video reads and release decoding resources. Resuming requests a fresh
  keyframe. One already-issued bounded RPC may finish, but cannot restore old input authority.
  Video remains video when the page is quiet; no idle still-image overlay or static-page
  polling is used. Keyframes restore decoding after a gap but do not make video lossless.
- Initial human control requires decoded and painted geometry. Once admitted,
  the controller's ordered input channel continues while video catches up.
  A click may reach a page ahead of the displayed image, as in remote desktop.
  Agent commands retain strict fresh-frame targeting. Document, viewport,
  runtime, bridge and controller changes invalidate the human admission. Dropped packets recover at a keyframe rather
  than decoding a broken delta chain. Video reads wait outside the input queues.
- If no fresh video is painted for 2.5 seconds, the viewer revokes video input authority and
  requests JPEG fallback and a fresh keyframe. The retained video remains visible
  until a current image has decoded, so a delayed fallback cannot flash an older view. Decoder/capture failures also retain
  fallback. The Video, CDP and fallback labels describe the displayed transport.
- JPEG captures refresh after input. A stalled screencast falls back to a fresh screenshot.
  Healthy painted video suppresses redundant JPEG polling and focus captures. Media
  reads use source generations without repeatedly querying page metadata inside
  the control queue; ordinary status checks still reconcile navigation state.
  Shared JPEG screencasting starts on image demand and stops after three seconds
  without demand. Phone/image viewers and agent captures restart it lazily;
  video reads alone do not keep it running. An image fallback after retirement
  may wait for stream startup or use the existing screenshot fallback.
  Repeated reads of the exact cached JPEG send metadata only; image source age still expires
  within one second. The last decoded image remains visible while its replacement loads.
- Reconnecting or switching browser tabs restores the selected device viewport, capture density,
  touch and user agent before accepting new frames.
- Actual video and JPEG dimensions must match the selected capture resolution before a frame is accepted.
  The fallback captures the complete visible viewport, preserves scroll position, and accounts
  for device pixel ratio and capture scale so inputs still use the original layout coordinates.
- The last decoded frame stays visible while its replacement loads, with native image fading
  disabled. Initial human admission and agent commands use the painted frame;
  admitted human input retains its qualified geometry while pixels catch up.
  Obsolete image callbacks cannot replace the displayed frame.
- Status row: session state, viewer count, controller, and lease expiry.
- Returning after viewer expiry reattaches viewing once automatically while preserving the
  page. Expired control is cleared; take control again to send input. Expected expiry is not
  shown as an action failure; a failed reattachment still offers manual retry.
- Clicking a link or submitting a form may navigate before its input reply arrives. A completed
  input returns the new viewing state without a false failure or repeating the action.
  Replaced controls, targets and uncertain sends remain rejected.
- A document change during metadata reads discards both partial observations and
  permits one fresh read on the same attachment within the original timeout.
  Repeated changes, failed reads and replacement attachments remain errors;
  browser input is never replayed to obtain metadata.
- Agent stale-frame errors identify initial admission or a context change during admitted
  input. Known receipt age is bounded to 60 seconds and uses its original clock; missing
  receipts report missing-or-revoked without inventing an age. These diagnostics contain
  no page content or authority identifiers and do not authorize replay. Initial frame
  admission still expires after five seconds.
- Human control: **Take control**, **Release**, and **Take over** for explicit handoff. Agent MCP
  calls have no forced-takeover operation.
- With control, mouse movement forwards real hover effects and standard browser cursor changes.
  Wheel scrolling stays inside the browser canvas; held drags update before release. Leaving the
  canvas clears remote hover, while dragging beyond its edges still releases the held button.
- Hidden Linux browsers are headless by default. Opting in to a private virtual display
  (see Optional Linux desktop hover) supplies native desktop pointer/hover capabilities,
  including after switching back from phone mode.
- Native touch forwards active fingers continuously, including pan and pinch on desktop and mobile
  presets. Physical mouse buttons and double clicks retain their natural actions; touch never
  changes into a synthetic mouse gesture.
  Losing control, changing page or resizing cancels held input; old contacts must lift before a
  fresh touch can target the replacement page. No uncertain input is replayed after a failure.
- Desktop viewports show native scrollbars. Dragging a scrollbar thumb scrolls the page
  continuously before release. Wheel scrolling and touch panning remain available;
  mobile emulation retains its normal mobile scrollbar behavior.
- Click the controlled canvas to type directly on desktop and web. Shortcuts, repeat,
  modifier clicks and committed composition text are forwarded; other Paseo inputs stay local.
- The address-bar Browser menu contains a Send keys submenu and reconnect actions. On desktop,
  keys open beside the menu; on compact screens, Back returns to the parent menu. Extra keys
  are no longer shown below the canvas or in a separate dialog.
- On native phones, the toolbar Pencil button labelled Compose text is the primary way to
  open an explicit local draft. Compose text in the Browser menu is the alternative.
  On compact web layouts, Compose text is available in that menu. Text is inserted once into
  the focused page field when you choose Done. Native phones have no live software-keyboard
  relay; compact web also keeps canvas typing. Extra keys remain available in Send keys.
- Local plain-text paste is forwarded; remote copy/cut are not synchronized to the local clipboard.
- The address-bar mobile toggle changes shared emulation while preserving the current display
  dimensions and capture density. Choose a resolution explicitly to change the display.
  Your device default applies the first time you take control, never while observing, and
  also preserves the current display. Narrow desktop layouts do not count as phones.
- The mobile address field keeps a full text line with compact padding. Read-only addresses
  stay legible while observing; taking control is still required to edit or navigate.
- Mode changes preserve the current page and unsaved fields. Sites that select layouts only
  at page load may need an explicit Reload. There are no click, swipe or scroll mode controls.

## Security boundary

- Paseo plugins are trusted, unsandboxed code. The plugin server, detached supervisor,
  `agent-browser`, Chromium, and other processes running as the daemon OS user share one trust
  boundary and can reach that user's files, processes, credentials, and network.
- Supervisor IPC uses a user-private Unix socket on Linux and macOS or an installation-specific
  named pipe on Windows, plus a token file under Paseo's user data root for every connection. On
  Windows, file privacy relies on the ACL inherited from `PASEO_HOME`; custom locations must remain
  private to the daemon user. `agent-browser` uses loopback TCP for its command and stream services
  on Windows, so Windows support assumes a trusted single-user host; these services are not an
  isolation boundary between local OS users.
- `agent-browser` IPC metadata and workspace profile directories are owner-only on POSIX systems.
  The plugin rejects a non-loopback CDP endpoint.
- Viewer and control tokens coordinate clients already paired to the same Paseo daemon. Plugin RPC
  callbacks expose no authenticated caller identity, so these human-viewer tokens are a workflow
  safeguard, not an authorization boundary. The stdio MCP adapter separately uses an
  opaque, workspace-bound credential.
- The bundled trusted video helper has tabCapture/debugger access to capture the exact workspace
  tab. It exposes no content scripts, site messages, network host permissions or web-accessible
  resources. User-supplied extensions and page media permissions remain unavailable.
- Downloads, uploads, clipboard synchronization, native passkeys and platform authenticators
  are not exposed by this plugin.
- Browser navigation uses the daemon OS user's network access, including local development servers.
  It is therefore a trusted-agent capability; this plugin deliberately does not apply a blanket
  loopback or RFC1918 navigation ban.

## Develop

Follow the repository's `AGENTS.md`. Runtime verification must use an isolated
Paseo home, never the default daemon, active plugin installation, or signed-in
profile. Run dependency installation from the monorepo root, then the following
checks from `paseo-shared-browser`:

```bash
bun install --frozen-lockfile
bun run typecheck
bun run check
bun run test:unit
```

The `test:tabs` native check requires explicit
`PASEO_SHARED_BROWSER_AGENT_BROWSER_BINARY` and
`PASEO_SHARED_BROWSER_CHROMIUM_EXECUTABLE` paths. It creates and cleans up its own
temporary Paseo home and browser profile.

`node scripts/test-image-capture-mounted.mjs --tooling-root /path/to/test-workspace`
opt-in checks the real React/React Query image scheduling and viewing recovery hooks
in JSDOM. The tooling workspace must already provide compatible React, react-dom,
jsdom, React Query and esbuild. The plugin intentionally does not add these DOM test
dependencies or install missing packages. Omitting `--tooling-root` uses this
checkout if its dependencies include them. The command owns and removes temporary
hook bundles; it never launches or accesses a browser/runtime or profile.
For reproducible mounted checks, create a disposable tooling workspace with
React and react-dom 19.1.0 (matching this repository's React version), jsdom
30.1.1, React Query 5.102.3 and esbuild 0.28.2. jsdom requires Node 24.15 or
newer on the supported Node 24 line. These are test-only dependencies, not
plugin runtime dependencies. For example:

```bash
npm install --prefix /tmp/shared-browser-dom-tools --ignore-scripts --no-save \
  react@19.1.0 react-dom@19.1.0 jsdom@30.1.1 \
  @tanstack/react-query@5.102.3 esbuild@0.28.2
node scripts/test-image-capture-mounted.mjs --tooling-root /tmp/shared-browser-dom-tools
node scripts/test-panel-video-mounted.mjs --tooling-root /tmp/shared-browser-dom-tools --fixture settlement
```

The panel fixture also accepts `handoff`, `rapid`, `continuous` and `admission`.
Run each variant for changes to media handoff or input policy. The `settlement`
fixture checks late replies across viewer and controller replacement. `compose-text`
renders the native compose toolbar action, verifies the shared menu flow and checks
that web omits the action with `--platform android` and `--platform web`. Delete
the tooling directory when done.

Use the same command with `--fixture density` for six mounted controller/density
menu regressions, including observer bounds, same-workspace token replacement,
unmount and no retry after an uncertain write.

Prepare runtime assets with an explicit temporary `PASEO_HOME` before either
browser gate. Keep that directory outside the default Paseo home. For example,
on POSIX systems:

```bash
export PASEO_HOME="$(mktemp -d -t shared-browser-verification-XXXXXX)"
bun run prepare:runtime
bun run test:smoke
bun run test:video
```

Remove the temporary directory after verification. On Windows, use a new
explicit temporary directory in `$env:PASEO_HOME` instead. Tests manage their
own browser teardown; do not run daemon lifecycle commands against the default
host to recover a test failure.

`bun run test:smoke` launches the configured real Chromium runtime and exercises two viewers,
control handoff, reconnect, stale-frame rejection, viewport changes, device emulation, profile
persistence, and archive teardown.

`bun run test:video` is an optional real video gate. It opts its own runtime into encoded video
and reads prepared Chromium/CLI assets,
then creates its own temporary Paseo home, browser profile, Unix socket and local fixture pages.
It checks the production video decoder and canvas at 1280x800, sharp Pixel and 2560x2560,
including all four corner markers. It never uses the live browser. This gate requires usable
WebCodecs/tab capture and the local runtime assets; it is separate from unit tests.
Linux CI requires Xvfb and runs this video gate without skipping unsupported
capture. macOS and Windows run the image/browser smoke; their native video
hardware and remote-network performance require separate qualification. CI also
runs the actual Paseo compiler on both plugin entries.

Release Please maintains the version, changelog, component tag, and GitHub release from
Conventional Commits in the monorepo.

Both the Paseo daemon and app must satisfy `>=0.13.0`. Encoded video is opt-in on the daemon and
requires WebCodecs in a web client; JPEG is always available. The client surface uses React
Native primitives and works in desktop, web, iOS, and Android Paseo clients.

Every independent press (mouse down or first touch contact) carries the decoded frame
receipt that was visible when it was made. Receipts last five seconds and are spent by
acknowledged input, so a stalled or superseded presentation cannot admit a later click;
held drags, releases and keys continue on their channel. A wheel capture can finish decoding
after input revoked its frame token. The server
returns a known non-admission receipt before creating a new channel; the canvas waits
for another decoded frame before admitting that still-unsent gesture. Recovery allows
up to three admission attempts within one four-second decoded-frame wait budget.
Published input, unknown outcomes, expired leases, and replaced contexts are never retried.


## Maintainer references

[Streaming design](STREAMING_DESIGN.md) documents media ownership, resource
bounds, input admission and recovery. [Remote-control research](REMOTE_BROWSER_RESEARCH.md)
records primary-source comparisons and the trade-offs behind continuous human
input. These describe the implementation's guarantees, not a promise of a
particular frame rate or remote-network latency.


## Optional Linux desktop hover

Hidden browsers are headless by default. To expose desktop pointer and hover
behavior on Linux, opt in by setting `PASEO_SHARED_BROWSER_XVFB=1` (exactly `1`;
any other value stays headless) in the environment of the Shared Browser
supervisor process. The supervisor is a detached process that inherits the
daemon environment when it is spawned, so changing the variable affects it only
after that supervisor process restarts. Within a running supervisor the variable
is read each time a workspace browser runtime is created; existing runtimes keep
their mode. A trusted embedding can pass `virtualDisplay: true | false` to
`createRuntimeOwner`; an explicit `false` overrides the variable.

When opted in and `/usr/bin/Xvfb` exists, each hidden Linux browser uses its own
private, authenticated display. No visible window opens and no TCP or pathname
listener is created. The display is stopped with its browser. Headed mode and
non-Linux platforms are unchanged. The plugin never installs Xvfb or changes host
display settings.

If the display cannot start, the browser falls back to headless and the viewer
shows a short notice (for example "Private display unavailable: Xvfb was not
found."). The notice never contains paths or credentials. If an opted-in display
dies while running, requests fail and the viewer shows an error; use **Reconnect
viewer** to replace the browser. Reconnect discards the old runtime and starts a
new one, so the page reloads from its initial URL, and old viewer, control and
input attachments are rejected. Nothing is replayed automatically.

Known limitation: if the supervisor is killed with SIGKILL it cannot stop its
child, so an orphaned Xvfb process and its private authority directory under the
temporary directory can remain until removed manually.
