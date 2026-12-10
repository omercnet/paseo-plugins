import { type PluginHostProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { type DispatchRequest, dispatchWork } from "../shared";
import { createFormStyles } from "./form-styles";
import type { RigScope } from "./rig-queries";
import { cityQueryRoot } from "./view-model";

export interface SlingDraft {
  beadId: string;
  agent: string;
  error: string | null;
}

export const EMPTY_SLING_DRAFT: SlingDraft = { beadId: "", agent: "", error: null };

/** CityOperations reads it to keep its modal open while a dispatch runs. */
export function dispatchMutationKey(queryRoot: readonly unknown[]) {
  return [...queryRoot, "dispatch"];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "An unexpected error occurred.";
}

interface SlingFormProps {
  theme: PluginHostProps["theme"];
  scope: RigScope;
  draft: SlingDraft;
  onDraftChange(draft: SlingDraft): void;
  onCancel(): void;
  onDispatched(): void;
}

/** The confirmed dispatch of one bead; the confirm press is the confirmation. */
export function SlingForm({
  theme,
  scope,
  draft,
  onDraftChange,
  onCancel,
  onDispatched,
}: SlingFormProps) {
  const styles = useMemo(() => createFormStyles(theme), [theme]);
  const toast = useToast();
  const queryClient = useQueryClient();
  const runDispatch = useRpc(dispatchWork);
  const { hostId, settings, cityName, rigName } = scope;
  const queryRoot = cityQueryRoot(hostId, settings.endpointUrl, cityName, rigName);
  const beadId = draft.beadId.trim();
  const agent = draft.agent.trim();
  const mutation = useMutation({
    mutationKey: dispatchMutationKey(queryRoot),
    mutationFn: () => {
      const request = {
        kind: "bead",
        confirmed: true,
        target: { cityName, rigName, agent },
        beadId,
        reassign: false,
        owned: false,
        force: false,
        noFormula: false,
        noConvoy: false,
        merge: "direct",
      } satisfies DispatchRequest;
      return runDispatch({ request });
    },
    onSuccess: (result) => {
      toast.show(`Dispatched ${result.beadId ?? "work"} to ${result.target}.`, {
        variant: "success",
      });
      onDispatched();
    },
    onError: (error) => toast.error(errorMessage(error)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryRoot }),
  });
  const blocked = !settings.mutationsEnabled || mutation.isPending || !beadId || !agent;

  return (
    <View style={styles.modalBody}>
      <Text style={styles.modalCopy}>
        Dispatch one bead to a generic Gas City agent role in {cityName}
        {rigName ? ` / ${rigName}` : ""}.
      </Text>
      {!settings.mutationsEnabled ? (
        <View accessibilityRole="alert" style={styles.lockedNotice}>
          <Icon name="Lock" size={15} color={theme.colors.statusWarning} />
          <Text style={styles.lockedText}>
            Observe-only mode. Enable mutations in persisted Gas City settings to dispatch work.
          </Text>
        </View>
      ) : null}
      {draft.error ? (
        <Text accessibilityRole="alert" style={styles.errorText}>
          {draft.error}
        </Text>
      ) : null}
      <View style={styles.field}>
        <Text style={styles.fieldLabel}>Bead ID</Text>
        <TextInput
          accessibilityLabel="Gas City bead ID"
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={(value) => onDraftChange({ ...draft, beadId: value, error: null })}
          placeholder="gc-123"
          placeholderTextColor={theme.colors.foregroundMuted}
          value={draft.beadId}
          style={styles.textInput}
        />
      </View>
      <View style={styles.field}>
        <Text style={styles.fieldLabel}>Agent role</Text>
        <TextInput
          accessibilityLabel="Gas City agent role"
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={(value) => onDraftChange({ ...draft, agent: value, error: null })}
          placeholder="city/role"
          placeholderTextColor={theme.colors.foregroundMuted}
          value={draft.agent}
          style={styles.textInput}
        />
      </View>
      <View style={styles.modalActions}>
        <Pressable
          accessibilityRole="button"
          disabled={mutation.isPending}
          onPress={onCancel}
          style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
        >
          <Text style={styles.secondaryButtonText}>Cancel</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Confirm Gas City dispatch"
          disabled={blocked}
          onPress={() => mutation.mutate()}
          style={({ pressed }) => [
            styles.primaryButton,
            pressed && styles.pressed,
            blocked && styles.disabled,
          ]}
        >
          <Text style={styles.primaryButtonText}>
            {mutation.isPending ? "Dispatching…" : "Confirm dispatch"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
