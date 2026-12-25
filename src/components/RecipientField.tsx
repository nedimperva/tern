import { createResource, createSignal, createUniqueId, For, Show, type JSX } from "solid-js";
import { api, type Contact } from "../api";
import { settings } from "../settings";

/** A plausible address: something@something.tld. The server has the last word; this only flags typos. */
export const validAddress = (a: string) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(a);

/** "Ada <ada@x.com>" or a bare address → the address. */
const addressOf = (s: string) => s.match(/<([^>]+)>/)?.[1].trim() ?? s.trim();

/** Splits typed or pasted text into addresses ("a@x, b@y; Ada <c@z>"). */
export function splitAddresses(text: string): string[] {
  return text
    .split(/[,;\n]+/)
    .map(addressOf)
    .filter(Boolean);
}

/** What Tern knows of addresses (from contacts), asked once per address while the app runs. */
const people = new Map<string, Promise<Contact>>();
const known = new Map<string, string>();
/** The name a chip already showed for this address, without asking again. */
export const knownName = (address: string) => known.get(address.toLowerCase()) ?? "";
function personAt(address: string): Promise<Contact> {
  const key = address.toLowerCase();
  let found = people.get(key);
  if (!found) {
    found = api
      .contacts(address)
      .then((list) => list.find((c) => c.email.toLowerCase() === key) ?? { email: address, name: "", written: false })
      // Not known either way: nothing to warn about.
      .catch(() => ({ email: address, name: "", written: true }));
    people.set(key, found);
    void found.then((c) => known.set(key, c.name));
  }
  return found;
}

/** Whether someone else Tern knows goes by the same name, so a chip with only the name could be the wrong person
 * (idea 125). Asked once per name while the app runs. */
const twins = new Map<string, Promise<boolean>>();
function hasTwin(name: string, address: string): Promise<boolean> {
  const key = `${name.trim().toLowerCase()}\n${address.toLowerCase()}`;
  let found = twins.get(key);
  if (!found) {
    found = name.trim()
      ? api
          .contacts(name.trim())
          .then((list) =>
            list.some((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase() && c.email.toLowerCase() !== address.toLowerCase()),
          )
          .catch(() => false)
      : Promise.resolve(false);
    twins.set(key, found);
  }
  return found;
}

/** Two letters for a chip: the name's first and last word, else the address. */
function initials(name: string, address: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length > 1) return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  return (words[0] ?? address).slice(0, 2).toUpperCase();
}

/** One address as a chip: initials and the name when Tern knows one, the address on hover. */
function Chip(props: { address: string; outside: boolean; added: boolean; onRemove: () => void }) {
  const [person] = createResource(() => props.address, personAt);
  const name = () => person()?.name;
  // Amber is for a surprise: somebody outside the person never wrote to, or whom Reply all brought in (idea 176).
  const surprise = () => props.outside && (props.added || person()?.written === false);
  const [twin] = createResource(name, (n) => hasTwin(n, props.address));
  const valid = () => validAddress(props.address);
  const title = () =>
    !valid()
      ? `${props.address} does not look like an address`
      : props.outside
        ? `${props.address}, outside your organisation${props.added ? ", added by Reply all" : person()?.written === false ? ", and new to you" : ""}`
        : twin()
          ? `${props.address}: you know more than one ${name()}`
          : props.address;
  return (
    <span class="chip" classList={{ invalid: !valid(), outside: valid() && surprise() }} title={title()}>
      <span class="initials" aria-hidden="true">
        {initials(name() ?? "", props.address)}
      </span>
      <span class="who">{name() || props.address}</span>
      <Show when={valid() && (surprise() || twin())}>
        <span class="domain">{props.address.slice(props.address.lastIndexOf("@") + 1)}</span>
      </Show>
      <button type="button" tabIndex={-1} aria-label={`Remove ${props.address}`} onClick={props.onRemove}>
        ×
      </button>
    </span>
  );
}

