import type { PostHog } from "posthog-js/dist/module.no-external"

declare const __FLAGSHIP_ANALYTICS_HOST__: string
declare const __FLAGSHIP_ANALYTICS_KEY__: string

const host = __FLAGSHIP_ANALYTICS_HOST__
const projectKey = __FLAGSHIP_ANALYTICS_KEY__
const consentKey = "lmc_flagship_analytics_v1"
const campaignKey = "lmc_flagship_campaign_v1"
const campaignNames = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
] as const
const ctaNames = ["nav", "hero", "calculator", "walkthrough", "email"] as const
const pages = ["home", "/contact/", "/cookie-policy/"]

type Campaign = Partial<Record<(typeof campaignNames)[number], string>>
type MarketingEvent =
  | {
      name:
        | "landing_page_visit"
        | "calculator_interaction"
        | "booking_started"
        | "inquiry_draft_prepared"
    }
  | { name: "primary_cta_click"; source: (typeof ctaNames)[number] }
  | { name: "demo_started" | "demo_completed"; scenario: "booking" | "handoff" }

const eventNames = new Set<MarketingEvent["name"]>([
  "landing_page_visit",
  "calculator_interaction",
  "booking_started",
  "inquiry_draft_prepared",
  "primary_cta_click",
  "demo_started",
  "demo_completed",
])

const pageCampaign = sanitizedCampaign(new URLSearchParams(location.search))
let consentGranted = false
let visitCaptured = false
let client: Promise<PostHog> | undefined

function sanitizedCampaign(params: URLSearchParams): Campaign {
  const campaign: Campaign = {}
  for (const name of campaignNames) {
    const value = params.get(name)
    if (
      value &&
      /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(value) &&
      !/\d{7,}/.test(value)
    ) {
      campaign[name] = value
    }
  }
  return campaign
}

export function getCampaign(): Campaign {
  if (!consentGranted) return {}
  let previous = {}
  try {
    previous = sanitizedCampaign(
      new URLSearchParams(sessionStorage.getItem(campaignKey) ?? "")
    )
  } catch {
    // Storage can be disabled. The current page's labels are still available.
  }
  const campaign = Object.keys(pageCampaign).length ? pageCampaign : previous
  try {
    sessionStorage.setItem(
      campaignKey,
      new URLSearchParams(campaign).toString()
    )
  } catch {
    // Use the campaign in memory when storage is unavailable.
  }
  return campaign
}

export function isCtaSource(
  value: string | undefined
): value is (typeof ctaNames)[number] {
  return ctaNames.some((source) => source === value)
}

function getClient() {
  client ??= import("posthog-js/dist/module.no-external")
    .then(({ default: posthog }) => {
      posthog.init(projectKey, {
        api_host: host,
        defaults: "2026-05-30",
        autocapture: false,
        capture_dead_clicks: false,
        capture_pageview: false,
        capture_pageleave: false,
        capture_performance: false,
        capture_exceptions: false,
        disable_session_recording: true,
        disable_surveys: true,
        disable_web_experiments: true,
        disable_external_dependency_loading: true,
        ip: false,
        advanced_disable_flags: true,
        save_campaign_params: false,
        save_referrer: false,
        disable_persistence: true,
        persistence: "memory",
        person_profiles: "never",
        request_batching: false,
        before_send: (event) => {
          if (
            !event ||
            !consentGranted ||
            !eventNames.has(event.event as MarketingEvent["name"])
          )
            return null
          const original = event.properties ?? {}
          const page =
            typeof original.page === "string" && pages.includes(original.page)
              ? original.page
              : "other"
          return {
            event: event.event,
            uuid: event.uuid,
            timestamp: event.timestamp,
            properties: {
              token: original.token,
              distinct_id: original.distinct_id,
              $process_person_profile: false,
              page,
              variant: "field_signal",
              ...(isCtaSource(original.source)
                ? { source: original.source }
                : {}),
              ...(original.scenario === "booking" ||
              original.scenario === "handoff"
                ? { scenario: original.scenario }
                : {}),
              ...getCampaign(),
            },
          }
        },
      })
      return posthog
    })
    .catch((error) => {
      client = undefined
      throw error
    })
  return client
}

export function capture(event: MarketingEvent) {
  if (!host || !projectKey || !consentGranted) return false
  const { name, ...properties } = event
  void getClient()
    .then((posthog) => {
      if (consentGranted)
        posthog.capture(name, {
          page: document.body.dataset.marketingPage,
          ...properties,
        })
    })
    .catch(() => {
      // An optional analytics failure must not affect the public experience.
    })
  return true
}

export function initConsent() {
  const settings = document.querySelector<HTMLDetailsElement>(
    "#analytics-preferences"
  )
  if (!settings || !host || !projectKey) return
  const status = settings.querySelector<HTMLElement>("[data-consent-status]")
  settings.hidden = false

  function renderConsent() {
    if (status)
      status.textContent = consentGranted
        ? "Analytics are allowed."
        : "Analytics are off."
    if (!consentGranted) return
    getCampaign()
    if (!visitCaptured && document.body.dataset.marketingPage === "home") {
      visitCaptured = true
      capture({ name: "landing_page_visit" })
    }
  }

  try {
    consentGranted = localStorage.getItem(consentKey) === "allow"
  } catch {
    /* Default off. */
  }
  renderConsent()
  if (location.hash === "#analytics-preferences") settings.open = true
  settings.addEventListener("click", (event) => {
    if (!(event.target instanceof HTMLButtonElement)) return
    const choice = event.target.dataset.consent
    if (choice !== "allow" && choice !== "decline") return
    consentGranted = choice === "allow"
    try {
      localStorage.setItem(consentKey, choice)
    } catch {
      /* Apply to this page only. */
    }
    if (!consentGranted) {
      try {
        sessionStorage.removeItem(campaignKey)
      } catch {
        /* Storage unavailable. */
      }
      void client?.then((posthog) => posthog.reset()).catch(() => {})
    }
    renderConsent()
  })
}
