# Pilot public site

The pilot builds **six static pages and 18 files**: home, contact, privacy, terms, cookie policy and 404, plus local CSS, logo/favicon, Geist font, host configuration and four required attribution files. It replaces the inherited 118-page public output. Contact and all legal pages contain literal `[FILL]` values for LMC details. They do not claim the upstream operator's identity, address, policies or service terms.

`apps/landing/astro.config.mjs` always selects `pilot/src` and `pilot-public`; there is no flag to publish the inherited routes. Active pages stay under `apps/landing/pilot/src/pages`. The existing `src/pages`, content, helpers, public assets and function sources are retained exclusively for unchanged source/history/tests. The content schema is reused for legacy type compatibility, but no pilot page imports or publishes collection entries. The original 81 unit tests and two landing source-inventory tests pass with their original assertions, including the 32-endpoint historical inventory. That source inventory is not a declaration that those endpoints are deployed.

The deployable output has no JavaScript, server/function files, analytics, tracking pixels, voice demo, blog/comparison/solution/pricing pages, search index, Markdown alternatives, API discovery or runtime/provider/database configuration. The only external navigation is the explicit LMC app sign-in link. Fonts and images load locally; all pages have one H1, noindex, and a CSP forbidding scripts, outbound connections and form submission. There are no forms. Robots disallows all crawling while placeholders remain. IndexNow/search-index publishing integrations are not enabled.

`pnpm landing:build` runs the complete-directory gate before it can succeed. The gate requires the exact page/public-asset inventory, verifies all local references, rejects inherited names/claims outside the mandatory attribution files, checks placeholders, and compares software/license notices and font bytes with their canonical sources. The gate does not ignore the old content after discovering it; it fails if any of that content enters the output. Eleven regression cases prove acceptance of the real artifact and rejection of extra articles, server functions, JavaScript/inline scripts/inline styles, external images, lost placeholders and altered notice/font bytes. Existing tests were not removed, skipped or relaxed.

Local HTTP verification passed **32 GET/HEAD positive controls**, comparing every served page/asset byte-for-byte with the output and requiring empty HEAD bodies, plus **24 GET/HEAD 404 controls** for retired article, pricing, feature, solution, French, API/discovery, logo and screenshot paths. The existing preview process was verified live and its homepage hash matched the built file before reuse. Browser QA checked desktop/mobile, local font/image load, single-column mobile layout without horizontal overflow, contact/privacy placeholders and absence of console errors. Screenshots are exported separately.

Required attribution is deliberately retained under `attributions/`: exact repository LICENSE/NOTICE/third-party notices and the Geist SIL OFL 1.1 license. These copyright notices are not LMC operator contact/legal documents. The new font credit is appended to THIRD_PARTY_NOTICES; existing notices and original LICENSE/NOTICE remain intact.

Deploy **only `apps/landing/dist/`**, separately from admin and worker. The standalone archive in the task outputs contains only the 18 static files and was extracted and revalidated with the same gate. Do not upload app/repository source, legacy `public/`, `functions/`, `node_modules` or environment files. `_headers`/`_redirects` are host-specific configuration; hosts that do not interpret them must enforce equivalent headers/redirects themselves. Production method/header enforcement still needs staging verification. No hosted deployment, final legal review or hosted CI run is claimed.

The main CI checks job now runs the artifact regression suite after its full build. The landing workflow checks the actual output and local HTTP behavior, instead of crawling legacy source/claims or installing an ad hoc preview server. Local workflow configuration tests passed. The old SEO validator remains available as `seo:validate:legacy`; the pilot validation command checks the current noindex artifact, which intentionally publishes no sitemap. Hosted execution remains an outstanding release requirement.

The SAST audit flags the intentional `<script>` negative fixture in `scripts/pilot-static.node.mjs`. One exact-rule annotation marks that single test line: it writes only into a guarded temporary copy, never serves/executes it, and requires the production artifact verifier to reject it. The test remains unchanged. No scanner rule/parser change, directory exclusion or production-code waiver was introduced.

Final verification: the unchanged exhaustive API/table test and both historical landing inventory tests passed together (three tests, zero skips/failures; exhaustive runtime 22.06s, original 120s timeout). Strict Semgrep passed 101 rules / 1,794 targets with zero findings/errors; the artifact verifier, HTTP checker, negative-fixture suite and Astro config are confirmed in scanned paths. Existing default ignore/large-file limits remain. The only new exact-rule annotation is the documented unserved negative-script fixture; no parser/rule/exclusion changes were made. Staged Gitleaks passed.

