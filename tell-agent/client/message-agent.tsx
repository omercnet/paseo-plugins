import {
  type PluginAgentPanelProps,
  type PluginClientContext,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
  type PluginHostProps,
  useAgent,
  usePaseo,
} from "@getpaseo/plugin/client";
import {
  AgentChat,
  ComposerPill,
  Icon,
  ScrollView,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ComponentRef, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import {
  AGENT_PAGE_LIMIT,
  type AgentEntry,
  loadAgents,
  MAX_AGENT_PAGES,
  placement,
  stateLabel,
  title,
} from "./agents";
import { deliveryNote, messageTargets, sendTell } from "./messaging";
import { handleTellCommand, TELL_PANEL_ID } from "./tell-command";

const VISIBLE_TARGETS = 8;

function useTargets(hostId: string) {
  const paseo = usePaseo();
  return useQuery({
    queryKey: ["tell-agent", "message-targets", hostId],
    queryFn: () => loadAgents(paseo),
  });
}

type MessageAgentFormProps = Pick<PluginHostProps, "theme" | "host"> & {
  sourceAgentId: string;
  targetId: string | null;
  setTargetId(targetId: string | null): void;
  close?: () => void;
};

function MessageAgentForm({
  sourceAgentId,
  theme,
  host,
  targetId,
  setTargetId,
  close,
}: MessageAgentFormProps) {
  const paseo = usePaseo();
  const toast = useToast();
  const sourceStatus = useAgent(sourceAgentId, (agent) => agent.status);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const messageInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const directory = useTargets(host.id);
  const entries = directory.data?.entries ?? [];
  const target = targetId ? entries.find((entry) => entry.agent.id === targetId) : undefined;
  const matchingTargets = useMemo(
    () => messageTargets(entries, sourceAgentId, query),
    [entries, query, sourceAgentId],
  );
  const visibleTargets = matchingTargets.slice(0, VISIBLE_TARGETS);
  useEffect(() => {
    if (!targetId) return;
    const focusTimer = setTimeout(() => messageInputRef.current?.focus(), 0);
    return () => clearTimeout(focusTimer);
  }, [targetId]);
  const send = useMutation({
    mutationFn: async ({ entry, text }: { entry: AgentEntry; text: string }) => {
      await sendTell(paseo, sourceAgentId, entry, text);
      return entry;
    },
    onSuccess(entry) {
      toast.show(deliveryNote(title(entry), sourceStatus), { variant: "success" });
      if (close) close();
      else setMessage("");
    },
  });
  const styles = useMemo(
    () => ({
      root: { flex: 1, minHeight: 0 },
      scroll: { flex: 1 },
      body: { gap: 12, padding: 16 },
      heading: { color: theme.colors.foreground, fontSize: 18, fontWeight: "600" as const },
      detail: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 18 },
      error: { color: theme.colors.statusDanger, fontSize: 13, lineHeight: 18 },
      warning: { color: theme.colors.statusWarning, fontSize: 13, lineHeight: 18 },
      input: {
        minHeight: 38,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface1,
      },
      message: {
        minHeight: 92,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface1,
        textAlignVertical: "top" as const,
      },
      results: { gap: 6 },
      row: {
        minHeight: 48,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 9,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
      },
      rowSelected: {
        borderColor: theme.colors.accent,
        backgroundColor: theme.colors.surface2,
      },
      rowText: { flex: 1, minWidth: 0, gap: 2 },
      rowTitle: { color: theme.colors.foreground, fontWeight: "600" as const, fontSize: 13 },
      rowDetail: { color: theme.colors.foregroundMuted, fontSize: 12 },
      state: { color: theme.colors.foregroundMuted, fontSize: 11 },
      actions: {
        flexDirection: "row" as const,
        justifyContent: "flex-end" as const,
        gap: 8,
        padding: 12,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
      },
      button: {
        minHeight: 36,
        justifyContent: "center" as const,
        paddingHorizontal: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      primary: { borderColor: theme.colors.accent, backgroundColor: theme.colors.accent },
      buttonText: { color: theme.colors.foreground, fontWeight: "600" as const },
      primaryText: { color: theme.colors.accentForeground, fontWeight: "600" as const },
      disabled: { opacity: 0.4 },
    }),
    [theme],
  );
  const canSend = Boolean(target && message.trim()) && !send.isPending;

  return (
    <View style={styles.root}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.heading}>Tell another agent</Text>
        <Text style={styles.detail}>
          Search active sessions on {host.label}. Your current agent receives the instruction and
          can add context before contacting the selected agent.
        </Text>
        <TextInput
          accessibilityLabel="Search message targets"
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setQuery}
          placeholder="Search agent, workspace, project, or model"
          placeholderTextColor={theme.colors.foregroundMuted}
          value={query}
          style={styles.input}
        />
        {directory.isPending ? <Text style={styles.detail}>Loading agents…</Text> : null}
        {directory.error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {directory.error.message}
          </Text>
        ) : null}
        {!directory.isPending && !directory.error ? (
          <View style={styles.results}>
            {visibleTargets.map((entry) => {
              const selected = entry.agent.id === targetId;
              return (
                <Pressable
                  key={entry.agent.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Select ${title(entry)} in ${placement(entry)}`}
                  accessibilityState={{ selected }}
                  onPress={() => setTargetId(entry.agent.id)}
                  style={({ pressed }) => [
                    styles.row,
                    selected && styles.rowSelected,
                    pressed && styles.disabled,
                  ]}
                >
                  <Icon
                    name={selected ? "CircleCheck" : "MessageSquareMore"}
                    size={16}
                    color={selected ? theme.colors.accent : theme.colors.foregroundMuted}
                  />
                  <View style={styles.rowText}>
                    <Text numberOfLines={1} style={styles.rowTitle}>
                      {title(entry)}
                    </Text>
                    <Text numberOfLines={1} style={styles.rowDetail}>
                      {placement(entry)}
                    </Text>
                  </View>
                  <Text style={styles.state}>{stateLabel(entry.agent)}</Text>
                </Pressable>
              );
            })}
            {matchingTargets.length === 0 ? (
              <Text style={styles.detail}>No active agents match this search.</Text>
            ) : null}
            {matchingTargets.length > VISIBLE_TARGETS ? (
              <Text style={styles.detail}>
                Showing {VISIBLE_TARGETS} of {matchingTargets.length}. Refine the search to narrow
                it.
              </Text>
            ) : null}
            {directory.data?.truncated ? (
              <Text style={styles.warning}>
                Only the first {AGENT_PAGE_LIMIT * MAX_AGENT_PAGES} agents were searched.
              </Text>
            ) : null}
          </View>
        ) : null}
        {target ? (
          <TextInput
            ref={messageInputRef}
            accessibilityLabel={`Instruction for ${title(target)}`}
            multiline
            onChangeText={setMessage}
            placeholder="What should your current agent tell this agent?"
            placeholderTextColor={theme.colors.foregroundMuted}
            value={message}
            style={styles.message}
          />
        ) : null}
        {send.error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {send.error.message}
          </Text>
        ) : null}
      </ScrollView>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          disabled={send.isPending}
          onPress={() => {
            if (close) close();
            else {
              setTargetId(null);
              setMessage("");
            }
          }}
          style={({ pressed }) => [styles.button, pressed && styles.disabled]}
        >
          <Text style={styles.buttonText}>{close ? "Cancel" : "Clear"}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            target ? `Ask current agent to tell ${title(target)}` : "Select a target agent"
          }
          disabled={!canSend}
          onPress={() => {
            if (target && message.trim()) send.mutate({ entry: target, text: message });
          }}
          style={({ pressed }) => [
            styles.button,
            styles.primary,
            (!canSend || pressed) && styles.disabled,
          ]}
        >
          <Text style={styles.primaryText}>
            {send.isPending ? "Sending…" : "Ask current agent"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function MessageAgentPopover({ agentId, theme, host, close }: PluginComposerPillPopoverProps) {
  const [targetId, setTargetId] = useState<string | null>(null);
  return (
    <MessageAgentForm
      sourceAgentId={agentId}
      theme={theme}
      host={host}
      targetId={targetId}
      setTargetId={setTargetId}
      close={close}
    />
  );
}

function TellAgentPill({ openPopover }: PluginComposerPillItemProps) {
  return (
    <ComposerPill
      icon="MessagesSquare"
      label="Tell agent"
      title="Message another agent"
      onPress={() => openPopover(MessageAgentPopover)}
    />
  );
}

const panelParams = z.object({ target: z.string().optional() });

function TellAgentPanel({
  theme,
  host,
  params,
  revision,
  tab,
}: PluginAgentPanelProps<z.output<typeof panelParams>>) {
  const [targetId, setTargetId] = useState(params.target ?? null);
  // `revision` bumps when the same tab is opened again, so a repeat open restores its target.
  useEffect(() => setTargetId(params.target ?? null), [params.target, revision]);
  const entries = useTargets(host.id).data?.entries;
  const targetTitle = useMemo(() => {
    const entry = entries?.find((item) => item.agent.id === targetId);
    return entry ? title(entry) : null;
  }, [entries, targetId]);
  const { setTitle } = tab;
  useEffect(() => setTitle(targetTitle ? `Tell ${targetTitle}` : null), [setTitle, targetTitle]);
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <MessageAgentForm
        sourceAgentId={params.agentId}
        theme={theme}
        host={host}
        targetId={targetId}
        setTargetId={setTargetId}
      />
      {targetId ? (
        <View
          style={{ flex: 1, minHeight: 200, borderTopWidth: 1, borderColor: theme.colors.border }}
        >
          <AgentChat agentId={targetId} composer={false} />
        </View>
      ) : null}
    </View>
  );
}

export function contributeAgentMessaging(client: PluginClientContext) {
  const cleanups = [
    client.addAgentPanel({
      id: TELL_PANEL_ID,
      title: "Tell agent",
      icon: "MessagesSquare",
      locations: ["workspace", "explorer"],
      params: panelParams,
      identity: ({ agentId, target }) => `${agentId}:${target ?? ""}`,
      Component: TellAgentPanel,
    }),
    client.addComposerPillItem({
      id: "message-agent",
      title: "Tell agent",
      Component: TellAgentPill,
    }),
    client.addAction({
      id: "open",
      title: "Tell another agent",
      icon: "MessagesSquare",
      context: "agent",
      run({ agent, workspaceLayout }) {
        workspaceLayout.open({ panelId: TELL_PANEL_ID, params: { agentId: agent.id } });
      },
    }),
    client.addKeybinding({ action: "open", combo: "Mod+Shift+M" }),
    client.addCommandCenterItem({ id: "open", action: "open", keywords: ["tell", "message"] }),
    client.addSlashCommand({
      name: "tell",
      description: "Open the agent picker or message another session",
      argumentHint: "[--interrupt] [--open] [agent or workspace :: message]",
      context: "agent",
      onSubmit: handleTellCommand,
    }),
  ];
  return () => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  };
}
