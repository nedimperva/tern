# Tern UI spec

The single source of truth for how Tern looks and behaves on screen. Sprint files say *when* a screen is
built; this file says *what it must look like*. If a sprint needs something not covered here, add it here
first, then build it.

Delivery scope comes from `docs/PLAN.md`: future screens in this spec are not first-release requirements.
Use the roadmap's end-to-end performance evidence; a signal-update timing is not input-to-paint latency.

Direction (owner's decision): **match Superhuman's look and feel as closely as reasonable.** Dense,
calm, keyboard-first, one accent colour, no chrome. Since 2026-10-28 (canvas "Tern warm directions", A, the
owner's pick) the greys are warm neutrals and the accent is the logo's navy, in the spirit of the Claude desktop
app; each column has its own head (no title bar) and the sidebar stays open beside the list. Since 2026-12-22
(canvas "Tern quieter screens", the owner's pick) every screen but New mail follows the rules under Quiet below.

## 1. Principles

1. **The list is the app.** Everything else slides in over it or beside it and leaves with `Esc`.
2. **Keyboard first, mouse welcome.** Every control shows its key on hover; nothing needs the mouse.
3. **Quiet.** One accent. Greys do the work. Borders are rare; spacing and background shifts separate things.
   - No box in a box: a list is rows with space or a hairline between them, not cards.
   - One filled button per screen, the thing most people do next (Send, Start). Everything else is a word.
   - A label is a dot in its colour and its name in `--fg-2`, never a tinted pill.
   - One left edge per column; pictures and icons stand in the gutter before it.
   - One selection: `--bg-3`, in every list and menu. The accent is for links, unread dots and what is set.
   - Said once: no count, name or date that the screen already shows.
   - One answer: what the mail asks, by when and who owes whom is read once (`src/app/ahead.ts`) and said the same way
     by every screen. One tick settles it everywhere.
4. **Instant.** No spinners under 300 ms. Skeletons after 300 ms. Optimistic everywhere.
5. **Text is the interface.** Few icons, all with labels or tooltips. Icons never carry meaning alone.
6. **Dense but legible.** 13 px body in lists, 14 px when reading, generous line height, tight vertical rhythm.
7. **Celebrate empty.** Inbox Zero gets the best screen in the app.

## 2. Tokens

All tokens are CSS custom properties on `:root` (light) and `[data-theme="dark"]`. Nothing in a component
uses a raw colour, size or duration. File: `src/styles/tokens.css`.

### Moods

Settings → Appearance → Mood (owner, 2026-10-29). **Dawn** is the light tokens, **Dusk** the dark ones, and
**System** picks between them from the desktop. **Night Sea** draws with `data-theme="dark"` plus
`data-mood="sea"`, which swaps the grounds and text for the navy of the first Inbox Zero (`tokens.css`, last
block). **Omarchy** (Linux, offered only when `~/.local/state/omarchy/current/theme/colors.toml` exists) sets the
tokens inline from that file, mapped the way Omarchy's T3 Code template maps it: `--bg-1` on `dark_background`,
`--line-strong` on `muted`, `--fg-2` mixed 75% toward the ground for contrast, the accent's text picked by
luminance; Inbox Zero draws from the same tokens. Tern watches `theme.generation` and changes with the theme.

### Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg-0` | `#fcfbf9` | `#201f1d` | App background, list |
| `--bg-1` | `#f5f3ef` | `#1a1918` | Panels, compose, sidebar |
| `--bg-2` | `#eeebe5` | `#2a2926` | Hover rows, chips |
| `--bg-3` | `#e8e4dc` | `#32302c` | Selected/focused row |
| `--fg-0` | `#1f1e1b` | `#ece8e1` | Primary text, unread |
| `--fg-1` | `#57534b` | `#b5b0a6` | Secondary text, read rows |
| `--fg-2` | `#66625a` | `#a29d93` | Meta, snippets, placeholders |
| `--line` | `#e9e5dd` | `#302e2a` | The few borders we draw |
| `--line-strong` | `#d8d3c9` | `#403d38` | A raised control's edge under the pointer |
| `--raise` | `0 1px 2px` warm 6 % | `0 1px 2px` black 30 % | New mail in the sidebar |
| `--accent` | `#2f4f9a` | `#7b97de` | Links, primary button, selection dot |
| `--accent-fg` | `#ffffff` | `#16171b` | Text on accent |
| `--accent-soft` | `#e9edf5` | `#262e42` | Selected chip, palette match highlight |
| `--ok` | `#2f9e6e` | `#3fbf85` | Sent, synced |
| `--warn` | `#c98a1b` | `#e0a63a` | Offline, waiting |
| `--danger` | `#d0453f` | `#ef6b66` | Errors, discard |
| `--star` | `#e9b81c` | `#f2c94c` | Star |
| `--shadow` | `0 8px 30px rgba(0,0,0,.12)` | `0 8px 30px rgba(0,0,0,.6)` | Palette, dialogs |
| `--soft` | `#f4f2ed` | `#262522` | Files, the reply row, an inline reply (`--soft-hover` on hover) |
| `--tip` / `--tip-fg` | `#1f1e1b` / `#fbfaf7` | `#ece8e1` / `#201f1d` | Tooltips on the conversation's header icons |

Account colours (unified inbox dots, calendar): a fixed palette of 8 — `#5b5bd6 #2f9e6e #d0453f #c98a1b #0e9bb5 #b24fb0 #7a7f8a #e07a30` — assigned in order of account creation.

### Type

Inter variable (bundled), `font-feature-settings: "cv11", "ss01", "tnum"` for list dates. JetBrains Mono for code and raw source.

| Token | Size / line | Weight | Use |
|---|---|---|---|
| `--t-xs` | 11 / 16 | 500 | Chips, keycaps, section labels (uppercase, 0.04em tracking) |
| `--t-sm` | 12 / 16 | 400 | Meta: dates, counts, status strip |
| `--t-md` | 13 / 18 | 400 / 600 | List rows (600 for unread participants/subject) |
| `--t-rd` | 14 / 21 | 400 | Reading and compose body |
| `--t-lg` | 16 / 22 | 600 | Conversation subject, dialog titles |
| `--t-xl` | 22 / 28 | 600 | Empty-state time, settings page titles |

Mail HTML is rendered in its own iframe with the sender's styling; we only set a base font (`--t-rd`) and colours for the plain-text fallback.

### Space, radius, motion

- Spacing scale: `4 8 12 16 24 32` px (`--s-1 … --s-6`). Rows use 12 px horizontal padding; panels 16; dialogs 24.
- Radius: `--r-sm 4` (chips, keycaps) · `--r-md 8` (buttons, inputs, list rows, sidebar rows) · `--r-lg 12` (palette, dialogs, compose modal, cards).
- Motion: `--d-fast 120ms` list and focus moves · `--d-base 160ms` panels and toasts · `--d-slow 240ms` dialogs. Easing `cubic-bezier(.2,.8,.2,1)`. Everything is `0ms` under `prefers-reduced-motion`.
- Actions say where things went (`src/motion.ts`, owner 2026-10-29): rows below a leaving row close up
  (`.vrow` eases its transform over `--d-base`), and a copy of the leaving row slides off over `--d-slow`: right
  for Done, left for Trash and Junk, up for Snooze and Read later, a fade for other moves. A new star grows for a
  moment. No motion on a row that only changes (read, labels).
- Between screens (`shift()` in `src/motion.ts`, ideas 82–87): opening a mail slides the reader in from the right
  over `--d-base` while the list stays put; Esc slides it back out. Done, Trash and Snooze from an open mail send the
  reader the way the row goes (right, left, up) and the next mail comes in behind it; `j`/`k` with a mail open only
  cross-fade. The companion slides in from the right edge. All of these are view transitions: the panes get
  `view-transition-name`s only while `:root[data-shift]` is set, because a named pane is a containing block for
  fixed popups. A key held down (under 180 ms apart) skips the motion, and a slow load waits at most 120 ms before
  the screen moves on. Folding a message open or shut glides the messages below it (`glide()`, a FLIP over
  `--d-base`), not a view transition. The palette and dialogs arrive with a fade and a 6 px drop over `--d-base`.
- Density setting: `dense` row 36 px (default), `comfortable` 44 px, `spacious` 52 px. Only row height and a 1–2 px type bump change.

### Keycaps

Keys show in tooltips, menus, the palette and `?`, not on buttons at rest (2026-12-22; Send in New mail keeps its
own). Where they show they are keycaps: `--t-xs`, `--bg-2` background, `--line` 1 px border, `--r-sm`, 18 px tall, min-width 18 px, mono digits. Chords render as two keycaps with `then` between (`G then I`). No bare letters. The
search field's placeholder is "Search" alone.

## 3. Layout

```
┌──────────────────────────────────────────────────────────────────────────┐
│ [▯] ✎ New│  Important · 12   Other · 48    [⌕]  ● │ ←  tools Done … –▢✕ │  ← 48 px heads
├──────────┼────────────────────────────────────────┼───────────┤
│          │                                         │           │
│ ▭ Inbox  │    Ana Rossi, me 3   Q3 numbers — here's the… 14:02 │   conv    │
│ Snoozed  │    GitHub            [tern] CI failed on main  Mon  │   pane    │
│ account  │    Linear            LIN-233 moved to Done     Mon  │  (opt.)   │
│ folders  │    …                                                │           │
│ More   › ├────────────────────────────────────────────────────┤           │
│ ⚙ Settin │  ● Synced · 2 changes waiting    ↩ Undo archive  Z │           │
└──────────┴────────────────────────────────────────────────────┴───────────┘
```

- **Window minimum** 720 × 480. At < 960 px wide the conversation always opens full-width over the list.
- **Column heads, no title bar** (owner's pick 2026-11-21, canvas "Tern toolbar directions", B): the same on Windows
  and Linux. The sidebar, the list and the open mail each have a head `--head-h` (48 px) high, on one line across
  the window; the mail's gets a `--line` rule once its heading has scrolled under it (2026-12-22). The sidebar's head holds its button (`panel-left`, `Ctrl+\`) and New
  mail; with the sidebar hidden both lead the list's head (New mail only while the list has the window). The list's
  head holds the tabs, search and the sync button. The mail's head holds a back arrow, the subject once its heading
  has scrolled away, and the tools. The subject itself is a heading at the top of the mail, never in a bar. Each
  head's empty part drags the window and a double click maximizes (`data-tauri-drag-region="deep"`). No app name.
  **Windows** draws no frame (`decorations: false`): its minimize, maximize/restore and close (red under the pointer,
  46 px each) sit fixed in the top right corner, at the end of whichever head is rightmost, and that head keeps
  `--window-buttons-w` clear (also the viewer's and day screen's headers, and the companion, which starts under them).
  **Linux** (owner, 2026-10-29) leaves framing to the window manager (Hyprland draws nothing and ignores minimize and
  maximize), so there are no window buttons and `--window-buttons-w` is 0. Overlays start at the top of the window.
- **Sidebar** (`Ctrl+\`, the button in its head): 240 px (`--side-w`) on `--bg-1`, docked beside the list from 1100 px
  wide and open by default (Settings → Appearance → Sidebar); the button hides it for good until shown again.
  Narrower, turned off, or in focus mode, the same column slides over the list with a scrim and closes on `Esc`
  or after going somewhere. New mail at the top (the one raised control: `--bg-0`, a `--line` edge, `--raise`),
  then Inbox (All Inboxes with more than one account), Snoozed, Read later and Marks with icons, saved searches,
  and each account: Inbox (only with more than one account, or the first Inbox line would be there twice), Drafts, Sent, Archive, the person's own Folders, the Labels, and last the server's
  other special folders (Junk, Trash, All Mail…) under a "More" heading like the others, folded, its count beside
  it while folded (2026-11-02: a "More · N" / "Less" line read as a folder). Accounts, Folders, Labels and Searches fold under their headings (the chevron
  shows on hover or while folded; Folders start folded past eight, Labels past six). Folders and labels nest by
  name ("Projects/Alpha", or "INBOX.Projects" on servers that write them so): each level 14 px in, a chevron
  before a parent, parents start folded and show the unread of everything under them; a parent the server doesn't
  list as a folder only folds. A folded folder that is open in the list still shows, its branch open. Settings and + (Add account) share the foot. Search lives in the
  list's header. Rows are 30 px, 8 px rounded, every name in one column (an empty icon slot where there is no
  icon, a label's dot in it); the current row is `--bg-3`. Unread counts show for inboxes, labels and the
  person's own folders, not for Drafts, Sent, Archive, All Mail, Junk or Trash. Snoozed, Read later, Waiting and Coming
  up have a quiet count of what is kept there (2026-12-25); with a calendar, Coming up counts the next seven days. Beside a docked sidebar an open conversation's narrow list is on `--bg-0` with a
  `--line` rule before the conversation.
- **Widths** (2026-12-23, canvas "Tern next ideas", 7; `src/panes.ts`): the edges of the sidebar, the list and the
  companion drag (`Splitter.tsx`: 9 px to hit, an `--accent` line and grip under the pointer; arrow keys work on it, a
  double click or `Home` gives a column its own width back). The conversation keeps its room first: when the columns do not fit,
  the sidebar folds to icons, then the list narrows.
- **Text size** (`Ctrl +`/`-`/`0`, 90 to 130 %): the whole window is zoomed, so rows and icons keep their proportions.
  Designed mail keeps its sender's size unless asked. Line length: narrow, normal or wide.
- **Split bar**: tabs with unread counts; the active one is `--fg-0` 600, the others `--fg-2`, with no underline. Search is an icon and the word at the right, with no box until it has the focus (`/`; it expands to 320 px).
- **List**: full width when nothing is open. With the conversation open in split mode the list is a 340 px column
  (canvas "Tern reading ideas", R2) of two-line rows, 20 px taller: names, chips, icons and the date on top, the
  subject and labels under them, no snippet. Its search is a "/" key after the tabs that spreads over the header
  when focused; `Ctrl K` is not shown there (the key still works).
- **Conversation pane**: opens with `Enter`, closes with `Esc`. Mode setting: `split` (beside the list) or `full` (over it). Default `split` ≥ 1200 px, else `full`.
- **List head** (since 2.1, canvas "Tern title bar ideas", 1–4; its own head since 2026-11-21): the list's tabs and search; with conversations selected the head itself becomes their toolbar (2026-12-25: "3 selected", then the actions as words, no bar over the list, so no row moves); search grows over the tabs on focus, filters as `--accent-soft` chips (a space after a filter makes it one, Backspace takes the last off) and a "Narrow it" panel of six filters. New people is a quiet tab after Starred, by its name, only while someone waits and the sidebar (which lists it) is closed.
- **Sync button** (since 2.1, canvas "Tern toolbar and status bar", A; it replaced the status strip): at the end of the list's head. Arrows and a dot (`--ok`, `--accent` while syncing, `--warn`, `--danger`); a word or two only when something needs a look ("2 problems", "3 waiting", "Paused", "Offline", a download's percent, "Restart to update"). A click opens each account's state, what waits, an export's progress, Sync now and Pause. A problem leads with its fix as the filled button (Edit and send, Look in Sent), and Sync now is a word beside it. No key hints: `?` and the palette hold them.
  A downloaded update shows as a filled `--accent` pill ("Update ready · Restart"), the one control in the strip
  that is a button; a toast says so once when it arrives.

## 4. Components

### 4.1 Conversation row

```
● Ana Rossi, Tom Berg, me 3   Q3 numbers — here's the deck we talked about… ⌁ ★   14:02
│ └ participants (600 if unread) └ subject (600 if unread) └ snippet (--fg-2)  │  │  └ date (--t-sm, tnum, --fg-2)
└ account dot (unified views only)                                           │  └ star (--star when set, hidden otherwise unless hovered)
                                                                             └ attachment glyph
```

- One line. Participants column is fixed at 180 px (dense) and ellipsised; subject + snippet share the rest, subject never truncates below 40 % of its container. In the full-width list labels have a column of their own (160 px, while any row in view has one), so they line up.
- Participant names: first names when there are ≥ 2; "me" for our addresses; sender of the last unread message first; count badge (`3`) only when > 1.
- Labels go by their last part everywhere ("Mistral" for Clients/Mistral, the path on hover); two with the same last part keep their path (`labelName`).
- Labels: at most two, each a 6 px dot in the label's colour and its name in `--fg-2` (`--t-sm`); `+2` for the rest. The dots alone in the narrow column, and where two labels stand beside a sign-in code. They never push the date. Gmail's colours don't come over IMAP, so a label's colour comes from its name (`labelColour`, the account palette): the same label, the same colour in rows, the conversation, the sidebar and the picker.
- Rows sit 8 px in from the list's sides with `--r-md` corners, so states show as rounded tiles.
- States: `focused` → `--bg-3` (no bar: the owner found the accent edge noisy, 2026-10-29); `selected` (`x`) → `--accent-soft` background + checkbox replaces the account dot; `hover` → `--bg-2` (no focus bar); `unread` → `--fg-0` weight 600 for participants and subject, otherwise `--fg-1` and 400.
- Snoozed shows a small clock + due text instead of the date; scheduled drafts likewise. It is in the order things come
  back, under Today, Tomorrow, This week and later.
- Sent names who it went to ("To Priya, Tomas"), and says "no answer yet" while Waiting has it.
- New people: Let in, To Other and Block stand on the row, with one quiet line under the last row on what they do.
- Row removal (archive, snooze): 120 ms height collapse; focus moves to the next row immediately.
- Day headings (2026-11-06): the full-width list, sorted by date, has the thread's quiet headings over each group:
  Today, Yesterday, the week's days, then months ("October", "September 2025"); pinned follow-ups have their own.
  30 px, `--t-sm` in `--fg-2`, sentence case, no rule. Under a day's heading a row's date is its time, as the day is
  said above (`underHeading`, a week back). Not in the narrow column, search results, Snoozed, Read later or
  New people. A focused row that is also selected takes the accent at 20 % over `--bg-0`.
- Hover (2026-11-06): Done, Snooze and Star (28 px icon buttons) take the date's place while the pointer is on a row,
  only where a pointer hovers, not beside an open conversation, with a selection, or in New people. Unread stays
  bold, with no dot (owner, 2026-11-06).
- Right-click (2026-12-23): the conversation's menu where the pointer is, for that row or the selection it is in; it
  acts on what was clicked, not on the mail open beside the list. The menu key does the same.
- Dragging: past 6 px a card by the pointer says what letting go does ("Move 2 conversations to Clients", "Label
  Work") or why it does nothing ("Another account's folder"); places that take the rows light up, a folded folder opens
  after a rest, and a hidden sidebar slides in. `Esc` stops. Undo as for any move.
- Search shows a conversation once, with how many of its messages matched, and opens at the best one. The chips for who,
  label and files stand first and the fixed filters are in one Filter menu; what isn't downloaded yet is said under
  the results.
- Search (2026-12-23): "Best matches" (at most three, by where the words are, who wrote and how lately) over "Newest
  first", with the words marked. Above them, chips for the person, the label and the files the words name.
- Empty views say how mail gets there, with the key: an icon in a 44 px tile, a title and one line.

### 4.2 Conversation pane

- The `…` menu (`src/app/menu.ts`, `ActionMenu.tsx`): the everyday actions in the order people reach for them (reply
  first, Trash last), in groups with a gap between, then three submenus for the rest: View (reading view, focus mode,
  own window…), Sender (images, unsubscribe, all their mail…) and More. Every line shows its key. Arrows or `j`/`k`,
  `→`/`←` in and out of a submenu, `Enter` and `Esc` work in it; any other key closes it and does what it always
  does. In a conversation's own window the few there are show at once.
- One column, 640 px (`.conversation`) with a 52 px gutter before it (`--gutter`): the subject, every message's words,
  the brief, files and the reply field share its left edge; avatars stand in the gutter.
- A sender's name shows their card when the pointer rests on it (or on a click): name, address (click copies),
  how many messages each way, the last five conversations (click opens one), "Write to them" and "All their mail"
  (`from:` search). It only opens after a real pointer move, so a conversation opening under a still pointer does
  not pop it.
- The pane draws no outlines but the reply field's. Separation comes from space; `--soft` is for the "new since you
  read it" line and an inline reply.
- Header: the subject in `--t-head` (24 px, 600), and under it one line: "3 messages, today" (or the days it spans) for
  a thread, then the labels. Who is in it is in the messages. The head holds a back arrow, then at the right a green
  shield with the tracker count (what Tern blocked; a click loads the images and trusts their sender from then on,
  owner 2026-11-21; only when it applies), the companion's button, Done as a word with a tick, and `…`. Reading view
  and Unsubscribe are in the menu; "4 min read" is in the detail behind "to you". "Always load images from this
  sender" is in the menu while images are blocked, and "Ask before loading this sender's images" once they are
  trusted. The heading scrolls away with the messages; once it is out of view the subject (and, in a thread, whose
  message is under the head) fades into the head, with a `--line` rule under it, so nothing moves.
- A thread (owner, 2026-10-29; laid out as canvas "Tern thread directions" A, 2026-10-30): every message is one
  line, oldest first, on the page itself; when it spans more than one day, under a quiet heading for each ("Today",
  "Yesterday", "Monday 26 Oct", `--t-sm` in `--fg-2`), and a line shows the time. Their lines carry a 24 px avatar
  and their snippet in `--fg-1`; your own closed lines step back: "↳" in place of the avatar, "You" and the snippet in
  `--fg-2`. Only the newest starts open; the others open as the person goes (unread ones keep their dot). An open
  message is not a card: its avatar (28 px) in the gutter, the name and "to you", the time at the right, its words. Quotes, signatures, Outlook's
  "From: … Sent:" block with what follows it, and company legal notices fold behind `···`.
- The only message of a conversation looks as an open one in a thread does. Unread is a 6 px `--accent` dot after the
  name; your own messages have an `--accent` ring on the avatar.
- A click (or `o`) opens a line in place, with "to you, Tom Berg · Tue 14 Oct, 14:02"; unread ones start
  open. A closed line the keys act on, and a hovered one, get `--soft-hover`; there is no accent bar.
- Answering: one field at the foot, 44 px on `--card` with a `--line-strong` edge: "Reply to Mirela…", with Reply all and
  Forward as words inside it (keys on hover). It stays in view while the mail scrolls under it. Suggested replies stand
  above it when AI is on (§ AI below). An inline reply takes its place, New mail's own form in the column's width.
- Focus mode (`Shift+F`): the conversation over the whole window with the list hidden, until `Shift+F` again.
- Sender logos (Settings → Reading, off by default): a company's logo on white in place of initials, from its own
  website's declared icon, cached for 30 days; shared mail providers (Gmail, Outlook…) keep initials.
- Body: sanitised HTML in an iframe sized to content; tracking pixels (1–2 px or hidden remote images) are removed
  even after images load.
  Mail that is mostly text takes Tern's type (`--t-read`, 15 px / 1.65) and colours and follows dark mode; quotes sit
  behind a 3 px `--line` bar. Mail its sender designed (layout tables with their own colours, wide pictures) keeps its
  look, up to 680 px wide with rounded corners and no well around it; in dark mode it is darkened (backgrounds dark, text light, pictures kept)
  unless Settings → Reading says to keep its colours. Reading view (the book icon) shows a designed mail's words and pictures in
  Tern's colours with a book face. `src/mailview.ts` decides and draws all three.
- Quoted text and signatures collapse behind a `···` pill. A fold that starts with a signature says whose it is
  instead, on a `--soft` pill with a chevron: "Renato Šuster · Gama Trade d.o.o · Žabljak bb" (`signatureLine` in
  `src/fold.ts`: up to three short lines, no phone numbers, addresses or links). Plain text folds a signature from
  "-- ", or from a bare "--" or a sign-off line ("Srdačan pozdrav", "S poštovanjem", "Best regards"…) when only a
  few short lines follow; HTML from a "--" paragraph or Gmail's signature block.
- **The brief** (2026-11-04, canvas "Tern summary directions"; plain rows since 2026-12-22; `Brief` in
  `AiSummary.tsx`): lines under the subject, shown only when there is something.
  - Coming back to a conversation that had unread mail as it opened and was read before: "3 new since you read it",
    "· a question for you" (a `?` in a new message's own words; `src/catchup.ts`), on `--soft`, and Jump to it while
    that message is out of view. In a short window the conversation opens at the new message itself.
  - A question the person has written after is not asked any more. A day is said in the past once it is; "by Friday"
    beats every other day the mail names; a price is never a time. What runs at the same time gets a row with a
    `--warn` clock: "Standup is at the same time, 9:30–9:45", Show.
  - Asked, the AI's sentence in `--t-read` / `--fg-0`, with More, Redo and Hide.
  - Then a row each (`Lines`), no tags or cards: an icon in `--fg-2`, the text, and what to do as `--accent` words:
    Answer, Add task (when Todoist is connected), Show; Snooze till then for a day; Map for a place. A day and a place
    in the same mail are one row. Without AI the rows are what this computer found (`promises.ts`, `facts.ts`); once
    explained, the AI's facts take the place of the asks.
  - With AI on, Explain it (`Shift S`) at the right.
  - "In Todoist, fri" under the subject once a task was made from the conversation.
- Long conversations: past five earlier messages,
  the older read, closed lines (all but the last two, never an unread, open or focused one) wait behind
  "Earlier in this conversation · N messages" between two rules; a click, or `k` into them, brings them all out.
- Attachments: one line that wraps, each a small badge tinted with its kind (`--file-*`) or a picture preview once the file is on this computer, its name and size; clicking opens it, the arrow after it saves it.
- Inline reply box at the bottom when replying (see Compose); `Esc` collapses it and keeps the draft.
- AI (package 10, on request only, shown only when AI is on for the account; redesigned 2026-10-26 from the canvas
  "Tern AI redesign ideas", the owner's picks):
  - Summary: in the brief (above). A kept summary shows at once; the points open under More.
  - Suggested replies, "intents first": above the reply row "Suggest replies" with `Q`; asked, "ANSWER WITH" and
    three cards in a row (`--soft`; the pointed one `--bg-0` with a 2 px `--accent` border): a `1`–`3` keycap, a label
    of a few words (Accept, Another time) and the reply's start; under them the pointed reply in full, then Others
    and Dismiss. A click or the digit starts a reply with it above the signature and quote. One column under 760 px.
    Not offered on your own last message.
- Writing help, an AI sidebar (2026-11-02, owner: "AI as a sidebar in compose, nothing lost, not a chat"; canvas
  "Tern compose directions", boards S1 and S2). Replaced the talked-through panel of 2026-10-26. An empty draft's
  first line says "Start writing, or press Space for writing help" in `--fg-2` (no box; board H1, 2026-11-02);
  Space on that empty line, `Ctrl J` or the `AI` keycap in the footer opens it. In the dialog, compose widens to 1080 px and the sidebar (300 px, `--soft`) sits on the right;
  for an inline reply it takes the companion's column while open (one panel on the right, §4.2b). From the top:
  - Starts (replies only): "Suggest how to answer" asks for the suggested replies; each is a button, and a click makes
    it a try.
  - Brief: one note the person edits ("yes to friday, ask for the file"), not a conversation. `Enter` writes from it,
    `Shift Enter` is a new line. Its button reads Write / Write again, or with the Brief empty Write it out, Write a
    reply (empty reply: from the conversation) or Write out these points (a draft of two or more points, each kept in
    order). With more than one try: "‹ Try 2 of 3 ›", also `Alt ↑`/`Alt ↓`.
  - Reshape: Shorter, Warmer, Firmer, More formal, Fix grammar and Translate… (a few languages). They rework the try
    on show, else the selection (the rest kept word for word), else all the person's own words.
  - People it found (new mail): who the answer names, matched in the contacts on this computer (they never go to the
    AI): name, address, "also …" to pick another with the same name, and Add to To / Add to Cc. Nobody is added
    unless the person adds them; an address only the AI came up with is shown on `--warn-soft` and never offered.
  - At the foot: "In your style" (for this compose; shown when a style note exists) and what it reads, "Nothing here
    can send the mail."
  A try shows in the text's place, in `--fg-2`, the editor kept underneath; a tone change shows what it changed
  (`src/wordDiff.ts`: new words on `--accent-soft`, dropped ones struck through). Under it, on `--accent-soft`:
  "Try n of m. It isn't in the email until you keep it." with `Tab` keep and `Esc` drop. `Tab` puts it in as
  ordinary text (signature and quote stay; `Ctrl Z` brings back what was there), and in new mail the subject when
  there is none. `Esc` drops the tries, and again closes the sidebar. Send waits while a try is on show ("Keep the
  try (Tab) or drop it (Esc) before you send."). `Ctrl Enter` in the sidebar does nothing.

- **Find** (`Ctrl+F`, 2026-12-23; `src/find.ts`): a field in the mail's head, "1 of 12, in 3 messages", with `Enter` and
  `Shift Enter` for the next and the one before. It opens the message or the fold a match is in, marks all of them
  and ticks where they are along the scrollbar. `Esc` closes it and leaves you there.
- **Invitations** (2026-12-23; `src/invite.ts`, `InviteCard.tsx`): a mail that carries one starts with a `--soft` card:
  the day, the time (yours, and the organiser's when it differs), the place, who comes, then Yes, Maybe and No and a
  line to add. The answer is an ordinary reply with the calendar's own answer in it, with the usual undo. The one
  given is filled; a click on another changes it. Under the card, what else your mail and calendars have that day, and
  what is at the same time. An answer given in Google Calendar counts as given. A cancelled one says so and asks
  nothing.

### 4.2a Details: what the newest message holds

Picked from the canvas "Tern reading ideas" (R2, R5, R6), 2026-10-27, as a 260 px column inside the reading pane.
Since 2026-10-30 (owner: one column, not two) it is the top of the companion (§4.2b): the open conversation draws
it there (`src/components/Details.tsx`, portalled from ConversationView, which owns the facts, contents and marks).
`i` shows or hides the companion. It shows what it found, then Your marks; an empty part is not drawn.

- **In this message** (Settings → Reading → In this message, on by default), from the newest message's own words
  (no quote, no signature), found on this computer by `src/facts.ts`, in English and Bosnian/Croatian/Serbian:
  When (a day named in the text, with the times beside it; "Snooze until then" brings the mail back an hour before,
  or at 08:00 on a day with no time), Where (a street address; "Open the map" opens OpenStreetMap in the browser),
  and codes to copy (booking, order, tracking, confirmation numbers). A plain
  row per fact: an icon in `--fg-2` (a calendar, a map pin, a `#` for codes), the value with what it is beside it,
  and its action as an `--accent` word.
- **Links** (up to 6, 12 in a newsletter; five shown, then "N more"): links that say what they are, one row each,
  its words in `--accent` and its host on the right; a click opens it in the browser. Left out: the quote and signature's links (seen before in a long
  thread), the footer's (unsubscribe, privacy, social), actions ("Read more", "Add article to Reader"), words used
  for links to different places, and pictures with no words. One per address (tracking parameters aside) and one
  per title.
- A quiet line closes Details when it found something: "Found on this computer, from the words of the mail."

### 4.2b Marks and notes

- Selecting text in a message shows a dark bar over it (`--tip`): Quote in reply (`R`), Mark, Note, Copy. Pressing
  it never takes the selection away first.
- A mark is drawn in the message with the CSS Custom Highlight API (`--mark-soft`; the current one in the accent),
  so the mail's own markup is never touched. Marks are kept by the message's Message-ID (schema v27, `marks`), so
  Gmail's copies in two folders show the same marks; only on this computer.
- "Your marks · N" in Details lists them in the order they were made (`--mark-soft` cards), each with a note
  field ("Add a note"; Enter or Esc saves) and a remove button on hover. A click, `]` or `[` goes to a mark,
  opening its message when it is folded. Note in the selection bar opens Details with the new note's field focused.
- **Marks** (`g m`, the rail): every conversation with a mark, in any folder but the bin, newest first. Its row
  reads as what was marked and the notes ("quote" note · …) instead of the message's start. Search finds the words
  of marks and notes too, and `is:marked` keeps to marked mail.

### 4.2c Newsletters as reading

- Mail its sender designed and sent to a list (List-Unsubscribe) opens in reading view (Settings → Reading →
  Newsletters, on by default); the book icon still switches to the original.
- Reading view leaves out the list's footer (a short block with an unsubscribe or preferences link): the header's
  leave icon already offers it.
- Details shows **In this issue**, the issue's headings (a click scrolls to one), and **Links in this issue**.
  Headings are the mail's own, or lines it sets as titles without a heading tag: 18 px type or bold all through,
  short and not a sentence (a digest's linked article names). One-word lines (the sender's name) and the subject itself are
  left out of the list.
- The reader bar (canvas board R6) takes the header's place: the sender, then "8 min read · 4 parts" in `--fg-1`,
  "Original look" (`Shift B`, on `--soft`), and the conversation's tools (shield, companion, leave, Done, `…`,
  close). Under it the subject in the reading face, 34 px bold, with its labels; the byline and the mail's own copy
  of the subject as a heading are left out. `Shift B` switches reading view in any designed mail.
- **Read later** (`Shift L`, the reader bar's button, the `…` menu): the conversation goes on the shelf, out of the
  inbox's lists, counts and notifications, with Undo. `g r` or the rail's "Read later" lists the shelf; there the
  key and button say "Back to the inbox". Done from the shelf takes it off too. Like snooze it is Tern's alone:
  the conversation stays in the server's inbox, and a reply from someone else brings it back (schema v28,
  `read_later`).

### 4.3 Command palette (`Ctrl+K`)

- 560 px wide, centred at 20 % from the top, `--bg-1`, `--r-lg`, `--shadow`. Input at the top with the context on the left as a chip (`Move to`, `Label`, `Snippet`).
- Results: icon-less rows, 36 px, label left, keycap right; matched characters in `--accent`. Groups with `--t-xs` section labels (Recent · Actions · Go to · Labels · Settings).
- Empty, it starts with what can be done with the open or focused mail, then where to go (2026-12-25; `forThis`).
- Typing finds people first, then their mail, then commands (`src/palette.ts`, `src/app/finding.ts`). The first row is
  lit, except what throws mail away or blocks someone (`careful`): those are never lit by themselves.
- The label picker is the same panel, with the same rows and a foot.
- `↑/↓` move, `Enter` runs, `Tab` enters argument mode when the command has one, `Esc` steps back.
- Opens in < 50 ms with the first 8 recent commands already rendered.

### 4.4 Compose

- New mail (Direction B — Address-First Studio): a centred modal up to 740 px wide on `--bg-0` with a `--line-strong`
  border and a tinted `--soft` header cap (`From → To → Cc/Bcc → Subject`, separated by a `--line` rule) over a pure
  writing canvas. Window controls (Minimize `Ctrl+Shift+M`, Focus `Ctrl+Shift+F`, Close `Esc`) sit on the right of the
  `From` row so no empty bar sits above it.
- Reply: inline at the bottom of the conversation on `--soft` with a `--line` border. A single compact top row holds
  `↳ To`, recipient chips, `From` (when > 1 identity), `Cc` / `Bcc` toggles and `×`, with no extra header row above it.
- People are soft pills with initials (`--bg-2`, × on hover). `--warn-soft` and `--warn-fg` are for a surprise
  (2026-12-25): someone outside the person has never written to, and those Reply all added.
- Signature (peek drawer + optional body pin): the editor body stays pure (the text signature stays inside the
  ProseMirror document hidden behind `.sig-hidden` so drafts, outline and sends always carry it, and HTML signatures
  join on send). A footer pill (`[pen] Name ▾`, or `No signature ▾` — always reachable even when None or before any
  signature exists) opens an anchored peek drawer showing a live preview (text or rendered `HtmlFrame` for HTML
  signatures), a one-click segmented switcher (+ `None`), a **Show in email** toggle that pins a live preview block
  below the body, and inline **Edit** (for text signatures: **This email only** with a Reset button, or **Update
  "<name>"** saved directly via `saveSignature`; for HTML signatures: paste/HTML edit; plus **New** and a jump to
  Settings → Signatures). `Ctrl+Shift+S` still cycles through signatures and None.
- Editor body: 15 px / 1.65 in the dialog (`--t-rd` inline), grows with content. Formatting bar appears only on text
  selection, floating above the selection: B I U S · link · list · quote.
- Attachments: folded tray above the footer (one line with count, total size and names; open, one row per file) and a
  size warning past 70 % / 100 % of 25 MB. Files dragged over the window show a dashed `--accent` drop zone.
- Checks before sending, one line each above the footer, never a dialog: "You wrote “u prilogu”, but nothing is
  attached" (Attach… / Send anyway; words in many languages, src/attachmentWords.ts, plus the person's own) and
  "There's no subject" on `--warn-soft`; "x is outside example.com" on `--bg-2` when outside people are mixed
  with the sender's own, dismissible. Sending again while they show sends anyway.
- Only Send sends: the button, `Ctrl Enter` or the menu. `Enter` in a field (Subject, an empty To) never does.
- The sheet starts 6 vh from the top and never runs past the window: it scrolls inside, the footer staying sticky at
  its bottom.
- Long mail: the dialog never widens and has no outline; it grows to the window's height, then scrolls with the
  footer in sight. From 150 words or 16 paragraphs (until 120 and 13), one `--soft` line above the footer offers
  focus ("Open in focus  Ctrl Shift F", × hides it for this mail).
- Footer (above a `--line` rule): Attach, Snippet, AI on the left; a divider and the interactive Signature pill; then
  `Saved · N words` (or brief signature status feedback); at the right, quiet Discard (`--fg-2`, `--danger` on hover)
  and Send (`Ctrl ↵`) split button with a crisp `--raise` edge. While typing, tools and window icons soften to 35 %
  opacity and return on pause, pointer move or focus. Send never fades.
- Focus (F, `Ctrl+Shift+F`): the whole window on `--bg-2` (the desk), Exit focus at the top right of the cap. The page
  is a white sheet (`--bg-0`, up to 820 px wide with 64 px sides, rounded top corners, soft shadow). A 640 px column
  keeps `From`, recipients and Subject (24 px) editable over a transparent cap; the text runs at 17 px / 1.75 with the
  active paragraph in full colour. The outline is a 220 px column on the left (hidden under 900 px wide, or with
  `Ctrl+Shift+O`). The footer floats as a pill at the bottom with tools, the signature pill, `Saved · words · min` and
  Send.
- Minimized: the dialog hides (its editor kept) and a 320 px card waits bottom right: subject, recipients, the
  start of the text, Saved. Click or `Ctrl+Shift+M` opens it again; the app's keys work meanwhile.
- Snippet picker (`;`): a 600 px popover, matches on the left (name, `;shortcut`, keys), and on `--soft` to the
  right the pointed snippet as it would go in, filled for the person written to.
- Autocomplete: dropdown under the field, 5 rows, avatar initials + name + address; `Enter`/`Tab` picks.

### 4.5 Pickers (snooze, send later, remind)

- Small popover anchored to the row (list) or the footer button (compose). Left: 6 presets with their resulting absolute times; right: a text field that parses natural language, result previewed live. `Enter` confirms.
- Snooze (2026-12-23; `src/snoozeTimes.ts`) starts with the day the mail names: the day before, that morning or an hour
  before, at most two, under its own words ("It says “…”"); then the usual times. Beside them a month to pick from, with that day marked;
  the foot says when it comes back. A wanted-by day offers this evening and tomorrow first. A dot marks a day that holds
  something, from the mail, the calendars or another snooze, and pointing at it says what (what is on most days, like
  a standup, gets none).

### 4.6 Toasts

- A pill, dark (`--fg-0` on `--bg-0`), centred at the foot of the list, or of the open mail just above its reply field, never over it. Sending shows it with the press ("Sending to Priya", Undo); if the send fails, the reply opens again. One at a time; newer replaces older. Text + action with keycap (`Undo  Z`). Lives 5 s or until the next action. Sync errors use `--danger` text and persist until dismissed.

### 4.7 Empty state

- Built (2026-10-20): a tern scene a day, drawn in SVG from the app icon's facets (no photos, nothing to licence),
  over the inbox when it is empty (or its Important split). Ten rotate by the day, never one two days running: Pole to
  pole (the migration route, the bird where the day of the year puts it), Flock (one tern per conversation cleared
  today), Two summers, To the Moon and back, Streak (this week, a tern on each Inbox Zero day), Horizon (sun by day,
  moon and stars after 19:00), Colony (a nesting tern per account, in its colour), Your migration (conversations
  cleared this year), The dive (the only animation; still with reduced motion) and Seasons (the coast by month).
  From 22:00 to 05:00 Night shift: a sleeping colony, "Go to sleep." The facts in the lines are the Arctic tern's
  commonly given figures (about 70,000 km a year, 2.4 million km a life, the most daylight of any animal).
- A sky that changes (owner, 2026-10-29): Horizon follows the part of the day (`src/sky.ts`: dawn 06–08 and dusk
  17–19 with a low warm sun and a faint wash of its colour, day with the sun high, night with stars), draws the
  real phase of the moon (from a known new moon; lit side right while waxing) and, December to February, drifting
  snow (still with reduced motion). Its line says which: "First light on the water", "A full moon over a quiet
  sea", "No moon tonight, all stars", "Snow falling on a quiet sea". After dark it takes `.zero-night`, so the words
  stay light in Dawn too.
- The tide report (owner, 2026-10-29) takes Sundays instead of the rotation (and can be picked): "N messages came in
  this week" from `arrivals` (mail from others by arrival, wherever it went, a Gmail message once), "You cleared M.
  Inbox zero on K of 7 days. The quietest was Tuesday, with 12." A bar a day on the right: `--z-line`, the days that
  reached zero `--t2`, the quietest (today aside) `--t5` with a tern over it. Local only; never a streak to lose.
- Layout: "side" scenes put the words left (kicker in `--z-kicker`, the time or a count at 56 px, one line) and the
  picture right; "center" ones put the words at the bottom over a full picture. Under 760 px wide the picture steps
  back to 35 % behind centred words. Colours are `--z-*` and `--t1…8` tokens on `.zero`, light and dark: since
  2026-10-29 warm like the rest (a paper sky, sand and stone, a terracotta kicker, terns in shades of the logo's
  navy). The morning screen uses the same tokens: its hills are `--z-sand` and `--z-sea`, its terns `--t6`.
- Settings → Appearance → Inbox Zero: a different tern each day (default) or one scene. The counts
  are kept with the settings (`zeroLog`), on this computer: what is cleared in another app isn't in them. No buttons.
  `C` still composes.

### 4.7a Start of the day

Built (2026-10-26, from the canvas "Tern home screen ideas", the owner's picks A2, A3 and A5). Counted on this
computer from the store (`day_start`), since the person was last here (`lastSeen`: when the window last went away).
Settings → Reading → Start of the day: the morning screen, or off. `g o` opens the screen at any time.

- **Needs you in the list**: conversations that need you carry a 6 px `--accent` dot in their row's mark column.
  (The line above the inbox, A2, went on 2026-10-30, owner: the tide says it better.)
- **What needs you** (2026-12-25, `src/needs.ts`): a conversation from somebody that asks something, an invitation not
  answered, or a bill due by tomorrow. The morning, the dots in the list, the one-at-a-time run and the greeting's
  number all use it. What asks nothing is one quiet line: "14 others came in and ask nothing: receipts, tickets,
  notes." Waiting on others is the Waiting screen's list, and **Coming up** (the next three days that hold something, a
  line each) stands over it.
- **The tide** (replaced A3, owner 2026-10-29, design board "Tern design ideas"), on the first open of a day when
  something waits, over the whole window. A 220 px band of Inbox Zero's sky (`.zero` colours, so it follows the
  mood; after 19:00 the night sky, with light text) with a sun or moon, the sea and two terns; a kicker (weekday,
  date · time) and a Source Serif 4 heading: "Good morning, Ada. A calm tide today." (calm ≤ 2 need you, steady
  ≤ 6, busy past that). Under it three columns, 1.5 : 1 : 1 (one under 900 px), of rows with a hairline between: **Needs you** (up to five,
  how long each has waited in `--fg-2`: "3 days", "2 weeks", `waitedFor`), **Waiting on others** (follow-ups with no answer) with **Came back today**
  (snoozes) under it, and **To read, when there's time** (the Read later shelf, then lists that wrote since; serif
  titles, sender · minutes at 230 words a minute, the total in the heading). Each heading has its count. A row opens its conversation. A
  sticky foot: "N came in since you were here", Done all N updates (`Shift E`) and Start with Marko (`Enter`), the
  one filled button; keys on hover. `Esc` goes to the inbox. No AI.
- **A backlog** (2026-12-23): the greeting counts what came in the last two weeks ("Three things for today."). What has waited
  longer is one `--soft` card under Needs you: how many, from when, and Look through them, Let them go (they stop
  waiting here; nothing is moved) or Not now (asked again in a week).
- **One at a time (A5)**: the conversations as a stack of cards on `--bg-2`: a header with "Your morning", "1 of
  5" and progress bars, a card (`--bg-0`, 14 px radius, `--shadow`, one card behind it) with the sender and how long
  it has waited, the subject, the newest message's words, its files, suggested replies when AI is on (`Q`, `1`–`3`),
  then Reply `R` (compose over the run), Snooze `H`, Done `E`, Later `J` (`K` back). It ends with "That's everything
  that needed you." and the inbox.

### 4.2b The companion (`Ctrl+.`, `i`)

Built 2026-10-29 from the design board "Tern design ideas" (owner's pick); one column without tabs since 2026-10-30
(canvas "Companion sidebar variations", B + A: most conversations hold little, so it all fits in one scroll). A
340 px column on `--bg-1` right of the open conversation (a third grid column; under 1180 px it slides over the
conversation with `--shadow`), open until closed (`companion` setting). It opens and closes with `Ctrl+.`, `i` or
the header's panel icon; a Note from the selection bar opens it with the note's field focused.

- **The person** (2026-11-04, canvas "Tern sidebar directions"; no card since 2026-12-22): the newest sender who isn't
  you, at the top of the column (`Store::person`, from this computer): a 36 px avatar, the name and address, ×, then
  Write and Copy address as `--accent` and `--fg-1` words and where their mail goes (Important ▾: Other, Blocked).
  - Their counts ("713 from Ana, 3 from you, since Sep 2026" and twelve month bars, this month in `--accent`) are off
    until asked for: `Shift+I` or the chevron that shows on hover, the `companionCounts` setting, for every
    conversation.
  - Waiting in New people: a New tag, then what helps decide, a dot each (`--ok`
    for what speaks for them, `--warn` for what doesn't): conversations since when and whether you answered,
    someone at their domain you write to (not webmail), a list or not. Then "Let {name} in", To Other and Block,
    each for all their mail; under a line, how many more wait and Next.
  - A list (List-Id or List-Unsubscribe on their newest mail): a List tag, "You open 7 of the last 10" with a meter,
    and the three-way control. No note and no files; "Tidy it" follows with "Mark the N unopened done" (their unread
    conversations in an inbox, one undo) and Unsubscribe when the mail offers it. Recent becomes "Earlier issues".
- **The foot**: "+ Note" and, once Todoist is connected, "+ Task" as quiet words. A note opens as a field under the
  person and stays there once written; saved as it is typed (`person_notes`, schema v33), only on this computer, shown
  on every conversation with them. A list has no note.
- A part with nothing in it is not drawn, heading included.
- **Details**: §4.2a–c, what the newest message holds, links, a newsletter's parts and the person's marks.
- **You owe / Owed to you** (the only place asks are listed), each shown only when it has something: what you were
  asked (`findAsks`) and what you said you'd do ("I'll…"), and the reverse. A card with a row each: a tick
  (`promisesDone`), the sentence (a click shows its message), who said it, and the due day as a `--warn` tag when the
  sentence names one. From the words, on this computer (`src/promises.ts`).
- **Files**: every attachment in the conversation, newest first, a line each: a small badge tinted with its kind, its
  name and its size; a click opens it in Tern's viewer. With none in the conversation it is one line, "With {name} 3",
  that opens the older ones. When the person has more, "Here · 4 / With {name} · 23" switches to every file
  exchanged with them (`Store::person_files`): kind chips, month headings, the first eight then "Show all". A file
  from another conversation reads that message, then opens the same way.
- **Waiting**: on your own last mail that nobody answered, what you asked and for how long, with Nudge, Remind me and
  Let it go, as on the Waiting screen.
- A rule that files the sender's mail is one line under them ("Goes to Receipts"), with the way to change it.
- **Recent with {name}**: up to four other conversations with the person, a line each (click, or Tab then Enter):
  the subject (600 if unread) and the date. The last line, "All mail from {name}, 37", searches `from:` them.
  No AI in any of the above.
- **Ask**, docked at the foot under a `--line`: one box (Enter asks) whose placeholder is a suggested
  question, a different one every 4 s from sixteen while the box is empty; Tab takes it (2026-11-04: two buttons
  above the box cost a row for two questions). It goes through `ai::ask_about` behind the summaries switch (on request; the transcript, the chat
  so far and the question, redacted like a summary; never kept). The chat is drawn at the end of the column, which
  scrolls to it: answers stream in, each `[n]` becomes a chip ("Ana · Tue") that shows that message, and under each
  a receipt: provider, messages and characters sent, "nothing kept". Chats stay per conversation while Tern runs.
  With AI off Ask is not there at all (2026-12-22).
- **Planned for 2.0** (package 17, owner's pick 2026-11-02: canvas "Tern 2.0 screens", direction A):
  - The drop-down gains Blocked (section C).
  - **Tasks**, after the details, with "Todoist" at the right of its heading, only once Todoist is connected: a
    card with the conversation's tasks (a round tick in the priority's colour, the title, "day · project · from
    this mail" in `--fg-2`, Open) and a last row "Add a task from this mail" with its keycap `T`. The conversation
    shows an `--accent-soft` pill "In Todoist · due Fri" under its subject.
  - Built 2026-11-04: the task box holds the title (with `AI` Fill at its right when AI is on), the day on
    `--accent-soft` beside "To {project}" (the project from Settings → Todoist, never asked here, owner), a note
    field, and under them what goes to Todoist. Fill puts in a title, a day and a note and says which provider and
    how many characters it was sent. The planned box below is what it grows towards.
  - `T` turns the card into the task box: a `--bg-0` card with an `--accent` edge and `--shadow`; the title as a
    plain field, then chips (the day on `--accent-soft`, project, priority, label on `--bg-2`), the description
    line ("From Ana Kovač · subject · Open in Tern"), a `--soft` row saying where the fields came from with Suggest
    with AI, and Cancel `Esc` / Add task `Enter`. Under the card, in `--t-sm` `--fg-2`, exactly what goes to Todoist.
    The sentence it came from is lit in the mail (`--accent-soft` with a 2 px `--accent` underline) while the box is
    open. Under it, "Also in this mail": the other asks and dates, each with Use.
  - Ask and promise rows get **+ Task** (a small `--card` button); a row already in Todoist shows its task instead.

### 4.7b Files and Paper trail

Two screens over the list, from the sidebar (2.6.0; quieter since 2026-12-22, canvas "Tern quieter screens").

- All of them (Files, Paper trail, Waiting, Coming up; `ScreenHead.tsx`, 2026-12-25): the name with its count at the
  left, then search, the screen's own tools and the sync button, always in that order. `Esc` from a mail opened there
  goes back to the same row; from the screen, to where it was opened. Filters are words
  with a chevron ("Any time", "From anyone"); one that is set turns `--accent-soft` with a × to clear it. A menu lines
  up with its word, and with its right side near the window's edge. The selected row is `--bg-3`. No footer.
- **Files**: under day headings, 52 px rows: a tile tinted with the kind, the name over who and the subject, the size
  and the time. Beside it the preview: the file, its name once, Open and Save as words and Show as the one button,
  then the mail it came in with "Show its mail". Or a grid.
- **Paper trail**: the total in the main currency at 28 px, under it the other currencies and how many papers; a bar a
  month in `--bg-3`, this month (or the picked one) in `--accent`. Then a table with no rules: Date, From, What, Kind,
  Reference, Amount, grouped by month or by sender (a menu at the right of the filters). A bill still ahead says when it
  is due, and the total says how much is to pay. A click shows the paper beside the list, as Files does. How amounts
  are read and "Check amounts…" are a quiet last line.

### 4.7c Waiting and Coming up

Two more screens over the list (2026-12-23, canvas "Tern next ideas", 2 and 12), with the same head as Files. Both are
read from the mail on this computer, without AI, and say so in their last quiet line.

- **Waiting** (`g w`): conversations of the last two months where you wrote last and asked something, longest first,
  under "More than a week", "This week" and "Reminders you set". A row has the question and how long it has waited.
  Beside the list, the picked conversation's last words with your question marked, and under them a nudge to read
  before it goes (Send nudge, Write it myself, Another line), then Open, Remind me and Let it go.
- **Coming up** (`g c`): a day per group, its number at 20 px with the weekday under it, then rows with the time or
  "Due"/"Renews", the kind's icon, what it is and from whom, and the amount. Beside it (below it when narrow) the
  picked one: the sentence it was read from, with the date marked, Open the mail, Remind me (the row then says when),
  and Not a date. An invitation has Yes, Maybe and No there, and two things at the same time are said on both.
- **Calendars** (2026-12-25; Settings → Calendars, `src/calendars.ts`): the events of the ticked Google calendars stand
  between the mail's days with a dot in their calendar's colour in place of an icon, the calendar's name under them
  and "Open in Google Calendar". Read only. What a mail and a calendar both name is one line: the mail's, with the
  calendar's colour and hours ("Also in Work"). One turned down there is not listed. What is on most days (a standup)
  is listed for the next 7 days and the rest for 60; a quiet last line says what is not listed, with Show everything.

### 4.8 Settings (`Ctrl+,`)

- **Backup** (accounts and keys one by one since 2026-12-23): "What goes in the file" as chips, then a switch per part,
  per account (with more than one; everything in unless turned off, and nothing of one that is off goes in, down to its
  address), then the secrets, all off: passwords for the accounts that go, a row per AI key, the Todoist token. A
  file with secrets needs a passphrase.
- **Rules** (Senders, 2026-12-23; `RuleDialog.tsx`): made from a mail with "From now on, for mail like this…", never
  from an empty form. One sentence to fill in (who, or the word their subjects share; then where to), with "only
  with an attachment" and "only when sent to…" as ticks, and beside it what it would have caught in the last year. It can move what is in the inbox now.
  Settings lists them as sentences, each with a way to take it away.

- **Who writes most** (General, owner 2026-10-29; also "Who fills your inbox" in the palette): the senders of the
  last 30 days, most first (`senders`, a Gmail message once, your own mail aside), each with a bar for how much,
  Unsubscribe when their mail carries List-Unsubscribe (their page in the browser, or their mail in compose for the
  person to send) and To Other / To Important (the sender's past and future mail, as `Shift+O` does).

- Full-screen page over the list with a 232 px left list of sections in three groups, each under a `--t-xs`
  label: General (Appearance · Reading · Notifications · Desktop · AI · Calendars · Backup · About), Writing (Compose · Snippets ·
  Signatures · Writing style) and
  Accounts (one entry per account, with its colour dot). A search field at the top of the list narrows it to the
  sections whose settings match. Content sits in a 680 px column, centred. Controls are plain: toggles, selects, text
  fields. Every setting has one line of explanation under it.
- Redrawn 2026-10-29: the section list is the sidebar's (30 px rows, a 15 px icon or an account's dot, group labels
  in `--t-sm` 500 `--fg-2`, Close settings at the foot). Settings next to each other share a card (`--card`, a
  `--line` edge, `--r-lg`, a rule between rows): the name (`--t-md` 500) and its line (`--t-sm` `--fg-2`) on the
  left, the control on the right, centred against both. Fields and drop-downs are 32 px on `--bg-0`; buttons are `--bg-0` with a `--line` edge and `--raise`; checkboxes take `accent-color`. Segmented
  controls are a `--bg-2` track with the picked part on `--card`. The AI page's provider list, feature table, cards
  and the snippet and signature panels are cards the same way.
- Drop-downs are Tern's own (`Dropdown.tsx`, 2026-11-02), never a native `<select>`: WebKitGTK and WebView2 draw
  those lists in the system's look. The button shows the choice and a chevron (`.bare` in a sentence, as compose's
  From: no box until hovered); the list is a menu on `--bg-1` with `--shadow`, the pointed row on `--bg-3`, a tick
  in `--accent` on the chosen one, an optional second line in `--fg-2` and group names in small capitals. It opens
  upward when the room is above, sits over everything (so a dialog never clips it), and takes the arrows, Home,
  End, Enter, Esc and a first letter.
- Built (2026-10-19), Snippets and Signatures use a wider (1040 px) list-and-detail layout. On the left, a list
  of rows (name, `;shortcut` or "New mail · Replies" in `--fg-2`); the picked row is `--bg-3`, nothing more, and a
  pressed filter pill is `--bg-3` too. Colour is for accounts: a per-account tab is underlined in that account's colour.
  On the right, its editor, with a `--soft` preview at the bottom and a footer that says when it saved.
  Snippets: find field, filter pills (All, each account, Most used), the shortcut checked as it is typed ("Free to
  use" in `--ok`, "Taken by …" in `--danger`), the places as `--accent-soft` chips that insert at the cursor,
  "Available in" (an account) and "Also fill in" (subject, Cc), and a preview written to a made-up person.
  Signatures: a tab per account, the signature in compose's editor (select text to format it), which one goes on
  new mail and which on replies, and above or below the quote as a segmented control. "Format: Write it here / Paste
  from another app" switches the editor for a paste box (a dashed `--line` border; Ctrl+V keeps the copied formatting),
  the HTML source in `--mono` folded under "Edit the HTML", a `--warn-fg` note when a picture has no web address, and the preview shows it in a
  white frame. In compose an HTML signature sits under the text in the same white frame, not in the editor.
- Built (2026-10-26), AI: three steps, each with a 26 px mark (a check on `--ok` once done, the number on `--accent`
  while it is the one to do, `--bg-3` after): Providers (Anthropic, OpenAI, Google as rows on `--soft`, each with
  "Key saved" and Test / Forget, or Add key opening its field; any number of them), Mail it may read (accounts, the
  address filter), What it may do (a `--soft` table: feature and key, what goes to its model's provider when asked,
  the model, picked from every provider with a key in groups by provider, and a checkbox; a footer line on what
  never goes). A model from a provider not yet allowed opens a row on `--accent-soft` under its feature ("gpt-6-luna
  sends summaries to OpenAI, …", Allow OpenAI / Cancel) and the list keeps the model in use until then. "Review and
  turn on" opens the privacy sheet naming every provider in use; once on, a status card (On · providers, Turn off),
  two cards (Today: tokens against the daily limit as a meter; Limit), a card row that opens Writing style, and what
  is kept with Delete AI cache, as a card. Mail it may read is one card: a row per account (checkbox, dot, name and
  address) and the redaction row.
  Writing style (since 2026-10-29 its own section under Writing, as the notes took most of the AI page): a line on
  what it is, then a card per account AI may read, its parts on `--bg-1` inside. With AI off, Write in my style off
  or no account ticked, one card says which and opens Settings → AI.
  Writing style: after Learn, "Does this sound like you?" (made-up notes written plainly and in the person's style,
  the second with a 2 px `--accent` border, what it picked up as `--accent-soft` tags; Sounds like me, Adjust the
  note, Don't use a style). After that the note shows as parts on `--soft`: greetings and sign-offs as removable
  chips, Length and Tone as segmented controls, habits as a list, with "Edit as text" and Forget.

### 4.9 Account setup

- One centred card, 440 px. Step 1: email address only. Step 2: "Continue with Google / Microsoft" button or the password form, with the detected server names shown and editable under "Advanced". Step 3: progress sentences ("Connecting… Found 14 folders… Fetching the newest mail…") and the inbox fades in behind as soon as the first page exists.

### 4.10 Calendar panel (`0`)

Not built. What calendars hold shows in Coming up and the places that name a day (§4.7c).

- 320 px right panel, `--bg-1`. Date header, hour grid 48 px per hour, now-line in `--accent`, events as rounded blocks in the calendar's colour with title and time; all-day row on top. Week view: 7 columns, 20 px per hour, titles only.

### 4.11 Attachment viewer

- Full-window overlay, `rgba(0,0,0,.85)`, content centred, filename + size + `Open with system` + `Save` top-right, arrows for next/previous, `Esc` closes.
- Built: `--viewer-scrim` (dark in both themes, blurred behind), filename with size and "n of m" top-left. `V` in a
  conversation or a click on a file card opens it; `←`/`→` step through the message's files, `Ctrl S` saves.
  Pictures fit and click to full size; PDFs show in the web view's own reader; text shows in mono and `.csv`/`.tsv`
  as a table; sound and video play. Other kinds show "Open with system".

## 5. Interaction rules

- Focus is always visible and always exactly one place: a row, a message, a field, or a palette item.
  Keyboard focus on a control is a 2 px `--focus-ring` outline (the accent at 45 %), 1 px out (inset in the title
  bar); never the browser's own. The list, the editor and text fields show focus their own way and draw none; the
  sidebar shows it as `--bg-2`, like hover.
- `Esc` goes one level up, never two. Palette → pane → list → clears selection.
- Actions on the selection if non-empty, else the focused item. The toast says which: "12 conversations done". Taking mail out of the inbox is Done everywhere; Archive is only the folder's name.
- Destructive actions (trash, discard, mark all done) never confirm; they undo. Exception: emptying Trash/Spam.
- Times are written one way (`src/times.ts`): "8:35", in the system's 12 or 24 hours, "14:00–15:00" for a span.
- A button takes the press (`:active`): a shade darker and a hair smaller while the pointer is down. Keys stay instant.
- Hover reveals, never moves: a hovered row shows star and the action strip (archive, snooze, star, more) over the date without shifting content.
- Scroll keeps the focused row inside the middle 60 % of the viewport; `j`/`k` never cause a jump of more than one row.
- Text selection inside a message does not trigger single-key shortcuts, except `r`: with text selected, the reply
  quotes just that (quick quote) and shows the quote unfolded. Typing in any input never triggers them.
- Long operations (initial sync, an export) show progress on the sync button and in its panel, never a modal.

## 6. Accessibility

- All text meets WCAG AA against its background in both themes (check with the token table; `--fg-2` on `--bg-0` is the tightest pair, keep it ≥ 4.5:1).
- Rows are `role="row"` inside `role="grid"` with `aria-selected`; the live region announces the toast text.
- Every icon-only control has an `aria-label` and a tooltip with its key.
- Keyboard sheet (`?`) is the documentation; nothing is mouse-only.
- Font size `Ctrl+=`/`-`/`0` scales the whole UI (root `font-size`), not just mail bodies.

## 7. Review checklist (every UI PR)

```
[ ] Uses tokens only — no raw hex, px for type, or ms in component CSS
[ ] Light and dark screenshots attached to the PR, dense density
[ ] Focus visible at all times; Esc behaves per §5
[ ] Keys shown on hover / in the palette for every new action
[ ] j/k input-to-visible-response p50/p95 measured on a 10k list during sync; no visible lag/focus jumps (attach evidence; do not substitute signal-update timing)
[ ] Resize to 720 × 480 and to 1920 wide: nothing overlaps or clips
[ ] prefers-reduced-motion respected
[ ] Empty, loading (> 300 ms), error and offline states exist for the new screen
[ ] Bundle size printed by `vite build` is within budget and noted in the PR
[ ] Copy is short, plain, sentence case, no exclamation marks
```

## 8. Prototyping

Before building a new screen, the agent may drop a static HTML/CSS prototype using the token file in
`docs/design/prototypes/<screen>.html` and link a screenshot in the PR or chat for the owner's reaction.
Prototypes are throwaway; delete them once the real component lands.

## 9. Open questions for the owner

- Empty-state imagery: curated photos (Superhuman-like) or generated gradients? Photos need licences (Unsplash licence is fine).
