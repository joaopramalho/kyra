const link = document.querySelector<HTMLAnchorElement>("[data-watch]")
const player = document.querySelector<HTMLDialogElement>("[data-player]")
const video = document.querySelector<HTMLVideoElement>("[data-player-video]")

if (link && player && video) {
  link.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return
    event.preventDefault()
    // Nothing downloads until this click. Upright screens get the 9:16 cut.
    const tall = window.matchMedia("(max-aspect-ratio: 1/1)").matches
    video.src = (tall && link.dataset.tall) || link.href
    player.showModal()
    video.play().catch(() => {}) // The controls remain if autoplay is refused.
  })
  player.querySelector("[data-player-close]")?.addEventListener("click", () => player.close())
  player.addEventListener("close", () => {
    video.pause()
    video.removeAttribute("src")
    video.load()
  })
}
