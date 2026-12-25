// What is wrong with a server's certificate, said so the person knows whose problem it is (`tern_core::certificate`).
// The server is there: "Can't connect" would send them looking at their own network.

export type Certificate = {
  host: string;
  fault: "expired" | "not-yet-valid" | "wrong-name" | "revoked" | "untrusted";
  /** When it ran out, or when it starts (Unix seconds), where the system says. */
  at: number | null;
};

const WORDS: Record<Certificate["fault"], string> = {
  expired: "Certificate expired",
  "not-yet-valid": "Check the clock",
  "wrong-name": "Wrong certificate",
  revoked: "Certificate revoked",
  untrusted: "Certificate not trusted",
};

/** In two or three words, for the sync button and beside the account. */
export const certificateWord = (c: Certificate) => WORDS[c.fault];

/** What happened, and who can put it right. */
export function certificateSaid({ host, fault, at }: Certificate, now = new Date()): string {
  const then = at == null ? null : new Date(at * 1000);
  const day = then?.toLocaleDateString(undefined, { day: "numeric", month: "long", ...(then.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
  switch (fault) {
    case "expired":
      return `The certificate of ${host} expired${day ? ` on ${day}` : ""}. Whoever runs the server has to renew it; Tern keeps trying.`;
    case "not-yet-valid":
      return `The certificate of ${host} ${day ? `starts on ${day}` : "is not valid yet"}. Check the date and time on this computer.`;
    case "wrong-name":
      return `The certificate at ${host} is for another server. Check the server's name in Settings.`;
    case "revoked":
      return `The certificate of ${host} was revoked. Whoever runs the server has to replace it; Tern keeps trying.`;
    case "untrusted":
      return `The certificate of ${host} is from an issuer this computer does not trust.`;
  }
}
