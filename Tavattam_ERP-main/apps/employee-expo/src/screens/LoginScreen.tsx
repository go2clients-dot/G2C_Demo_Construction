import React, { useState } from "react";
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Image,
} from "react-native";
import { getMeApi, loginApi } from "../api/endpoints";
import { getAuthSession, saveAuthSession } from "../storage/secureStore";
import { UserProfile } from "../types/api";

interface LoginScreenProps {
  onLoginSuccess: (user: UserProfile) => void;
}

export function LoginScreen({ onLoginSuccess }: LoginScreenProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleLogin = async () => {
    const trimmedEmail = email.trim();
    const trimmedPass = password.trim();

    if (!trimmedEmail) {
      setErrorMessage("Please enter your email address");
      return;
    }
    if (!trimmedPass) {
      setErrorMessage("Please enter your password");
      return;
    }

    setLoading(true);
    setErrorMessage(null);

    try {
      const loginRes = await loginApi(trimmedEmail, trimmedPass);
      if (!loginRes.ok || !loginRes.data) {
        setErrorMessage(
          loginRes.error || "Invalid email or password. Please try again."
        );
        setLoading(false);
        return;
      }

      // Fetch user profile to verify role and retrieve employee ID
      const meRes = await getMeApi();
      if (!meRes.ok || !meRes.data?.user) {
        setErrorMessage("Failed to verify employee account profile.");
        setLoading(false);
        return;
      }

      const user = meRes.data.user;

      // Restrict access: Client accounts are strictly prohibited from tracking
      if (user.role === "CLIENT" || !user.employeeId) {
        setErrorMessage(
          "This tracking application is restricted to authorized employee accounts only."
        );
        setLoading(false);
        return;
      }

      const session = await getAuthSession();
      if (!session.cookie) {
        setErrorMessage("Sign-in succeeded, but the secure session could not be stored. Please try again.");
        return;
      }
      await saveAuthSession(
        session.cookie,
        meRes.data.csrfToken || loginRes.data.csrfToken,
        user,
      );

      onLoginSuccess(user);
    } catch (err: any) {
      setErrorMessage(
        err?.message || "Connection error. Cannot reach G2C Demo Construction API."
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <View style={styles.header}>
          <View style={styles.logoCircle}>
            <Image
              source={require("../../assets/icon.png")}
              style={styles.logoImage}
              resizeMode="contain"
              accessibilityLabel="G2C logo"
            />
            <Text style={styles.logoIcon}>📍</Text>
          </View>
          <Text style={styles.appTitle}>G2C Demo Construction</Text>
          <Text style={styles.tagline}>Employee GPS Field Route Recording</Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Employee Sign In</Text>
          <Text style={styles.cardSubtitle}>
            Sign in with your G2C Demo Construction employee credentials
          </Text>

          {errorMessage && (
            <View style={styles.errorBanner}>
              <Text style={styles.errorText}>{errorMessage}</Text>
            </View>
          )}

          <View style={styles.inputGroup}>
            <Text style={styles.inputLabel}>Email Address</Text>
            <TextInput
              style={styles.input}
              placeholder="e.g. tony@example.com"
              placeholderTextColor="#94A3B8"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              keyboardType="email-address"
              autoCorrect={false}
            />
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.inputLabel}>Password</Text>
            <TextInput
              style={styles.input}
              placeholder="••••••••"
              placeholderTextColor="#94A3B8"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
            />
          </View>

          <TouchableOpacity
            style={[styles.loginButton, loading && styles.loginButtonDisabled]}
            onPress={handleLogin}
            disabled={loading}
          >
            {loading ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Text style={styles.loginButtonText}>Sign In</Text>
            )}
          </TouchableOpacity>
        </View>

        <Text style={styles.footerText}>
          Connected to G2C Demo Construction Development API
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#F5F5F5",
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: "center",
    padding: 24,
  },
  header: {
    alignItems: "center",
    marginBottom: 28,
  },
  logoCircle: {
    width: 60,
    height: 60,
    borderRadius: 20,
    backgroundColor: "#E0EFFF",
    borderWidth: 1,
    borderColor: "#BFDBFE",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  logoIcon: {
    display: "none",
  },
  logoImage: {
    width: 52,
    height: 52,
  },
  appTitle: {
    fontSize: 24,
    fontWeight: "600",
    color: "#0F172A",
    letterSpacing: -0.3,
  },
  tagline: {
    fontSize: 13,
    fontWeight: "400",
    color: "#64748B",
    marginTop: 4,
  },
  card: {
    backgroundColor: "#FFFFFF",
    borderRadius: 20,
    padding: 24,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 10,
    elevation: 2,
  },
  cardTitle: {
    fontSize: 18,
    fontWeight: "600",
    color: "#0F172A",
  },
  cardSubtitle: {
    fontSize: 13,
    fontWeight: "400",
    color: "#64748B",
    marginTop: 4,
    marginBottom: 20,
  },
  errorBanner: {
    backgroundColor: "#FEF2F2",
    borderColor: "#FCA5A5",
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
  },
  errorText: {
    color: "#DC2626",
    fontSize: 12,
    fontWeight: "500",
  },
  inputGroup: {
    marginBottom: 16,
  },
  inputLabel: {
    fontSize: 13,
    fontWeight: "500",
    color: "#334155",
    marginBottom: 6,
  },
  input: {
    height: 48,
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 12,
    paddingHorizontal: 14,
    fontSize: 14,
    color: "#0F172A",
    backgroundColor: "#FFFFFF",
  },
  loginButton: {
    height: 48,
    backgroundColor: "#0052FF",
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 8,
    shadowColor: "#0052FF",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 2,
  },
  loginButtonDisabled: {
    backgroundColor: "#93C5FD",
    shadowOpacity: 0,
    elevation: 0,
  },
  loginButtonText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "500",
  },
  footerText: {
    textAlign: "center",
    fontSize: 12,
    color: "#94A3B8",
    marginTop: 24,
  },
});
