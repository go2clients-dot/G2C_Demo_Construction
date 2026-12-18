import React from "react";
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  SafeAreaView,
  StatusBar,
} from "react-native";

interface WebViewErrorScreenProps {
  onRetry: () => void;
  errorMessage?: string;
  targetUrl?: string;
}

export function WebViewErrorScreen({
  onRetry,
  errorMessage,
  targetUrl,
}: WebViewErrorScreenProps) {
  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" backgroundColor="#17243B" />
      <View style={styles.container}>
        <View style={styles.card}>
          <View style={styles.iconContainer}>
            <Text style={styles.icon}>⚠️</Text>
          </View>

          <Text style={styles.title}>Connection Unavailable</Text>

          <Text style={styles.description}>
            The application is unable to reach the G2C Demo Construction server. Please
            check your internet connection or Wi-Fi network and try again.
          </Text>

          {errorMessage ? (
            <View style={styles.detailBox}>
              <Text style={styles.detailLabel}>Error Detail:</Text>
              <Text style={styles.detailText} numberOfLines={3}>
                {errorMessage}
              </Text>
            </View>
          ) : null}

          {targetUrl ? (
            <Text style={styles.urlText} numberOfLines={1}>
              {targetUrl}
            </Text>
          ) : null}

          <TouchableOpacity
            style={styles.retryButton}
            onPress={onRetry}
            activeOpacity={0.8}
          >
            <Text style={styles.retryButtonText}>Retry Connection</Text>
          </TouchableOpacity>
        </View>

        <Text style={styles.footerText}>
          G2C Demo Construction • Construction Management System
        </Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: "#17243B",
  },
  container: {
    flex: 1,
    backgroundColor: "#F8FAFC",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  card: {
    backgroundColor: "#FFFFFF",
    borderRadius: 16,
    padding: 24,
    width: "100%",
    maxWidth: 400,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 4,
    borderWidth: 1,
    borderColor: "#E2E8F0",
  },
  iconContainer: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "#FEF2F2",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  icon: {
    fontSize: 28,
  },
  title: {
    fontSize: 20,
    fontWeight: "700",
    color: "#0F172A",
    marginBottom: 8,
    textAlign: "center",
  },
  description: {
    fontSize: 14,
    color: "#64748B",
    textAlign: "center",
    lineHeight: 20,
    marginBottom: 16,
  },
  detailBox: {
    backgroundColor: "#F1F5F9",
    borderRadius: 8,
    padding: 12,
    width: "100%",
    marginBottom: 16,
  },
  detailLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: "#475569",
    textTransform: "uppercase",
    marginBottom: 4,
  },
  detailText: {
    fontSize: 12,
    color: "#334155",
    fontFamily: "monospace",
  },
  urlText: {
    fontSize: 11,
    color: "#94A3B8",
    marginBottom: 16,
    textAlign: "center",
  },
  retryButton: {
    backgroundColor: "#345CF4",
    paddingVertical: 14,
    paddingHorizontal: 24,
    borderRadius: 10,
    width: "100%",
    alignItems: "center",
  },
  retryButtonText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "600",
  },
  footerText: {
    marginTop: 24,
    fontSize: 12,
    color: "#94A3B8",
  },
});
