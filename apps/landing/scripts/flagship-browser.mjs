import assert from "node:assert/strict"
import { existsSync, createReadStream } from "node:fs"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { extname, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { gunzipSync } from "node:zlib"
import { chromium } from "playwright"

const dist = resolve(
  process.env.LMC_FLAGSHIP_DIST ??
    fileURLToPath(new URL("../dist-flagship/", import.meta.url))
)
const output =
  process.env.LMC_FLAGSHIP_SCREENSHOTS &&
  resolve(process.env.LMC_FLAGSHIP_SCREENSHOTS)
const verification = process.env.LMC_FLAGSHIP_BROWSER_MODE ?? "default"
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
}

const headers = Object.fromEntries(
  (await readFile(resolve(dist, "_headers"), "utf8"))
    .split("\n")
    .slice(1)
    .filter(
      (line) => line.startsWith("  ") && !line.startsWith("  Cache-Control")
    )
    .map((line) => {
      const separator = line.indexOf(":")
      return [line.slice(0, separator).trim(), line.slice(separator + 1).trim()]
    })
)
const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(
      new URL(request.url, "http://localhost").pathname
    )
    const file = resolve(
      dist,
      `.${pathname.endsWith("/") ? `${pathname}index.html` : pathname}`
    )
    assert.ok(file.startsWith(`${dist}${sep}`))
    const { size } = await stat(file)
    const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "")
    const start = match ? Number(match[1]) : 0
    const end = match?.[2] ? Math.min(Number(match[2]), size - 1) : size - 1
    const type = contentTypes[extname(file)] ?? "application/octet-stream"
    if (start > end) {
      response.writeHead(416, { "Content-Range": `bytes */${size}` }).end()
      return
    }
    response.writeHead(match ? 206 : 200, {
      ...headers,
      "Content-Type": type,
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
      ...(match ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
    })
    createReadStream(file, { start, end }).pipe(response)
  } catch {
    response.writeHead(404, {
      ...headers,
      "Content-Type": contentTypes[".html"],
    })
    createReadStream(resolve(dist, "404.html")).pipe(response)
  }
})
await new Promise((done) => server.listen(0, "127.0.0.1", done))
const base = `http://127.0.0.1:${server.address().port}`
const systemChromium = "/usr/bin/chromium"
const executablePath =
  process.env.LMC_CHROMIUM_PATH ||
  (existsSync(systemChromium) ? systemChromium : undefined)
let browser
try {
  browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] })
  if (verification === "default") {
    await visualReview()
    await localInteractions()
  } else {
    await verifyInstrumentedBuild(verification === "scheduler")
  }
  console.log(`Flagship browser checks passed (${verification}).`)
} finally {
  await browser?.close()
  await new Promise((done) => server.close(done))
}

