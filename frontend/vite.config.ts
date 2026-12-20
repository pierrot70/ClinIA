import { invitationStaging } from "./invitationStaging";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(
  readFileSync(resolve(__dirname, "package.json"), "utf-8")
);

export default defineConfig({
  plugins: [react(), invitationStaging],
  define: {
    "import.meta.env.VITE_BUILD_TIME": JSON.stringify(
      new Date().toISOString()
    ),
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(
      pkg.version ?? "0.0.0"
    ),
  },
  server: {
    host: true,
    proxy: {
      "/api": {
        target: process.env.CLINIA_DEV_API_PROXY_TARGET || "http://backend:4000",
        changeOrigin: true,
      },
    },
  },
});
