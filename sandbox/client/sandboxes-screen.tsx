import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import {
  Modal,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Text } from "react-native";
import type { Sandbox } from "../shared/sandbox";
import { DETAIL_SCREEN_ID, useCredentials, useSandboxActions, useSandboxes } from "./queries";
import {
  describeSandbox,
  hasModelCredential,
  needsRestart,
  projectLocation,
  repositoryName,
} from "./view-model";

type Navigation = PluginScreenProps["navigation"];

interface SandboxCardProps {
  hostId: string;
  theme: PluginTheme;
  sandbox: Sandbox;
  navigation: Navigation;
  /** Absent on the sandbox's own screen. */
  openDetails?: () => void;
}

export function SandboxCard({ hostId, theme, sandbox, navigation, openDetails }: SandboxCardProps) {
  const actions = useSandboxActions(hostId);
  const [confirming, setConfirming] = useState(false);
  const running = sandbox.runtime === "running";
  const failure = [actions.start, actions.stop, actions.remove].find((action) => action.error);
  const toggle = running ? actions.stop : actions.start;
  const toggleLabel = running ? "Stop" : "Start";
  const project = projectLocation(sandbox);
  return (
    <SettingsSection title={sandbox.name}>
      <SettingsCard>
        <SettingsRow
          label={sandbox.repoUrl ?? "Sandbox"}
          hint={describeSandbox(sandbox)}
          error={failure?.error?.message}
        />
        {project && navigation ? (
          <SettingsAction
            label="Open project"
            hint="Its workspace on the sandbox host"
            actionLabel="Open"
            onPress={() => navigation.openWorkspace(project)}
          />
        ) : null}
        {needsRestart(sandbox) ? (
          <SettingsAction
            label="Restart"
            hint="Applies saved credentials and reconnects the host. The project data is kept."
            actionLabel={actions.start.isPending ? "Restarting..." : "Restart"}
            disabled={Boolean(sandbox.busy) || actions.start.isPending}
            onPress={() => actions.start.mutate({ id: sandbox.id })}
          />
        ) : null}
        <SettingsAction
          label={toggleLabel}
          hint={running ? "Keeps the project data" : "Starts the sandbox and registers it"}
          actionLabel={toggle.isPending ? `${toggleLabel}...` : toggleLabel}
          disabled={Boolean(sandbox.busy) || toggle.isPending}
          onPress={() => toggle.mutate({ id: sandbox.id })}
        />
        {openDetails ? (
          <SettingsAction
            label="Details"
            hint="Limits, activity and the daemon log"
            actionLabel="Open"
            onPress={openDetails}
          />
        ) : null}
        <SettingsAction
          label="Remove"
          hint="Deletes the sandbox and its project data"
          actionLabel="Remove"
          disabled={Boolean(sandbox.busy)}
          onPress={() => setConfirming(true)}
        />
      </SettingsCard>
      <Modal title="Remove sandbox" open={confirming} onOpenChange={setConfirming}>
        <Modal.Content>
          <Text style={{ color: theme.colors.foregroundMuted }}>
            Remove {sandbox.name}? This deletes the container and everything stored in it, including
            the project checkout and any agent logins.
          </Text>
          {actions.remove.error ? (
            <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>
              {actions.remove.error.message}
            </Text>
          ) : null}
          <SettingsCard>
            <SettingsAction
              label="Remove sandbox"
              actionLabel={actions.remove.isPending ? "Removing..." : "Remove"}
              disabled={actions.remove.isPending}
              onPress={() =>
                actions.remove.mutate({ id: sandbox.id }, { onSuccess: () => setConfirming(false) })
              }
            />
            <SettingsAction
              label="Keep the sandbox"
              actionLabel="Cancel"
              onPress={() => {
                actions.remove.reset();
                setConfirming(false);
              }}
            />
          </SettingsCard>
        </Modal.Content>
      </Modal>
    </SettingsSection>
  );
}

const EMPTY_FORM = { project: "", name: "", cpus: "", memory: "", pids: "" };

interface CreateSandboxProps {
  hostId: string;
  sandboxes: readonly Sandbox[] | undefined;
  navigation: Navigation;
}

