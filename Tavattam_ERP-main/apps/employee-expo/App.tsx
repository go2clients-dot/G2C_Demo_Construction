import React, { useEffect, useState, useCallback } from "react";
import { StatusBar } from "expo-status-bar";
import { AppState, StyleSheet, View, ActivityIndicator } from "react-native";
import { MandatoryUpdateScreen } from "./src/components/MandatoryUpdateScreen";
import { WebViewScreen } from "./src/screens/WebViewScreen";
import { checkForCompatibleUpdate } from "./src/services/updateService";
import {
  checkAppVersionRequirements,
  VersionStatus,
} from "./src/services/versionService";

// Import tracking task so TaskManager registers it at module load time
import "./src/tracking/trackingTask";

export default function App() {
  const [initializing, setInitializing] = useState(true);
  const [versionStatus, setVersionStatus] = useState<VersionStatus | null>(null);

  const performStartupChecks = useCallback(async () => {
    setInitializing(true);
    try {
      // 1. Check/download in the background. Applying is deferred until no
      // attendance, tracking, or pending-sync operation is active.
      void checkForCompatibleUpdate();

      // 2. Mandatory APK version check against backend
      const vStatus = await checkAppVersionRequirements();
      setVersionStatus(vStatus);
    } catch (err) {
      console.warn("App initialization encountered an issue:", err);
    } finally {
      setInitializing(false);
    }
  }, []);

  const refreshVersionStatus = useCallback(async () => {
    const nextStatus = await checkAppVersionRequirements();
    setVersionStatus((current) => {
      // A transient outage must not dismiss an already-required update gate.
      // A successful response is allowed to clear it after the new APK is installed.
      if (nextStatus.error && current?.isMandatoryUpdate) return current;
      return nextStatus;
    });
  }, []);

  useEffect(() => {
    void performStartupChecks();
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        void checkForCompatibleUpdate();
        void refreshVersionStatus();
      }
    });
    return () => subscription.remove();
  }, [performStartupChecks, refreshVersionStatus]);

  if (initializing) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#0052FF" />
      </View>
    );
  }

  // Blocking screen when APK version is below required minimum
  if (versionStatus?.isMandatoryUpdate) {
    return (
      <View style={styles.container}>
        <StatusBar style="light" />
        <MandatoryUpdateScreen
          versionStatus={versionStatus}
          onRetry={performStartupChecks}
        />
      </View>
    );
  }

  // Load the hosted G2C Demo Construction application inside the native shell.
  return (
    <View style={styles.container}>
      <WebViewScreen />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#F5F5F5",
  },
  loadingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F5F5F5",
  },
});
