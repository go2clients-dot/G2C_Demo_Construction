import type { ConfigContext, ExpoConfig } from "expo/config";

export default ({ config }: ConfigContext): ExpoConfig => {
  const profile = process.env.EAS_BUILD_PROFILE;
  const appEnv = process.env.APP_ENV;
  const isTesting =
    appEnv === "preview" ||
    appEnv === "development" ||
    profile === "preview" ||
    profile === "development";

  return {
    ...config,
    name: "G2C Demo Construction",
    slug: "g2c-demo-construction",
    scheme: isTesting ? "g2cdemoconstructiondev" : "g2cdemoconstruction",
    ios: {
      ...config.ios,
      bundleIdentifier: isTesting ? "com.go2clients.democonstruction.dev" : "com.go2clients.democonstruction",
    },
    android: {
      ...config.android,
      package: isTesting ? "com.go2clients.democonstruction.dev" : "com.go2clients.democonstruction",
    },
  };
};
