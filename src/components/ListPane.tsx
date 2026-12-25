import { sidebarKey } from "../app/panes";
import { createEffect, createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { go, isSaved, loadMore, searchBest, searchServer, searchTotal, serverFound, splitIndex, SPLITS, tabUnread, title, toggleSaved, toggleSelected } from "../app/list";
import { open } from "../app/conversation";
import { act, aimed, blockSender, screen } from "../app/actions";
import { waitingFor } from "../app/ahead";
import { labelName } from "../app/labels";
import { bindings } from "../app/bindings";
import { drag, startDrag } from "../app/drag";
import { aimAt, aimDone, rowMenu } from "../app/rowMenu";
import { PointerMenu } from "./ActionMenu";
import { keyOf, withGroups } from "../app/rows";
import { dropSearchChip, setSearchWords, splitSearch, toggleSearchFilter } from "../searchTokens";
import {
  putAway,
  accounts,
  docked,
  focus,
  listed,
  openRow,
  partial,
  query,
  role,
  rows,
  searchBox,
  target,
  searching,
  selection,
  setFocus,
  setQuery,
  setSnoozing,
} from "../app/state";
import { coverage, inboxZero, listedHere } from "../app/status";
import { ROW_HEIGHTS, settings, SPLIT_ROW_EXTRA } from "../settings";
import { colourOf, labelColour } from "../colours";
import { hitWords } from "../hits";
import { newMessage } from "../app/composing";
import { api, type Target, type ThreadRow } from "../api";
import { ConversationRow, participants } from "./ConversationRow";
import { Avatar } from "./ConversationView";
import { Icon, type IconName } from "./Icon";
import { Chip, Ticks } from "./Filters";
import { SelectionBar } from "./SelectionBar";
import { SyncButton } from "./SyncButton";
import { InboxZero } from "./InboxZero";
import { rowId } from "../motion";
import { VirtualList } from "./VirtualList";
import { backGroup, dayHeading } from "../listDays";

/** The height of a day heading in the list. */
const DAY_HEADING = 30;

/** What an empty view says (idea 22): how mail gets here, with the key that does it. */
const EMPTY: Record<string, { icon: IconName; title: string; line: JSX.Element }> = {
  snoozed: { icon: "clock", title: "Nothing snoozed", line: <>Press <kbd>H</kbd> on a conversation to send it away until later. It comes back to the inbox, unread, when it's due.</> },
  later: { icon: "book-open", title: "Nothing to read later", line: <>Press <kbd>Shift L</kbd> on a conversation to keep it here for when there's time.</> },
  starred: { icon: "star", title: "Nothing starred", line: <>Press <kbd>S</kbd> on a conversation to keep it here.</> },
  marked: { icon: "highlighter", title: "Nothing marked", line: <>Select words in a message and mark them; the conversation shows here.</> },
  new_people: { icon: "user-plus", title: "Nobody new", line: <>First mail from someone you haven't written to waits here until you let them in.</> },
  drafts: { icon: "pen-line", title: "No drafts", line: <>A mail you start and leave is kept here.</> },
  sent: { icon: "send", title: "Nothing sent yet", line: <>Mail you send shows here.</> },
  bulk: { icon: "inbox", title: "Nothing in Other", line: <>Newsletters, notifications and receipts land here.</> },
  junk: { icon: "shield-check", title: "No spam", line: <>Mail the server or you mark as spam (<kbd>!</kbd>) waits here.</> },
};
function Empty() {
  const e = () => EMPTY[role()];
  return (
    <Show when={listedHere()} fallback={<div class="empty" />}>
      <Show when={e()} fallback={<div class="empty">Nothing here.</div>}>
        {(e) => (
          <div class="empty told">
            <div>
              <span class="empty-icon">
                <Icon name={e().icon} size={22} />
              </span>
              <h2>{e().title}</h2>
              <p>{e().line}</p>
            </div>
          </div>
        )}
      </Show>
    </Show>
  );
}

/** The icon a split tab falls back to where there is no room for its name (Lucide, see Icon.tsx). */
const TAB_ICON: Record<string, IconName> = {
  important: "circle-alert",
  bulk: "mail",
  starred: "star",
  new_people: "user-plus",
  inbox: "inbox",
};
const tabRole = (t: Target) => ("role" in t ? t.role : "");

/** The conversation list with its header (splits, search) and the status strip under it. */
export function ListPane(props: {
  /** A conversation is open beside the list, so rows are narrow. */
  split: boolean;
  /** Search words to light up in the rows. */
  hits?: string[];
  /** Conversations that need the person, for the dot in their rows. */
  needsYou: ReadonlySet<string>;
}) {
  // A list that mixes accounts (the inboxes, splits, search) marks each row with its account's colour, but only
  // when its rows really come from more than one: All Inboxes with one account's mail looks like that account's.
  const mixed = createMemo(() => {
    if (accounts().length < 2 || !(searching() || "role" in target())) return false;
    const first = rows()[0]?.accountId;
    return rows().some((r) => r.accountId !== first);
  });
  const accountOf = (row: ThreadRow) => {
    const a = mixed() ? accounts().find((x) => x.id === row.accountId) : undefined;
    return a ? { colour: colourOf(accounts(), a.id), email: a.email } : undefined;
  };
  // j and k move the focus with the keys anywhere in the window, so a screen reader hears the focused conversation
  // here; while the list itself has focus, aria-activedescendant says it instead.
  const spoken = createMemo(() => {
    const row = rows()[focus()];
    if (!row || document.activeElement?.classList.contains("vlist")) return "";
    return `${participants(row)}, ${row.subject || "no subject"}${row.unread ? ", unread" : ""}, ${focus() + 1} of ${rows().length}`;
  });
  /** The search's result count: everything it finds, not the page read so far (idea 107). */
  const foundCount = () => {
    const n = Math.max(searchTotal() ?? 0, rows().length);
    return n === 1 ? "1 found" : `${n.toLocaleString()} found`;
  };
  /** Read later says how long each one takes to read, from what the morning screen worked out. */
  const [readMinutes, setReadMinutes] = createSignal<Map<number, number | null> | null>(null);
  createEffect(() => {
    if (role() !== "later") return setReadMinutes(null);
    const ids = rows().map((r) => r.id);
    void api.readingMinutes(ids).then((m) => role() === "later" && setReadMinutes(new Map(m)), () => {});
  });
  /** A row's hover buttons act on that row alone, as its key would on the focused one. */
  const quick = (row: ThreadRow, what: "done" | "snooze" | "star") =>
    what === "done" ? void act("archive", [row]) : what === "snooze" ? setSnoozing([row]) : void act(row.flagged ? "unstar" : "star", [row]);
  /** Somebody new, answered on their row (idea 174): as the keys do it to the focused one. */
  const decide = (row: ThreadRow, what: "in" | "other" | "block") => {
    aimAt(row);
    void (what === "block" ? blockSender(false, row, withGroups([row])) : screen(what === "other"));
    aimDone();
  };
  /** A right-click's menu, where the pointer was; the menu key opens it under the focused row. */
  const [rowsMenu, setRowsMenu] = createSignal<{ x: number; y: number } | null>(null);
  const menuFor = (e: MouseEvent, row: ThreadRow) => {
    e.preventDefault();
    e.stopPropagation();
    aimAt(row);
    setRowsMenu({ x: e.clientX, y: e.clientY });
  };
  const menuByKey = (e: MouseEvent) => {
    const row = rows()[focus()];
    const box = row && document.getElementById(rowId(row))?.getBoundingClientRect();
    if (!box) return;
    e.preventDefault();
    aimAt(row);
    setRowsMenu({ x: box.left + 40, y: box.bottom });
  };
  /** Rows the server's search added beyond what was found here. */
  const added = () => rows().filter((r) => r.fromServer).length;
  const onSearchKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      setQuery("");
      searchBox.input?.blur();
    } else if (e.key === "Enter" || e.key === "ArrowDown") {
      e.preventDefault();
      searchBox.input?.blur();
    }
  };

  // Search grows over the tabs while it has the focus or holds a search (canvas "Tern title bar ideas", 3). Its
  // filters (`from:ana`, `is:unread`) show as chips before the words; a filter becomes a chip once a space follows
  // it, so one still being typed stays in the field.
  const [searchFocused, setSearchFocused] = createSignal(false);
  const growing = () => searchFocused() || searching();
  // Day headings in the full-width list where rows run newest first by date; not in the narrow column beside a
  // conversation, search results, Snoozed (sorted by when they come back) or New people (a row per person).
  /** How many are put away here, as the sidebar says it. */
  const kept = () => (searching() ? 0 : role() === "snoozed" ? putAway()[0] : role() === "later" ? putAway()[1] : 0);
  /** Snoozed mail stands under the day it returns, not the day it came. */
  const returning = () => !searching() && role() === "snoozed";
  const backHeading = (row: ThreadRow, above: ThreadRow | undefined) => {
    const day = row.snoozedUntil == null ? null : backGroup(row.snoozedUntil);
    return day && (!above?.snoozedUntil || backGroup(above.snoozedUntil) !== day) ? day : null;
  };
  const dated = () => !props.split && !searching() && !["snoozed", "new_people", "later"].includes(role());
  /** Some row has a label, so the rows keep a column for them and every snippet stops at the same place. */
  const labelled = createMemo(() => rows().some((r) => r.labels?.length));
  const parsed = createMemo(() => splitSearch(query()));
  const chips = () => parsed().chips;
  const words = () => parsed().words;
  const setWords = (text: string) => setQuery(setSearchWords(query(), text));
  const dropChip = (chip: string) => {
    setQuery(dropSearchChip(query(), chip));
    searchBox.input?.focus();
  };
  /** Filters a tap adds, each a filter the search already understands; beside results they wait in one menu, so who,
   * which files and which label the results share always fit (idea 170). */
  const QUICK: [string, string][] = [
    ["Unread", "is:unread"],
    ["Starred", "is:starred"],
    ["With files", "has:file"],
    ["This week", "newer_than:7d"],
    ["Marked", "has:marks"],
    ["Sent", "in:sent"],
  ];
  /** The filter menu's ticks: what changed goes in or out of the search, which keeps the focus where it is. */
  const setQuick = (picked: string[]) => {
    for (const [, token] of QUICK) if (picked.includes(token) !== chips().includes(token)) setQuery(toggleSearchFilter(query(), token));
  };
  const toggleQuick = (token: string) => {
    setQuery(toggleSearchFilter(query(), token));
    searchBox.input?.focus();
  };

  /** The filters a tap adds, as a panel under the field until there are results. */
  const Quick = () => (
    <fieldset class="search-quick">
      <legend class="kicker">Narrow it</legend>
      <div class="quick-row">
        <For each={QUICK}>
          {([name, token]) => (
            <button
              type="button"
              classList={{ on: chips().includes(token) }}
              aria-pressed={chips().includes(token)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleQuick(token)}
            >
              {name} <code>{token}</code>
            </button>
          )}
        </For>
      </div>
      {/* The words each chip adds show on it, so they can be typed next time (idea 16). */}
      <p class="quick-hint">Or type them. Quote a phrase, put - before a word to leave it out.</p>
    </fieldset>
  );
  const filtersDocked = () => searching() && rows().length > 0;
  /** Results that lead: "Best matches", then the rest by date. */
  const ranked = createMemo(() => searching() && !!rows()[0]?.best);
  const bestHeading = (row: ThreadRow, above: ThreadRow | undefined) => (!above ? "Best matches" : above.best && !row.best ? "Newest first" : null);
  /** Who, which files and which label the results share, a click away (ui.md §4.1a). */
  const Shared = () => {
    const best = () => (searchBest()?.query === query().trim() ? searchBest() : null);
    const count = (n: number) => `${n.toLocaleString()}${best()?.more ? "+" : ""}`;
    const quoted = (v: string) => (/\s/.test(v) ? `"${v}"` : v);
    const has = (token: string) => query().toLowerCase().includes(token.toLowerCase());
    const plain = () => (hitWords(words()).length === 1 ? hitWords(words())[0] : "");
    return (
      <Show when={best()}>
        {(b) => (
          <>
            <Show when={!has("from:") && b().person}>
              {(p) => (
                <button type="button" class="shared" title={`Only mail from ${p().email}`} onClick={() => toggleQuick(`from:${p().email}`)}>
                  <Avatar addr={p().email} name={p().name} />
                  {p().name || p().email} <span>{count(p().count)}</span>
                </button>
              )}
            </Show>
            <Show when={!has("filename:") && plain() && b().files}>
              <button type="button" class="shared" onClick={() => setQuery(`filename:${quoted(plain())} `)}>
                <Icon name="paperclip" size={14} />
                Files named {plain()} <span>{b().files.toLocaleString()}</span>
              </button>
            </Show>
            <Show when={!has("in:") && !has("label:") && b().label}>
              {(l) => (
                <button type="button" class="shared" title={`Only mail in ${l().name}`} onClick={() => toggleQuick(`in:${quoted(l().name.toLowerCase())}`)}>
                  <i class="label-dot" style={{ "--label": labelColour(l().name) }} />
                  {labelName(l().name)} <span>{count(l().count)}</span>
                </button>
              )}
            </Show>
            <Show when={b().person || b().files || b().label}>
              <span class="rule" />
            </Show>
          </>
        )}
      </Show>
    );
  };

  /** Which list this is and searching it: in Tern's own title bar when there is one, else a row of its own. One
   * element (`display: contents`, so the row's layout holds), not loose parts: loose, swapping the tabs for
   * "Search: …" on the first letter took the search field out and put it back, and it lost the focus. */
  const Head = () => (
    <div class="list-head" classList={{ growing: growing() }}>
      <Show when={!growing()}>
        <Show
          when={splitIndex() >= 0 && !searching()}
          fallback={
            <h2>
              {title()}
              <Show when={kept()}>{(n) => <span class="count">{n()}</span>}</Show>
            </h2>
          }
        >
          <div class="splits" role="tablist" aria-label="Inbox views">
            <For each={SPLITS()}>
              {(s, i) => (
                <button
                  role="tab"
                  aria-selected={i() === splitIndex()}
                  classList={{ active: i() === splitIndex(), people: "role" in s.target && s.target.role === "new_people" }}
                  onClick={() => go(s.target)}
                  title={"role" in s.target && s.target.role === "new_people" ? "First mail from people you haven't written to (G N)" : s.name}
                  aria-label={"role" in s.target && s.target.role === "new_people" ? `New people, ${tabUnread(s.target)} waiting` : s.name}
                >
                  {/* A word; its icon takes over only where the words can't all fit (styles.css). */}
                  <Icon name={TAB_ICON[tabRole(s.target)] ?? "inbox"} size={13} />
                  <span class="name">{s.name}</span>
                  <Show when={tabUnread(s.target)}>
                    <span class="count">{tabUnread(s.target)}</span>
                  </Show>
                </button>
              )}
            </For>
          </div>
        </Show>
      </Show>
        <div class="search-box" classList={{ open: growing() }} title={growing() ? undefined : "Search (/)"}>
          <Icon name="search" size={14} />
          <For each={growing() ? chips() : []}>
            {(c) => (
              <button type="button" class="chip" title={`Remove ${c}`} onMouseDown={(e) => e.preventDefault()} onClick={() => dropChip(c)}>
                {c}
                <Icon name="x" size={11} />
              </button>
            )}
          </For>
          <input
            ref={(el) => (searchBox.input = el)}
            class="search"
            aria-label="Search mail"
            placeholder={chips().length && growing() ? "" : "Search"}
            value={growing() ? words() : query()}
            onInput={(e) => setWords(e.currentTarget.value)}
            onKeyDown={(e) => {
              // Backspace at the start takes the last chip off.
              if (e.key === "Backspace" && !e.currentTarget.value && chips().length) {
                e.preventDefault();
                dropChip(chips()[chips().length - 1]);
                return;
              }
              onSearchKey(e);
            }}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
          />
          <Show when={searching() && rows().length}>
            <span class="found">{foundCount()}</span>
            <button type="button" class="clear" aria-label="Clear the search" title="Clear the search (Esc)" onMouseDown={(e) => e.preventDefault()} onClick={() => (setQuery(""), searchBox.input?.blur())}>
              <Icon name="x" size={14} />
            </button>
          </Show>
          {/* Before there are results the filters float under the field; after, they take a row under the count, so
              they stop covering the first results (idea 100). */}
          <Show when={searchFocused() && !filtersDocked()}>
            <Quick />
          </Show>
        </div>
        <Show when={searching()}>
          <button
            class="link save-search"
            classList={{ on: isSaved() }}
            title={isSaved() ? "Take this search out of the rail" : "Keep this search in the rail and the command palette"}
            onClick={toggleSaved}
          >
            {isSaved() ? "Saved" : "Save search"}
          </button>
        </Show>
    </div>
  );

  return (
    // In Starred every row is starred, so the stars say nothing there (idea 42).
    <main class="list-pane" classList={{ starred: role() === "starred", labelled: labelled() }}>
      {/* The list's head: tabs, search and sync. With the sidebar docked its toggle and New mail are in the
          sidebar's own head; without it they lead here. */}
      <header class="list-header" data-tauri-drag-region="deep">
        <Show when={!docked()}>
          <button
            type="button"
            class="icon-button"
            onClick={sidebarKey}
            title="Show the sidebar (Ctrl+\)"
            aria-label="Show the sidebar"
          >
            <Icon name="panel-left" size={17} />
          </button>
          <button type="button" class="icon-button new-mail" onClick={newMessage} title="New mail (C)" aria-label="New mail">
            <Icon name="plus" size={17} />
          </button>
        </Show>
        <Show when={selection().size > 0} fallback={<Head />}>
          <SelectionBar narrow={props.split} />
        </Show>
        <Show when={!selection().size}>
          <SyncButton />
        </Show>
      </header>
      {/* What the results share and the filters that narrow them, one row; what was searched how, and the server's
          search, end it (ui.md §4.1a). */}
      <Show when={searching() && (rows().length || partial())}>
        <div class="search-note">
          <Show when={filtersDocked()}>
            <div class="search-chips">
              <Shared />
              <Chip label="Filter" set={false}>
                {() => <Ticks items={QUICK.map(([label, value]) => ({ label, value }))} picked={QUICK.map(([, t]) => t).filter((t) => chips().includes(t))} onChange={setQuick} />}
              </Chip>
            </div>
          </Show>
          <Show when={partial()}>
            <Show
              when={serverFound().query === query().trim() ? serverFound() : null}
              fallback={
                <button type="button" class="link server-link" onClick={() => void searchServer()}>
                  <Icon name="globe" size={13} />
                  Search the server too
                </button>
              }
            >
              {(s) => (
                <span class="server-said" role="status">
                  {s().state === "busy"
                    ? "Searching the server…"
                    : s().state === "error"
                      ? `The server search didn't work: ${s().error}`
                      : added()
                        ? `The server found ${added() === 1 ? "1 more" : `${added()} more`}, below; their text is on its way.`
                        : "The server found nothing more."}
                </span>
              )}
            </Show>
          </Show>
        </div>
      </Show>
      <Show
        when={rows().length}
        fallback={
          <Show
            when={inboxZero()}
            fallback={
              <Show when={searching()} fallback={<Empty />}>
                <div class="empty search-help">
                  <p>Nothing found.</p>
                  <p>
                    Search also takes filters: <code>from:</code> <code>to:</code> <code>with:</code> <code>subject:</code> <code>is:unread</code>{" "}
                    <code>is:starred</code> <code>is:marked</code> <code>has:note</code> <code>is:snoozed</code>{" "}
                    <code>has:attachment</code> <code>filename:pdf</code> <code>in:sent</code>{" "}
                    <code>before:2026-01-31</code> <code>newer_than:7d</code> <code>larger:5m</code>. Quote a
                    phrase, put <code>-</code> before what to leave out, <code>OR</code> between words for either.
                  </p>
                </div>
              </Show>
            }
          >
            <InboxZero accounts={accounts()} />
          </Show>
        }
      >
        <div class="visually-hidden" aria-live="polite">
          {spoken()}
        </div>
        <Show when={rowsMenu()} keyed>
          {(at) => <PointerMenu x={at.x} y={at.y} label="Actions" items={() => rowMenu(bindings())} onClose={() => (setRowsMenu(null), aimDone())} />}
        </Show>
        <VirtualList
          onMenuKey={menuByKey}
          items={rows()}
          rowHeight={ROW_HEIGHTS[settings.density] + (props.split ? SPLIT_ROW_EXTRA : 0)}
          selected={focus()}
          label={searching() ? `Search results for ${query()}` : title()}
          activeId={rows()[focus()] ? rowId(rows()[focus()]) : undefined}
          onEnd={loadMore}
          heading={returning() ? backHeading : dated() ? (row, above) => dayHeading(row, above) : ranked() ? bestHeading : undefined}
          headingHeight={DAY_HEADING}
          resetKey={listed()}
          foot={
            <Show when={searching() ? partial() && coverage() : role() === "new_people" && "First mail from people you have never written to. Let in brings theirs to Important from now on."}>
              {(said) => <p class="rows-foot">{said()}</p>}
            </Show>
          }
        >
          {(row, index) => (
            <ConversationRow
              row={row}
              focused={index() === focus()}
              selected={selection().has(keyOf(row))}
              narrow={props.split}
              dated={dated() || returning()}
              needsYou={props.needsYou.has(keyOf(row))}
              hits={props.hits}
              account={accountOf(row)}
              id={rowId(row)}
              onClick={(e) => {
                setFocus(index());
                if (e.shiftKey || e.ctrlKey || e.metaKey) toggleSelected(row);
                else {
                  startDrag(e, row);
                  if (openRow()) void open(row);
                }
              }}
              onMenu={(e) => menuFor(e, row)}
              aimed={!!rowsMenu() && aimed()?.some((r) => keyOf(r) === keyOf(row))}
              dragged={drag()?.rows.some((r) => keyOf(r) === keyOf(row))}
              onOpen={() => open(row)}
              sent={role() === "sent" && !searching()}
              unanswered={role() === "sent" && !searching() && !props.split && !!waitingFor(row)}
              onScreen={role() === "new_people" && !searching() && !props.split && !selection().size ? (what) => decide(row, what) : undefined}
              minutes={readMinutes()?.get(row.id)}
              onQuick={props.split || selection().size > 0 || role() === "new_people" ? undefined : (what) => quick(row, what)}
            />
          )}
        </VirtualList>
      </Show>
    </main>
  );
}
