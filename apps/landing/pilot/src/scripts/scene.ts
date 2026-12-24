/**
 * The home page film. One set of bars plays every part: a ringing phone, a
 * dropped call, a voice, the logo, the lead card. Scroll position is the
 * playhead. Positions come from the page layout (the elements below), so the
 * CSS decides where things go on each screen size and this file only moves
 * the bars between them.
 */
const COUNT = 88
/** Film length in beats; scroll progress 0..1 maps onto it. */
const LENGTH = 7.7

type Bar = { x: number; y: number; w: number; h: number; rot: number; r: number; g: number; b: number; a: number; depth: number; mirror: number }
type Rect = { x: number; y: number; w: number; h: number }
type Pose = (index: number, out: Bar) => void

const clamp = (n: number) => Math.min(1, Math.max(0, n))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const span = (t: number, from: number, to: number) => clamp((t - from) / (to - from))
const smooth = (t: number) => t * t * (3 - 2 * t)
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
/** Fades in over [a,b] and out over [c,d]. */
const window4 = (t: number, a: number, b: number, c: number, d: number) => smooth(span(t, a, b)) * (1 - smooth(span(t, c, d)))
const blank = (): Bar => ({ x: 0, y: 0, w: 0, h: 0, rot: 0, r: 0, g: 0, b: 0, a: 1, depth: 0, mirror: 0 })

/** Vertical slices of the logo's three shapes, in the logo file's units, sorted left to right. */
const LOGO = { x: 70, y: 124, w: 146.2, h: 132.6 }
const slices = (() => {
  const shapes = [
    { n: 28, x0: 70, x1: 154.15, white: false, top: (x: number) => (x > 98.9 ? 226 : 203.05 - (x - 70) * 1.03), bottom: (x: number) => (x > 123.55 ? 256.6 - (x - 123.55) : 256.6) },
    { n: 32, x0: 98.9, x1: 187.3, white: true, top: (x: number) => (x < 132.05 ? 154.6 : 154.6 + (x - 132.05) * 0.954), bottom: (x: number) => (x < 154.15 ? 172.45 + (x - 98.9) * 0.985 : 226.85) },
    { n: 28, x0: 132.05, x1: 216.2, white: false, top: (x: number) => (x < 162.65 ? 286.65 - x : 124), bottom: (x: number) => (x < 187.3 ? 154.6 : 207.3 - (x - 187.3) * 1.03) },
  ]
  return shapes
    .flatMap(({ n, x0, x1, white, top, bottom }) =>
      Array.from({ length: n }, (_, k) => {
        const w = (x1 - x0) / n
        const x = x0 + (k + 0.5) * w
        return { x, w, white, top: top(x), bottom: bottom(x) }
      }),
    )
    .sort((a, b) => a.x - b.x)
})()

/** When each transcript line enters and leaves, and how the voice sounds. */
const LINES = [
  [3.45, 4.15], [4.15, 4.85], [4.85, 5.55], [5.95, 6.95],
] as const
/** When each lead-card field is filled. */
const FIELDS = [5.95, 6.05, 6.3, 6.6, 6.8] as const

