import { Text, View } from "react-native";
import type { OmpAccountResets } from "../shared/omp-accounts";
import { bankedResetDetail } from "./omp-accounts-state";
import type { OmpConfigStyles } from "./omp-config-styles";

/** Each banked reset under its login. Display only: "Use reset" spends the one OMP offers. */
export function ResetList({
  resets,
  styles,
}: {
  resets: OmpAccountResets["banked"];
  styles: OmpConfigStyles;
}) {
  return resets?.map((reset, index) => {
    const detail = bankedResetDetail(reset);
    return (
      <View key={index} style={{ gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          <Text style={[styles.rowLabel, { flexShrink: 1 }]}>
            {reset.title ?? "Untitled reset"}
          </Text>
          {reset.next ? (
            <View style={styles.chip}>
              <Text style={styles.chipText}>Offered next</Text>
            </View>
          ) : null}
        </View>
        {detail ? <Text style={styles.collectionSummary}>{detail}</Text> : null}
      </View>
    );
  });
}
