import { describe, expect, it } from "vitest";
import { callName } from "../names";

describe("callName", () => {
  it("calls people by their first name", () => {
    expect(callName("Priya Nair", "priya.nair@mistral.example")).toBe("Priya");
    expect(callName("Nair, Priya", "p.nair@mistral.example")).toBe("Priya");
    expect(callName("Dr. Okafor", "okafor@clinic.example")).toBe("Dr. Okafor");
    expect(callName("", "jonas@x.com")).toBe("jonas");
    expect(callName("jonas@x.com")).toBe("jonas");
  });
  it("keeps a company's name whole", () => {
    expect(callName("Cloud Host", "billing@cloudhost.example")).toBe("Cloud Host");
    expect(callName("Code Forge", "noreply@codeforge.example")).toBe("Code Forge");
    expect(callName("Corner Coffee", "hello@cornercoffee.example")).toBe("Corner Coffee");
    expect(callName("Northern Lights", "mail42@northernlights.example")).toBe("Northern Lights");
    expect(callName("Rail Example")).toBe("Rail Example");
  });
  it("believes the address over a name that spells a company", () => {
    expect(callName("Anna Bank", "anna.bank@x.com")).toBe("Anna");
    expect(callName("Marta Lights", "marta@martalights.example")).toBe("Marta");
  });
});
