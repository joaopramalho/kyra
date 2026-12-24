import { nextWeekdays, requestMailto, requestText } from "./bookingRequest"

const page = document.querySelector<HTMLElement>("[data-book]")
if (page) {
  const pick = <T extends HTMLElement = HTMLElement>(name: string) => page.querySelector<T>(`[data-${name}]`)!
  const email = page.dataset.email!
  const send = pick<HTMLAnchorElement>("send")
  const summary = pick("summary")
  const copy = pick<HTMLButtonElement>("copy")
  const now = new Date()
  const zone = new Intl.DateTimeFormat("en-US", { timeZoneName: "longGeneric" }).formatToParts(now).find((part) => part.type === "timeZoneName")?.value ?? "local time"
  pick("zone").textContent = `in ${zone}`

  const short = new Intl.DateTimeFormat("en-US", { weekday: "short" })
  const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" })
  const long = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" })
  pick("days").replaceChildren(...nextWeekdays(now, 10).map((day) => {
    const label = document.createElement("label")
    label.className = "pick"
    const input = document.createElement("input")
    input.type = "radio"
    input.name = "day"
    input.value = long.format(day)
    const text = document.createElement("span")
    text.textContent = `${short.format(day)}\n${date.format(day)}`
    label.append(input, text)
    return label
  }))

  const chosen = (name: string) => page.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? ""
  const typed = (id: string) => page.querySelector<HTMLInputElement>(`#${id}`)!.value.trim()
  const read = () => ({ day: chosen("day"), time: chosen("time"), trade: chosen("trade"), zone, name: typed("name"), company: typed("company"), phone: typed("phone") })
  const missing = (r: ReturnType<typeof read>) => [!r.day && "a day", !r.time && "a time"].filter(Boolean).join(" and ")

  const update = () => {
    const request = read()
    const gap = missing(request)
    summary.textContent = gap ? `Pick ${gap} to continue.` : `${request.day} at ${request.time}, ${zone}.`
    if (!gap) send.href = requestMailto(email, request)
  }
  /** Sends the visitor to the first choice they still have to make. */
  const stop = () => {
    const request = read()
    if (!missing(request)) return false
    page.querySelector<HTMLInputElement>(`input[name="${request.day ? "time" : "day"}"]`)?.focus()
    return true
  }

  page.addEventListener("input", () => { copy.textContent = "Copy the request"; update() })
  send.addEventListener("click", (event) => { if (stop()) event.preventDefault() })
  copy.addEventListener("click", async () => {
    if (stop()) return
    try {
      await navigator.clipboard.writeText(requestText(read()))
      copy.textContent = "Copied"
    } catch {
      copy.textContent = "Copying was blocked. Write to us instead"
    }
  })
  pick("request").hidden = false
  update()
}
