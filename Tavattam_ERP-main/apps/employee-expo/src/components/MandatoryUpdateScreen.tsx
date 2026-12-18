import React from "react";
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  Linking,
  Alert,
} from "react-native";
import { VersionStatus } from "../services/versionService";

interface MandatoryUpdateScreenProps {
  versionStatus: VersionStatus;
  onRetry: () => void;
}

export const MandatoryUpdateScreen: React.FC<MandatoryUpdateScreenProps> = ({
  versionStatus,
  onRetry,
}) => {
  const handleOpenDownload = async () => {
    if (!versionStatus.apkUrl) {
      Alert.alert(
        "Update URL Unavailable",
        "The APK download link is not currently available. Please contact your administrator."
      );
      return;
    }

    try {
      const supported = await Linking.canOpenURL(versionStatus.apkUrl);
      if (supported) {
        await Linking.openURL(versionStatus.apkUrl);
      } else {
        Alert.alert(
          "Cannot Open Link",
          `Unable to open browser for: ${versionStatus.apkUrl}`
        );
      }
    } catch (err: any) {
      Alert.alert("Error Opening Download", err?.message || "Failed to launch download link");
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.card}>
        <View style={styles.iconContainer}>
          <Text style={styles.iconText}>⚠️</Text>
        </View>

        <Text style={styles.title}>Update Required</Text>
        <Text style={styles.description}>
          A new version of G2C Demo Construction is available. Please update to continue using the application.
        </Text>

        <View style={styles.versionBox}>
          <View style={styles.versionRow}>
            <Text style={styles.versionLabel}>Installed Version:</Text>
            <Text style={styles.versionValue}>
              v{versionStatus.installedVersionName} (Build {versionStatus.installedVersionCode})
            </Text>
          </View>
          <View style={styles.versionRow}>
            <Text style={styles.versionLabel}>Required Minimum:</Text>
            <Text style={[styles.versionValue, styles.requiredHighlight]}>
              Build {versionStatus.minVersionCode}
            </Text>
          </View>
          {versionStatus.latestVersionName ? (
            <View style={styles.versionRow}>
              <Text style={styles.versionLabel}>Latest Approved:</Text>
              <Text style={styles.versionValue}>
                v{versionStatus.latestVersionName} (Build {versionStatus.latestVersionCode})
              </Text>
            </View>
          ) : null}
        </View>

        {versionStatus.releaseNotes ? (
          <Text style={styles.notesText}>{versionStatus.releaseNotes}</Text>
        ) : null}

        <TouchableOpacity
          style={styles.primaryButton}
          onPress={handleOpenDownload}
          activeOpacity={0.8}
        >
          <Text style={styles.primaryButtonText}>Update Now</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.secondaryButton}
          onPress={onRetry}
          activeOpacity={0.7}
        >
          <Text style={styles.secondaryButtonText}>Check Again</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#0F172A",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  card: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: "#1E293B",
    borderRadius: 16,
    padding: 24,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.3,
    shadowRadius: 16,
    elevation: 8,
  },
  iconContainer: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "#FEF3C7",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  iconText: {
    fontSize: 32,
  },
  title: {
    fontSize: 22,
    fontWeight: "700",
    color: "#F8FAFC",
    marginBottom: 8,
    textAlign: "center",
  },
  description: {
    fontSize: 14,
    color: "#94A3B8",
    textAlign: "center",
    marginBottom: 20,
    lineHeight: 20,
  },
  versionBox: {
    width: "100%",
    backgroundColor: "#0F172A",
    borderRadius: 8,
    padding: 12,
    marginBottom: 16,
  },
  versionRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 4,
  },
  versionLabel: {
    fontSize: 13,
    color: "#94A3B8",
  },
  versionValue: {
    fontSize: 13,
    fontWeight: "600",
    color: "#E2E8F0",
  },
  requiredHighlight: {
    color: "#F87171",
  },
  notesText: {
    fontSize: 12,
    color: "#CBD5E1",
    marginBottom: 20,
    textAlign: "center",
    fontStyle: "italic",
  },
  primaryButton: {
    width: "100%",
    height: 48,
    backgroundColor: "#0052FF",
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  primaryButtonText: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "600",
  },
  secondaryButton: {
    paddingVertical: 8,
    paddingHorizontal: 16,
  },
  secondaryButtonText: {
    color: "#94A3B8",
    fontSize: 14,
    fontWeight: "500",
  },
});
