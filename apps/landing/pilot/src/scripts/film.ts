const player = document.querySelector<HTMLDialogElement>("[data-player]")
const video = document.querySelector<HTMLVideoElement>("[data-player-video]")
const seek = document.querySelector<HTMLInputElement>("[data-player-seek]")
const toggle = document.querySelector<HTMLButtonElement>("[data-player-toggle]")
const sound = document.querySelector<HTMLButtonElement>("[data-player-sound]")

/** 1080p only where the extra pixels show and the connection can carry them. */
function wantsHd() {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
  if (connection?.saveData || /2g|3g/.test(connection?.effectiveType ?? "")) return false
  return window.innerWidth * window.devicePixelRatio >= 1500
}

function setUpPlayer(player: HTMLDialogElement, video: HTMLVideoElement, seek: HTMLInputElement, toggle: HTMLButtonElement, sound: HTMLButtonElement) {
  const root = document.documentElement
  let idle = 0
  let unload = 0

  /** Shows the controls, then hides them again once the film plays undisturbed. */
  const wake = () => {
    player.removeAttribute("data-idle")
    clearTimeout(idle)
    idle = window.setTimeout(() => { if (!video.paused) player.setAttribute("data-idle", "") }, 2200)
  }
  const play = () => { video.play().catch(() => {}) } // The play button remains if the browser refuses.
  const playOrPause = () => { if (video.paused) play(); else video.pause() }
  const sync = () => {
    player.toggleAttribute("data-paused", video.paused)
    toggle.setAttribute("aria-label", video.paused ? "Play" : "Pause")
    player.toggleAttribute("data-muted", video.muted)
    sound.setAttribute("aria-label", video.muted ? "Unmute" : "Mute")
    wake()
  }
  const progress = () => {
    seek.value = String(video.currentTime)
    seek.style.setProperty("--done", `${(video.currentTime / Number(seek.max)) * 100}%`)
    seek.setAttribute("aria-valuetext", `${Math.floor(video.currentTime)} of ${Math.round(Number(seek.max))} seconds`)
  }

  for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-watch]")) {
    link.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return
      event.preventDefault()
      clearTimeout(unload)
      // Nothing downloads until this click. Upright screens get the 9:16 cut.
      const tall = window.matchMedia("(max-aspect-ratio: 1/1)").matches
      video.src = (tall ? link.dataset.tall : wantsHd() && link.dataset.hd) || link.href
      video.style.setProperty("--ratio", tall ? "0.5625" : "1.7778")
      root.setAttribute("data-watching", "") // Holds the page still, and scene.ts with it.
      player.showModal()
      progress()
      play()
      sync()
    })
  }

  toggle.addEventListener("click", playOrPause)
  video.addEventListener("click", playOrPause)
  sound.addEventListener("click", () => { video.muted = !video.muted })
  seek.addEventListener("input", () => { video.currentTime = Number(seek.value); progress() })
  for (const name of ["play", "pause", "ended", "volumechange"]) video.addEventListener(name, sync)
  video.addEventListener("timeupdate", progress)
  video.addEventListener("loadedmetadata", () => { seek.max = String(video.duration); progress() })
  for (const name of ["pointermove", "pointerdown", "keydown"]) player.addEventListener(name, wake)
  player.addEventListener("keydown", (event) => {
    if (event.key !== " " || event.target instanceof HTMLButtonElement) return
    event.preventDefault()
    playOrPause()
  })
  // A click on the dark area around the film closes it.
  player.addEventListener("click", (event) => { if (event.target === player) player.close() })
  player.querySelector("[data-player-close]")?.addEventListener("click", () => player.close())
  player.addEventListener("close", () => {
    video.pause()
    clearTimeout(idle)
    root.removeAttribute("data-watching")
    // Keep the last frame while the player fades out.
    unload = window.setTimeout(() => { video.removeAttribute("src"); video.load() }, 400)
  })
}

if (player && video && seek && toggle && sound) setUpPlayer(player, video, seek, toggle, sound)