Current gate update: actual [hosted pilot CI](https://github.com/joaopramalho/kyra/actions/runs/39903817220) subsequently passed with no skipped tests; see PILOT_CI.md and RELEASE_GATE.md. This supersedes the earlier hosted-CI pending notes in this historical checkpoint. Provider/DNS/legal/host configuration and actual deployment remain manual as described in STATUS.md.

## Home page film (2026-12-24)

This supersedes the "no JavaScript" and "18 files" statements above. The home page is now a scroll-driven scene, drawn on a canvas by one bundled script (`apps/landing/pilot/src/scripts/scene.ts`). Without JavaScript, or with reduced motion, the same markup reads as a normal page.

- Scripts: only the home page may load a script, only from `/_astro/`, never inline. Every other page keeps `script-src 'none'` in its own CSP. The host header allows `'self'`, because it covers all paths. The gate rejects a script on another page, from another host, or that no page loads.
- Sections after the film: a missed-call calculator (`missedCalls.ts`, no data leaves the browser), example calls for HVAC, plumbing and electrical, how it works, and questions. The answers describe current product behavior, so check them when that behavior changes. "24/7" stays rejected by the gate.
- Links: "Book a demo" points at `bookingUrl` in `apps/landing/pilot/site.config.mjs`. That is the Google Calendar booking page, which opens on Google's site; its hours and form are managed there. The gate allows exactly that destination, the sign-in link, the contact email and the public demo line.
- Assets: Geist Serif (OFL 1.1) joins Geist, with its license in `attributions/`. The logo and favicon are the approved artwork.
- Contact: the page now carries the same company details as the terms, so only the cookie policy still has `[FILL]` values.
- Film: `film/` holds the brand film at 16:9 and 9:16, 720p and about 3 MB each, plus a 1080p 16:9 file (5.6 MB) for large screens on a fast connection. Nothing downloads until a visitor presses play; upright screens get the 9:16 cut.
- Unchanged: no forms, analytics or outbound connections.

## Home page (2026-12-26)

This supersedes the "Home page film" section above wherever they differ.

- The page keeps the film's dark navy look, set in `apps/landing/pilot/src/layouts/pilot.astro` and shared by every page. Order: hero, example call, calculator, how it works, control, calls by trade, questions, close. A pricing section goes after the trades once public prices exist.
- The scroll-driven scene is gone. `heroDemo.ts` plays once: a ringing phone whose bars fold into the lead card. It ends in under five seconds and leaves plain HTML. On a phone it waits until half of it is on screen. Without a script or with reduced motion the card is simply there.
- `audio/example-call.mp3` is acted with ElevenLabs voices (2026-12-26) and labeled that way; it is not a customer's call. It opens with the notice every real call carries (`withCallNotice` in `packages/shared/src/assistant.ts`). The line times, length and peaks in `ExampleCall.astro` belong to this recording, so replace them together. Nothing downloads until someone uses the player.
- `Control.astro` and `Questions.astro` describe current product behavior (pricing, transfer, emergencies, booking, Spanish). Check `packages/shared/src/assistant.ts` and `transferPolicy.ts` before editing them. The receptionist tells callers to call 911; it never calls 911 itself.
- `photo/technician.webp` is AI-generated (ElevenLabs, 2026-12-24) and shows no real person or customer. Do not caption it as one. The gate lists every photo and recording by name.
- Under 860px the calculator's result sits right below its sliders, so both fit one phone screen.
- Other scripts on the home page: the calculator, the film player, `tabs.ts` for the calls by trade (without it all three show) and `phoneBar.ts`, which hides the phone action bar while the same buttons are already on screen.

## Publishing

This section supersedes the noindex, robots and `[FILL]` notes above.

- `Dockerfile.landing` builds the site, runs the gate and starts `apps/landing/server.mjs`, a small server with no dependencies, environment variables or secrets. It applies `_headers` and `_redirects`, sends `www` to the bare domain, answers `/health` and returns a real 404.
- Pages are indexable, with `sitemap.xml` and a link-preview image (`brand/share.png`). The server adds `noindex` on every host except `leadmycompany.com`, so a preview address stays out of search. Only `404.html` is noindex in the HTML.
- The gate now rejects any `[FILL]`, a blocked robots file, a stale sitemap or a noindex page.
- Railway: the `lmc-legal` service serves `leadmycompany.com` from this repository since 2026-12-24, using `Dockerfile.landing`, port 3000 and health check `/health`. Its watch paths are `/apps/landing/**`, `/packages/shared/**`, `/pnpm-lock.yaml` and `/Dockerfile.landing`, so a push to `lmc/v1` that touches them goes live. To return to the earlier legal-only page, roll back to the deployment of 2026-11-17.
- The terms and privacy text was compared with the earlier legal-only page on 2026-12-24 and matches.
- `admin`, the worker and `migrator` have no watch paths, so every push to `lmc/v1` redeploys them, including pushes that only change this site.
