export const calculatorFields = [
  {
    name: "leads",
    label: "Monthly leads",
    defaultValue: 160,
    min: 0,
    max: 100000,
    step: 1,
    modifier: "",
  },
  {
    name: "missed",
    label: "Leads you miss",
    defaultValue: 25,
    min: 0,
    max: 100,
    step: 1,
    modifier: "%",
  },
  {
    name: "close",
    label: "Estimated close rate",
    defaultValue: 35,
    min: 0,
    max: 100,
    step: 1,
    modifier: "%",
  },
  {
    name: "value",
    label: "Average customer value",
    defaultValue: 420,
    min: 0,
    max: 1000000,
    step: 1,
    modifier: "$",
  },
] as const

export function calculateOpportunity(values: readonly number[]) {
  const [leads, missed, close, value] = calculatorFields.map((field, index) => {
    const amount = values[index]
    return Number.isFinite(amount)
      ? Math.round(Math.min(field.max, Math.max(field.min, amount)))
      : 0
  })
  return {
    leads,
    missed,
    close,
    value,
    revenue: (leads * missed * close * value) / 10000,
  }
}

export const formatDollars = (value: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value)
