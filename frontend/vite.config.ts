import { resolve } from "node:path";
import { defineConfig, ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";

const koiosProxy: ProxyOptions = {
  target: "https://preprod.koios.rest/api/v1",
  changeOrigin: true,
  rewrite: (path) => path.replace(/^\/api\/koios/, ""),
  configure: (proxy) => {
    proxy.on("proxyReq", (proxyReq) => {
      const auth = proxyReq.getHeader("authorization");
      const normalized = typeof auth === "string" ? auth.trim() : "";
      if (
        normalized === "" ||
        normalized === "Bearer" ||
        normalized === "Bearer undefined" ||
        normalized === "Bearer null"
      ) {
        proxyReq.removeHeader("authorization");
      }
    });
  },
};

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
      "/api/koios": koiosProxy,
    },
  },
  preview: {
    proxy: {
      "/api/koios": koiosProxy,
    },
  },
  build: {
    commonjsOptions: {
      transformMixedEsModules: true,
      strictRequires: true,
    },
  },
});
