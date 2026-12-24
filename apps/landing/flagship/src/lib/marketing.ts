import { capture, getCampaign, initConsent, isCtaSource } from "./analytics"
import { getWalkthroughEmail } from "./config"

function inquiryBody(business: string, email: string) {
  const campaign = Object.entries(getCampaign()).map(
    ([name, value]) => `${name}: ${value}`
  )
  return [
    "Hi, I'd like a walkthrough for my business.",
    business && `Business: ${business}`,
    email && `Work email: ${email}`,
    campaign.length && `Campaign labels:\n${campaign.join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n")
}

export function initMarketing() {
  initConsent()
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return
    const link = event.target.closest<HTMLAnchorElement>("a[data-primary-cta]")
    if (!link) return
    if (isCtaSource(link.dataset.primaryCta))
      capture({ name: "primary_cta_click", source: link.dataset.primaryCta })
    if (link.hasAttribute("data-inquiry-email"))
      link.href = getWalkthroughEmail(inquiryBody("", ""))
  })

  const scheduler = document.querySelector<HTMLAnchorElement>(
    "[data-booking-link]"
  )
  if (scheduler) {
    const originalUrl = scheduler.href
    const updateBookingLink = () => {
      const url = new URL(originalUrl)
      for (const [key, value] of Object.entries(getCampaign()))
        url.searchParams.set(key, value)
      scheduler.href = url.href
    }
    updateBookingLink()
    document
      .querySelector("#analytics-preferences")
      ?.addEventListener("click", updateBookingLink)
    scheduler.addEventListener("click", () => {
      updateBookingLink()
      capture({ name: "booking_started" })
    })
  }

  const form = document.querySelector<HTMLFormElement>("[data-inquiry-form]")
  if (form) {
    form.addEventListener("submit", (event) => {
      event.preventDefault()
      const data = new FormData(form)
      const business = String(data.get("business") ?? "").trim()
      const email = String(data.get("email") ?? "").trim()
      const draft = document.createElement("a")
      draft.href = getWalkthroughEmail(inquiryBody(business, email))
      draft.hidden = true
      form.append(draft)
      draft.click()
      draft.remove()
      capture({ name: "primary_cta_click", source: "walkthrough" })
      capture({ name: "inquiry_draft_prepared" })
      const status = form.querySelector<HTMLElement>("[data-inquiry-status]")
      if (status)
        status.textContent =
          "Email draft prepared. Send it from your email app to complete your request. If it didn’t open, use the email address below."
    })
    const fields = form.querySelector<HTMLFieldSetElement>("fieldset")
    if (fields) fields.disabled = false
  }
}
