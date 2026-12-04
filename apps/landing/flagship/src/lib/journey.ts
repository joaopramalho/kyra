import { capture } from "./analytics"
import { default as scenarios } from "./scenarios.json"
import { default as timing } from "./audio-timing.json"

function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`
}

export function initJourney() {
  const journey = document.querySelector<HTMLElement>("[data-journey]")
  if (!journey) return
  const stages = Array.from(
    journey.querySelectorAll<HTMLElement>("[data-stage]")
  )
  const controls = journey.querySelector<HTMLElement>(
    "[data-scenario-controls]"
  )
  const buttons = Array.from(
    controls?.querySelectorAll<HTMLButtonElement>("[data-scenario]") ?? []
  )
  const setStage = (stage: number) =>
    stages.forEach((item, index) => {
      if (index === stage) item.setAttribute("aria-current", "step")
      else item.removeAttribute("aria-current")
    })

  const scenes = scenarios.map((scenario) => {
    const id = scenario.id as keyof typeof timing
    const scene = journey.querySelector<HTMLElement>(`[data-scene="${id}"]`)
    const audio = scene?.querySelector<HTMLAudioElement>("[data-audio]")
    const seek = scene?.querySelector<HTMLInputElement>("[data-seek]")
    const play = scene?.querySelector<HTMLButtonElement>("[data-play]")
    const elapsed = scene?.querySelector<HTMLElement>("[data-time]")
    const spoken = scene?.querySelector<HTMLElement>("[data-spoken]")
    const speaker = spoken?.querySelector<HTMLElement>("[data-speaker]")
    const line = spoken?.querySelector<HTMLElement>("[data-line]")
    const status = scene?.querySelector<HTMLElement>("[data-playback-status]")
    const playIcon = play?.querySelector("[data-play-icon]")
    const pauseIcon = play?.querySelector("[data-pause-icon]")
    if (
      !scene ||
      !audio ||
      !seek ||
      !play ||
      !elapsed ||
      !spoken ||
      !speaker ||
      !line ||
      !status
    )
      return
    const transcript = Array.from(
      scene.querySelectorAll<HTMLElement>("[data-line-entry]")
    )
    const bars = Array.from(scene.querySelectorAll(".wave i"))
    const track = timing[id]
    let activeLine = -1
    let started = false
    let completed = false
    let starting = false

    const paint = (time: number) => {
      if (scene.hidden) return
      const match = track.starts.findLastIndex((start) => start <= time)
      const current = Math.max(0, match)
      if (activeLine !== current) {
        const cue = scenario.lines[current]
        activeLine = current
        speaker.textContent = cue.speaker
        line.textContent = cue.text
        transcript.forEach((entry, index) => {
          if (index === current) entry.setAttribute("aria-current", "true")
          else entry.removeAttribute("aria-current")
        })
        setStage(cue.stage)
      }
      seek.value = String(time)
      seek.setAttribute(
        "aria-valuetext",
        `${formatTime(time)} of ${formatTime(track.duration)}`
      )
      elapsed.textContent = formatTime(time)
      const progress = Math.floor((time / track.duration) * bars.length)
      bars.forEach((bar, index) =>
        bar.classList.toggle("played", index < progress)
      )
    }

    const updateButton = () => {
      const playing = !audio.paused && !audio.ended
      playIcon?.toggleAttribute("hidden", playing)
      pauseIcon?.toggleAttribute("hidden", !playing)
      const action = playing ? "Pause" : audio.ended ? "Replay" : "Play"
      play.setAttribute(
        "aria-label",
        `${action} example: ${scenario.label.toLowerCase()}`
      )
    }

    play.addEventListener("click", async () => {
      if (starting) return
      if (!audio.paused && !audio.ended) {
        audio.pause()
        return
      }
      starting = true
      status.textContent = "Loading audio…"
      try {
        if (!audio.getAttribute("src")) {
          audio.src = audio.dataset.src ?? ""
          audio.currentTime = seek.valueAsNumber
        }
        if (audio.ended) audio.currentTime = 0
        await audio.play()
      } catch {
        if (!scene.hidden)
          status.textContent =
            "Audio couldn’t play. Try again or read the transcript below."
      } finally {
        starting = false
      }
    })
    seek.addEventListener("input", () => {
      const target = seek.valueAsNumber
      if (audio.getAttribute("src")) audio.currentTime = target
      paint(target)
    })
    audio.addEventListener("playing", () => {
      if (scene.hidden) {
        audio.pause()
        return
      }
      status.textContent = ""
      updateButton()
      if (!started) {
        started = capture({ name: "demo_started", scenario: id })
      }
    })
    audio.addEventListener("pause", updateButton)
    audio.addEventListener("timeupdate", () => paint(audio.currentTime))
    audio.addEventListener("ended", () => {
      updateButton()
      paint(track.duration)
      let listened = 0
      for (let index = 0; index < audio.played.length; index++)
        listened += audio.played.end(index) - audio.played.start(index)
      if (!completed && listened >= track.duration * 0.85) {
        completed = capture({ name: "demo_completed", scenario: id })
      }
    })
    audio.addEventListener("error", () => {
      status.textContent =
        "Audio couldn’t load. Try again or read the transcript below."
      seek.value = "0"
      audio.removeAttribute("src")
      updateButton()
    })

    play.disabled = false
    seek.disabled = false
    return {
      id,
      show(selected: boolean) {
        scene.hidden = !selected
        activeLine = -1
        if (selected)
          paint(
            audio.getAttribute("src") ? audio.currentTime : seek.valueAsNumber
          )
        else {
          audio.pause()
          status.textContent = ""
        }
      },
    }
  })

  const select = (id: string) => {
    for (const scene of scenes) scene?.show(scene.id === id)
    for (const button of buttons)
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.scenario === id)
      )
  }
  for (const button of buttons) {
    button.disabled = false
    button.addEventListener("click", () =>
      select(button.dataset.scenario ?? "booking")
    )
  }
  select("booking")
}
