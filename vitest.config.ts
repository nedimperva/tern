import { defineConfig } from "vitest/config";

// Unit tests for the UI's pure modules (src/test). No Solid plugin: they are plain TypeScript, and the plugin would
// ask for jsdom. A test that needs a DOM says `// @vitest-environment jsdom` at its top.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^solid-js$/, replacement: "solid-js/dist/solid.js" },
      { find: /^solid-js\/store$/, replacement: "solid-js/store/dist/store.js" },
    ],
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    server: { deps: { inline: [/^solid-js/] } },
  },
});
