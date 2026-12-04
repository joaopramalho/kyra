# Lead My Company flagship

## Discovery

The redesign starts from `lmc/v1` at `3bac887531dd8be6276a6820cb3f2852e92e5ec9`. On December 4, 2026, the public homepage was a legal information page. Its email link was the only public conversion route observed on the page. The `/contact/` path returned 404 at the public domain. The regular Astro build uses `pilot/src` and `pilot-public` and verifies a script-free, form-free deployment artifact. The older marketing source contains localization, offers, and integrations outside the current pilot scope. [Public homepage](https://leadmycompany.com/) · [Astro pilot config](../../../apps/landing/astro.config.mjs) · [Pilot verifier](../../../apps/landing/scripts/verify-pilot-static.mjs)

| Reference | Observation | Design decision |
| --- | --- | --- |
| [Smith.ai](https://smith.ai/ai-receptionist) | Human escalation helps explain who's responsible when a call needs attention. | Show handoff as its own scenario and state what the transfer status means. |
| [Goodcall](https://www.goodcall.com/) | Showing what happens on a call makes the receptionist easier to understand. | Make one example playable, with a transcript and a visible next step. |
| [Linear](https://linear.app/) | Large typography establishes hierarchy and focused product evidence supports it. | Use one product artifact per argument and keep the page structure legible. |
| [Mercury](https://mercury.com/) | Editorial imagery and software can occupy distinct parts of the story. | Put the field context first and place the product screenshot where prospects evaluate workflows. |
| [Ramp](https://ramp.com/) | Business outcomes and next steps are easy to find. | Keep one walkthrough request and let visitors bring their own numbers. |
| [Apple](https://www.apple.com/iphone/) | One visual subject per scene helps each section communicate quickly. | Use one full-width subject in the hero and a focused timeline in the demo. |

Category pages often group features into interchangeable cards, use abstract AI imagery, or lead with AI as the outcome. This design starts with the caller and the job that the service owner could miss. It moves through a demonstration and a self-calculated estimate before showing setup, policy and a request for a walkthrough.

## Creative directions

[Desktop concept prototypes](directions-1440.jpg) · [Mobile concept prototypes](directions-390.jpg)

| Direction | Typography and color | Hero, narrative and interaction | Audience rationale |
| --- | --- | --- | --- |
| **Field Signal** | Tight Geist headlines with warm white and signal green on carbon. | An HVAC service-call scene shares the frame with an incoming-customer headline. A play-on-demand call precedes a warm calculator and real workspace evidence. | Makes the cost of an unanswered call recognizable to an owner or dispatcher without requiring product knowledge. |
| **Dispatch Ledger** | An editorial serif in the concept sketch, with cream paper, rust, and ink. Geist would be used for shipped UI under the repo typography guidelines. | Text-led headline, a paper-style dispatch log, then a calculator and sample booking record. Inputs and formulas anchor the narrative. | Familiar to owners who sell from schedules and job estimates, with a smaller role for the voice experience. |
| **Open Line** | Oversized centered sans, monospaced labels, and bright waveform strokes on studio green. | A centered listening experience with the conversation and routing branches before setup or calculator detail. | Puts the product medium first. Requires a second beat to communicate who it's for and why it matters. |

Qualitative concept scores use a five-point scale. They reflect design review, with no user research or conversion measurement.

| Direction | Credibility | Memorability | Clarity | Mobile usability | Originality | Conversion potential |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Field Signal | 5 | 5 | 5 | 4 | 4 | 5 |
| Dispatch Ledger | 4 | 3 | 5 | 5 | 4 | 4 |
| Open Line | 4 | 4 | 3 | 4 | 4 | 3 |

Field Signal leads with an immediately identifiable service-business context and a clear CTA. The photograph requires a separate mobile crop. The calculator uses Dispatch Ledger's row rhythm. The journey uses Open Line's audio envelope with an accessible playback and transcript interface.

## Visual identity and conversion

- Geist Variable, served locally. Large headings use tight tracking and short lines. Body copy has a 1.58 line-height. The existing brand symbol and the full Lead My Company wordmark anchor the header and footer.
- Carbon `#101610`, panel `#151D16`, paper `#F3F1E8`, calculator `#E6EDDA`, signal `#D6F888`. Signal identifies primary actions on dark surfaces and the final request section. Text on light surfaces uses ink `#1C241A`.
- Sections use responsive gutters and an 8px major rhythm. Rectilinear fields, hairline rules, and Lucide icons give the product demonstration and estimate a consistent visual hierarchy. Motion follows playback and respects reduced-motion preferences.
- The main conversion is a walkthrough request. The hero, calculator and final section point toward it. The optional calendar uses an explicitly configured HTTPS scheduler. In the default build the visitor prepares an email draft and sends it through their email app. The contact address is visible for copying or direct email.
- A typed market content object and separate journey, calculator, walkthrough, and layout modules provide a place to vary audience copy and scenarios for future industry pages. Shared contact and privacy routes are available from the same static artifact.

## Verified claims and media

| Claim or proof | Evidence and limits |
| --- | --- |
| Answers incoming phone calls and can ask service or intake questions. | The runtime supports inbound calls, tenant instructions, and lead intake. Production inbound tests are recorded in the linked voice notes. [Voice runtime](../../voice/runtime.md) |
| Live booking can offer available times, and the operator can use appointment requests. | The receptionist delegates booking or a request based on tenant booking mode. Calendar authorization and business configuration are prerequisites. [Voice runtime](../../voice/runtime.md) · [Business tools](../../../packages/agent-core/src/tools.ts) |
| A human handoff follows team rules. The receptionist can take a message if a transfer is unavailable. | The backend checks enabled capability, configured destination, tenant rules, opening hours and closures, and transfer allowance. The demo shows SIP submission with connection unconfirmed. The founder previously reported a separate answered transfer. [Handoff evidence and limitations](../../voice/runtime.md#live-sip-turn-control-and-human-handoff) · [Policy](../../../packages/shared/src/transferPolicy.ts) |
| A team can see Calls, Appointments, and items requiring action in the product. | The product image is a crop of an actual test-account screenshot. The crop excludes the workspace identity and account controls. [Original QA image](../lmc-final-readiness/customer-home-email-disabled.png) |
| An illustrative service scene and two listenable examples. | The hero is generated editorial photography of a fictional HVAC visit. The two tracks were generated with FFmpeg and flite from the checked-in script. They contain fictional dialogue, communicate example outcomes, and are labeled before playback. [Scenario source](../../../apps/landing/flagship/src/lib/scenarios.json) · [Audio regeneration](../../../apps/landing/scripts/generate-flagship-audio.py) |

The existing web voice session route enforces caller/origin and tenant or prospect controls, rate and usage limits, and intake-only scope for prospect tokens. The redesign uses local demo audio because a dedicated LMC tenant with isolated appointment and transfer side effects, spending limits and approved public consent text was unavailable for verification. Authentic recordings require an authorized test session and publication approval. The public website describes voice and appointment workflows. SMS, pricing, uptime and results claims have no marketing placements. [Voice session route](../../../apps/admin/app/api/voice/live/session/route.ts) · [Voice runtime](../../voice/runtime.md)

## Analytics and attribution

Set both `PUBLIC_LMC_POSTHOG_HOST` (`https://us.i.posthog.com` or `https://eu.i.posthog.com`) and `PUBLIC_LMC_POSTHOG_KEY` to the approved LMC PostHog project before building. PostHog loads only after consent. The SDK uses in-memory analytics identity and disables replay, autocapture, surveys, exceptions and remote flags. The transport accepts only listed event names and properties. It excludes raw URLs, referrers, form values, calculator inputs and results, and transcript contents. Standard IP data is visible to the authorized HTTP ingestion endpoint. The default build makes zero third-party requests. The footer control remembers the visitor's decision and removes stored campaign labels on withdrawal.

| Event | When emitted | Properties beyond the common fields |
| --- | --- | --- |
| `landing_page_visit` | The homepage becomes analytics-eligible after opt-in. | None |
| `primary_cta_click` | Visitor follows a walkthrough CTA or prepares a valid draft. | `source` in `nav`, `hero`, `calculator`, `walkthrough`, `email` |
| `demo_started` | A track begins playback, once per scenario per page. | `scenario` in `booking`, `handoff` |
| `demo_completed` | Playback ends after the browser reports at least 85% listened, once per scenario per page. | `scenario` |
| `calculator_interaction` | First edit while analytics are allowed. | None |
| `booking_started` | Visitor follows the configured walkthrough scheduler link. | None |
| `inquiry_draft_prepared` | A valid email draft is created locally. | None |
| `booking_completed` | Reserved for a verified scheduler callback, deduplicated by booking ID. | Wire after sales scheduler approval. |
| `qualified_inquiry` | Reserved for verified receipt and qualification in the sales system. | Wire after inbound mailbox or CRM status integration. |
| `checkout_started` | Reserved for creation of an attributed checkout session by the commercial backend. | Wire after an approved public-site-to-offer path is available. |
| `customer_acquired` | Reserved for the authoritative conversion/payment event in the commercial backend. | Wire once checkout-to-lead attribution and reconciliation are approved. |

Common fields are `page`, `variant` (`field_signal`), a random in-memory distinct ID, and the permitted campaign labels. After consent, allowlisted `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, and `utm_term` values may be stored for the tab, passed to the approved calendar, or included in the email draft. Campaign tagging should use campaign codes and keep names, contact details and sensitive terms out of UTMs. Labels accept bounded ASCII slugs and reject email syntax and phone-like digit sequences. Anonymous traffic that declines analytics still has the full conversion path. [Event implementation](../../../apps/landing/flagship/src/lib/analytics.ts)

## Review and release

```sh
pnpm --filter @lobbystack/landing flagship:build
pnpm --filter @lobbystack/landing flagship:preview
pnpm --filter @lobbystack/landing flagship:test
pnpm --filter @lobbystack/landing exec astro check --config astro.flagship.config.mjs --tsconfig tsconfig.flagship.json
```

The preview runs the isolated `dist-flagship` artifact. The browser test serves it with its actual response headers. The release target must serve the generated `_headers` and `_redirects` rules or their equivalent. The production pilot remains on its existing build and output path. Switching to `dist-flagship` is an explicit release step. To revert the public release, restore the prior `dist` artifact and its original headers, redirects and robots rules together.

For acceptance, confirm the approved public contact mailbox and send a test request from an authorized email client. If replacing the draft with an approved scheduler, set `PUBLIC_LMC_WALKTHROUGH_URL`, test booking with the sandbox calendar, then connect its verified callback. Observe consented anonymous events in the approved PostHog project. Verify the published host preserves headers, redirects, legal pages, robots and sitemap. Run voice and recording acceptance in an authorized demo tenant before using provider-backed audio or repurposing a real recording.

## Rendered verification

[390 px](flagship-390.jpg) · [768 px](flagship-768.jpg) · [1,024 px](flagship-1024.jpg) · [1,440 px](flagship-1440.jpg) · [1,920 px](flagship-1920.jpg) · [Browser measurements](browser-metrics.json)

- Chromium rendered the complete page across five viewports. The second visual pass tightened the mobile navigation, moved the result below the mobile inputs, and gave the hero subject more room on tablet. The default build loaded no audio before play and made no third-party requests. The local run observed no horizontal overflow or layout shift at the five screenshot widths.
- Browser checks cover keyboard navigation, both scenario tracks, cue synchronization and seeking, transcript disclosure, reduced motion, the calculator formula and reset, native input validation, email draft content, legal routes, social metadata, and basic operation without JavaScript. axe-core reported no WCAG 2.x AA violations in the tested rules at 320, 390, 768, and 1,440 px.
- Browser tests with intercepted network fixtures validated consent, the exact event payload, removal of PII-like UTMs, opt-out, and attribution passed to the optional scheduler. No calendar booking, payment, emails, or voice calls were performed by the website test. The default email path depends on a configured email client, with a visible direct address as fallback.
- The existing pilot static build verifier passed its published-artifact checks, and its mutation tests passed 13 of 13. The flagship build, scoped typecheck, and landing lint passed.

To run the analytics and scheduler fixtures, set the sample public values below and build into an ignored path on the same filesystem as `apps/landing`. Playwright intercepts both external destinations.

```sh
export PUBLIC_LMC_POSTHOG_HOST=https://us.i.posthog.com
export PUBLIC_LMC_POSTHOG_KEY=phc_FlagshipFixture
pnpm --filter @lobbystack/landing exec astro build --config astro.flagship.config.mjs --outDir .tmp-flagship-analytics
LMC_FLAGSHIP_DIST="$PWD/apps/landing/.tmp-flagship-analytics" LMC_FLAGSHIP_BROWSER_MODE=analytics pnpm --filter @lobbystack/landing flagship:test
PUBLIC_LMC_WALKTHROUGH_URL=https://scheduler.example.test/walkthrough pnpm --filter @lobbystack/landing exec astro build --config astro.flagship.config.mjs --outDir .tmp-flagship-scheduler
LMC_FLAGSHIP_DIST="$PWD/apps/landing/.tmp-flagship-scheduler" LMC_FLAGSHIP_BROWSER_MODE=scheduler pnpm --filter @lobbystack/landing flagship:test
```

## Experiments after approval

1. Compare the caller-first hero with “Book the next job, even while you’re on this one.” Use verified qualified inquiries per visit with demo starts as context.
2. Compare the playable example directly below the hero with a short transcript preview followed by playback. Compare qualified inquiries and demo completion, and monitor mobile speed and accessibility.
3. Compare calculator placement before and after workflow evidence. Watch walkthrough starts and verified bookings. Use verified downstream events for decisions and show opt-in coverage alongside funnel rates.
