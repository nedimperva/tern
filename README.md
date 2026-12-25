<div align="center">

<img src="src-tauri/icons/icon.svg" alt="" width="96" height="96">

# Tern

**A fast, local-first, keyboard-first mail client for any IMAP account.**

[![check](https://github.com/nedimperva/tern/actions/workflows/check.yml/badge.svg)](https://github.com/nedimperva/tern/actions/workflows/check.yml)
[![release](https://img.shields.io/github/v/release/nedimperva/tern?include_prereleases&sort=semver)](https://github.com/nedimperva/tern/releases)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Linux and Windows · Rust · Tauri 2 · SolidJS · SQLite

</div>

![Tern with a conversation open beside the inbox, its brief on top](docs/images/reading.png)

| | | |
|---|---|---|
| ![Answering inline in the dark theme](docs/images/compose.png) | ![The morning screen: what needs you, what you wait on, what to read](docs/images/morning.png) | ![Inbox Zero: a tern scene for the day](docs/images/inbox-zero.png) |

> [!WARNING]
> **Tern is young software.** It syncs and sends real mail and its author uses it every day on
> Linux and Windows, but expect rough edges. Try it with a test account, or keep another mail client around.
> Installers are not code-signed yet.

## Why Tern

Everything you see comes from a SQLite database on your device, so lists, threads and search never wait on the
network. When you archive, star or send, the change shows at once and goes to the server in the background after
a 5-second undo window. If you're offline, it goes once you're back.

## Features

- **Any IMAP/SMTP account.** IDLE for new mail, QRESYNC for fast resyncs, headers first so the inbox fills quickly.
  Gmail and Google Workspace sign in with Google in the browser, or with an app password. See [Gmail](#gmail).
- **Keyboard first.** Gmail-style keys and a command bar (`Ctrl K`) for every action. See [Keys](#keys).
- **One title bar.** The list's tabs, search and an open conversation's tools sit in Tern's own title bar, and a
  selection turns it into its actions. Sync is one button there: a dot when all is well, a word when something
  needs a look, and a click for each account, what waits and what the server refused.
- **Undo everything.** Archive, move, star and send wait 5 seconds before reaching the server; `z` takes them back.
  A send that may already have gone out is never retried on its own.
- **Gmail labels.** All Mail is the archive, labels show as coloured chips, and `l` puts one on or takes it off.
- **Triage.** Important / Other splits, local snooze, Read later, send later, "remind me if no reply", and fast
  full-text search with filter chips, plus Search the server for mail whose text isn't on this computer yet. A
  morning screen (`g o`) shows what needs you, what you wait on and what to read.
- **Your inbox, your rules.** New people (off by default): first mail from someone you haven't written to waits in
  its own place in the sidebar (`g n`), one row per person, until you let them in (`y`), send them to Other
  (`Shift O`) or block them (`Shift X`). Block a sender or a whole domain, and unsubscribe in one click from lists
  that offer it (`Ctrl U`), with the usual undo. Settings → Senders lists every choice, each with a way back.
- **The brief.** Under a conversation's subject: what came since you last read it, then what was asked of you, the
  day and the place, each with a button (Answer, Snooze till then, Add task, Map). Found on your computer; with AI
  on, Explain it adds a sentence on top.
- **The companion** (`Ctrl .` or `i`), a column beside the conversation:
  - the person card: how much they write, month by month, how fast you answer, and Important / Other / Blocked in
    one control. It folds to one row (`Shift I`).
  - for someone new, what helps decide (how long they've written, whether you know anyone at their domain, whether
    it came through a list), and for a newsletter, how many issues you open, with one button to mark the unopened
    done.
  - your private note on a person, kept only on this computer;
  - what you owe and are owed, the day, place and codes in the newest mail, and your marks;
  - every file you exchanged with them, by kind and month, opening in Tern's own viewer;
  - recent conversations with them.
- **Coming up.** The days your mail names (`g c`): bills, bookings, plans, promises and invitations, each with the
  sentence it was read from. Connect Google Calendar in Settings → Calendars and tick the calendars you want: their
  events stand between them, in the morning, beside an invitation and as you snooze. Tern only reads them.
- **Todoist.** Connect your own API token, then `t` (or Add task in the brief) makes a task from the mail, going to
  the project you chose, through the same 5-second undo. Only the title, the day, a note you keep and who sent the
  mail go to Todoist. With AI on, Fill proposes the title, the day and a note.
- **Reading.** Newsletters open in a calm reading view, quotes, signatures and legal notices fold away, marks and
  notes on any passage, and pictures, PDFs, text and tables open in Tern's own viewer.
- **Compose.** Drafts, attachments, address autocomplete, snippets (`;`), quoting a selection, more than one From
  address per account, focus mode with an outline for long mails, checks before sending (a mentioned attachment
  that isn't there, in twelve languages), and signatures, including HTML ones pasted from Gmail or Outlook.
- **Your mail as files.** Save a message as `.eml`, a folder or a search as one mbox file, and import an mbox file
  into a new folder on the server.
- **Optional AI, off by default.** With your own Claude, OpenAI or Gemini key: Explain a conversation, Ask about it,
  Ask your mail (`A`) across everything on this computer, a summary of what came in on the morning screen,
  suggested replies (`q`), and writing help beside compose (`Ctrl J`). Each feature and account is opted in, every
  request says what it sent, and nothing runs in the background.
- **Desktop integration.** Tray icon, notifications with Done and Reply, quiet hours, background running, start
  at login, `mailto:` links, and updates from signed releases (a Beta channel in Settings → About).
- **Inbox Zero** gets a tern scene a day: its migration, a flock for what you cleared, your streak.
- **Private by default.** Remote images are blocked until you load them, mail HTML runs without scripts, sender
  logos are off unless you turn them on, and there is no telemetry.

## Install

Download the latest build from [Releases](https://github.com/nedimperva/tern/releases):

| System | File |
|---|---|
| Linux | `.AppImage` (any distro), `.deb` (Debian/Ubuntu), `.rpm` (Fedora/openSUSE; stable releases only) |
| Windows 10/11 | `-setup.exe` or `.msi` |

Trying the beta? Start with the [tester guide](docs/beta.md): installing, adding Gmail and other accounts, what
works yet, where Tern keeps things, going back to an earlier version, and reporting a problem.

The AppImage and the Windows installers update themselves: a new version downloads in the background and
"Update ready · Restart" appears in the status bar. `.deb` and `.rpm` installs update with the next package. What
changed in each version is in [CHANGELOG.md](CHANGELOG.md). An AUR package is in `packaging/aur/` for when it is
published.

On Hyprland the window's class is `tern`. It tiles like any window (Tern's minimum is 720×480); to float it
instead, add a rule to `~/.config/hypr/hyprland.lua` on Omarchy:

```lua
o.window("^(tern)$", { float = true, center = true, size = { 1280, 820 } })
```

The launcher entry has a **Compose** action (`tern --compose`), so a launcher such as Walker can start a new
message directly.

For Waybar, `tern --status` prints the inbox's unread count as a custom module's JSON (empty at zero, class
`unread`, `zero`, or `off` when Tern isn't running). It only reads a small file the running Tern keeps, so it is
cheap to call often:

```jsonc
"custom/tern": {
  "exec": "tern --status",
  "return-type": "json",
  "interval": 10,
  "format": "󰇮 {}",
  "on-click": "tern"
}
```

On Windows the taskbar button gets a dot while the inbox has unread mail.

On Linux, passwords are kept by the Secret Service, so a keyring such as gnome-keyring or KWallet must be running
and unlocked. On Windows, SmartScreen warns on first run because the installer is not signed yet; choose
"More info" → "Run anyway".

## Gmail

Gmail syncs over IMAP like any other account, with no Gmail API quotas in the way. To add one, either:

- choose **Continue with Google** and sign in in your browser. Tern stores no password, only a Google token in
  the system keyring; or
- use an [app password](https://myaccount.google.com/apppasswords) (needs 2-Step Verification).

An account on an app password can switch to Google sign-in later in Settings.

"Continue with Google" needs a Google OAuth client built into the app. The source doesn't ship one: if you build
Tern yourself, create your own (free, about ten minutes) and put it in `secrets/google-client.json`. Without one,
Gmail works with an app password. Step-by-step setup, the Testing and production limits, and troubleshooting are
in [docs/gmail.md](docs/gmail.md).

## Security and privacy

- Passwords and Google sign-in tokens live only in the OS keyring (Credential Manager, Secret Service or
  Keychain), never in the database or in files.
- Google sign-in runs in your own browser with PKCE, so Tern never sees your Google password.
- IMAP and SMTP use TLS (rustls with the platform's certificate verifier). Nothing links OpenSSL.
- Mail HTML is untrusted: it renders in a sandboxed frame with no scripts, under a content security policy that
  blocks remote content until you choose "Load images". Links open in your browser.
- Unless you load a message's images, turn on sender logos, ask the AI something, add a task to Todoist or connect
  Google Calendar, Tern talks only to your mail servers. It sends no analytics or crash reports.
- Google Calendar is read only, with its own permission, apart from Gmail's. Tern keeps the names, times and places
  of the events on the calendars you tick, on this computer, and forgets them when you untick or disconnect. It does
  not read descriptions or who else is invited.
- AI keys and the Todoist token live in the keyring too. AI requests go only to the provider you chose, with your
  key, only when you ask; Todoist gets a task's title, day and note, never the mail's text.

Found a vulnerability? Please report it privately; see [SECURITY.md](SECURITY.md).

## Building from source

Every system needs [Node.js](https://nodejs.org) 22 or newer; on Debian/Ubuntu, install it from NodeSource or nvm.

### Windows

1. Install Rust from https://rustup.rs, using the default MSVC toolchain.
2. Install the Visual Studio Build Tools with the "Desktop development with C++" workload. On Windows 11 the WebView2
   runtime is already there.
3. Install Node.js from https://nodejs.org.

### Linux (Arch, including Omarchy)

```sh
sudo pacman -S --needed base-devel rustup nodejs npm webkit2gtk-4.1 libayatana-appindicator librsvg \
  openssl gnome-keyring libsecret
rustup default stable
```

Passwords are stored through the Secret Service, so a keyring such as gnome-keyring must be running and unlocked.
On Wayland, Tern sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` itself, because WebKitGTK's DMA-BUF renderer can leave
the window blank or crash on some setups (NVIDIA among them). Set the variable to `0` before starting Tern to opt out.

### Linux (Debian/Ubuntu)

```sh
sudo apt install build-essential curl wget file libssl-dev pkg-config \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libdbus-1-dev
curl https://sh.rustup.rs -sSf | sh
```

### Then, on any system

```sh
npm install
npm run tauri dev       # the app, with hot reload for the UI
npm run tauri build     # an installer: .msi/.exe on Windows, .deb/.rpm/.AppImage on Linux
```

For "Continue with Google", add your own Google OAuth client first: see
[Building Tern with Google sign-in](docs/gmail.md#building-tern-with-google-sign-in).

To work on the UI alone, run `npm run dev` and open http://localhost:1420. With no Tauri around, the UI runs
against a fake mailbox of 5,000 messages.

```sh
cargo test --workspace                                       # all tests
cargo run --release -p tern-core --example store_bench       # timings
```

### A local mail server for testing

Development uses a local IMAP/SMTP server, never a real mailbox. `scripts/dev-mail-server.sh` sets up
[Stalwart](https://stalw.art) 0.15 on 127.0.0.1 (IMAPS 1993, IMAP + STARTTLS 1143, SMTPS 1465, SMTP + STARTTLS 1587) with one test account and a local
test CA. Nothing needs root, and the system trust store is left alone: Tern trusts the test CA only when
started through the script.

```sh
scripts/dev-mail-server.sh setup      # once: download (checksum-verified), CA, config, test account
scripts/dev-mail-server.sh start      # in its own terminal
scripts/dev-mail-server.sh seed 20    # an Archive folder and 20 test messages
scripts/dev-mail-server.sh account    # what to type into "Add an account"
scripts/dev-mail-server.sh tern       # npm run tauri dev, trusting the test CA
```

CI (`.github/workflows/check.yml`) runs on every pull request, on Linux and Windows: the frontend build and its unit
tests, Biome (Linux), then `cargo fmt --check` (Linux), `cargo clippy --workspace --all-targets -- -D warnings` and
`cargo test --workspace`. `npm run check` runs the same before pushing. `security.yml` adds cargo audit, npm audit,
cargo deny (`deny.toml`) and CodeQL. The Linux job installs the Debian/Ubuntu packages listed above.

## Keys

These follow Gmail's shortcuts. `Ctrl K` opens the command bar and `?` lists every key.

| | |
|---|---|
| `j` / `k` | next / previous message |
| `e` | done: out of the inbox, into the archive |
| `l` | put a Gmail label on or take it off |
| `#` | move to Trash |
| `s` | star |
| `u` | mark read / unread |
| `U` | mark everything in the list read |
| `x` / `Shift J` / `Shift K` | select / select and move down / up |
| `m` | mute the conversation |
| `z` | undo |
| `h` / `Shift H` | snooze / back from snooze now |
| `Shift L` | read later |
| `Tab` | next split (Important, Other, Starred) |
| `c` | compose |
| `r` | reply (with text selected in the message, quote just that) |
| `v` | view the conversation's attachments (`←` / `→` between them) |
| `i` / `Ctrl .` | show or hide the companion |
| `Shift I` | fold or open the person card |
| `t` | add a task to Todoist (once connected) |
| `Shift S` | explain the conversation with AI (when on) |
| `Shift A` | ask your mail with AI (when on) |
| `Ctrl U` | unsubscribe from a list |
| `y` / `Shift O` / `Shift X` | in New people: let them in / send to Other / block |
| `Ctrl Enter` | send |
| `Ctrl +` / `Ctrl -` / `Ctrl 0` | larger text / smaller / its own size |
| `;` | insert a snippet while writing (`;shortcut` then `Space`) |
| `/` | search |
| `Ctrl F` | find in the open conversation |
| `g i` | Inbox (Important) |
| `g h` | Snoozed |
| `g n` | New people |
| `g r` | Read later |
| `g w` | Waiting: what you asked and nobody has answered |
| `g c` | Coming up: the days ahead your mail names |
| `g o` | the morning screen |
| `g ;` | edit snippets |
| `Ctrl Q` | quit (closing the window keeps Tern in the tray) |

## Speed targets

| What | Target |
|---|---|
| Moving down the list, per key | < 5 ms |
| One page of a list from the store | < 1 ms |
| Search across 100,000 messages | < 10 ms |
| Opening a thread | < 50 ms |
| Archiving 50 messages | < 20 ms |

## Project layout

```
crates/tern-core/        the engine (Rust, no UI)
  src/store/             SQLite schema and migrations, list/thread/search queries, the outbox with undo
  src/sync.rs            IMAP sync worker: folders, new mail, flags, sending the outbox
  src/imap.rs            the only code that talks to the IMAP library (io-imap)
  src/mime.rs            parsing raw messages
  src/smtp.rs            sending
  src/secrets.rs         passwords in Credential Manager / Secret Service / Keychain
  src/presets.rs         server settings for well-known providers
  src/ai/                optional AI: the gate every request passes, prompts, Claude / OpenAI / Gemini
  src/calendar.rs        reading Google Calendar
  src/todoist.rs         the Todoist client (tasks go through the outbox)
  src/unsubscribe.rs     one-click unsubscribe (RFC 8058)
  src/mbox.rs            mail as files: mbox export and import
  examples/store_bench.rs  timings on a 100,000-message mailbox
src-tauri/               the desktop shell: commands the UI calls, one sync worker per account
src/                     the UI (SolidJS): virtualized list, thread view, compose, command bar
  src/app/               the main window's state, keys and actions (App.tsx lays them out)
```

## Roadmap

Delivery follows milestones: safe foundation → Linux private alpha → focused Linux beta → Windows release (1.0) →
expansion. Tern 2.x is out for Linux and Windows: 2.0 brought "your inbox, your rules" (New people, blocking,
one-click unsubscribe, the companion, the brief and Todoist), 2.1 the title bar, Search the server and mail as
files, and 2.2 one grammar for every settings page. Next: an AUR package, then more
providers. See
[docs/PLAN.md](docs/PLAN.md).

## Contributing

Bug reports, ideas and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first.

## License

[MIT](LICENSE) © Nedim Perva. The licences of the libraries Tern ships with are in
[THIRD_PARTY.md](THIRD_PARTY.md).
