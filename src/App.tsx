import { batch, createMemo, lazy, onCleanup, onMount, Show, Suspense } from "solid-js";
import { api } from "./api";
import { AccountSetup } from "./components/AccountSetup";
import { CommandBar } from "./components/CommandBar";
import { Compose } from "./components/Compose";
import { ConversationView } from "./components/ConversationView";
import { EmlViewer } from "./components/EmlViewer";
import { ListPane } from "./components/ListPane";
import { DragCard } from "./components/DragCard";
import { Splitter } from "./components/Splitter";
import { Toast } from "./components/Toast";
import { ProblemsDialog } from "./components/Problems";
import { Rail } from "./components/Rail";
import { WindowButtons } from "./components/WindowButtons";
import { ShortcutSheet } from "./components/ShortcutSheet";
import { LabelPicker } from "./components/LabelPicker";
import { SnoozePicker } from "./components/SnoozePicker";
import { mailTimes } from "./snoozeTimes";
import { AskMail } from "./components/AskMail";
import { AttachmentViewer } from "./components/AttachmentViewer";
import { PerfOverlay } from "./components/PerfOverlay";
import { DayDeck } from "./components/DayDeck";
import { DayScreen } from "./components/DayScreen";
import { timeKey } from "./perf";
import { loadSettings, settings } from "./settings";
import { deck, screen, start, startDay } from "./day";
import { keyHandler } from "./keys";
import { noteKey, watchClicks } from "./coach";
import { hitWords } from "./hits";
import { act, discardProblem, setAimed, isMine, label, labelsOf, onShelf, shelve, snoozeThen, snoozeUntil, targets } from "./app/actions";
import { bindings as allBindings, commands as allCommands, menu } from "./app/bindings";
import { close, open as openConversation, openFrom, screenFromMorning, toggleMessage, watchConversation } from "./app/conversation";
import {
  composeClosed,
  composeDiscarded,
  fromLink,
  newMessage,
  openMail,
  person,
  reply,
  replyToMail,
  respond,
  editProblem,
  send,
  watchCompose,
} from "./app/composing";
import { needRows, setComingAt, watchAhead } from "./app/ahead";
import { anythingWaits, closeDeck, deckRows, doneUpdates, firstName, runDeck, runOlder } from "./app/deck";
import { forgetSearch, isTarget, go, loadSignatures, onChange, readProgress, refresh, runSearch, watchList } from "./app/list";
import { findFor, forThis } from "./app/finding";
import { reminding, remindIfQuiet, setReminding } from "./app/settled";
import { checkTodoist } from "./app/tasks";
import { watchCalendars } from "./app/calendars";
import { companionColumn, panes, split, withCompanion } from "./app/panes";
import { asRow, keyOf } from "./app/rows";
import {
  accounts,
  compose,
  composeMin,
  context,
  dialog,
  docked,
  expanded,
  folders,
  labeling,
  messageFocus,
  messages,
  online,
  openRow,
  palette,
  paletteStart,
  perf,
  problems,
  query,
  rail,
  ready,
  reviewing,
  rows,
  searching,
  settingsOpen,
  aiSide,
  certificates,
  setAccounts,
  setAiSlot,
  setCertificates,
  setComposeMin,
  setIdle,
  setLabeling,
  setOnline,
  setPalette,
  setPaletteStart,
  setProgress,
  setRail,
  setReviewing,
  setSettingsOpen,
  setSetup,
  setSheet,
  setSnoozing,
  setSyncStates,
  setUpdate,
  setViewing,
  setWaiting,
  setup,
  setWidth,
  sheet,
  signatures,
  snoozing,
  syncStates,
  ownWindowButtons,
  toggleCompanion,
  viewing,
  askingMail,
  kept,
  ruleFor,
  setRuleFor,
  toolScreen,
  eml,
  setEml,
  setAskFirst,
  setAskingMail,
} from "./app/state";
import { clock, held, late, scheduled, watchStatus } from "./app/status";
import { showToast } from "./app/toast";
// Settings open seldom: their page is a chunk of its own.
const SettingsPage = lazy(() => import("./components/SettingsPage").then((m) => ({ default: m.SettingsPage })));
// The companion loads the first time it opens: most windows never show it.
const Companion = lazy(() => import("./components/Companion").then((m) => ({ default: m.Companion })));
const FilesScreen = lazy(() => import("./components/FilesScreen").then((m) => ({ default: m.FilesScreen })));
const WaitingScreen = lazy(() => import("./components/WaitingScreen").then((m) => ({ default: m.WaitingScreen })));
const ComingScreen = lazy(() => import("./components/ComingScreen").then((m) => ({ default: m.ComingScreen })));
const RuleDialog = lazy(() => import("./components/RuleDialog").then((m) => ({ default: m.RuleDialog })));
const PaperScreen = lazy(() => import("./components/PaperScreen").then((m) => ({ default: m.PaperScreen })));

