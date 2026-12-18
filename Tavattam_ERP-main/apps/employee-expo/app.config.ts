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
    name: "G2C Tavattam",
    slug: config.slug ?? "tavattam-tracking",
    scheme: isTesting ? "tavattamtrackingdev" : "tavattamtracking",
    ios: {
      ...config.ios,
      bundleIdentifier: isTesting ? "com.go2clients.construction.dev" : "com.go2clients.construction",
    },
    android: {
      ...config.android,
      package: isTesting ? "com.go2clients.construction.dev" : "com.tavattam.erp.tracking",
    },
  };
};