/** A To/Cc/Bcc row: addresses as chips, typed into a field at the end (docs/design/ui.md §4.4). */
export function RecipientField(props: {
  label: string;
  value: string[];
  onChange: (v: string[]) => void;
  ref?: (el: HTMLInputElement) => void;
  /** Whether an address is outside the sender's organisation; its chip says so. */
  outside?: (address: string) => boolean;
  /** Whether Reply all brought the address in, rather than the person. */
  added?: (address: string) => boolean;
  /** At the end of the row (To's Cc and Bcc buttons). */
  after?: JSX.Element;
  /** Shown while there is nobody yet. */
  placeholder?: string;
}) {
  const [text, setText] = createSignal("");
  // Suggestions for what is being typed, and which one ↑/↓ points at.
  // A group (idea 126) is offered like a person and comes in as everyone in it.
  const [people, setPeople] = createSignal<{ email: string; name: string; group?: string[] }[]>([]);
  const [pointed, setPointed] = createSignal(0);
  let asked = 0;
  let input!: HTMLInputElement;
  const suggest = async (q: string) => {
    const ticket = ++asked;
    const found = q.trim().length ? await api.contacts(q.trim()).catch(() => []) : [];
    if (ticket !== asked) return;
    const word = q.trim().toLowerCase();
    const groups = word
      ? settings.groups
          .filter((g) => g.name.toLowerCase().includes(word) && g.emails.some((e) => !props.value.includes(e)))
          .map((g) => ({ email: "", name: g.name, group: g.emails }))
      : [];
    setPeople([...groups, ...found.filter((p) => !props.value.includes(p.email))]);
    setPointed(0);
  };
  const pick = (p: { email: string; group?: string[] }) => {
    const add = (p.group ?? [p.email]).filter((e) => !props.value.includes(e));
    if (add.length) props.onChange([...props.value, ...add]);
    setText("");
    setPeople([]);
  };

  const commit = () => {
    const found = splitAddresses(text());
    if (found.length) props.onChange([...props.value, ...found.filter((a) => !props.value.includes(a))]);
    setText("");
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const open = people().length > 0;
    if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      setPointed((pointed() + (e.key === "ArrowDown" ? 1 : people().length - 1)) % people().length);
      return;
    }
    if (open && ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === "Tab")) {
      e.preventDefault();
      pick(people()[pointed()]);
      return;
    }
    if (open && e.key === "Escape") {
      // Closes the suggestions, not compose.
      e.preventDefault();
      e.stopPropagation();
      setPeople([]);
      return;
    }
    if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === "," || e.key === ";" || (e.key === "Tab" && text().trim())) {
      if (!text().trim()) return;
      e.preventDefault();
      commit();
    } else if (e.key === "Backspace" && !text() && props.value.length) {
      // Takes the last chip back into the field to edit.
      e.preventDefault();
      const last = props.value[props.value.length - 1];
      props.onChange(props.value.slice(0, -1));
      setText(last);
    }
  };

  const onPaste = (e: ClipboardEvent) => {
    const pasted = e.clipboardData?.getData("text") ?? "";
    if (!/[,;\n]/.test(pasted)) return;
    e.preventDefault();
    setText(text() + pasted);
    commit();
  };

  const listId = createUniqueId();
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a click on the field's empty space puts the cursor in its input
    <div class="field recipients" onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), input.focus())}>
      <span class="label">{props.label}</span>
      <For each={props.value}>
        {(a, i) => (
          <Chip address={a} outside={props.outside?.(a) ?? false} added={props.added?.(a) ?? false} onRemove={() => props.onChange(props.value.filter((_, j) => j !== i()))} />
        )}
      </For>
      <input
        ref={(el) => ((input = el), props.ref?.(el))}
        value={text()}
        onInput={(e) => (setText(e.currentTarget.value), void suggest(e.currentTarget.value))}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onBlur={() => (asked++, setPeople([]), commit())}
        role="combobox"
        placeholder={props.value.length ? undefined : props.placeholder}
        aria-label={props.label}
        aria-autocomplete="list"
        aria-expanded={people().length > 0}
        aria-controls={listId}
        aria-activedescendant={people().length ? `${listId}-${pointed()}` : undefined}
      />
      {props.after}
      <Show when={people().length}>
        <div class="suggestions" role="listbox" id={listId} aria-label="Suggestions">
          <For each={people()}>
            {(p, i) => (
              // biome-ignore lint/a11y/useFocusableInteractive: focus stays in the input, which points here with aria-activedescendant
              <div
                id={`${listId}-${i()}`}
                role="option"
                aria-selected={i() === pointed()}
                classList={{ pointed: i() === pointed() }}
                onMouseDown={(e) => (e.preventDefault(), pick(p))}
              >
                <span class="name">{p.name || p.email}</span>
                <Show when={p.group} fallback={<Show when={p.name}><span class="addr">{p.email}</span></Show>}>
                  {(g) => <span class="addr">Group · {g().length === 1 ? "1 person" : `${g().length} people`}</span>}
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