async function visualReview() {
  if (output) await mkdir(output, { recursive: true })
  const metrics = []
  for (const [width, height] of [
    [390, 844],
    [768, 1024],
    [1024, 900],
    [1440, 1000],
    [1920, 1080],
  ]) {
    const context = await browser.newContext({ viewport: { width, height } })
    const page = await context.newPage()
    const problems = []
    page.on("pageerror", (error) => problems.push(String(error)))
    page.on("console", (message) => {
      if (message.type() === "error") problems.push(message.text())
    })
    const traffic = []
    page.on("request", (request) => traffic.push(request.url()))
    await page.addInitScript(() => {
      window.flagshipLayoutShift = 0
      new PerformanceObserver((list) => {
        for (const record of list.getEntries())
          if (!record.hadRecentInput) window.flagshipLayoutShift += record.value
      }).observe({ type: "layout-shift", buffered: true })
    })
    const response = await page.goto(base)
    assert.equal(response.status(), 200)
    assert.match(
      response.headers()["content-security-policy"],
      /script-src 'self'/
    )
    assert.equal(await page.locator("h1").count(), 1)
    assert.match(
      await page.locator("h1").innerText(),
      /Your next customer\s+is calling\./
    )
    assert.equal(
      await page.locator('link[rel="canonical"]').getAttribute("href"),
      "https://leadmycompany.com/"
    )
    const social = new URL(
      await page.locator('meta[property="og:image"]').getAttribute("content")
    )
    assert.equal(
      await (await context.request.get(`${base}${social.pathname}`)).status(),
      200
    )
    const hero = page.locator(".hero h1")
    assert.ok((await hero.boundingBox()).y < height * 0.5)
    const button = page.locator('[data-primary-cta="hero"]')
    assert.ok(
      (await button.boundingBox()).y + (await button.boundingBox()).height <=
        height
    )
    await page.locator("[data-result]").waitFor()
    await page.locator('[data-scene="booking"] [data-play]:enabled').waitFor()
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(
        [...document.images]
          .filter((image) => image.loading !== "lazy")
          .map((image) => image.decode())
      )
    })
    const geometry = await page.evaluate(() => ({
      width: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
      source: document
        .querySelector(".hero-image img")
        .currentSrc.split("/")
        .at(-1),
      layoutShift: window.flagshipLayoutShift,
      transferredBytes: performance
        .getEntriesByType("resource")
        .reduce((sum, entry) => sum + entry.transferSize, 0),
    }))
    assert.equal(
      geometry.scrollWidth,
      width,
      `Horizontal overflow at ${width}px`
    )
    assert.ok(
      geometry.layoutShift < 0.05,
      `Layout shift at ${width}px: ${geometry.layoutShift}`
    )
    assert.ok(
      geometry.transferredBytes < 250000,
      `Initial resource budget exceeded at ${width}px`
    )
    assert.ok(
      traffic.every(
        (url) => url.startsWith(`${base}/`) && !url.endsWith(".mp3")
      )
    )
    assert.deepEqual(problems, [])
    if (output) {
      await page.locator(".product-proof").scrollIntoViewIfNeeded()
      await page
        .locator(".product-proof img")
        .evaluate((image) => image.decode())
      await page.evaluate(() =>
        window.scrollTo({ top: 0, behavior: "instant" })
      )
      await page.screenshot({
        path: resolve(output, `flagship-${width}.jpg`),
        fullPage: true,
        quality: 86,
      })
    }
    metrics.push(geometry)
    await context.close()
  }
  if (output)
    await writeFile(
      resolve(output, "browser-metrics.json"),
      JSON.stringify(metrics, null, 2) + "\n"
    )
  console.log(
    `Rendered ${metrics.map(({ width }) => width).join(", ")}px without overflow or third-party requests.`
  )
}

async function localInteractions() {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  })
  const page = await context.newPage()
  await page.goto(`${base}/?utm_source=test-source`)
  await page.keyboard.press("Tab")
  assert.equal(
    await page.evaluate(() => document.activeElement.textContent.trim()),
    "Skip to content"
  )
  await page.keyboard.press("Enter")
  assert.match(page.url(), /#main$/)
  assert.equal(
    await page.evaluate(
      () => getComputedStyle(document.documentElement).scrollBehavior
    ),
    "auto"
  )
  const estimate = page.locator("[data-result]")
  assert.equal(await estimate.textContent(), "$5,880")
  for (const [label, amount] of [
    ["Monthly leads", "200"],
    ["Leads you miss", "20"],
    ["Estimated close rate", "25"],
    ["Average customer value", "500"],
  ]) {
    await page.getByLabel(label).fill(amount)
  }
  assert.equal(await estimate.textContent(), "$5,000")
  await page.getByLabel("Leads you miss").fill("150")
  await page.getByLabel("Leads you miss").blur()
  assert.equal(await page.getByLabel("Leads you miss").inputValue(), "100")
  await page.getByLabel("Monthly leads").fill("0")
  assert.equal(await estimate.textContent(), "$0")
  await page.getByRole("button", { name: "Reset", exact: true }).click()
  assert.equal(await estimate.textContent(), "$5,880")

  const booking = page.locator('[data-scene="booking"]')
  await booking.getByRole("button", { name: /play example/i }).focus()
  await page.keyboard.press("Space")
  await booking.getByRole("button", { name: /pause example/i }).waitFor()
  await page.waitForFunction(
    () =>
      document.querySelector('[data-scene="booking"] audio').currentTime > 0.2
  )
  await booking.getByRole("button", { name: /pause example/i }).click()
  const audio = booking.locator("audio")
  assert.ok(
    await audio.evaluate((track) => track.paused && track.duration > 10)
  )
  await booking.getByRole("slider").press("End")
  await page
    .getByText("Next step", { exact: true })
    .and(page.locator('[aria-current="step"]'))
    .waitFor()
  assert.match(
    await booking.locator("[data-line]").textContent(),
    /booked for Tuesday/
  )
  await booking.getByText("Read the transcript").click()
  assert.equal(
    await booking.locator('[data-line-stage="3"]').getAttribute("aria-current"),
    "true"
  )
  await page
    .getByRole("button", { name: "Request a handoff", exact: true })
    .click()
  assert.equal(
    await page
      .getByRole("button", { name: "Request a handoff", exact: true })
      .getAttribute("aria-pressed"),
    "true"
  )
  assert.equal(await audio.evaluate((track) => track.paused), true)
  await page.getByText("Connection unconfirmed", { exact: false }).waitFor()
  await page
    .getByRole("button", { name: /play example: request a handoff/i })
    .click()
  await page.getByRole("button", { name: /pause example/i }).waitFor()
  await page.getByRole("button", { name: /pause example/i }).click()
  const faq = page.getByText("Can I keep my existing business number?", {
    exact: true,
  })
  await faq.focus()
  await page.keyboard.press("Enter")
  assert.ok((await faq.locator("..").getAttribute("open")) !== null)

  await verifyDraft(page, false)
  for (const [route, heading] of [
    ["/contact/", "Contact Lead My Company"],
    ["/privacy/", "Privacy Policy"],
    ["/terms/", "Terms and Conditions"],
    ["/cookie-policy/", "Website analytics preferences"],
  ]) {
    assert.equal((await page.goto(`${base}${route}`)).status(), 200)
    assert.equal(await page.locator("h1").textContent(), heading)
  }
  assert.equal((await page.goto(`${base}/nonexistent/`)).status(), 404)
  assert.equal(
    await page
      .getByRole("link", { name: "Back to Lead My Company" })
      .getAttribute("href"),
    "/"
  )
  await context.close()

  const staticPage = await browser.newPage({ javaScriptEnabled: false })
  await staticPage.goto(base)
  await staticPage.locator('[data-scene="booking"] summary').click()
  assert.equal(
    await staticPage
      .locator('[data-scene="booking"] [data-line-entry]')
      .first()
      .isVisible(),
    true
  )
  assert.match(
    await staticPage.locator("[data-inquiry-email]").getAttribute("href"),
    /^mailto:joao@leadmycompany\.com/
  )
  assert.equal(
    await staticPage
      .getByRole("button", { name: "Prepare email request" })
      .isDisabled(),
    true
  )
  await staticPage.close()
}

