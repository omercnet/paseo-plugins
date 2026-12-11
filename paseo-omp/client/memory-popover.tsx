import { type PluginComposerPillPopoverProps, useAgent, useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Text, View } from "react-native";
import { listOmpMemory } from "../shared/memory";
import { storeLabel } from "../shared/omp-store";
import { ompStoreKey, useOmpProviderLookup } from "./omp-store-state";
import { PopoverFrame } from "./popover-frame";

const MEMORY_POLL_MS = 15_000;
const PREVIEW_LIMIT = 20;

export function MemoryPopover(props: PluginComposerPillPopoverProps) {
  return (
    <PopoverFrame compact={props.layout.compact}>
      <MemoryBody {...props} />
    </PopoverFrame>
  );
}

function MemoryBody({ theme, layout, agentId }: PluginComposerPillPopoverProps) {
  const agent = useAgent(agentId, ({ cwd, provider }) => ({ cwd, provider }));
  const cwd = agent?.cwd ?? "";
  // Memory is shown for every agent, but which store it reads depends on the provider: a derived
  // `omp-<profile>` agent reads its profile's store. Until the provider list has loaded, such an
  // agent looks like a non-OMP one, so wait rather than briefly show the default store's facts.
  const { omp, status: providers } = useOmpProviderLookup(agent?.provider);
  const store = omp?.store;
  const loadMemory = useRpc(listOmpMemory);
  const memory = useQuery({
    queryKey: ["paseo-omp", "memory", ompStoreKey(store), cwd],
    queryFn: () => loadMemory({ cwd, store }),
    enabled: cwd.length > 0 && providers === "success",
    refetchInterval: MEMORY_POLL_MS,
  });
  const styles = useMemo(
    () => ({
      root: { gap: layout.compact ? 8 : 10, minWidth: layout.compact ? undefined : 260 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
      error: { color: theme.colors.statusDanger, fontSize: 13 },
      header: { flexDirection: "row" as const, justifyContent: "space-between" as const, gap: 12 },
      title: { color: theme.colors.foreground, fontSize: 14, fontWeight: "700" as const },
      card: {
        gap: 4,
        padding: layout.compact ? 9 : 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 9,
        backgroundColor: theme.colors.surface1,
      },
      fact: { color: theme.colors.foreground, fontSize: 13 },
      detail: { color: theme.colors.foregroundMuted, fontSize: 11 },
    }),
    [layout.compact, theme],
  );

  const facts = memory.data?.facts ?? [];
  const loading = providers === "pending" || memory.isLoading;
  const failed = providers === "error" || memory.error;

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.title}>Local Mnemopi · {storeLabel(store)}</Text>
        <Text style={styles.muted}>{facts.length} facts</Text>
      </View>
      <Text style={styles.muted}>Shows local facts only.</Text>
      {loading ? <Text style={styles.muted}>Loading local Mnemopi facts…</Text> : null}
      {failed ? <Text style={styles.error}>Could not read local Mnemopi facts.</Text> : null}
      {!loading && !failed && facts.length === 0 ? (
        <Text style={styles.muted}>No local Mnemopi facts for this workspace.</Text>
      ) : null}
      {!loading && !failed && memory.data?.bank ? (
        <Text style={styles.muted}>{memory.data.bank}</Text>
      ) : null}
      {facts.slice(0, PREVIEW_LIMIT).map((fact) => (
        <View key={fact.id} style={styles.card}>
          <Text style={styles.fact}>{`${fact.subject} ${fact.predicate} ${fact.object}`}</Text>
          <Text style={styles.detail}>
            {`${Math.round(fact.confidence * 100)}% confidence${fact.timestamp ? ` · ${fact.timestamp}` : ""}`}
          </Text>
        </View>
      ))}
      {facts.length > PREVIEW_LIMIT ? (
        <Text style={styles.muted}>{`Showing ${PREVIEW_LIMIT} of ${facts.length}`}</Text>
      ) : null}
    </View>
  );
}
