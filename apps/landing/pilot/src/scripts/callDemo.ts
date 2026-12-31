const clock = (seconds: number) => `0:${String(Math.floor(seconds)).padStart(2, "0")}`

/** Plays one example call: real audio when there is some, a timer when there is only text. */
function setUpCall(root: HTMLElement) {
  const find = <T extends Element>(selector: string) => root.querySelector<T>(selector)!
  const audio = root.querySelector("audio")
  const toggle = find<HTMLButtonElement>("[data-toggle]")
  const seek = find<HTMLInputElement>("[data-seek]")
  const time = find<HTMLElement>("[data-time]")
  const lines = [...root.querySelectorAll<HTMLElement>("li")]
  const fields = [...root.querySelectorAll<HTMLElement>("[data-at]")]
  const bars = [...root.querySelectorAll("rect")]
  const length = Number(root.dataset.length)
  const playLabel = toggle.getAttribute("aria-label")!
  let position = 0
  let playing = false
  let last = 0

  const draw = () => {
    root.toggleAttribute("data-started", playing || position > 0)
    seek.value = String(position)
    seek.setAttribute("aria-valuetext", `${Math.floor(position)} of ${Math.floor(length)} seconds`)
    time.textContent = clock(position > 0 || playing ? position : length)
    for (const line of lines) {
      line.toggleAttribute("data-now", position >= Number(line.dataset.from) - 0.2 && position < Number(line.dataset.to) + 0.2)
      line.toggleAttribute("data-past", position >= Number(line.dataset.to) + 0.2)
    }
    for (const field of fields) field.toggleAttribute("data-filled", position >= Number(field.dataset.at))
    bars.forEach((bar, i) => bar.toggleAttribute("data-done", (i + 0.5) / bars.length < position / length))
  }
  const setPlaying = (next: boolean) => {
    playing = next
    root.toggleAttribute("data-playing", next)
    toggle.setAttribute("aria-label", next ? playLabel.replace("Play", "Pause") : playLabel)
    draw()
  }
  const tick = (now: number) => {
    if (!playing) return
    position = audio ? audio.currentTime : position + Math.min(0.25, (now - last) / 1000)
    last = now
    if (!audio && position >= length) return finish()
    draw()
    requestAnimationFrame(tick)
  }
  // The finished lead stays on screen; the next play starts over.
  const finish = () => { position = length; setPlaying(false) }
  const start = () => { setPlaying(true); last = performance.now(); requestAnimationFrame(tick) }
  const pause = () => { if (audio) audio.pause(); else if (playing) setPlaying(false) }

  toggle.addEventListener("click", () => {
    if (playing) return pause()
    if (position >= length) position = 0
    if (!audio) return start()
    if (audio.ended) audio.currentTime = 0
    audio.play().catch(() => setPlaying(false))
  })
  seek.addEventListener("input", () => {
    position = Number(seek.value)
    if (audio) {
      const move = () => { audio.currentTime = Math.min(position, audio.duration - 0.05) }
      if (audio.readyState) move()
      else { audio.addEventListener("loadedmetadata", move, { once: true }); audio.load() }
    }
    draw()
  })
  if (audio) {
    audio.addEventListener("play", start)
    audio.addEventListener("pause", () => { if (!audio.ended) setPlaying(false) })
    audio.addEventListener("ended", finish)
    audio.controls = false
    audio.hidden = true
  }
  find<HTMLElement>("[data-player]").hidden = false
  return pause
}

const demo = document.querySelector<HTMLElement>("[data-demo]")
if (demo) {
  const panels = [...demo.querySelectorAll<HTMLElement>("[data-call]")]
  const tabList = demo.querySelector<HTMLElement>("[data-tabs]")!
  const tabs = [...tabList.querySelectorAll("button")]
  const pauses = panels.map(setUpCall)
  const show = (index: number) => {
    pauses.forEach((pause) => pause())
    tabs.forEach((tab, i) => { tab.setAttribute("aria-selected", String(i === index)); tab.tabIndex = i === index ? 0 : -1 })
    panels.forEach((panel, i) => { panel.hidden = i !== index })
  }
  panels.forEach((panel, i) => { panel.setAttribute("role", "tabpanel"); panel.setAttribute("aria-labelledby", tabs[i]!.id) })
  tabs.forEach((tab, i) => tab.addEventListener("click", () => show(i)))
  tabList.addEventListener("keydown", (event) => {
    const from = tabs.indexOf(event.target as HTMLButtonElement)
    const to = { ArrowRight: from + 1, ArrowLeft: from - 1, Home: 0, End: tabs.length - 1 }[event.key]
    if (from < 0 || to === undefined) return
    event.preventDefault()
    const index = (to + tabs.length) % tabs.length
    show(index)
    tabs[index]!.focus()
  })
  tabList.hidden = false
  demo.setAttribute("data-ready", "")
  show(0)
  document.addEventListener("lmc:film-sound", () => pauses.forEach((pause) => pause()))
}
