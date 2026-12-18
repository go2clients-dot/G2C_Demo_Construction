import React from "react";
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Linking,
} from "react-native";

interface InterruptionBannerProps {
  onDismiss?: () => void;
}

export const INTERRUPTION_MESSAGE =
  "Location tracking is interrupted. Your device is not currently sending GPS updates to G2C Demo Construction. Your daily movement route may be incomplete. Please enable location access to resume tracking during working hours.";

export function InterruptionBanner({ onDismiss }: InterruptionBannerProps) {
  const handleOpenSettings = async () => {
    try {
      await Linking.openSettings();
    } catch {
      // Fallback
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.icon}>⚠️</Text>
        <Text style={styles.title}>Location Tracking Interrupted</Text>
      </View>
      <Text style={styles.message}>{INTERRUPTION_MESSAGE}</Text>
      <View style={styles.actionRow}>
        <TouchableOpacity
          style={styles.settingsButton}
          onPress={handleOpenSettings}
        >
          <Text style={styles.settingsButtonText}>Open Device Settings</Text>
        </TouchableOpacity>
        {onDismiss && (
          <TouchableOpacity style={styles.dismissButton} onPress={onDismiss}>
            <Text style={styles.dismissButtonText}>Dismiss</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: "#FFFBEB",
    borderColor: "#F59E0B",
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    marginVertical: 12,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 6,
  },
  icon: {
    fontSize: 18,
    marginRight: 8,
  },
  title: {
    fontSize: 14,
    fontWeight: "700",
    color: "#92400E",
  },
  message: {
    fontSize: 12,
    lineHeight: 18,
    color: "#78350F",
    marginTop: 2,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 12,
    gap: 12,
  },
  settingsButton: {
    backgroundColor: "#2563EB",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  settingsButtonText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "700",
  },
  dismissButton: {
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  dismissButtonText: {
    color: "#78350F",
    fontSize: 12,
    fontWeight: "600",
  },
});
