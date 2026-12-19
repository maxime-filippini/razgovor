import { defineConfig } from "vite";

export default defineConfig({
  optimizeDeps: {
    entries: ["src/entry.ts"],
    // One copy of Effect in dev.
    include: ["effect", "effect/http", "effect/ui", "effect/ui/html", "effect/reactivity"],
  },
});
