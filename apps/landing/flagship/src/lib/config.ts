export const brand = {
  name: "Lead My Company",
  site: "https://leadmycompany.com",
  email: "joao@leadmycompany.com",
  login: "https://app.leadmycompany.com/en/login",
  subject: "Lead My Company walkthrough",
}

export const defaultMarket = {
  hero: ["Your next customer", "is calling."],
  description:
    "An AI phone receptionist that answers calls, qualifies leads, and books appointments while your crew is on the job.",
  metaDescription:
    "Lead My Company answers calls for service businesses, qualifies new leads, and books appointments or routes calls to your team. Hear an example call.",
  industry: "service businesses",
}

export function getScheduler(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return
  try {
    const url = new URL(value)
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash
    )
      return url.href
  } catch {
    return
  }
}

export const getWalkthroughEmail = (body: string) =>
  `mailto:${brand.email}?subject=${encodeURIComponent(brand.subject)}&body=${encodeURIComponent(body)}`
