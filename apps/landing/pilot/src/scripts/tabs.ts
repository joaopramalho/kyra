const list = document.querySelector<HTMLElement>("[data-tabs]")
if (list) {
  const tabs = [...list.querySelectorAll("button")]
  const panels = tabs.map((tab) => document.getElementById(tab.getAttribute("aria-controls")!)!)

  const select = (chosen: number) => tabs.forEach((tab, i) => {
    tab.setAttribute("aria-selected", String(i === chosen))
    tab.tabIndex = i === chosen ? 0 : -1
    panels[i].hidden = i !== chosen
  })

  list.setAttribute("role", "tablist")
  tabs.forEach((tab, i) => {
    tab.setAttribute("role", "tab")
    panels[i].setAttribute("role", "tabpanel")
    panels[i].setAttribute("aria-labelledby", tab.id)
    panels[i].tabIndex = 0
    tab.addEventListener("click", () => select(i))
  })
  list.addEventListener("keydown", (event) => {
    const now = tabs.indexOf(event.target as HTMLButtonElement)
    const next = { ArrowRight: now + 1, ArrowLeft: now - 1, Home: 0, End: tabs.length - 1 }[event.key]
    if (now < 0 || next === undefined) return
    event.preventDefault()
    const index = (next + tabs.length) % tabs.length
    select(index)
    tabs[index].focus()
  })
  select(0)
  list.hidden = false
}
