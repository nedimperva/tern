// What to call who wrote: people by their first name, companies by their whole name (idea 148), as "Start with Code"
// and "Recent with Cloud" name nobody. A guess from the name and the address; when neither says, it is a person.

const ROLE =
  /^(no-?reply|do-?not-?reply|info|support|help|hello|hi|team|news|newsletter|billing|accounts?|invoices?|payments?|orders?|sales|shop|store|service|contact|office|admin|bookings?|reservations?|reservation|tickets?|receipts?|notifications?|notify|alerts?|security|updates?|marketing|mail|mailer|post|kontakt|prodaja|podrska|racuni|narudzbe|obavijesti)([.+_\d-]|$)/i;
const COMPANY =
  /(?<![\p{L}\p{N}])(inc|ltd|llc|gmbh|ag|bv|oy|plc|corp|co|company|d\.?o\.?o|team|support|services?|shop|store|banka?|hotel|hosting|host|cloud|rail|railways?|airlines?|airways|coffee|caf[eé]|restaurant|school|university|clinic|hospital|studios?|group|labs?|media|news|newsletter|daily|weekly|online|digital|software|systems|solutions|technolog(?:y|ies)|insurance|energy|telecom|express|delivery|logistics|travel|tickets|booking|museum|theatre|cinema|club|gym|market|foundation|association|council|office|billing|accounts|notifications?|alerts|security|forge|hub|payments?|škola|fakultet|osiguranje|općina|opština|apoteka|ljekarna|trgovina|servis)(?![\p{L}\p{N}])/iu;
const TITLE = /^(dr|prof|mr|mrs|ms|mag|ing|dipl)\.?$/i;

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").toLowerCase();
const words = (name: string) => name.trim().split(/\s+/).filter(Boolean);

/** Whether mail under this name comes from a company, a shop or a system rather than a person. */
export function isCompany(name: string, addr = ""): boolean {
  const [local = "", domain = ""] = plain(addr).split("@");
  if (ROLE.test(local)) return true;
  const parts = words(plain(name)).map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""));
  // "Ana Rossi" at ana.rossi@…, or arossi@…: a person, whatever their name spells.
  if (parts.some((w) => w.length >= 3 && local.includes(w))) return false;
  const site = domain.split(".").slice(0, -1).join("").replace(/[^\p{L}\p{N}]/gu, "");
  if (parts.length > 1 && site && site.includes(parts.join(""))) return true;
  return /[\d&/]|\.(com|io|org|net|app)\b/i.test(name) || COMPANY.test(name);
}

/** "Priya" for Priya Nair, "Cloud Host" for Cloud Host; with no name, what stands before the @. */
export function callName(name: string, addr = ""): string {
  const said = name.trim();
  if (!said || said.includes("@")) return (said || addr).split("@")[0];
  const parts = words(said);
  if (parts.length < 2 || isCompany(said, addr)) return said;
  // "Nair, Priya".
  if (parts[0].endsWith(",")) return parts[1];
  return TITLE.test(parts[0]) ? `${parts[0]} ${parts[1]}` : parts[0];
}
