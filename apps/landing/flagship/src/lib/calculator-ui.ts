import { capture } from "./analytics"
import { calculateOpportunity, formatDollars } from "./calculator"

export function initCalculator() {
  const calculator = document.querySelector<HTMLElement>("[data-calculator]")
  const controls = calculator?.querySelector<HTMLElement>(
    "[data-calculator-controls]"
  )
  const output = calculator?.querySelector<HTMLOutputElement>("[data-result]")
  if (!controls || !output) return
  const inputs = Array.from(
    controls.querySelectorAll<HTMLInputElement>("[data-calculator-input]")
  )
  let interacted = false
  const render = () => {
    const estimate = calculateOpportunity(
      inputs.map((input) => input.valueAsNumber)
    )
    output.value = formatDollars(estimate.revenue)
    return estimate
  }
  inputs.forEach((input, index) => {
    input.readOnly = false
    input.addEventListener("input", () => {
      render()
      if (!interacted) {
        interacted = capture({ name: "calculator_interaction" })
      }
    })
    input.addEventListener("change", () => {
      const { leads, missed, close, value } = render()
      input.value = String([leads, missed, close, value][index])
    })
  })
  const reset = controls.querySelector<HTMLButtonElement>(
    "[data-reset-calculator]"
  )
  if (reset) reset.disabled = false
  reset?.addEventListener("click", () => {
    for (const input of inputs) input.value = input.defaultValue
    render()
  })
}
