import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@shared": path.resolve(import.meta.dirname, "../shared") } },
  server: {
    port: 5173,
    host: "127.0.0.1",
    fs: { allow: [path.resolve(import.meta.dirname, "..")] },
    proxy: { "/api": { target: process.env.ARKTIC_API_TARGET || "http://127.0.0.1:8000", changeOrigin: true } },
  },
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 2000, sourcemap: true },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
} as any);
