import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";

export default defineConfig({
  plugins: [
    react(),
    nodePolyfills({
      include: ["buffer", "crypto", "stream", "util", "events", "process"],
      globals: {
        Buffer: true,
        global: true,
        process: true,
      },
    }),
  ],
  resolve: {
    dedupe: ["@meshsdk/core"],
    alias: {
      "@meshsdk/core": resolve(__dirname, "node_modules/@meshsdk/core"),
      "vite-plugin-node-polyfills/shims/buffer": resolve(
        __dirname,
        "node_modules/vite-plugin-node-polyfills/shims/buffer",
      ),
      "vite-plugin-node-polyfills/shims/global": resolve(
        __dirname,
        "node_modules/vite-plugin-node-polyfills/shims/global",
      ),
      "vite-plugin-node-polyfills/shims/process": resolve(
        __dirname,
        "node_modules/vite-plugin-node-polyfills/shims/process",
      ),
    },
  },
  server: {
    proxy: {
      "/api/koios": {
        target: "https://preprod.koios.rest/api/v1",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/koios/, ""),
      },
    },
  },
  preview: {
    proxy: {
      "/api/koios": {
        target: "https://preprod.koios.rest/api/v1",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/koios/, ""),
      },
    },
  },
});
