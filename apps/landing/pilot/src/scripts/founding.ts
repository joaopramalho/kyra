import "./calculator"
import "./callDemo"

// The film: silent and looping beside the headline, from the start with sound on request.
const film = document.querySelector<HTMLElement>("[data-film]")
const video = film?.querySelector("video")
if (film && video) {
  const sound = film.querySelector<HTMLButtonElement>("[data-sound]")!
  const toggle = film.querySelector<HTMLButtonElement>("[data-film-toggle]")!
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches
  let stopped = calm
  const play = () => { void video.play().catch(() => {}) }
  const label = () => {
    film.toggleAttribute("data-paused", video.paused)
    toggle.setAttribute("aria-label", video.paused ? "Play the film" : "Pause the film")
    film.toggleAttribute("data-loud", !video.muted)
    sound.querySelector("[data-sound-label]")!.textContent = video.muted ? "Watch with sound" : "Mute"
  }
  sound.addEventListener("click", () => {
    video.muted = !video.muted
    if (!video.muted) { video.currentTime = 0; stopped = false; play(); document.dispatchEvent(new Event("lmc:film-sound")) }
  })
  toggle.addEventListener("click", () => { stopped = !video.paused; if (stopped) video.pause(); else play() })
  for (const event of ["play", "pause", "volumechange"]) video.addEventListener(event, label)
  new IntersectionObserver(([entry]) => {
    if (!entry!.isIntersecting) video.pause()
    else if (!stopped) play()
  }, { threshold: 0.2 }).observe(film)
  // One sound at a time.
  document.addEventListener("play", (event) => { if (event.target instanceof HTMLAudioElement) video.muted = true }, true)
  film.querySelector<HTMLElement>("[data-film-controls]")!.hidden = false
  label()
}

// Google's calendar loads only when someone asks for times. Phones open its own page instead.
const booking = document.querySelector<HTMLElement>("[data-booking]")
if (booking) {
  const open = () => {
    if (booking.querySelector("iframe")) return
    const frame = document.createElement("iframe")
    frame.src = booking.dataset.booking!
    frame.title = "Pick a time for your demo"
    booking.replaceChildren(frame)
  }
  for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-book]")) link.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || window.innerWidth < 760) return
    event.preventDefault()
    open()
    document.querySelector("#book")!.scrollIntoView()
  })
}
