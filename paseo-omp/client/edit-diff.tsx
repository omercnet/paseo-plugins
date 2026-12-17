import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import type { OmpEditDiff } from "../shared/edit-diff";

function fileLabel(file: OmpEditDiff["files"][number]): string {
  if (file.from) return `${file.path} (moved from ${file.from})`;
  if (file.op === "create") return `${file.path} (new)`;
  if (file.op === "delete") return `${file.path} (deleted)`;
  return file.path;
}

const LINE_COLOR = { "+": "statusSuccess", "-": "statusDanger" } as const;

function lineColor(line: string, colors: PluginTimelineItemProps["theme"]["colors"]): string {
  const token = LINE_COLOR[line[0] as keyof typeof LINE_COLOR];
  return token ? colors[token] : colors.foregroundMuted;
}

export function OmpEditDiffCard({ item, theme }: PluginTimelineItemProps<OmpEditDiff>) {
  const { foreground, foregroundMuted, border, surface1 } = theme.colors;
  const code = { fontFamily: "monospace", fontSize: 12 } as const;
  const { files, dir, omittedFiles } = item.data;
  const total = files.length + omittedFiles;
  return (
    <View
      style={{
        gap: 8,
        padding: 10,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: border,
        backgroundColor: surface1,
      }}
    >
      <Text style={{ color: foregroundMuted, fontSize: 13 }}>
        {dir ? `Edited ${total} files in ${dir}` : `Edited ${total} files`}
      </Text>
      {files.map((file) => (
        <View key={file.path} style={{ gap: 2 }}>
          <Text style={{ color: foreground, fontSize: 13, fontWeight: "500" }} selectable>
            {fileLabel(file)}
          </Text>
          {(file.diff === "" ? [] : file.diff.split("\n")).map((line, index) => (
            <Text
              key={`${index}:${line}`}
              style={{ ...code, color: lineColor(line, theme.colors) }}
              selectable
            >
              {line === "" ? "\u2026" : line}
            </Text>
          ))}
          {file.truncated ? (
            <Text style={{ color: foregroundMuted, fontSize: 12 }}>Diff truncated</Text>
          ) : null}
        </View>
      ))}
      {omittedFiles > 0 ? (
        <Text style={{ color: foregroundMuted, fontSize: 12 }}>
          {omittedFiles === 1 ? "1 more file" : `${omittedFiles} more files`}
        </Text>
      ) : null}
    </View>
  );
}
