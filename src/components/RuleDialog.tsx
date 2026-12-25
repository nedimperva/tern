// "From now on" (docs/design/ui.md §4.8, canvas "Tern next ideas", 11): a rule that starts from one mail, reads as a
// sentence, and says what it would have caught before it is turned on.

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { api, type MessageRow, type Rule, type RuleCatch } from "../api";
import { accountOf, folderName } from "../app/actions";
import { load } from "../app/list";
import { accounts, folders, setRulesTick } from "../app/state";
import { showToast } from "../app/toast";
import { when } from "../listDays";
import { commonWord } from "../rules";
import { Dropdown } from "./Dropdown";
import { Icon } from "./Icon";

const SHOWN = 4;

export function RuleDialog(props: { mail: MessageRow; /** The rule to change; else a new one. */ rule?: Rule; onClose: () => void }) {
  const m = props.mail;
  const old = props.rule;
  const sender = m.fromAddr.toLowerCase();
  const domain = sender.split("@")[1];
  const places = folders().filter((f) => f.accountId === m.accountId && ["other", "label"].includes(f.role));
  const archives = folders().some((f) => f.accountId === m.accountId && ["archive", "all"].includes(f.role));
  const [rule, setRule] = createSignal<Rule>(old ?? {
    id: 0, accountId: m.accountId, from: sender, subject: "", to: "", attachment: false,
    place: archives ? "archive" : "inbox", read: false, star: false, created: 0,
  });
  const set = (part: Partial<Rule>) => setRule({ ...rule(), ...part });
  const [caught, setCaught] = createSignal<RuleCatch | null>(null);
  const [all, setAll] = createSignal(false);
  const [now, setNow] = createSignal(true);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const mine = createMemo(() => {
    const a = accounts().find((x) => x.id === m.accountId);
    return a ? [a.email, ...(a.aliases ?? []).map((x) => x.email)] : [];
  });
  const does = () => rule().place !== "inbox" || rule().read || rule().star;
  const narrows = () => !!(rule().from || rule().subject.trim() || rule().to);

  // The sentence starts from this mail: its sender, and the word their subjects share.
  onMount(async () => {
    if (old) return;
    try {
      const other = (await api.tryRule(rule())).newest.filter((r) => r.id !== m.id).map((r) => r.subject);
      if (!rule().subject) set({ subject: commonWord(m.subject, other) });
    } catch {}
  });
  const asked = createMemo(() => JSON.stringify({ ...rule(), place: "", read: false, star: false }));
  let timer: number | undefined;
  let turn = 0;
  createEffect(
    on(asked, () => {
      clearTimeout(timer);
      const mineTurn = ++turn;
      timer = window.setTimeout(() => {
        if (!narrows()) return setCaught(null);
        api.tryRule(rule()).then((c) => mineTurn === turn && setCaught(c), (e) => setError(String(e)));
      }, 150);
    }),
  );
  onCleanup(() => clearTimeout(timer));

  const placeValue = () => {
    const p = rule().place;
    return typeof p === "string" ? p : `=${p.folder}`;
  };
  const placeName = () => {
    const p = rule().place;
    return typeof p === "string" ? "" : folderName(folders().find((f) => f.accountId === m.accountId && f.name === p.folder));
  };
  const count = (n: number) => (n === 1 ? "1 mail" : `${n.toLocaleString()} mails`);
  const since = () => {
    const at = caught()?.since;
    if (at == null) return "";
    const d = new Date(at * 1000);
    const year = d.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
    return ` since ${d.toLocaleDateString(undefined, { month: "long", year })}`;
  };
  const save = async () => {
    if (busy() || !does() || !narrows()) return;
    setBusy(true);
    try {
      const ids = now() ? (caught()?.inbox ?? []) : [];
      if (old) await api.removeRule(old.id);
      const [id, done] = await api.addRule({ ...rule(), id: 0, subject: rule().subject.trim() }, ids);
      props.onClose();
      setRulesTick((n) => n + 1);
      const off = async () => {
        await api.removeRule(id);
        if (old) await api.addRule(old, []);
        setRulesTick((n) => n + 1);
      };
      showToast(old ? "The rule is changed" : "This rule is on", done.token, off, done.token.length ? undefined : async () => void (await off()));
      void load();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };
  /** Off, with its undo; the mail it sorted stays where it is. */
  const turnOff = async () => {
    try {
      await api.removeRule(old!.id);
      props.onClose();
      setRulesTick((n) => n + 1);
      showToast("The rule is off", [], undefined, async () => {
        await api.addRule(old!, []);
        setRulesTick((n) => n + 1);
      });
    } catch (e) {
      setError(String(e));
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") props.onClose();
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey || e.target instanceof HTMLInputElement)) void save();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a click beside the dialog closes it, as Esc does
    <div class="overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()} onKeyDown={onKey}>
      <div class="rule-dialog" role="dialog" aria-modal="true" aria-labelledby="rule-title">
        <header>
          <h1 id="rule-title">{old ? "Change the rule" : "From now on"}</h1>
          <button type="button" class="icon-button" onClick={props.onClose} title="Close (Esc)" aria-label="Close">
            <Icon name="x" size={15} />
          </button>
        </header>
        <div class="says">
          Mail from{" "}
          <Dropdown
            label="From"
            value={rule().from}
            choices={[
              { value: sender, label: m.fromName || sender, detail: m.fromName ? sender : undefined },
              ...(domain ? [{ value: `@${domain}`, label: `everyone at ${domain}` }] : []),
              { value: "", label: "anyone" },
            ]}
            onChange={(from) => set({ from })}
          />{" "}
          with{" "}
          <input
            ref={(el) => queueMicrotask(() => el.focus())}
            class="token"
            aria-label="Words in the subject"
            placeholder="anything"
            size={Math.max(8, rule().subject.length + 1)}
            value={rule().subject}
            onInput={(e) => set({ subject: e.currentTarget.value })}
          />{" "}
          in the subject
          <Show when={rule().attachment}>
            {" "}and{" "}
            <button type="button" class="token" onClick={() => set({ attachment: false })} title="Take this off">
              an attachment <Icon name="x" size={12} />
            </button>
          </Show>
          <Show when={rule().to}>
            , sent to{" "}
            <button type="button" class="token" onClick={() => set({ to: "" })} title="Take this off">
              {rule().to} <Icon name="x" size={12} />
            </button>
            ,
          </Show>{" "}
          goes to{" "}
          <Dropdown
            label="Where it goes"
            value={placeValue()}
            choices={[
              { value: "inbox", label: "the inbox, as now" },
              ...(archives ? [{ value: "archive", label: "the archive" }] : []),
              ...places.map((f) => ({ value: `=${f.name}`, label: folderName(f), group: f.role === "label" ? "Labels" : "Folders" })),
            ]}
            onChange={(v) => set({ place: v === "inbox" || v === "archive" ? v : { folder: v.slice(1) } })}
          />{" "}
          and{" "}
          <Dropdown
            label="Read or unread"
            value={rule().read ? "read" : "unread"}
            choices={[
              { value: "unread", label: "stays unread" },
              { value: "read", label: "is marked read" },
            ]}
            onChange={(v) => set({ read: v === "read" })}
          />
          <Show when={rule().star}>
            {" "}and{" "}
            <button type="button" class="token" onClick={() => set({ star: false })} title="Take this off">
              is starred <Icon name="x" size={12} />
            </button>
          </Show>
        </div>
        <div class="more">
          <Show when={!rule().attachment}>
            <button type="button" class="word" onClick={() => set({ attachment: true })}>
              Only with an attachment
            </button>
          </Show>
          <Show when={mine().length > 1 && !rule().to}>
            <Dropdown class="bare" label="Only when sent to" placeholder="Only when sent to…" value="" choices={mine().map((a) => ({ value: a, label: a }))} onChange={(to) => set({ to })} />
          </Show>
          <Show when={!rule().star}>
            <button type="button" class="word" onClick={() => set({ star: true })}>
              Star it too
            </button>
          </Show>
        </div>
        <section aria-live="polite">
          <Show when={narrows()} fallback={<p class="quiet">Say who it is from, or a word in the subject.</p>}>
            <Show when={caught()} fallback={<p class="quiet">Looking through the last year…</p>}>
              {(c) => (
                <>
                  <div class="caught">
                    <h2>{c().count ? `It would have caught ${count(c().count)}${since()}` : "It would have caught nothing in the last year"}</h2>
                    <Show when={c().newest.length > SHOWN}>
                      <button type="button" class="link" onClick={() => setAll(!all())}>
                        {all() ? "Show fewer" : c().count > c().newest.length ? `Show the newest ${c().newest.length}` : "Show all"}
                      </button>
                    </Show>
                  </div>
                  <ul>
                    <For each={c().newest.slice(0, all() ? undefined : SHOWN)}>
                      {(r) => (
                        <li>
                          <span>{r.subject || "(no subject)"}</span>
                          <time>{when(r.date)}</time>
                        </li>
                      )}
                    </For>
                  </ul>
                  <Show when={c().inbox.length && does()}>
                    <label class="now">
                      <input type="checkbox" checked={now()} onChange={(e) => setNow(e.currentTarget.checked)} />
                      {`${rule().place === "inbox" ? "Do this to" : rule().place === "archive" ? "Mark" : "Move"} the ${c().inbox.length === 1 ? "one" : c().inbox.length.toLocaleString()} in the inbox now${rule().place === "archive" ? " done" : ""} too`}
                    </label>
                  </Show>
                </>
              )}
            </Show>
          </Show>
          <Show when={error()}>
            <p class="error" role="alert">
              {error()}
            </p>
          </Show>
        </section>
        <footer>
          <p>
            Runs on this computer as mail comes in{accounts().length > 1 ? ` to ${accountOf(m.accountId)}` : ""}, while Tern is open.
            <Show when={placeName()}> Mail sorted to {placeName()} makes no notification.</Show>
            <br />
            Every rule is listed in Settings, Senders.
          </p>
          <Show when={old}>
            <button type="button" class="word" onClick={() => void turnOff()}>
              Turn it off
            </button>
          </Show>
          <button type="button" class="word" onClick={props.onClose}>
            Cancel
          </button>
          <button type="button" class="primary" disabled={busy() || !does() || !narrows()} onClick={() => void save()}>
            {old ? "Save" : "Turn it on"}
          </button>
        </footer>
      </div>
    </div>
  );
}
