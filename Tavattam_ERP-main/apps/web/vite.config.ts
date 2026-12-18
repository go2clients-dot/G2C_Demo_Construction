import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const remoteDevApiTarget = "https://g2c-demo-construction-api-dev.go2clients.workers.dev";
const apiProxyTarget = process.env.API_PROXY_TARGET || remoteDevApiTarget;
if (apiProxyTarget !== remoteDevApiTarget && apiProxyTarget !== "http://localhost:8787") {
  throw new Error("API_PROXY_TARGET must be the remote DEV API or the explicit local API.");
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "localhost",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: apiProxyTarget,
        changeOrigin: true,
      },
    },
  },
  build: {
    sourcemap: true,
    rolldownOptions: {
      output: {
        // Keep the small, shared icon modules from creating dozens of requests per route.
        codeSplitting: { groups: [{ name: "icons", test: /[\\/]lucide-react[\\/]/ }] },
      },
    },
  },
});
