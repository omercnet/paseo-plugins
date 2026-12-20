import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import {
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
} from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  type DoctorReport,
  type DoctorStatusRow,
  getContextModeDoctorReport,
} from "../shared/actions";
import { CONTEXT_MODE_PROVIDERS, type ContextModeProvider } from "../shared/providers";
import {
  ActionButton,
  Card,
  type ChoiceOption,
  errorMessage,
  Pending,
  StatusPill,
  type StatusTone,
} from "./controls";
import { useMessages } from "./messages";

const PROVIDER_OPTIONS: readonly ChoiceOption<ContextModeProvider>[] = CONTEXT_MODE_PROVIDERS.map(
  ({ provider, label }) => ({ value: provider, label }),
);

const DOCTOR_TONES: Record<DoctorStatusRow["status"], StatusTone> = {
  ok: "success",
  warning: "warning",
  error: "danger",
};

interface DiagnosticsSectionProps {
  theme: PluginTheme;
}

export function DiagnosticsSection({ theme }: DiagnosticsSectionProps) {
  const { t } = useMessages();
  const loadDoctor = useRpc(getContextModeDoctorReport);
  const [provider, setProvider] = useState<ContextModeProvider>("claude");
  const doctor = useMutation({
    mutationFn: (target: ContextModeProvider) => loadDoctor({ provider: target }),
  });

  function changeProvider(next: ContextModeProvider) {
    setProvider(next);
    doctor.reset();
  }

  return (
    <SettingsSection title={t("diagnostics.title")} info={t("diagnostics.info")}>
      <View style={{ gap: 16 }}>
        <SettingsCard>
          <SettingsSelect
            label={t("diagnostics.provider")}
            value={provider}
            options={PROVIDER_OPTIONS}
            disabled={doctor.isPending}
            onValueChange={changeProvider}
          />
          <SettingsAction
            label={t("diagnostics.doctor")}
            hint={t("diagnostics.hint")}
            actionLabel={doctor.isPending ? t("diagnostics.running") : t("diagnostics.run")}
            disabled={doctor.isPending}
            error={doctor.error ? errorMessage(doctor.error) : null}
            onPress={() => doctor.mutate(provider)}
          />
        </SettingsCard>
        {doctor.isPending ? <Pending theme={theme} label={t("diagnostics.pending")} /> : null}
        {doctor.data ? <DoctorResult report={doctor.data} theme={theme} /> : null}
      </View>
    </SettingsSection>
  );
}

interface DoctorResultProps {
  report: DoctorReport;
  theme: PluginTheme;
}

function DoctorResult({ report, theme }: DoctorResultProps) {
  const { t } = useMessages();
  const [showRaw, setShowRaw] = useState(false);
  const hasRows = report.rows.length > 0;
  const hasRawOutput = report.rawOutput.trim().length > 0;
  const rawVisible = !hasRows || showRaw;
  const mutedStyle = { color: theme.colors.foregroundMuted, fontSize: 12 };

  return (
    <Card theme={theme}>
      <View accessibilityLiveRegion="polite" style={{ gap: 12 }}>
        <Text style={mutedStyle}>{t("diagnostics.checked", { platform: report.platform })}</Text>
        {report.rows.map((row) => (
          <DoctorRow key={`${row.status}:${row.check}:${row.detail}`} row={row} theme={theme} />
        ))}
        {hasRows && hasRawOutput ? (
          <ActionButton
            theme={theme}
            variant="outline"
            expanded={showRaw}
            label={showRaw ? t("diagnostics.hide") : t("diagnostics.show")}
            onPress={() => setShowRaw((visible) => !visible)}
          />
        ) : null}
        {rawVisible ? <RawOutput output={report.rawOutput} theme={theme} /> : null}
      </View>
    </Card>
  );
}

interface DoctorRowProps {
  row: DoctorStatusRow;
  theme: PluginTheme;
}

function DoctorRow({ row, theme }: DoctorRowProps) {
  const { t } = useMessages();
  const label = t(`diagnostics.${row.status}`);
  const detailStyle = { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 };
  return (
    <View accessibilityLabel={`${row.check}: ${label}. ${row.detail}`} style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text style={{ flexShrink: 1, color: theme.colors.foreground }}>{row.check}</Text>
        <StatusPill theme={theme} label={label} tone={DOCTOR_TONES[row.status]} />
      </View>
      {row.detail ? (
        <Text selectable style={detailStyle}>
          {row.detail}
        </Text>
      ) : null}
      {row.fix ? (
        <Text selectable style={detailStyle}>
          {t("diagnostics.fix", { fix: row.fix })}
        </Text>
      ) : null}
    </View>
  );
}

interface RawOutputProps {
  output: string;
  theme: PluginTheme;
}

function RawOutput({ output, theme }: RawOutputProps) {
  const { t } = useMessages();
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500" }}>
        {t("diagnostics.raw")}
      </Text>
      <ScrollView nestedScrollEnabled style={{ maxHeight: 220 }}>
        <Text
          selectable
          style={{
            color: theme.colors.foreground,
            fontFamily: "monospace",
            fontSize: 12,
            lineHeight: 16,
          }}
        >
          {output || t("diagnostics.empty")}
        </Text>
      </ScrollView>
    </View>
  );
}