async function verifyDraft(page, withAttribution) {
  await page.evaluate(() => {
    document.addEventListener(
      "click",
      (event) => {
        if (
          !(event.target instanceof HTMLAnchorElement) ||
          !event.target.href.startsWith("mailto:")
        )
          return
        event.preventDefault()
        document.body.dataset.testDraft = event.target.href
      },
      true
    )
  })
  await page.getByLabel("Work email").fill("not-an-email")
  await page.getByRole("button", { name: "Prepare email request" }).click()
  assert.equal(await page.locator("body").getAttribute("data-test-draft"), null)
  await page.getByLabel("Work email").fill("review@example.test")
  await page.getByLabel("Business name").fill("Example & Co.")
  await page.getByRole("button", { name: "Prepare email request" }).click()
  const draft = new URL(
    await page.locator("body").getAttribute("data-test-draft")
  )
  assert.equal(draft.pathname, "joao@leadmycompany.com")
  assert.match(
    draft.searchParams.get("body"),
    /Business: Example & Co\.\n\nWork email: review@example\.test/
  )
  assert.equal(
    draft.searchParams.get("body").includes("utm_source:"),
    withAttribution
  )
  assert.match(
    await page.locator("[data-inquiry-status]").textContent(),
    /Send it from your email app/
  )
}

