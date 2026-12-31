import { dollars, missedWork } from "./missedCalls"

const root = document.querySelector<HTMLElement>("[data-calculator]")
if (root) {
  const pick = (name: string) => root.querySelector<HTMLElement>(`[data-${name}]`)!
  const input = (id: string) => root.querySelector<HTMLInputElement>(`#${id}`)!
  const calls = input("calls"), booked = input("booked"), value = input("value")
  const bars = pick("bars")

  const update = () => {
    const numbers = { calls: Number(calls.value), booked: Number(booked.value), value: Number(value.value) }
    const lost = missedWork(numbers)
    pick("calls-out").textContent = String(numbers.calls)
    pick("booked-out").textContent = `${numbers.booked} in 10`
    pick("value-out").textContent = dollars(numbers.value)
    booked.setAttribute("aria-valuetext", `${numbers.booked} in 10`)
    value.setAttribute("aria-valuetext", dollars(numbers.value))
    pick("month").textContent = dollars(lost.month)
    // $10,000 and up needs smaller type to fit a phone.
    pick("month").classList.toggle("long", lost.month >= 10_000)
    pick("year").textContent = dollars(lost.year)
    pick("jobs").textContent = lost.jobsPerMonth === 1 ? "1 job" : `${lost.jobsPerMonth} jobs`
    pick("total").textContent = `${lost.callsPerMonth} missed calls`
    const covers = Math.ceil(300 / numbers.value)
    pick("covers").textContent = `${["One extra job covers", "Two extra jobs cover", "Three extra jobs cover"][covers - 1]} your $300 month.`
    while (bars.childElementCount > lost.callsPerMonth) bars.lastElementChild!.remove()
    while (bars.childElementCount < lost.callsPerMonth) bars.append(document.createElement("i"))
    // Spread the lost jobs evenly through the month.
    ;[...bars.children].forEach((bar, i) => {
      const before = Math.floor((i * lost.jobsPerMonth) / lost.callsPerMonth)
      const after = Math.floor(((i + 1) * lost.jobsPerMonth) / lost.callsPerMonth)
      bar.classList.toggle("job", after > before)
    })
  }

  pick("controls").hidden = false
  root.addEventListener("input", update)
  update()
}
