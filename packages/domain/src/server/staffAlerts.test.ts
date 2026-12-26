import { describe, expect, it } from "vitest";

import { visitDetailLines } from "./staffAlerts";

describe("visitDetailLines", () => {
  it("gives the technician the address, a map link and the problem", () => {
    expect(visitDetailLines({
      serviceLocation: { line1: "123 Main St", unit: "Apt 4", city: "Miami", region: "FL", postalCode: "33101", country: "US", instructions: "Gate code 12" },
      intakeAnswers: { issueDescription: "AC blowing\nwarm air", equipmentDetails: "Trane, 2015", customerName: "Ana" },
    })).toEqual([
      "Address: 123 Main St Apt 4, Miami, FL 33101",
      "Access: Gate code 12",
      "Map: https://www.google.com/maps/search/?api=1&query=123+Main+St%2C+Miami%2C+FL+33101%2C+US",
      "Problem: AC blowing warm air",
      "Equipment: Trane, 2015",
    ]);
  });

  it("adds nothing when the caller gave no details, and no map without a street", () => {
    expect(visitDetailLines({ serviceLocation: null, intakeAnswers: null })).toEqual([]);
    expect(visitDetailLines({ serviceLocation: { city: "Miami", country: "US" } })).toEqual(["Address: Miami"]);
  });
});
