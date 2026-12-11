import {
  type PluginHostProps,
  type PluginScreenProps,
  type PluginTimelineItemProps,
  useAgent,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import { type OmpMcpAuthorizationTimeline, ompMcpAuthorizationTimelineSchema } from "../shared/mcp";
import { openOmpExternalUrl } from "./external-url";

export const OMP_MCP_BROWSER_SCREEN_ID = "mcp-browser";

/** What the browser screen opens: the URL, in this workspace, on this host, once per request. */
export interface OmpMcpBrowserRequest {
  url: string;
  workspaceId: string;
  serverId: string;
  request: string;
}

function useAuthorizationStyles({ theme, layout }: Pick<PluginHostProps, "theme" | "layout">) {
  return useMemo(
    () => ({
      card: {
        gap: layout.compact ? 10 : 12,
        padding: layout.compact ? 12 : 14,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 10,
        backgroundColor: theme.colors.surface1,
      },
      header: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      title: { color: theme.colors.foreground, fontSize: 14, fontWeight: "700" as const },
      text: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 18 },
      url: { color: theme.colors.accent, fontSize: 12, lineHeight: 17 },
      buttonRow: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 },
      button: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        alignSelf: "flex-start" as const,
        gap: 7,
        paddingHorizontal: 12,
        paddingVertical: 9,
        borderRadius: 8,
        backgroundColor: theme.colors.accent,
      },
      buttonSecondary: {
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface2,
      },
      buttonPressed: { opacity: 0.78 },
      buttonDisabled: { opacity: 0.55 },
      buttonText: {
        color: theme.colors.accentForeground,
        fontSize: 13,
        fontWeight: "600" as const,
      },
      buttonTextSecondary: { color: theme.colors.foreground },
      success: { color: theme.colors.statusSuccess, fontSize: 12 },
      error: { color: theme.colors.statusDanger, fontSize: 12 },
    }),
    [layout.compact, theme],
  );
}

type AuthorizationStyles = ReturnType<typeof useAuthorizationStyles>;

function OpenOnDeviceButton({
  url,
  styles,
  theme,
  onError,
}: {
  url: string;
  styles: AuthorizationStyles;
  theme: PluginHostProps["theme"];
  onError(message: string | null): void;
}) {
  const [opening, setOpening] = useState(false);
  async function open(): Promise<void> {
    setOpening(true);
    onError(null);
    try {
      await openOmpExternalUrl(url);
    } catch {
      onError("Could not open the authorization URL. Copy the URL below into a browser.");
    } finally {
      setOpening(false);
    }
  }
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel="Open MCP authorization on this device"
      disabled={opening}
      onPress={() => void open()}
      style={({ pressed }) => [
        styles.button,
        styles.buttonSecondary,
        pressed ? styles.buttonPressed : null,
        opening ? styles.buttonDisabled : null,
      ]}
    >
      <Icon name="ExternalLink" size={15} color={theme.colors.foreground} />
      <Text style={[styles.buttonText, styles.buttonTextSecondary]}>
        {opening ? "Opening…" : "Open on this device"}
      </Text>
    </Pressable>
  );
}

/**
 * The card for an OMP MCP OAuth login. A timeline item cannot open a Paseo Browser tab itself, so
 * on web it opens {@link OmpMcpBrowserScreen}, which can on the desktop app.
 */
export function OmpMcpAuthorizationCard({
  item,
  agentId,
  host,
  theme,
  layout,
  openPaseoBrowser,
}: PluginTimelineItemProps<OmpMcpAuthorizationTimeline> & {
  openPaseoBrowser(request: OmpMcpBrowserRequest): void;
}) {
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  const [error, setError] = useState<string | null>(null);
  const styles = useAuthorizationStyles({ theme, layout });
  const { url, instructions } = item.data;
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Icon name="KeyRound" size={16} color={theme.colors.accent} />
        <Text style={styles.title}>OMP MCP authorization</Text>
      </View>
      {instructions ? <Text style={styles.text}>{instructions}</Text> : null}
      <View style={styles.buttonRow}>
        {layout.platform === "web" && workspaceId ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open MCP authorization in Paseo Browser"
            onPress={() =>
              openPaseoBrowser({
                url,
                workspaceId,
                serverId: host.id,
                request: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
              })
            }
            style={({ pressed }) => [styles.button, pressed ? styles.buttonPressed : null]}
          >
            <Icon name="PanelsTopLeft" size={15} color={theme.colors.accentForeground} />
            <Text style={styles.buttonText}>Open in Paseo Browser</Text>
          </Pressable>
        ) : null}
        <OpenOnDeviceButton url={url} styles={styles} theme={theme} onError={setError} />
      </View>
      <Text selectable style={styles.url}>
        {url}
      </Text>
      <Text style={styles.text}>
        Paseo Browser opens the authorization in this workspace in the Paseo desktop app. Its
        localhost callback reaches OMP only on the machine running the Paseo daemon. Anywhere else,
        copy the final URL or authorization code and paste it into the OMP prompt in this chat.
      </Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const BrowserRequestSchema = ompMcpAuthorizationTimelineSchema.pick({ url: true }).extend({
  workspaceId: z.string().min(1).max(512),
  serverId: z.string().min(1).max(512),
  request: z.string().min(1).max(64),
});

// Requests already handed to the browser, so returning to the screen does not open another tab. A
// request is recorded only once the browser took it: a failed one is retried when the screen returns.
const openedRequests = new Set<string>();

/** Opens a card's authorization in a Paseo Browser tab of its workspace, where the app can. */
export function OmpMcpBrowserScreen({ params, navigation, theme, layout }: PluginScreenProps) {
  const styles = useAuthorizationStyles({ theme, layout });
  const parsed = BrowserRequestSchema.safeParse(params);
  const request = parsed.success ? parsed.data : undefined;
  const openBrowser = navigation?.openBrowser;
  const [opened, setOpened] = useState(() => !!request && openedRequests.has(request.request));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!request || !openBrowser || openedRequests.has(request.request)) return;
    try {
      openBrowser({
        url: request.url,
        workspaceId: request.workspaceId,
        serverId: request.serverId,
      });
      openedRequests.add(request.request);
      setOpened(true);
    } catch {
      setError("Could not open a Paseo Browser tab. Open the authorization on this device.");
    }
  }, [request?.request, request?.url, request?.workspaceId, request?.serverId, openBrowser]);

  if (!request) {
    return (
      <View style={styles.card}>
        <Text style={styles.error}>This authorization link is not valid.</Text>
      </View>
    );
  }
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Icon name="KeyRound" size={16} color={theme.colors.accent} />
        <Text style={styles.title}>OMP MCP authorization</Text>
      </View>
      {openBrowser ? null : (
        <Text style={styles.text}>
          Paseo Browser tabs open only in the Paseo desktop app. Open the authorization on this
          device instead.
        </Text>
      )}
      {opened ? (
        <Text style={styles.success}>Opened in a Paseo Browser tab for this workspace.</Text>
      ) : null}
      <View style={styles.buttonRow}>
        <OpenOnDeviceButton url={request.url} styles={styles} theme={theme} onError={setError} />
      </View>
      <Text selectable style={styles.url}>
        {request.url}
      </Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}
