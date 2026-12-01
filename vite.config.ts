/// <reference types="vitest/config" />
import { defineConfig } from "vite";

// Plain Vite — no UI framework. Vitest config lives here too.
export default defineConfig({
  // GitHub Pages serves this project at /<repo-name>/. Keep this in step with
  // public/manifest.webmanifest (start_url, scope, icons) and the Pages URL.
  base: "/hisaab-likho/",
  test: {
    // The money functions are pure, so a plain Node environment is enough.
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
