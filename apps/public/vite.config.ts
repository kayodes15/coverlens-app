import { defineConfig } from "vite";

// Relative base so the same build works on Cloudflare Pages, a sub path, or a local preview.
export default defineConfig({
  base: "./",
  build: {
    target: "es2022",
    sourcemap: false,
    // The preload polyfill uses fetch, which the page's CSP (connect-src 'none') forbids.
    modulePreload: { polyfill: false },
  },
  server: { host: "127.0.0.1" },
  preview: { host: "127.0.0.1" },
});
