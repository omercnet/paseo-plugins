import { ScrollView } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { View } from "react-native";

/** Popovers get a raw bounded canvas: the body supplies its own padding and scrolling. */
export function PopoverFrame({ compact, children }: { compact: boolean; children: ReactNode }) {
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: compact ? 12 : 14 }}>
        {children}
      </ScrollView>
    </View>
  );
}
