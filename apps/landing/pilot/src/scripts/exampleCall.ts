const root = document.querySelector<HTMLElement>("[data-call]")
if (root) {
  const pick = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-call-${name}]`)!
  const audio = pick<HTMLAudioElement>("audio"), toggle = pick<HTMLButtonElement>("toggle"), seek = pick<HTMLInputElement>("seek"), time = pick("time")
  const lines = [...document.querySelectorAll<HTMLElement>("[data-call-lines] li")]
  const length = Number(seek.max)
  const clock = (seconds: number) => `0:${String(Math.floor(seconds)).padStart(2, "0")}`

  const show = () => {
    const now = audio.currentTime
    const untouched = now === 0 && audio.paused
    seek.value = String(now)
    seek.setAttribute("aria-valuetext", `${Math.floor(now)} of ${Math.floor(length)} seconds`)
    seek.parentElement!.style.setProperty("--done", `${Math.min(100, (now / length) * 100)}%`)
    time.textContent = clock(untouched ? length : now)
    for (const line of lines) line.toggleAttribute("data-now", !untouched && now >= Number(line.dataset.from) - 0.2 && now < Number(line.dataset.to) + 0.2)
  }
  const follow = () => { show(); if (!audio.paused) requestAnimationFrame(follow) }
  const state = () => {
    root.toggleAttribute("data-playing", !audio.paused)
    toggle.setAttribute("aria-label", audio.paused ? "Play the example call" : "Pause the example call")
    follow()
  }

  toggle.addEventListener("click", () => { if (audio.paused) audio.play().catch(state); else audio.pause() })
  seek.addEventListener("input", () => {
    const to = Number(seek.value)
    if (audio.readyState) audio.currentTime = to
    // Nothing is downloaded until someone uses the player.
    else { audio.addEventListener("loadedmetadata", () => { audio.currentTime = to }, { once: true }); audio.load() }
  })
  for (const event of ["play", "pause"]) audio.addEventListener(event, state)
  audio.addEventListener("seeked", show)
  audio.addEventListener("ended", () => { audio.currentTime = 0 })
  // One sound at a time.
  for (const film of document.querySelectorAll("[data-watch]")) film.addEventListener("click", () => audio.pause())

  audio.controls = false
  audio.hidden = true
  pick("controls").hidden = false
}