/** The main window: the sidebar when it is docked and the rest beside it. No title bar on any system: each column
 * has its own head, and on Windows the window's buttons end the rightmost one. */
export default function App() {
  if (ownWindowButtons) document.documentElement.dataset.windowButtons = "";
  return (
    <div
      class="window"
      classList={{ docked: docked(), icons: docked() && panes().icons }}
      style={{ "--rail-w": `${panes().side}px`, "--list-w": `${panes().list}px`, "--companion-w": `${panes().companion}px` }}
    >
      <div class="window-body">
        <Show when={docked()}>
          <Show when={!panes().icons} fallback={<Sidebar icons />}>
            <Sidebar docked />
          </Show>
        </Show>
        <Main />
        <Edges />
      </div>
      <Show when={ownWindowButtons}>
        <WindowButtons />
      </Show>
      <Toast />
      <DragCard />
      <Show when={ruleFor()}>
        {(m) => (
          <Suspense>
            <RuleDialog mail={m().mail} rule={m().rule} onClose={() => setRuleFor(null)} />
          </Suspense>
        )}
      </Show>
    </div>
  );
}

/** The edges between the columns, to drag. None over Files, Paper trail and the like: they take the whole width
 * beside the sidebar. */
function Edges() {
  const shown = () => ({
    side: docked(),
    list: split() && !toolScreen(),
    companion: companionColumn() && !toolScreen(),
  });
  return (
    <>
      <Show when={shown().side && !panes().icons}>
        <Splitter pane="side" shown={shown()} />
      </Show>
      <Show when={shown().list}>
        <Splitter pane="list" shown={shown()} />
      </Show>
      <Show when={shown().companion}>
        <Splitter pane="companion" shown={shown()} />
      </Show>
    </>
  );
}

/** Accounts and folders, docked beside the list (as icons when the companion needs the space) or sliding over it. */
function Sidebar(props: { docked?: boolean; icons?: boolean }) {
  return (
    <Rail
      docked={!!props.docked || !!props.icons}
      icons={props.icons}
      accounts={accounts()}
      folders={folders()}
      syncStates={syncStates()}
      isTarget={isTarget}
      onGo={go}
      onAddAccount={() => setSetup(true)}
      onClose={() => setRail(false)}
      onCompose={newMessage}
      onSettings={() => setSettingsOpen("Appearance")}
      searches={settings.savedSearches}
      searching={query().trim()}
      onSearch={runSearch}
      onForget={forgetSearch}
    />
  );
}

/** The list, the open conversation and what opens over them. Their state and what the keys do live in src/app;
 * this lays them out and starts them. */
