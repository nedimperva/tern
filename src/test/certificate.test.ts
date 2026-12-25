import { describe, expect, it } from "vitest";
import { certificateSaid, certificateWord } from "../certificate";
import { plainError } from "../plainError";

const at = new Date(2026, 11, 24, 12).getTime() / 1000;

describe("a certificate that is refused", () => {
  it("says that it expired, when, and who can renew it", () => {
    const c = { host: "mail.example.com", fault: "expired", at } as const;
    expect(certificateWord(c)).toBe("Certificate expired");
    const said = certificateSaid(c, new Date(2026, 11, 25));
    expect(said).toContain("mail.example.com expired on ");
    expect(said).toContain("24");
    expect(said).not.toContain("2026");
    expect(certificateSaid(c, new Date(2027, 0, 2))).toContain("2026");
    expect(certificateSaid({ ...c, at: null })).toContain("expired. Whoever runs");
  });
  it("points at the clock when it is not valid yet, and at Settings for another server's", () => {
    expect(certificateSaid({ host: "h", fault: "not-yet-valid", at: null })).toContain("date and time on this computer");
    expect(certificateSaid({ host: "h", fault: "wrong-name", at: null })).toContain("Settings");
  });
  it("is said as it is where a send failed on it", () => {
    const raw = "The certificate of smtp.example.com expired on 24 December 2026. Whoever runs the server has to renew it";
    expect(plainError(raw)).toEqual({ said: `${raw}.`, code: "" });
  });
});
