/**
 * Opens the home page: a phone rings, then the ring's bars fold into the lead
 * card. It plays once, in under five seconds, and leaves plain HTML behind.
 */
const COUNT = 88
const BLEED = 48 // Matches the canvas inset in HeroDemo.astro.
const RING_UNTIL = 1.9, FOLDED = 3.1, CARD_SOLID = 3.5, END = 4.8
const PEEK = 3
const STAGGER = 0.45

const clamp = (n: number) => Math.min(1, Math.max(0, n))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const span = (t: number, from: number, to: number) => clamp((t - from) / (to - from))
const smooth = (t: number) => t * t * (3 - 2 * t)
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)

// Each bar goes to the slice of the card nearest to it, so none cross.
const thetas = Array.from({ length: COUNT }, (_, i) => ((i + 0.5) / COUNT) * Math.PI * 2)
const slot = thetas.map((_, i) => i).sort((a, b) => Math.sin(thetas[a]!) - Math.sin(thetas[b]!))
  .reduce<number[]>((slots, bar, place) => { slots[bar] = place; return slots }, [])

function start(demo: HTMLElement) {
  const pick = <T extends Element = HTMLElement>(name: string) => demo.querySelector<T>(`[data-${name}]`)!
  const canvas = pick<HTMLCanvasElement>("canvas"), card = pick("card"), ringing = pick("ringing"), handset = pick<SVGElement>("handset")
  const fields = [...demo.querySelectorAll<HTMLElement>("[data-field]")]
  const ctx = canvas.getContext("2d")
  const glow = document.createElement("canvas"), glowCtx = glow.getContext("2d")
  if (!ctx || !glowCtx) return
  let w = 0, h = 0, wave = 0

  const measure = () => {
    w = demo.offsetWidth; h = demo.offsetHeight
    const dpr = Math.min(devicePixelRatio || 1, 2)
    canvas.width = Math.round((w + BLEED * 2) * dpr)
    canvas.height = Math.round((h + BLEED * 2) * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, BLEED * dpr, BLEED * dpr)
    glow.width = Math.ceil((w + BLEED * 2) / 14)
    glow.height = Math.ceil((h + BLEED * 2) / 14)
  }

  // t is the place in the story; wave keeps the ring moving while it waits.
  const draw = (t: number) => {
    // Smaller on a phone, where the box nearly fills the screen.
    const size = Math.min(w, h) * (w < 420 ? 0.88 : 1)
    const visible = 1 - smooth(span(t, FOLDED, CARD_SOLID))
    ctx.clearRect(-BLEED, -BLEED, w + BLEED * 2, h + BLEED * 2)
    if (visible === 0) return
    for (let i = 0; i < COUNT; i++) {
      const theta = thetas[i]!, place = slot[i]!, u = (place + 0.5) / COUNT
      const beat = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(wave * 5.2)) * (0.5 + 0.5 * Math.sin(wave * 1.3))
      const shape = 0.5 + 0.5 * Math.sin(theta * 5 + wave * 2.2) * Math.cos(theta * 3 - wave * 1.4)
      const length = size * (0.125 + 0.15 * beat * shape * (0.75 + 0.25 * Math.sin(i * 12.9)))
      const radius = size * 0.33 + length / 2
      const k = ease(clamp((span(t, RING_UNTIL, FOLDED) - (place / COUNT) * STAGGER) / (1 - STAGGER)))

      const edge = Math.min(u, 1 - u) * w
      const corner = edge < 20 ? 20 - Math.sqrt(400 - (20 - edge) ** 2) : 0
      const x = mix(w / 2 + Math.sin(theta) * radius, u * w, k)
      const y = mix(h / 2 - Math.cos(theta) * radius, h / 2, k)
      const width = mix(Math.max(2, size * 0.0135), w / COUNT + 0.5, k)
      const height = mix(length, h - corner * 2, k)
      const depth = 1 - k
      const r = mix(77, mix(36, 70, u), k), g = mix(112, mix(56, 100, u), k), b = mix(255, mix(150, 240, u), k)

      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(mix(theta, Math.round(theta / Math.PI) * Math.PI, k))
      ctx.globalAlpha = visible
      if (depth > 0.05) {
        // The unlit side of the bar, then its lit edge.
        ctx.fillStyle = `rgb(${r * 0.28},${g * 0.28},${b * 0.5})`
        ctx.fillRect(-width / 2 + width * 0.8 * depth, -height / 2 + 2 * depth, width, height)
      }
      ctx.fillStyle = `rgb(${r},${g},${b})`
      ctx.fillRect(-width / 2, -height / 2, width, height)
      if (depth > 0.05 && width > 3) {
        ctx.fillStyle = `rgba(190,205,255,${0.7 * depth})`
        ctx.fillRect(-width / 2, -height / 2, Math.max(1, width * 0.2), height)
      }
      ctx.restore()
    }
    // Glow: the same picture, tiny, stretched back over itself.
    glowCtx.clearRect(0, 0, glow.width, glow.height)
    glowCtx.drawImage(canvas, 0, 0, glow.width, glow.height)
    ctx.save()
    ctx.globalCompositeOperation = "lighter"
    ctx.globalAlpha = 0.5 - 0.42 * smooth(span(t, RING_UNTIL, FOLDED))
    ctx.drawImage(glow, -BLEED, -BLEED, w + BLEED * 2, h + BLEED * 2)
    ctx.restore()

    ringing.style.opacity = String(1 - smooth(span(t, RING_UNTIL, RING_UNTIL + 0.3)))
    handset.style.transform = `rotate(${Math.sin(wave * 34) * 7 * Math.max(0, Math.sin(wave * 2.6))}deg)`
  }

  let clock = 0, last = 0, frame = 0, seen = false, onScreen = false
  const resize = new ResizeObserver(() => { measure(); draw(clock) })
  const view = new IntersectionObserver(([entry]) => {
    onScreen = entry!.isIntersecting
    // On a phone the ring peeks out below the buttons. It rings there for a
    // moment, and becomes the card once half of it shows.
    if (entry!.intersectionRatio >= 0.5) seen = true
    run()
  }, { threshold: [0, 0.5] })

  const finish = () => {
    resize.disconnect(); view.disconnect(); document.removeEventListener("visibilitychange", run)
    for (const element of [card, ringing, handset, ...fields]) element.removeAttribute("style")
    demo.classList.remove("playing")
  }
  const tick = (now: number) => {
    frame = 0
    if (!document.documentElement.hasAttribute("data-watching")) {
      const step = Math.min(0.05, (now - last) / 1000)
      wave += step
      clock = seen ? clock + step : Math.min(RING_UNTIL, clock + step)
    }
    last = now
    if (clock >= END) { finish(); return }
    draw(clock)
    card.style.opacity = String(smooth(span(clock, FOLDED - 0.1, CARD_SOLID)))
    fields.forEach((field, i) => {
      const filled = smooth(span(clock, 3.4 + i * 0.25, 3.75 + i * 0.25))
      field.style.opacity = String(filled)
      field.style.transform = `translateX(${(1 - filled) * -16}px)`
    })
    run()
  }
  function run() {
    if (frame || !onScreen || document.hidden || (!seen && wave > PEEK)) return
    if (performance.now() - last > 100) last = performance.now()
    frame = requestAnimationFrame(tick)
  }

  demo.classList.add("playing")
  measure()
  draw(0)
  resize.observe(demo)
  view.observe(demo)
  document.addEventListener("visibilitychange", run)
}

const demo = document.querySelector<HTMLElement>("[data-demo]")
if (demo && !matchMedia("(prefers-reduced-motion: reduce)").matches) start(demo)
