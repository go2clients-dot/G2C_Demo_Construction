import React, { useRef, useState, useEffect, useCallback, useMemo } from "react";
import Constants from "expo-constants";
import {
  StyleSheet,
  View,
  BackHandler,
  Linking,
  ActivityIndicator,
  SafeAreaView,
  StatusBar,
  Platform,
  AppState,
  Text,
  Pressable,
} from "react-native";
import { WebView, WebViewNavigation } from "react-native-webview";
import type {
  ShouldStartLoadRequest,
  WebViewErrorEvent,
  WebViewHttpErrorEvent,
} from "react-native-webview/lib/WebViewTypes";
import { getBaseApiUrl, getBaseWebUrl, PROD_WEB_URL } from "../api/client";
import {
  getInjectedBridgeScript,
  handleNativeBridgeMessage,
  isTrustedBridgeOrigin,
} from "../services/nativeBridge";
import { addTrackingStatusListener, refreshMobileTracking, retryMobileTracking, type TrackingStatus } from "../tracking/trackingTask";
import { WebViewErrorScreen } from "../components/WebViewErrorScreen";

interface WebViewScreenProps {
  initialUrl?: string;
}

export function WebViewScreen({ initialUrl }: WebViewScreenProps) {
  const webViewRef = useRef<WebView>(null);
  const targetOrigin = useMemo(() => getBaseWebUrl(), []);
  const startUrl = useMemo(
    () => initialUrl || targetOrigin,
    [initialUrl, targetOrigin]
  );

  const [tracking, setTracking] = useState<TrackingStatus>({ label: "", active: false });
  const [canGoBack, setCanGoBack] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadProgress, setLoadProgress] = useState(0);
  const [errorDetails, setErrorDetails] = useState<{
    hasError: boolean;
    description?: string;
    failingUrl?: string;
  }>({ hasError: false });

  // Injected script memoized with the active approved origin
  const injectedBridgeScript = useMemo(
    () => getInjectedBridgeScript(
      new URL(targetOrigin).origin,
      new URL(getBaseApiUrl()).origin,
      Platform.OS,
      Constants.expoConfig?.version ?? "1.0.0",
      Constants.expoConfig?.android?.versionCode ?? 1,
    ),
    [targetOrigin]
  );

  // 1. Android hardware back-button handling
  useEffect(() => {
    const onBackPress = () => {
      if (canGoBack && webViewRef.current) {
        webViewRef.current.goBack();
        return true;
      }
      return false; // Exit or minimize application
    };

    const backHandler = BackHandler.addEventListener(
      "hardwareBackPress",
      onBackPress
    );
    return () => backHandler.remove();
  }, [canGoBack]);

  useEffect(() => {
    const unsubscribe = addTrackingStatusListener(setTracking);
    const check = () => { if (AppState.currentState === "active") void refreshMobileTracking(); };
    check();
    const subscription = AppState.addEventListener("change", check);
    const timer = setInterval(check, 30_000);
    return () => {
      unsubscribe();
      subscription.remove();
      clearInterval(timer);
    };
  }, []);

  // 3. Safe navigation interceptor
  const handleShouldStartLoadWithRequest = useCallback(
    (request: ShouldStartLoadRequest): boolean => {
      const url = request.url;
      if (!url) return false;

      // Handle common external device schemes
      if (
        url.startsWith("tel:") ||
        url.startsWith("mailto:") ||
        url.startsWith("sms:") ||
        url.startsWith("geo:") ||
        url.startsWith("whatsapp:")
      ) {
        void Linking.openURL(url);
        return false;
      }

      // Safe client-side data & blob URLs for report downloads/generation
      if (url.startsWith("data:") || url.startsWith("blob:")) {
        return true;
      }

      try {
        const parsed = new URL(url);

        // Disallow plain HTTP in production
        if (
          targetOrigin === PROD_WEB_URL &&
          parsed.protocol !== "https:" &&
          parsed.hostname !== "localhost"
        ) {
          console.warn("[Navigation] Blocked non-HTTPS navigation:", url);
          return false;
        }

        // Approved origin check: Internal app navigation
        if (parsed.origin === targetOrigin) {
          return true;
        }

        // External HTTP/HTTPS links: Open in device browser/intent
        console.log("[Navigation] Opening external link in browser:", url);
        void Linking.openURL(url);
        return false;
      } catch {
        return false;
      }
    },
    [targetOrigin]
  );

  // Navigation state updates
  const handleNavigationStateChange = useCallback((navState: WebViewNavigation) => {
    setCanGoBack(navState.canGoBack);
  }, []);

  // Error recovery handler
  const handleRetry = useCallback(() => {
    setErrorDetails({ hasError: false });
    setLoading(true);
    webViewRef.current?.reload();
  }, []);

  if (errorDetails.hasError) {
    return (
      <WebViewErrorScreen
        errorMessage={errorDetails.description}
        targetUrl={errorDetails.failingUrl || startUrl}
        onRetry={handleRetry}
      />
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar
        barStyle="light-content"
        backgroundColor="#17243B"
        translucent={false}
      />

      {loading && loadProgress < 1 && (
        <View style={styles.progressBarContainer}>
          <View
            style={[
              styles.progressBarIndicator,
              { width: `${Math.max(loadProgress * 100, 10)}%` },
            ]}
          />
        </View>
      )}

      {tracking.label ? (
        <View accessibilityLiveRegion="polite" style={styles.trackingBanner}>
          <Text style={styles.trackingText}>{tracking.label}</Text>
          {tracking.retry && /settings|permission|battery/i.test(tracking.label) ? (
            <Pressable accessibilityRole="button" onPress={() => void Linking.openSettings()}>
              <Text style={styles.trackingAction}>Settings</Text>
            </Pressable>
          ) : null}
          {tracking.retry ? <Pressable accessibilityRole="button" onPress={() => void retryMobileTracking()}>
            <Text style={styles.trackingAction}>Retry</Text>
          </Pressable> : null}
        </View>
      ) : null}

      <WebView
        ref={webViewRef}
        source={{ uri: startUrl }}
        style={styles.webView}
        originWhitelist={["https://*"]}
        javaScriptEnabled={true}
        domStorageEnabled={true}
        sharedCookiesEnabled={true}
        thirdPartyCookiesEnabled={true}
        geolocationEnabled={true}
        allowsBackForwardNavigationGestures={true}
        pullToRefreshEnabled={true}
        setSupportMultipleWindows={false}
        allowFileAccess={true}
        allowUniversalAccessFromFileURLs={false}
        cacheEnabled={true}
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        overScrollMode="never"
        injectedJavaScriptBeforeContentLoaded={injectedBridgeScript}
        onShouldStartLoadWithRequest={handleShouldStartLoadWithRequest}
        onNavigationStateChange={handleNavigationStateChange}
        onMessage={(event) => {
          try {
            const eventOrigin = new URL(event.nativeEvent.url).origin;
            const target = new URL(targetOrigin).origin;
            if (eventOrigin === target && isTrustedBridgeOrigin(eventOrigin)) {
              void handleNativeBridgeMessage(event.nativeEvent.data, eventOrigin).then((result) => {
                if (!result) return;
                const serialized = JSON.stringify(result).replace(/</g, "\\u003c");
                webViewRef.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('tavattam:native-tracking-diagnostics',{detail:${serialized}}));true;`);
              });
            }
          } catch { /* The message did not come from a loaded application page. */ }
        }}
        onLoadStart={() => {
          setLoading(true);
        }}
        onLoadProgress={({ nativeEvent }) => {
          setLoadProgress(nativeEvent.progress);
        }}
        onLoadEnd={() => {
          setLoading(false);
        }}
        onError={(event: WebViewErrorEvent) => {
          const { description, url } = event.nativeEvent;
          console.warn("[WebView] Load error:", description, url);
          setErrorDetails({
            hasError: true,
            description,
            failingUrl: url,
          });
        }}
        onHttpError={(event: WebViewHttpErrorEvent) => {
          const { statusCode, url } = event.nativeEvent;
          // Trigger error screen if the root document fails with server error
          if (statusCode >= 500 && url.startsWith(targetOrigin)) {
            setErrorDetails({
              hasError: true,
              description: `Server error (HTTP ${statusCode})`,
              failingUrl: url,
            });
          }
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#17243B",
  },
  trackingBanner: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: "#E8F3EE", padding: 10 },
  trackingText: { flex: 1, color: "#17243B", fontSize: 13 },
  trackingAction: { color: "#174FA6", fontWeight: "600" },
  webView: {
    flex: 1,
    backgroundColor: "#F8FAFC",
  },
  progressBarContainer: {
    height: 3,
    width: "100%",
    backgroundColor: "#1E293B",
    position: "absolute",
    top: 0,
    left: 0,
    zIndex: 999,
  },
  progressBarIndicator: {
    height: 3,
    backgroundColor: "#345CF4",
  },
});
