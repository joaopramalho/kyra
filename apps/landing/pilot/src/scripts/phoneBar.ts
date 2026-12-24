const bar = document.querySelector<HTMLElement>("[data-phone-bar]")
if (bar) {
  const inView = new Set<Element>()
  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) if (isIntersecting) inView.add(target); else inView.delete(target)
    bar.toggleAttribute("data-away", inView.size > 0)
  })
  for (const actions of document.querySelectorAll("[data-actions]")) observer.observe(actions)
}