async function verifyInstrumentedBuild(withScheduler) {
  // The PostHog SDK filters HeadlessChrome and webdriver sessions. All remote requests still use local fixtures.
  const context = await browser.newContext({
    reducedMotion: "reduce",
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  })
  await context.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, "webdriver", {
      get: () => false,
    })
  )
  const calls = []
  const payloads = []
  const unexpectedExternal = []
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url())
    if (url.origin === base) await route.continue()
    else {
      unexpectedExternal.push(url.origin)
      await route.abort()
    }
  })
  await context.route("https://us.i.posthog.com/**", async (route) => {
    const request = route.request()
    calls.push(request.url())
    const bytes = request.postDataBuffer()
    if (bytes?.length) {
      const zipped = bytes[0] === 0x1f && bytes[1] === 0x8b
      const body = (zipped ? gunzipSync(bytes) : bytes).toString("utf8")
      const encoded = new URLSearchParams(body).get("data")
      payloads.push(
        JSON.parse(
          encoded ? Buffer.from(encoded, "base64").toString("utf8") : body
        )
      )
    }
    await route.fulfill({
      status: 200,
      headers: { "Access-Control-Allow-Origin": "*" },
      json: { status: 1 },
    })
  })
  await context.route("https://scheduler.example.test/**", async (route) => {
    await route.fulfill({ status: 200, body: "Sandbox scheduler fixture" })
  })
  const page = await context.newPage()
  const problems = []
  page.on("pageerror", (error) => problems.push(String(error)))
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning")
      problems.push(message.text())
  })
  await page.goto(
    `${base}/?utm_source=dispatch&utm_medium=search&utm_campaign=hvac-fall&utm_term=review%40example.test&private_value=customer-address`
  )
  await page.locator('[data-primary-cta="hero"]').click()
  assert.equal(calls.length, 0)
  assert.equal(await page.evaluate(() => sessionStorage.length), 0)
  await page.getByText("Analytics preferences", { exact: true }).click()
  await page.getByRole("button", { name: "Allow analytics" }).click()
  await waitForEvents(["landing_page_visit"])
  await page.locator('[data-primary-cta="hero"]').click()
  await page.getByLabel("Monthly leads").fill("999")
  const handoff = page.locator('[data-scene="handoff"]')
  await page
    .getByRole("button", { name: "Request a handoff", exact: true })
    .click()
  await handoff.getByRole("button", { name: /play example/i }).click()
  await handoff.getByRole("button", { name: /pause example/i }).waitFor()
  await handoff.locator("audio").evaluate((track) => {
    track.muted = true
    track.playbackRate = 10
  })
  await waitForEvents([
    "primary_cta_click",
    "calculator_interaction",
    "demo_started",
    "demo_completed",
  ])

  if (withScheduler) {
    const href = new URL(
      await page.locator("[data-booking-link]").getAttribute("href")
    )
    assert.equal(href.searchParams.get("utm_source"), "dispatch")
    assert.equal(href.searchParams.get("utm_term"), null)
    await page.locator("[data-booking-link]").click()
    await page.getByText("Sandbox scheduler fixture").waitFor()
    await waitForEvents(["booking_started"])
    await page.goBack()
  } else {
    await verifyDraft(page, true)
    await waitForEvents(["inquiry_draft_prepared"])
  }

  const actual = payloads
    .flatMap((entry) => entry.batch ?? entry)
    .filter((entry) => typeof entry === "object" && entry.event)
  assert.ok(actual.length >= 5)
  for (const event of actual) {
    assert.equal(event.properties.utm_source, "dispatch")
    assert.equal(event.properties.variant, "field_signal")
    assert.equal(event.properties.utm_term, undefined)
    assert.equal(event.properties.$current_url, undefined)
    assert.equal(event.properties.$referrer, undefined)
    assert.doesNotMatch(
      JSON.stringify(event.properties),
      /customer-address|review@example.test|Example & Co\./
    )
  }
  assert.ok(
    calls.every((url) => ["/e/", "/i/v0/e/"].includes(new URL(url).pathname)),
    "Only the event-ingestion endpoint should be used"
  )
  const settings = page.getByText("Analytics preferences", { exact: true })
  if (
    !(await page
      .getByRole("button", { name: "Keep analytics off" })
      .isVisible())
  )
    await settings.click()
  await page.getByRole("button", { name: "Keep analytics off" }).click()
  const previousCalls = calls.length
  await page.locator('[data-primary-cta="hero"]').click()
  await new Promise((done) => setTimeout(done, 250))
  assert.equal(calls.length, previousCalls)
  assert.deepEqual(unexpectedExternal, [])
  assert.equal(
    await page.evaluate(() =>
      sessionStorage.getItem("lmc_flagship_campaign_v1")
    ),
    null
  )
  assert.deepEqual(problems, [])
  await context.close()

  async function waitForEvents(names) {
    const expiration = Date.now() + 10000
    while (Date.now() < expiration) {
      const found = payloads
        .flatMap((entry) => entry.batch ?? entry)
        .map((entry) => entry?.event)
      if (names.every((name) => found.includes(name))) return
      await new Promise((done) => setTimeout(done, 50))
    }
    assert.fail(
      `Expected ${names.join(", ")}. Observed ${JSON.stringify(payloads.map((payload) => payload.event ?? typeof payload))}. Requests ${calls.map((url) => new URL(url).pathname).join(", ")}. Browser ${JSON.stringify(problems)}.`
    )
  }
}
