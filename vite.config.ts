import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 3190,
    strictPort: true,
    watch: { ignored: ["**/.validation/**", "**/.photoshoot-runs/**", "**/release/**"] },
    proxy: {
      "/api": "http://127.0.0.1:5190",
      "/artifacts": "http://127.0.0.1:5190"
    }
  },
  preview: {
    host: "127.0.0.1",
    port: 3190
  },
  build: {
    sourcemap: true
  }
});
