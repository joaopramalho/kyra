import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "astro/config"

// The site lives in pilot/ (pages) and pilot-public/ (the only files copied as they are).
export default defineConfig({
  output: "static",
  srcDir: "./pilot/src",
  site: "https://leadmycompany.com",
  publicDir: "./pilot-public",
  trailingSlash: "always",
  devToolbar: { enabled: false },
  build: { inlineStylesheets: "never" },
  // The CSP allows external scripts only, so never inline small bundles.
  vite: { plugins: [tailwindcss()], build: { assetsInlineLimit: 0 } },
})
