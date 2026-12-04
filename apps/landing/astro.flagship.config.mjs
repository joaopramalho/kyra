import { writeFile } from "node:fs/promises"
import react from "@astrojs/react"
import { defineConfig } from "astro/config"
import tailwindcss from "@tailwindcss/vite"
import { loadEnv } from "vite"

const env = loadEnv(
  process.argv.includes("dev") ? "development" : "production",
  process.cwd(),
  "PUBLIC_"
)
const analyticsHost =
  ["https://us.i.posthog.com", "https://eu.i.posthog.com"].find(
    (host) =>
      host === env.PUBLIC_LMC_POSTHOG_HOST &&
      /^phc_[a-zA-Z0-9]+$/.test(env.PUBLIC_LMC_POSTHOG_KEY ?? "")
  ) ?? ""
const analyticsKey = analyticsHost ? env.PUBLIC_LMC_POSTHOG_KEY : ""

const policy = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "media-src 'self'",
  `connect-src ${analyticsHost || "'none'"}`,
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
].join("; ")

export default defineConfig({
  output: "static",
  site: "https://leadmycompany.com",
  srcDir: "./flagship/src",
  outDir: "./dist-flagship",
  publicDir: "./pilot-public",
  trailingSlash: "always",
  devToolbar: { enabled: false },
  build: { inlineStylesheets: "never" },
  vite: {
    plugins: [tailwindcss()],
    define: {
      __FLAGSHIP_ANALYTICS_HOST__: JSON.stringify(analyticsHost),
      __FLAGSHIP_ANALYTICS_KEY__: JSON.stringify(analyticsKey),
    },
  },
  integrations: [
    react(),
    {
      name: "flagship-static-headers",
      hooks: {
        "astro:build:done": async ({ dir }) => {
          await Promise.all([
            writeFile(
              new URL("robots.txt", dir),
              "User-agent: *\nAllow: /\nSitemap: https://leadmycompany.com/sitemap.xml\n"
            ),
            writeFile(
              new URL("sitemap.xml", dir),
              '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://leadmycompany.com/</loc></url></urlset>\n'
            ),
            writeFile(
              new URL("_headers", dir),
              `/*\n  Content-Security-Policy: ${policy}\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Frame-Options: DENY\n  Strict-Transport-Security: max-age=31536000\n\n/_astro/*\n  Cache-Control: public, max-age=31536000, immutable\n`
            ),
          ])
        },
      },
    },
  ],
})
