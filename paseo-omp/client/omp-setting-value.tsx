import { TextInput } from "@getpaseo/plugin/client/ui";
import { Pressable, Switch, Text, View } from "react-native";
import { formatOmpSettingLabel, type OmpSetting } from "../shared/omp-settings";
import type { OmpConfigStyles } from "./omp-config-styles";

export type SettingDraft = { operation: "set"; value: unknown } | { operation: "reset" };

/** Says why a workspace cannot set this setting, and offers to remove a project value OMP ignores. */
export function UserOnlyNotice({
  setting,
  draft,
  disabled,
  styles,
  onReset,
}: {
  setting: OmpSetting;
  draft: SettingDraft | undefined;
  disabled: boolean;
  styles: OmpConfigStyles;
  onReset(): void;
}) {
  return (
    <View style={styles.recordList}>
      <Text style={styles.muted}>OMP reads this setting only from your own settings</Text>
      {setting.ignoredProjectValue ? (
        <>
          <Text style={styles.muted}>The value saved in this project is ignored</Text>
          {draft?.operation === "reset" ? (
            <Text style={styles.muted}>Project value is removed when changes are applied</Text>
          ) : (
            <Pressable accessibilityRole="button" disabled={disabled} onPress={onReset}>
              <Text style={styles.resetAction}>Remove project value</Text>
            </Pressable>
          )}
        </>
      ) : null}
    </View>
  );
}

export function EditableScalarValue({
  setting,
  draft,
  disabled,
  resetLabel,
  showReset,
  styles,
  onSet,
  onReset,
}: {
  setting: OmpSetting;
  draft: SettingDraft | undefined;
  disabled: boolean;
  resetLabel: string;
  showReset: boolean;
  styles: OmpConfigStyles;
  onSet(value: string | boolean): void;
  onReset(): void;
}) {
  // The only user-only scalar is a boolean, and its value is unknown when the user lookup failed.
  if (setting.userOnly) {
    return (
      <View style={styles.recordList}>
        {setting.value === undefined ? null : (
          <Switch
            accessibilityLabel={`Toggle ${formatOmpSettingLabel(setting.path)}`}
            disabled
            value={setting.value === true}
          />
        )}
        <UserOnlyNotice
          setting={setting}
          draft={draft}
          disabled={disabled}
          styles={styles}
          onReset={onReset}
        />
      </View>
    );
  }
  const value = draft?.operation === "set" ? draft.value : setting.value;
  return (
    <View style={styles.recordList}>
      {draft?.operation === "reset" ? (
        <Text style={styles.muted}>{resetLabel} when changes are applied</Text>
      ) : setting.type === "boolean" ? (
        <Switch
          accessibilityLabel={`Toggle ${formatOmpSettingLabel(setting.path)}`}
          disabled={disabled}
          value={value === true}
          onValueChange={onSet}
        />
      ) : (
        <TextInput
          accessibilityLabel={`Edit ${formatOmpSettingLabel(setting.path)}`}
          editable={!disabled}
          keyboardType={setting.type === "number" ? "numeric" : "default"}
          placeholder="Not set"
          value={value === undefined || value === null ? "" : String(value)}
          onChangeText={onSet}
          style={styles.scalarInput}
        />
      )}
      {showReset ? (
        <Pressable accessibilityRole="button" disabled={disabled} onPress={onReset}>
          <Text style={styles.resetAction}>{resetLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