function Main() {
  watchList();
  watchConversation();
  watchCompose();
  watchStatus();
  watchAhead();

  const hits = createMemo(() => (searching() ? hitWords(query()) : undefined));
  /** Conversations that need the person, for the dot in their rows. */
  const needsYou = createMemo(() => new Set(needRows().map(keyOf)));
  const bindings = createMemo(allBindings);
  const commands = createMemo(() => allCommands(bindings()));
  // No command by those words: search the mail for them, or ask about them where Ask your mail is on.
  const paletteFallback = (words: string) => [
    { name: `Search your mail for “${words}”`, keys: "Enter", run: () => runSearch(words) },
    ...(bindings().some((b) => b.keys === "A")
      ? [{ name: `Ask your mail about “${words}”`, run: () => (setAskFirst(words), setAskingMail(true)) }]
      : []),
  ];

  onMount(() => {
    void api.syncProgress().then(setProgress, () => {});
    api.onSyncState((id, report) => {
      batch(() => {
        setCertificates({ ...certificates(), [id]: report.certificate });
        setSyncStates({ ...syncStates(), [id]: report.state });
      });
      readProgress();
      // A lost connection can put work back in the queue without a mail change.
      void api.waiting().then(setWaiting);
    });
    void api.syncStates().then((s) => {
      const of = <K extends "state" | "certificate">(key: K) => Object.fromEntries(Object.entries(s).map(([id, r]) => [id, r[key]])) as Record<number, (typeof s)[number][K]>;
      batch(() => (setCertificates({ ...of("certificate"), ...certificates() }), setSyncStates({ ...of("state"), ...syncStates() })));
    });
    api.onChange(onChange);
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    onCleanup(() => window.removeEventListener("resize", onResize));
    // The system knows before a dead connection times out; reconnect now rather than after the retry wait.
    const onOnline = () => (setOnline(true), api.networkBack());
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    onCleanup(() => (window.removeEventListener("online", onOnline), window.removeEventListener("offline", onOffline)));
    void loadSettings().then(() => startDay(anythingWaits));
    void refresh();
    checkTodoist();
    watchCalendars();
    // The tray, the system's links and notifications. Closing the window leaves Tern in the tray unless turned off.
    api.keepRunningWhen(() => settings.background);
    api.onDesktop({
      compose: newMessage,
      mailto: fromLink,
      openMail: (m) => void openMail(m),
      reply: (m) => void replyToMail(m),
      // A notification about scheduled sends waiting: the list they wait in.
      waiting: () => batch(() => (setSettingsOpen(null), setReviewing(true))),
      eml: (path) => setEml(path),
    });
    void api.takeMailto().then((m) => m && fromLink(m));
    // Said once as it arrives; the status strip keeps offering it after.
    api.onUpdateReady((v) => (setUpdate(v), showToast(`Tern ${v} is ready. Restart to update from the status bar.`, [])));
    void api.updateReady().then((v) => v && setUpdate(v));
    // Fetch the compose editor while the person reads, so the first "c" opens at once.
    const warm = () => void import("./components/Editor");
    if ("requestIdleCallback" in window) requestIdleCallback(warm);
    else setTimeout(warm, 1500);
  });

  const handleKey = keyHandler(bindings, context, dialog, (b) => noteKey(b.keys));
  // The keyboard coach: a tip after the third click on something that has a key (idea 136).
  onCleanup(watchClicks(bindings, (text) => showToast(text, [])));
  let idleTimer: number | undefined;
  const onKeyDown = (e: KeyboardEvent) => {
    timeKey(e);
    setIdle(false);
    clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => setIdle(true), 2000);
    if (composeMin() && (e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "m") {
      e.preventDefault();
      setComposeMin(false);
      return;
    }
    handleKey(e);
  };
  onMount(() => {
    window.addEventListener("keydown", onKeyDown);
    idleTimer = window.setTimeout(() => setIdle(true), 2000);
  });
  onCleanup(() => window.removeEventListener("keydown", onKeyDown));

  return (
    <div
      class="app"
      classList={{
        split: split(),
        full: openRow() !== null && !split(),
        "with-companion": withCompanion(),
        // Files, Waiting and the like: the list and the open mail stay behind them as they were, and they stay behind
        // a mail opened from them.
        "on-screen": toolScreen() !== null,
      }}
    >
      <Show when={kept("files")}>
        <Suspense>
          <FilesScreen />
        </Suspense>
      </Show>
      <Show when={kept("paper")}>
        <Suspense>
          <PaperScreen />
        </Suspense>
      </Show>
      <Show when={kept("waiting")}>
        <Suspense>
          <WaitingScreen />
        </Suspense>
      </Show>
      <Show when={kept("coming")}>
        <Suspense>
          <ComingScreen />
        </Suspense>
      </Show>
      <ListPane split={split()} hits={hits()} needsYou={needsYou()} />

      <Show when={openRow()}>
        <section class="conversation-pane">
          <ConversationView
            messages={messages}
            hits={hits()}
            labels={rows().find((r) => keyOf(r) === keyOf(openRow()!))?.labels ?? openRow()?.labels ?? []}
            focused={messageFocus()}
            expanded={(id) => expanded().has(id)}
            mine={isMine}
            replying={!!compose()?.inline}
            onToggle={toggleMessage}
            onReply={(m, kind, text) => respond(m, kind, undefined, text)}
            onView={(message, index) => setViewing({ message, index })}
            onDone={() => act("archive")}
            onClose={close}
            onQuote={() => void reply()}
            shelf={{ on: onShelf(), toggle: () => void shelve() }}
            onSnoozeUntil={(due) => {
              if (!targets().length) return;
              setSnoozing(targets());
              void snoozeUntil(due);
            }}
            menu={() => menu(bindings())}
            person={person}
          />
          <Show when={compose()?.inline ? compose() : null} keyed>
            {(init) => (
              <div class="inline-reply">
                <Compose
                  accounts={accounts()}
                  signatures={signatures()}
                  init={init}
                  onSend={send}
                  onClose={composeClosed}
                  onDiscard={composeDiscarded}
                  onSignaturesChanged={loadSignatures}
                  onOpenSignatures={() => setSettingsOpen("Signatures")}
                />
              </div>
            )}
          </Show>
        </section>
      </Show>

      {/* An inline reply's AI sidebar takes the companion's column while it is open. */}
      <Show when={openRow() && aiSide()}>
        <div class="companion ai-side-slot" ref={setAiSlot} />
      </Show>
      <Show when={openRow() && settings.companion && !aiSide()}>
        <Suspense>
          <Companion
            messages={messages}
            mine={isMine}
            person={person}
            onJump={(id) => {
              const i = messages.findIndex((m) => m.id === id);
              if (i >= 0 && i < messages.length - 1 && !expanded().has(id)) toggleMessage(i);
              requestAnimationFrame(() => document.querySelector(`[data-message="${id}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
            }}
            onClose={toggleCompanion}
          />
        </Suspense>
      </Show>
      <Show when={rail() && (!docked() || panes().icons)}>
        <Sidebar />
      </Show>
      <Show when={reviewing()}>
        <ProblemsDialog
          problems={problems()}
          waiting={[...held(), ...late()]}
          scheduled={scheduled()}
          onSendNow={(id) => void api.sendNow(id).then(() => refresh())}
          offline={!online() || Object.values(syncStates()).some((s) => s === "offline" || s === "certificate")}
          now={clock()}
          onDiscardWaiting={(id) =>
            void api.discardWaiting(id).then((done) => {
              if (!done) showToast("It went out, or later changes depend on it, so it stays.", []);
              void refresh();
            })
          }
          onRetry={(id) => void api.retryProblem(id).then(() => refresh())}
          onDiscard={(id) => void discardProblem(id)}
          onEdit={(id) => void editProblem(id)}
          onLookInSent={() => batch(() => (setReviewing(false), go({ role: "sent" })))}
          onClose={() => setReviewing(false)}
        />
      </Show>
      <Show when={settingsOpen()}>
        {(section) => (
          <Suspense>
            <SettingsPage
              accounts={accounts()}
              section={section()}
              onClose={() => (setSettingsOpen(null), loadSignatures(), checkTodoist())}
              onAccountsChanged={() => void api.accounts().then(setAccounts)}
            />
          </Suspense>
        )}
      </Show>
      <Show when={screen() && start()}>
        <DayScreen
          name={firstName()}
          onStart={() => runDeck("all")}
          onWaiting={() => screenFromMorning("waiting")}
          onComing={(key) => (setComingAt(key), screenFromMorning("coming"))}
          onOlder={() => void runOlder()}
          onDoneUpdates={() => void doneUpdates()}
          onOpen={(row) => void openFrom("morning", row)}
          paused={() => compose() !== null || snoozing() !== null || palette()}
        />
      </Show>
      <Show when={deck() !== null && start()}>
        <DayDeck
          rows={deckRows()}
          older={deck() === "older"}
          onReply={(m, text) => void respond(m, "reply", undefined, text)}
          onSnooze={(row, then) => (snoozeThen(then), setSnoozing([row]))}
          onDone={(row) => act("archive", [row])}
          onClose={closeDeck}
          paused={() => (compose() !== null && !composeMin()) || snoozing() !== null || palette()}
        />
      </Show>
      <Show when={perf()}>
        <PerfOverlay />
      </Show>
      <Show when={sheet()}>
        <ShortcutSheet bindings={bindings()} onClose={() => setSheet(false)} />
      </Show>
      <Show when={viewing()}>
        {(v) => <AttachmentViewer message={v().message} index={v().index} onClose={() => setViewing(null)} />}
      </Show>
      <Show when={eml()}>
        {(path) => <EmlViewer path={path()} onClose={() => setEml(null)} />}
      </Show>
      <Show when={askingMail()}>
        <AskMail
          onOpen={(id) =>
            void api.thread(id).then((t) => {
              const m = t.find((x) => x.id === id) ?? t[t.length - 1];
              if (m) void openConversation(asRow(m));
            })
          }
        />
      </Show>
      <Show when={snoozing()}>
        {(hit) => (
          <SnoozePicker
            count={hit().length}
            // Several mails name several days: the usual times only.
            fromMail={hit().length === 1 ? async () => mailTimes(await api.thread(hit()[0].id)) : undefined}
            onPick={(due) => void snoozeUntil(due)}
            onClose={() => (snoozeThen(null), setSnoozing(null))}
          />
        )}
      </Show>
      <Show when={reminding()}>
        {(w) => (
          <SnoozePicker
            count={1}
            title="Remind me if nobody answers"
            verb="Remind me"
            says={(due) => `It comes back ${due} if nobody has answered`}
            fromMail={async () => mailTimes(await api.thread(w().id))}
            onPick={(due) => void remindIfQuiet(w(), due)}
            onClose={() => setReminding(null)}
          />
        )}
      </Show>
      <Show when={labeling()}>
        {(hit) => (
          <LabelPicker
            labels={labelsOf(hit()[0].accountId)}
            applied={(hit()[0].labels ?? []).filter((l) => hit().every((r) => r.labels?.includes(l)))}
            count={hit().length}
            onPick={(f, add) => void label(hit(), f, add)}
            onClose={() => setLabeling(null)}
          />
        )}
      </Show>
      <Show when={palette()}>
        <CommandBar
          commands={commands()}
          first={forThis()}
          find={findFor}
          start={paletteStart()}
          fallback={paletteFallback}
          onClose={() => batch(() => (setPalette(false), setPaletteStart(undefined), setAimed(null)))}
        />
      </Show>
      <Show when={compose() && !compose()!.inline ? compose() : null} keyed>
        {(init) => (
          <Compose
            accounts={accounts()}
            signatures={signatures()}
            init={init}
            onSend={send}
            onClose={composeClosed}
            onDiscard={composeDiscarded}
            minimized={composeMin()}
            onMinimize={setComposeMin}
            onSignaturesChanged={loadSignatures}
            onOpenSignatures={() => (setComposeMin(true), setSettingsOpen("Signatures"))}
          />
        )}
      </Show>
      <Show when={setup() || (ready() && accounts().length === 0)}>
        <AccountSetup
          onAdded={() => (setSetup(false), void refresh())}
          onClose={accounts().length ? () => setSetup(false) : undefined}
        />
      </Show>
    </div>
  );
}