function CreateSandbox({ hostId, sandboxes, navigation }: CreateSandboxProps) {
  const { create } = useSandboxActions(hostId);
  const [form, setForm] = useState(EMPTY_FORM);
  // The inputs keep their own text, so a new generation remounts them empty after a create.
  const [generation, setGeneration] = useState(0);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const opening = sandboxes?.find((sandbox) => sandbox.id === openingId);

  // Takes the user to the new project once it is ready, unless they left this screen meanwhile.
  useEffect(() => {
    if (!opening) return;
    if (opening.error) {
      setOpeningId(null);
      return;
    }
    const project = opening.busy ? null : projectLocation(opening);
    if (!project) return;
    setOpeningId(null);
    navigation?.openWorkspace(project);
  }, [opening, navigation]);

  function edit(field: keyof typeof EMPTY_FORM) {
    return (text: string) => setForm((current) => ({ ...current, [field]: text }));
  }

  function submit() {
    create.mutate(
      {
        name: form.name.trim() || repositoryName(form.project),
        repoUrl: form.project.trim(),
        limits: {
          cpus: form.cpus.trim() ? Number(form.cpus) : undefined,
          memory: form.memory.trim() || undefined,
          pids: form.pids.trim() ? Number(form.pids) : undefined,
        },
      },
      {
        onSuccess: ({ id }) => {
          setForm(EMPTY_FORM);
          setGeneration((current) => current + 1);
          setOpeningId(id);
        },
      },
    );
  }
  return (
    <SettingsSection title="New sandbox">
      <SettingsCard key={generation}>
        <SettingsInput
          label="Project"
          hint="owner/repo on GitHub, or an https URL. It is cloned inside the sandbox."
          placeholder="owner/repo"
          onChangeText={edit("project")}
          error={create.error?.message}
        />
        <SettingsInput
          label="Name"
          hint="Defaults to the project name"
          onChangeText={edit("name")}
        />
        <SettingsInput
          label="CPUs"
          hint="Optional. How many cores it may use, such as 2"
          onChangeText={edit("cpus")}
        />
        <SettingsInput label="Memory" hint="Optional, such as 4g" onChangeText={edit("memory")} />
        <SettingsInput
          label="Processes"
          hint="Optional. The most processes it may run, such as 1024"
          onChangeText={edit("pids")}
        />
        <SettingsAction
          label="Create sandbox"
          hint="Runs the project's workspaces, agents and terminals in their own sandbox"
          actionLabel={create.isPending ? "Creating..." : "Create"}
          disabled={!form.project.trim() || create.isPending}
          onPress={submit}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

export interface SandboxesScreenProps extends PluginScreenProps {
  openCredentials(): void;
}

export function SandboxesScreen({
  theme,
  layout,
  host,
  navigation,
  openScreen,
  openCredentials,
}: SandboxesScreenProps) {
  const sandboxes = useSandboxes(host.id);
  const credentials = useCredentials(host.id);
  const styles = useMemo(() => createStyles(theme, layout.compact), [theme, layout.compact]);
  const runtime = sandboxes.data?.runtime;
  const missingModelCredential =
    credentials.query.data && !hasModelCredential(credentials.query.data.credentials);
  return (
    <ScrollView contentContainerStyle={styles.screen}>
      {runtime && !runtime.available ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {runtime.problem}
        </Text>
      ) : null}
      {sandboxes.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {sandboxes.error.message}
        </Text>
      ) : null}
      {sandboxes.data?.sandboxes.map((sandbox) => (
        <SandboxCard
          key={sandbox.id}
          hostId={host.id}
          theme={theme}
          sandbox={sandbox}
          navigation={navigation}
          openDetails={() =>
            openScreen({
              screenId: DETAIL_SCREEN_ID,
              params: { id: sandbox.id, name: sandbox.name },
            })
          }
        />
      ))}
      <CreateSandbox
        hostId={host.id}
        sandboxes={sandboxes.data?.sandboxes}
        navigation={navigation}
      />
      <SettingsSection title="Credentials">
        <SettingsCard>
          <SettingsAction
            label="Agent and Git credentials"
            hint={
              missingModelCredential
                ? "No model credentials are saved, so agents can only use free models"
                : "Keys and tokens that sandboxes receive when they start"
            }
            actionLabel="Open settings"
            onPress={openCredentials}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}

export function createStyles(theme: PluginTheme, compact: boolean) {
  return {
    screen: {
      padding: compact ? 16 : 24,
      gap: compact ? 16 : 20,
      backgroundColor: theme.colors.surface0,
    },
    error: { color: theme.colors.statusDanger },
    log: {
      fontFamily: "monospace",
      fontSize: 12,
      color: theme.colors.foreground,
      padding: compact ? 12 : 16,
    },
  };
}