function start(film: HTMLElement) {
  const pick = <T extends Element = HTMLElement>(name: string) => film.querySelector<T>(`[data-${name}]`)!
  const pickAll = (name: string) => [...film.querySelectorAll<HTMLElement>(`[data-${name}]`)]
  const canvas = pick<HTMLCanvasElement>("canvas")
  const context = canvas.getContext("2d")
  if (!context) return
  const ctx = context
  const bloom = document.createElement("canvas")
  const bloomCtx = bloom.getContext("2d")!

  const el = {
    stage: pick("stage"), missed: pick("missed"), next: pick("next"), pitch: pick("pitch"), hint: pick("hint"), ring: pick("ring"),
    handset: pick<SVGElement>("handset"), incoming: pick("incoming"), gone: pick("gone"), symbol: pick("symbol"),
    name: pick("name"), voice: pick("voice"), card: pick("card"), callback: pick("callback"),
  }
  const lines = pickAll("line")
  const fields = pickAll("field")
  // Lines are spoken word by word.
  const words = lines.map((line) => {
    const p = line.querySelector("p")!
    const parts = p.textContent!.split(" ")
    p.replaceChildren(...parts.flatMap((word, i) => {
      const s = document.createElement("span")
      s.textContent = word
      s.style.whiteSpace = "nowrap" // Keep the phone number on one line.
      return i ? [" ", s] : [s]
    }))
    return [...p.querySelectorAll("span")]
  })

  let W = 0, H = 0, floor = 0
  let ring: Rect, symbol: Rect, voice: Rect, card: Rect
  let playhead = 0
  let clock = 0

  function measure() {
    const box = el.stage.getBoundingClientRect()
    W = box.width
    H = box.height
    floor = H * 0.84
    const rect = (e: Element): Rect => {
      const r = e.getBoundingClientRect()
      return { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height }
    }
    // Card and symbol are measured at rest, without their entrance transforms.
    ring = rect(el.ring); symbol = rect(el.symbol); voice = rect(el.voice); card = rect(el.card)
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(W * dpr)
    canvas.height = Math.round(H * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    bloom.width = Math.max(1, Math.round(W / 14))
    bloom.height = Math.max(1, Math.round(H / 14))
  }

  const paint = (o: Bar, r: number, g: number, b: number) => { o.r = r; o.g = g; o.b = b }

  const ringPose: Pose = (i, o) => {
    const theta = ((i + 0.5) / COUNT) * Math.PI * 2
    const missed = smooth(span(playhead, 0.55, 0.9))
    const pulse = 0.5 + 0.5 * Math.sin(clock * 5.2)
    const ringing = (1 - missed) * (0.35 + 0.65 * pulse * (0.5 + 0.5 * Math.sin(clock * 1.3)))
    const shape = 0.5 + 0.5 * Math.sin(theta * 5 + clock * 2.2) * Math.cos(theta * 3 - clock * 1.4)
    const jitter = 0.75 + 0.25 * Math.sin(i * 12.9)
    const inner = ring.w * 0.36
    o.h = ring.w * (0.125 + 0.15 * ringing * shape * jitter)
    const radius = inner + o.h / 2
    o.x = ring.x + ring.w / 2 + Math.sin(theta) * radius
    o.y = ring.y + ring.h / 2 - Math.cos(theta) * radius
    o.w = Math.max(2, ring.w * 0.0135)
    o.rot = theta
    paint(o, mix(77, 58, missed), mix(112, 78, missed), mix(255, 170, missed))
    o.a = mix(1, 0.8, missed)
    o.depth = 1 - missed * 0.4
    o.mirror = 0
  }

  // From here on bars read left to right; the first to leave the ring lands furthest right.
  const order = (i: number) => COUNT - 1 - i

  /** Bars standing in space, seen at an angle that swings to face the viewer. */
  const standing = (i: number, o: Bar, height: number, lift: number) => {
    const u = (order(i) / (COUNT - 1)) * 2 - 1
    const yaw = mix(0.95, 0.12, smooth(span(playhead, 1.3, 2.5)))
    const z = u * Math.sin(yaw)
    const scale = 1 / (1.25 + z * 0.75)
    const spread = Math.max(W * 0.62, H * 0.42)
    o.x = W / 2 + u * Math.cos(yaw * 0.6) * spread * scale * 1.15
    o.h = height * scale * 1.25
    const base = floor - (scale - 0.8) * -H * 0.05
    o.y = mix(base - o.h / 2, H * 0.5, lift)
    o.w = Math.max(2, (spread / COUNT) * 1.15 * scale)
    o.rot = Math.PI
    o.a = clamp(0.35 + scale * 0.75)
    o.depth = 1.6 * scale
    o.mirror = 1 - lift
  }
  const linePose: Pose = (i, o) => {
    standing(i, o, 10, 0)
    paint(o, 60, 88, 215)
  }
  const wavePose: Pose = (i, o) => {
    const u = order(i) / (COUNT - 1)
    const swell = Math.abs(Math.sin(u * Math.PI * 2.1 + playhead * 1.1 + 0.4)) ** 1.3
    const grain = 0.88 + 0.12 * Math.sin(i * 7.3 + clock * 2)
    standing(i, o, H * (0.05 + 0.4 * swell * grain * Math.sin(u * Math.PI) ** 0.5), smooth(span(playhead, 2.0, 2.5)))
    paint(o, 77, 112, 255)
  }
  const logoPose: Pose = (i, o) => {
    const s = slices[order(i)]!
    const k = symbol.w / LOGO.w
    o.x = symbol.x + (s.x - LOGO.x) * k
    o.h = (s.bottom - s.top) * k
    o.y = symbol.y + ((s.top + s.bottom) / 2 - LOGO.y) * k
    o.w = s.w * k + 0.6
    o.rot = Math.PI
    if (s.white) paint(o, 255, 255, 255)
    else paint(o, 77, 112, 255)
    o.a = 1
    o.depth = 0
    o.mirror = 0
  }
  const voicePose: Pose = (i, o) => {
    const u = order(i) / (COUNT - 1)
    // The caller speaks from the left in white, we answer from the right in blue.
    const ours = smooth(span(playhead, 4.1, 4.25)) * (1 - smooth(span(playhead, 4.8, 4.95)))
    const reach = mix(1 - u, u, ours)
    let level = 0
    for (let k = 0; k < 3; k++) level = Math.max(level, window4(playhead, LINES[k]![0], LINES[k]![0] + 0.12, LINES[k]![1] - 0.22, LINES[k]![1]))
    const syllable = 0.35 + 0.65 * Math.abs(Math.sin(i * 1.7 + clock * 7) * Math.sin(i * 0.53 + clock * 3.1 + playhead * 9))
    o.x = voice.x + u * voice.w
    o.h = 4 + voice.h * 0.9 * syllable * reach ** 1.6 * mix(0.18, 1, level)
    o.y = voice.y + voice.h / 2
    o.w = Math.max(2, Math.min(6, voice.w / COUNT * 0.42))
    o.rot = Math.PI
    paint(o, mix(214, 77, ours), mix(222, 112, ours), mix(255, 255, ours))
    o.a = 0.35 + 0.65 * reach
    o.depth = 0.3
    o.mirror = 0
  }
  const cardPose: Pose = (i, o) => {
    const u = (order(i) + 0.5) / COUNT
    const edge = Math.min(u, 1 - u) * card.w
    const corner = edge < 20 ? 20 - Math.sqrt(400 - (20 - edge) ** 2) : 0
    o.x = card.x + u * card.w
    o.h = card.h - corner * 2
    o.y = card.y + card.h / 2
    o.w = card.w / COUNT + 0.5
    o.rot = Math.PI
    paint(o, mix(36, 70, u), mix(56, 100, u), mix(150, 240, u))
    o.a = 1
    o.depth = 0
    o.mirror = 0
  }

  const poses = [ringPose, linePose, wavePose, logoPose, voicePose, cardPose]
  /** Hand-over between poses: from beat, to beat, how staggered. */
  const cuts = [
    [0.95, 2.1, 0.6], [1.9, 2.3, 0.35], [2.25, 2.75, 0.35], [3.1, 3.5, 0.35], [5.4, 5.85, 0.4],
  ] as const

  const from = blank(), to = blank()
  function barAt(i: number): Bar {
    poses[0]!(i, from)
    for (let k = 0; k < cuts.length; k++) {
      const [a, b, stagger] = cuts[k]!
      if (playhead <= a) break
      const lead = (i / (COUNT - 1)) * stagger
      const t = span(playhead, a, b)
      const own = ease(clamp((t - lead) / (1 - stagger)))
      if (own === 1) { poses[k + 1]!(i, from); continue }
      poses[k + 1]!(i, to)
      // Leaving the ring, bars run along the floor to the right instead of cutting across.
      from.x = mix(from.x, to.x, own)
      from.y = mix(from.y, to.y, k === 0 ? Math.sin((own * Math.PI) / 2) : own)
      from.w = mix(from.w, to.w, own); from.h = mix(from.h, to.h, own); from.rot = mix(from.rot, to.rot, own)
      from.r = mix(from.r, to.r, own); from.g = mix(from.g, to.g, own); from.b = mix(from.b, to.b, own)
      from.a = mix(from.a, to.a, own); from.depth = mix(from.depth, to.depth, own); from.mirror = mix(from.mirror, to.mirror, own)
    }
    return from
  }

  function drawBars(visible: number) {
    ctx.clearRect(0, 0, W, H)
    if (visible <= 0 || !canvas.width || !canvas.height) return
    for (let i = 0; i < COUNT; i++) {
      const o = barAt(i)
      const { w, h } = o
      const color = `${o.r | 0},${o.g | 0},${o.b | 0}`
      if (o.mirror > 0.02) {
        const top = 2 * floor - o.y - h / 2 + 6
        const fade = ctx.createLinearGradient(0, top, 0, top + Math.min(h, H * 0.16))
        fade.addColorStop(0, `rgba(${color},${0.28 * o.mirror * o.a})`)
        fade.addColorStop(1, `rgba(${color},0)`)
        ctx.globalAlpha = visible
        ctx.fillStyle = fade
        ctx.fillRect(o.x - w / 2, top, w, Math.min(h, H * 0.16))
      }
      ctx.save()
      ctx.translate(o.x, o.y)
      ctx.rotate(o.rot)
      ctx.globalAlpha = visible * o.a
      if (o.depth > 0.05) {
        // The unlit side of the bar, then its lit edge.
        ctx.fillStyle = `rgb(${(o.r * 0.28) | 0},${(o.g * 0.28) | 0},${(o.b * 0.5) | 0})`
        ctx.fillRect(-w / 2 + w * 0.8 * o.depth, -h / 2 + 2 * o.depth, w, h)
      }
      ctx.fillStyle = `rgb(${color})`
      ctx.fillRect(-w / 2, -h / 2, w, h)
      if (o.depth > 0.05 && w > 3) {
        ctx.fillStyle = `rgba(190,205,255,${0.7 * clamp(o.depth)})`
        ctx.fillRect(-w / 2, -h / 2, Math.max(1, w * 0.2), h)
      }
      ctx.restore()
    }
    // Glow: the same picture, tiny, stretched back over itself.
    bloomCtx.clearRect(0, 0, bloom.width, bloom.height)
    bloomCtx.imageSmoothingQuality = "high"
    bloomCtx.drawImage(canvas, 0, 0, bloom.width, bloom.height)
    ctx.save()
    ctx.globalCompositeOperation = "lighter"
    ctx.imageSmoothingQuality = "high"
    // Dimmer while the bars stand in for the logo or card, so the hand-over keeps their colour.
    ctx.globalAlpha = 0.5 - 0.42 * Math.max(window4(playhead, 2.4, 2.75, 3.1, 3.35), smooth(span(playhead, 5.5, 5.85)))
    ctx.drawImage(bloom, 0, 0, W, H)
    ctx.restore()
  }

  const show = (e: HTMLElement | SVGElement, amount: number) => {
    e.style.opacity = amount.toFixed(3)
    e.style.visibility = amount < 0.01 ? "hidden" : "visible"
  }

  function drawText() {
    const t = playhead
    const missed = smooth(span(t, 0.55, 0.85))
    show(el.missed, 1 - smooth(span(t, 0.9, 1.03)))
    show(el.hint, 1 - smooth(span(t, 0.05, 0.3)))
    show(el.pitch, 1 - smooth(span(t, 0.45, 0.75)))
    show(el.next, window4(t, 1.03, 1.22, 1.75, 1.95))
    show(el.handset, 1 - smooth(span(t, 1.05, 1.25)))
    show(el.incoming, 1 - missed)
    show(el.gone, missed * (1 - smooth(span(t, 1.05, 1.25))))
    const shake = (1 - missed) * Math.sin(clock * 34) * 7 * Math.max(0, Math.sin(clock * 2.6))
    el.handset.style.transform = `rotate(${(missed * 135 + shake).toFixed(2)}deg)`
    el.handset.style.fill = missed > 0.5 ? "#8b93a8" : "#fff"

    show(el.symbol, t >= 2.75 && t < 3.1 ? 1 : 0)
    show(el.name, window4(t, 2.6, 2.78, 3.08, 3.22))

    lines.forEach((line, i) => {
      const [a, b] = LINES[i]!
      show(line, window4(t, a, a + 0.04, b - 0.08, b))
      const list = words[i]!
      list.forEach((word, k) => { word.style.opacity = (0.16 + 0.84 * span(t, a + (k / list.length) * 0.3, a + (k / list.length) * 0.3 + 0.1)).toFixed(3) })
    })
    show(el.card, smooth(span(t, 5.8, 6.0)))
    fields.forEach((field, i) => {
      const filled = smooth(span(t, FIELDS[i]!, FIELDS[i]! + 0.18))
      show(field, filled)
      field.style.transform = `translateX(${((1 - filled) * -24).toFixed(1)}px)`
    })
    show(el.callback, smooth(span(t, 6.95, 7.2)))
  }

  /** Bars hand over to the crisp logo and card once they have formed them. */
  const barsVisible = (t: number) => (t >= 2.75 && t < 3.1 ? 0 : 1 - smooth(span(t, 5.85, 6.1)))

  const target = () => {
    const box = film.getBoundingClientRect()
    return clamp(-box.top / Math.max(1, box.height - H)) * LENGTH
  }

  let frame = 0, last = 0, onScreen = true
  function tick(now: number) {
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016)
    last = now
    if (document.documentElement.hasAttribute("data-watching")) { frame = requestAnimationFrame(tick); return }
    clock += dt
    playhead += (target() - playhead) * (1 - Math.exp(-dt * 11))
    drawBars(barsVisible(playhead))
    drawText()
    frame = onScreen && !document.hidden ? requestAnimationFrame(tick) : 0
  }
  const run = () => { if (!frame && onScreen && !document.hidden) { last = performance.now(); frame = requestAnimationFrame(tick) } }

  film.classList.add("playing")
  measure()
  playhead = target()
  new ResizeObserver(measure).observe(el.stage)
  document.fonts.ready.then(measure)
  new IntersectionObserver(([entry]) => { onScreen = entry!.isIntersecting; run() }).observe(film)
  document.addEventListener("visibilitychange", run)
  run()
}

const film = document.querySelector<HTMLElement>("[data-film]")
if (film && !matchMedia("(prefers-reduced-motion: reduce)").matches) start(film)
