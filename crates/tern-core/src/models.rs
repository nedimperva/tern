use serde::{Deserialize, Serialize};

/// How to reach one mailbox. The password is not here: it lives in the system keychain (see `secrets`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountConfig {
    pub email: String,
    pub display_name: String,
    pub username: String,
    pub imap_host: String,
    pub imap_port: u16,
    pub imap_security: Security,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_security: Security,
    /// A short name for telling accounts apart in Tern ("Work"). Empty shows the name, then the address. Not what
    /// recipients see (that is `display_name`).
    #[serde(default)]
    pub label: String,
    /// How the account signs in. Older callers and stores without it mean a password.
    #[serde(default)]
    pub auth: Auth,
    /// Other addresses the account sends as, through the same server and sign-in (an iCloud custom domain, an
    /// alias). `email` stays the account's own and the one it signs in for.
    #[serde(default)]
    pub aliases: Vec<Alias>,
}

/// An extra From address of an account.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Alias {
    pub email: String,
    /// The name sent with it; empty uses the account's.
    #[serde(default)]
    pub name: String,
}

impl AccountConfig {
    /// Whether `address` is one of the account's: its own or an alias.
    pub fn owns(&self, address: &str) -> bool {
        let address = address.trim();
        self.email.eq_ignore_ascii_case(address)
            || self.aliases.iter().any(|a| a.email.eq_ignore_ascii_case(address))
    }

    /// The address and name a draft goes out as: the one it names when the account owns it, else the account's.
    pub fn sender(&self, from: Option<&str>) -> (&str, &str) {
        match from.and_then(|f| self.aliases.iter().find(|a| a.email.eq_ignore_ascii_case(f.trim()))) {
            Some(alias) if !alias.name.trim().is_empty() => (&alias.email, alias.name.trim()),
            Some(alias) => (&alias.email, &self.display_name),
            None => (&self.email, &self.display_name),
        }
    }
}

/// How an account proves who it is. Either way the secret itself is in the keychain, never here.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Auth {
    /// A password or app password.
    #[default]
    Password,
    /// Signed in with Google in the browser (XOAUTH2 on IMAP and SMTP); no password exists.
    Google,
}

impl Auth {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Password => "password",
            Self::Google => "google",
        }
    }
}

/// How a connection is encrypted. There is no unencrypted option: passwords never cross the network in clear.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Security {
    /// TLS from the first byte (IMAP 993, SMTP 465).
    Tls,
    /// Plain connection upgraded with STARTTLS before signing in (IMAP 143, SMTP 587).
    Starttls,
}

impl Security {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tls => "tls",
            Self::Starttls => "starttls",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "tls" => Some(Self::Tls),
            "starttls" => Some(Self::Starttls),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: i64,
    #[serde(flatten)]
    pub config: AccountConfig,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: i64,
    pub account_id: i64,
    pub name: String,
    /// inbox, archive, all, sent, drafts, trash, junk or other; on Gmail also `label` (a label, read for its
    /// membership only).
    pub role: String,
    pub unread: i64,
}

/// One row of a message list: everything the list draws, nothing it does not.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageRow {
    pub id: i64,
    pub account_id: i64,
    pub folder_id: i64,
    pub thread_id: String,
    pub subject: String,
    pub from_name: String,
    pub from_addr: String,
    /// Unix seconds.
    pub date: i64,
    pub snippet: String,
    pub seen: bool,
    pub flagged: bool,
    pub has_attachments: bool,
}

/// One conversation in a list: its newest message in the listed folder(s), and what the whole conversation (in
/// every folder) adds up to.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadRow {
    #[serde(flatten)]
    pub latest: MessageRow,
    /// Messages in the conversation, each counted once however many folders hold it.
    pub count: i64,
    pub unread: i64,
    pub flagged: bool,
    /// Who wrote in it, first to last, each once (names where known), at most four.
    pub participants: Vec<String>,
    /// When a snoozed conversation comes back (Unix seconds).
    pub snoozed_until: Option<i64>,
    /// A follow-up reminder on a sent message came due with no reply: pinned at the top of the inbox until done.
    pub follow_up: bool,
    /// Gmail labels on any of its messages, by name.
    pub labels: Vec<String>,
    /// Who `latest` went to, by name, when the person wrote it: what Sent shows in place of "me".
    pub sent_to: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadMessage {
    #[serde(flatten)]
    pub row: MessageRow,
    pub message_id: Option<String>,
    pub to_addrs: String,
    pub body_text: Option<String>,
    pub body_html: Option<String>,
    /// False while only the headers are here; the body is on its way (or fetched when the message is opened).
    pub body_loaded: bool,
    /// Files attached, as far as known (from BODYSTRUCTURE or the parsed body).
    pub attachments: Vec<Attachment>,
    /// Set when this is a draft being written in Tern: compose reopens it.
    pub draft_id: Option<i64>,
    /// The List-Unsubscribe header, raw (`<mailto:…>, <https://…>`), for the Unsubscribe button.
    pub list_unsubscribe: Option<String>,
    /// List-Unsubscribe-Post offered one-click unsubscribe, and List-Unsubscribe has an https link for it.
    pub one_click: bool,
    /// The calendar part of an invitation (iCalendar text), for the window to read and answer.
    pub invite: Option<String>,
}

/// The start of the day (what Tern shows on the first open of a day, and the line above the inbox): counts since
/// the person was last here, and the conversations that need them.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DayStart {
    /// When the person was last here (Unix seconds), as asked.
    pub since: i64,
    /// Inbox conversations with mail since then.
    pub new_since: i64,
    /// Important conversations whose newest message is someone else's, from the last two weeks, newest first.
    pub need_you: Vec<ThreadRow>,
    /// The ones older than that, as one number: they fold into a block of their own.
    pub older: Older,
    /// Snoozed conversations that came back since then.
    pub back: Vec<ThreadRow>,
    /// Follow-ups that came due with no answer yet.
    pub waiting: Vec<ThreadRow>,
    /// Conversations with mail since then in Other (updates, lists).
    pub rest: i64,
    /// What there is to read when there's time: the Read later shelf, then lists that wrote since then.
    pub to_read: Vec<ToRead>,
}

/// Conversations that wait from before the last two weeks: how many, and the dates of the oldest and the newest.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Older {
    pub count: i64,
    pub from: i64,
    pub to: i64,
}

/// Who sent a message, and where their mail goes (the companion's choice).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sender {
    pub account_id: i64,
    /// Lowercase.
    pub addr: String,
    pub domain: String,
    /// important, other or blocked: what the person chose, else what the headers give.
    pub state: String,
    /// What the person chose for the address itself, and for its whole domain; None where nothing was chosen.
    pub address_choice: Option<String>,
    pub domain_choice: Option<String>,
    /// Their mail waits in New people: the screener is on and nothing was chosen about them yet.
    pub waiting: bool,
}

/// Where a rule puts the mail it fits.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RulePlace {
    #[default]
    Inbox,
    Archive,
    /// A folder or Gmail label by its server name, which outlives a resync that gives it a new row.
    Folder(String),
}

/// "From now on": mail that fits every part given goes to `place`, read or starred if asked. An empty part fits any.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Rule {
    pub id: i64,
    pub account_id: i64,
    /// An address, or `@domain` for everyone there.
    pub from: String,
    /// Words that all stand in the subject.
    pub subject: String,
    /// One of the person's own addresses the mail was sent to.
    pub to: String,
    pub attachment: bool,
    pub place: RulePlace,
    pub read: bool,
    pub star: bool,
    pub created: i64,
}

/// What a rule would have caught before it was made.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleCatch {
    pub count: usize,
    /// The oldest one's date.
    pub since: Option<i64>,
    pub newest: Vec<MessageRow>,
    /// Those still in the inbox, for "move these too".
    pub inbox: Vec<i64>,
}

/// A choice the person made about a sender, for Settings → Senders.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SenderChoice {
    pub account_id: i64,
    /// An address, or `@domain` for everyone there.
    pub addr: String,
    pub name: String,
    /// important, other or blocked.
    pub state: String,
    /// When it was chosen (Unix seconds); 0 for choices from before 2.0.
    pub since: i64,
}

/// A sender and how much they wrote lately ("Who fills your inbox").
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SenderVolume {
    pub account_id: i64,
    pub addr: String,
    pub name: String,
    /// Messages since the time asked, a Gmail message once.
    pub count: i64,
    /// Their newest message, for moving them to Other or Important (`set_split`).
    pub newest: i64,
    /// A List-Unsubscribe header of theirs from the time asked, raw, if their mail there had one.
    pub list_unsubscribe: Option<String>,
    /// Their mail goes to Other now.
    pub other: bool,
}

/// A conversation to read, with roughly how long it takes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToRead {
    #[serde(flatten)]
    pub thread: ThreadRow,
    /// Minutes at about 230 words a minute; None while only the headers are here.
    pub minutes: Option<i64>,
}

/// A conversation where the person wrote last (the Waiting screen).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitingMail {
    #[serde(flatten)]
    pub thread: ThreadRow,
    /// The words of that last mail: what it asked is found in them.
    pub text: String,
    /// Who it went to, without the person's own addresses.
    pub to: Vec<Contact>,
    /// When it comes back if nobody answers; past once it has.
    pub remind: Option<i64>,
}

/// A recent mail that may name a day still to come (the Coming up screen).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AheadMail {
    #[serde(flatten)]
    pub message: MessageRow,
    pub text: String,
    pub mine: bool,
    /// The calendar part of an invitation.
    pub invite: Option<String>,
}

/// What the person said to an invitation: yes, maybe or no.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteAnswer {
    pub account_id: i64,
    /// The event's own id (UID), the same in every update of it.
    pub uid: String,
    pub answer: String,
}

/// A passage the person marked while reading, with an optional note. Only on this computer.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mark {
    pub id: i64,
    /// The message it is in (its row in the conversation that asked).
    pub message: i64,
    pub text: String,
    pub note: String,
    /// Unix seconds.
    pub created: i64,
}

/// How someone writes from an account (package 10), as a note the AI follows when they ask it to.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStyle {
    pub account_id: i64,
    pub note: String,
    /// Sent messages it was learned from.
    pub samples: i64,
    /// Unix seconds.
    pub updated: i64,
}

/// An attached file, for the strip under a message.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub name: String,
    pub mime: String,
    pub size: u32,
}

/// A message as it came off the server, parsed.
#[derive(Debug, Clone, Default)]
pub struct NewMessage {
    pub uid: u32,
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    pub subject: String,
    pub from_name: String,
    pub from_addr: String,
    pub to_addrs: String,
    pub date: i64,
    pub snippet: String,
    pub seen: bool,
    pub flagged: bool,
    pub has_attachments: bool,
    pub body_text: Option<String>,
    pub body_html: Option<String>,
    /// Size on the server (RFC822.SIZE), when known.
    pub size: Option<u32>,
    /// Only the headers were fetched: no body, no snippet yet.
    pub headers_only: bool,
    /// List-Id and List-Unsubscribe, raw, for mailing-list handling later.
    pub list_id: Option<String>,
    pub list_unsubscribe: Option<String>,
    /// `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058).
    pub unsubscribe_post: bool,
    /// `Precedence: bulk` (or list, junk): sent to many at once.
    pub precedence_bulk: bool,
    /// Addresses only, comma-separated, as `to_addrs`. Kept for reply-all.
    pub cc_addrs: String,
    pub reply_to: String,
    pub followup_to: String,
    /// The message's parts from BODYSTRUCTURE, when the server sent it with the headers.
    pub parts: Option<Vec<Part>>,
    /// The first calendar part, as text, when the message is an invitation or an answer to one.
    pub invite: Option<String>,
}

/// One leaf part of a message, from BODYSTRUCTURE: enough to fetch just that part, or to list it as an attachment
/// without fetching it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Part {
    /// IMAP section number: "1" for a single-part message, "1.2" for the second part of the first multipart.
    pub section: String,
    /// Lowercase type/subtype, such as "text/plain".
    pub mime: String,
    /// Content-Transfer-Encoding, lowercase.
    pub encoding: String,
    pub charset: Option<String>,
    pub size: u32,
    pub name: Option<String>,
    /// Shown as an attachment: marked so, or a named part that is not text and not an inline image.
    pub attachment: bool,
}

impl Part {
    /// The part to read a snippet from: the first plain-text body part, else the first HTML one.
    pub fn text_part(parts: &[Part]) -> Option<&Part> {
        let body = |mime: &str| parts.iter().find(|p| p.mime == mime && !p.attachment);
        body("text/plain").or_else(|| body("text/html"))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Archive,
    Trash,
    /// Move to the account's junk folder (mark spam).
    Junk,
    /// Back to the inbox (Superhuman's "Mark Not Done").
    Inbox,
    /// Move to this folder. Messages of other accounts than the folder's are left where they are.
    MoveTo(i64),
    MarkRead,
    MarkUnread,
    Star,
    Unstar,
}

impl Action {
    /// Whether the action moves messages to another folder (so a list showing their folder loses them).
    pub fn moves(self) -> bool {
        matches!(self, Action::Archive | Action::Trash | Action::Junk | Action::Inbox | Action::MoveTo(_))
    }
}

/// Which list to show: one folder, every folder with a role (`{"role": "inbox"}` is the unified inbox), or a Gmail
/// label (`{"label": folder id}`: All Mail's messages that the label folder holds).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ListTarget {
    Folder(i64),
    Role(String),
    Label(i64),
}

/// Where the previous page ended, for keyset paging (no OFFSET, so page 500 costs what page 1 does).
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Cursor {
    pub date: i64,
    pub id: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    /// The address it goes out as, when not the account's own: one of its aliases. A name no longer among them
    /// (taken off in Settings) falls back to the account's address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    pub to: Vec<String>,
    #[serde(default)]
    pub cc: Vec<String>,
    pub subject: String,
    /// The text, plain; with `html` it is the plain-text version of the same message.
    pub body: String,
    /// The message as rich text, from the compose editor.
    #[serde(default)]
    pub html: Option<String>,
    #[serde(default)]
    pub bcc: Vec<String>,
    #[serde(default)]
    pub in_reply_to: Option<String>,
    /// The conversation's Message-IDs, oldest first, ending with the one answered (References).
    #[serde(default)]
    pub references: Vec<String>,
    /// Files to attach (Tern's own copies, so the draft keeps them whatever happens to the originals).
    #[serde(default)]
    pub attachments: Vec<OutgoingAttachment>,
    /// A forward also carries the original's attachments, fetched from the server when it is sent.
    #[serde(default)]
    pub forward_of: Option<ForwardOf>,
    /// Set when the send is queued and kept, so a second try after an uncertain one is the same message to the
    /// recipient (and to Tern, matching the copy in Sent).
    #[serde(default)]
    pub message_id: Option<String>,
    /// The HTML signature (`Signature::custom`) compose shows under the text, so a reopened draft shows it again.
    #[serde(default)]
    pub html_signature: Option<i64>,
    /// With such a signature, what goes out: the text and HTML with the signature in its place. `body` and `html`
    /// stay what the editor holds.
    #[serde(default)]
    pub out_body: Option<String>,
    #[serde(default)]
    pub out_html: Option<String>,
    /// An answer to an invitation (iCalendar, METHOD:REPLY), sent as another form of the same message so the
    /// organiser's calendar takes it in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calendar: Option<String>,
}

impl Draft {
    /// The text and HTML that go out.
    pub fn outgoing(&self) -> (&str, Option<&str>) {
        match (&self.out_body, &self.out_html) {
            (Some(body), Some(html)) => (body, Some(html)),
            _ => (&self.body, self.html.as_deref()),
        }
    }
}

/// Someone to suggest as a recipient.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Contact {
    pub email: String,
    pub name: String,
    /// The person has written to them before: compose marks an outsider only when they have not (idea 176).
    pub written: bool,
}

/// What Tern knows about a person, for the card on their name in a conversation.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactCard {
    pub email: String,
    pub name: String,
    /// Messages you sent them, and they sent you, as counted for suggestions.
    pub sent: i64,
    pub received: i64,
    /// The newest message of each of your latest conversations with them.
    pub recent: Vec<MessageRow>,
}

/// The companion's facts about a person, beyond the card: all from this computer.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonFacts {
    /// Lowercase.
    pub email: String,
    /// Messages from them in each of the last 12 months, oldest first.
    pub months: Vec<i64>,
    /// Their first message here (Unix seconds); 0 when none is.
    pub since: i64,
    /// Conversations they wrote in.
    pub conversations: i64,
    /// Someone else at their domain the person has written to (a name, else the address).
    pub known_at_domain: Option<String>,
    /// Their newest message came through a mailing list.
    pub list: bool,
    /// Of their latest messages (up to 10), how many there are and how many were opened.
    pub latest: i64,
    pub opened: i64,
    /// One message of each of their unread conversations still in an inbox.
    pub unopened: Vec<i64>,
    /// The person's own note on them, kept only here.
    pub note: String,
}

/// What the task box sends: the title, the day as typed, the project and a label (none: Todoist's Inbox, no label).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskInput {
    pub title: String,
    #[serde(default)]
    pub due: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    /// A line the person kept in the box (a place, a code, an amount), above the line naming the mail.
    #[serde(default)]
    pub note: Option<String>,
    /// The ask or promise it was made from (its `promises.ts` key), so that row shows the task.
    #[serde(default)]
    pub source: Option<String>,
}

/// A task made from a conversation, as the conversation shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRow {
    pub id: i64,
    pub title: String,
    pub due: Option<String>,
    /// The task in Todoist, once it was made there; None while it waits in the outbox.
    pub url: Option<String>,
    pub done: bool,
    pub source: Option<String>,
}

/// A file exchanged with a person, from any conversation.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonFile {
    pub message_id: i64,
    pub account_id: i64,
    pub thread_id: String,
    pub subject: String,
    pub date: i64,
    /// The account sent it to them.
    pub mine: bool,
    /// Its place in the message's attachments, which is how it is opened.
    pub index: usize,
    pub name: String,
    pub mime: String,
    pub size: u32,
    /// Who sent the message: their name, else their address (All files lists everyone's).
    #[serde(default)]
    pub from: String,
}

/// A file attached to a draft, as Tern keeps it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingAttachment {
    pub path: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
    /// A picture put in the text: the Content-ID its `<img src="cid:…">` names. It goes out beside the HTML, not as
    /// a file, while the text still shows it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cid: Option<String>,
}

/// Where a forwarded message is on the server, to fetch its attachments when the forward is sent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardOf {
    pub folder: String,
    pub uid: u32,
    pub validity: Option<u32>,
    pub message_id: Option<String>,
}

impl ForwardOf {
    /// A name for the message's downloaded files that a different message never gets. Row ids are reused once
    /// the newest rows are deleted, so they can't be it: a new message would be shown the old one's files. The
    /// Message-ID stays with the message across moves; without one, its place on the server stands in.
    pub fn cache_key(&self, account_id: i64) -> String {
        let name = match &self.message_id {
            Some(id) => format!("{account_id}\nid\n{id}"),
            None => format!("{account_id}\nat\n{}\n{:?}\n{}", self.folder, self.validity, self.uid),
        };
        let digest = ring::digest::digest(&ring::digest::SHA256, name.as_bytes());
        digest.as_ref()[..16].iter().map(|b| format!("{b:02x}")).collect()
    }
}

/// A draft as compose last saved it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftRecord {
    pub id: i64,
    pub account_id: i64,
    pub draft: Draft,
    pub updated_at: i64,
}

/// What a pass does about one draft on the server.
#[derive(Debug, Clone)]
pub enum DraftSync {
    /// Put this version in the Drafts folder, then delete the copy before it (`previous`: validity, uid).
    Upload { id: i64, draft: Box<Draft>, version: i64, folder: String, previous: Option<(u32, u32)> },
    /// The draft was sent or discarded: delete its server copy, if any, and forget it.
    Remove { id: i64, folder: Option<String>, copy: Option<(u32, u32)> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReplyKind {
    Reply,
    ReplyAll,
    Forward,
}

/// What a reply, reply-all or forward starts with, worked out from the message's headers. The UI writes the quote
/// header in the person's locale from `quote_*`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyInit {
    pub account_id: i64,
    /// The alias to answer from: the one of the account's addresses the message went to (or came from), when that
    /// is not its own. None answers from the account's address.
    pub from: Option<String>,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub subject: String,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    pub quote_from: String,
    pub quote_date: i64,
    pub quote_text: String,
    /// For a forward, the other headers of the original (To, Cc), for the forwarded-message block.
    pub quote_to: String,
    pub quote_cc: String,
    /// For a forward of a message the server has, where it is (its attachments go along).
    pub forward_of: Option<ForwardOf>,
}

/// Work waiting to go to the server. Each carries what it takes to put the local store back if it is undone.
///
/// `uids` only mean something under the folder's `validity` (UIDVALIDITY) at the time; when the server has
/// renumbered the folder since, the messages are found again by Message-ID. `waiting` are messages whose uid in
/// `folder` was not known yet because an earlier move there had not finished: that move fills them in when the
/// server says where the messages went (COPYUID), or they are found by Message-ID when this work runs.
// A few at a time, read from SQLite and gone once done: a Send's size is no cost worth boxing it for.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OutboxOp {
    Flags {
        folder: String,
        uids: Vec<u32>,
        flag: String,
        add: bool,
        /// (message id, seen, flagged) before the change.
        revert: Vec<(i64, bool, bool)>,
        #[serde(default)]
        validity: Option<u32>,
        #[serde(default)]
        waiting: Vec<i64>,
    },
    Move {
        folder: String,
        dest: String,
        uids: Vec<u32>,
        /// (message id, folder id, uid) before the change.
        revert: Vec<(i64, i64, Option<u32>)>,
        #[serde(default)]
        validity: Option<u32>,
        #[serde(default)]
        waiting: Vec<i64>,
    },
    /// Permanent delete (expunge) from a folder, used when deleting mail already in Trash.
    Delete {
        folder: String,
        uids: Vec<u32>,
        #[serde(default)]
        validity: Option<u32>,
        #[serde(default)]
        waiting: Vec<i64>,
        /// Bare Message-IDs, to find the messages again if the folder was renumbered before this ran.
        #[serde(default)]
        message_ids: Vec<String>,
    },
    Send(Draft),
    /// A Gmail label added to messages (a COPY from All Mail into the label's folder) or taken off (deleting them
    /// from the label's folder, which in Gmail removes only the label). `uids` are All Mail's.
    Label {
        folder: String,
        uids: Vec<u32>,
        label: String,
        label_folder: i64,
        add: bool,
        /// Bare Message-IDs of the messages, which find them in the label's folder and put membership back on undo.
        message_ids: Vec<String>,
        /// The rows in All Mail, to find the messages again after a renumbering.
        ids: Vec<i64>,
        #[serde(default)]
        validity: Option<u32>,
    },
    /// One-click unsubscribe (RFC 8058): a POST to the list's https link. Nothing local to put back on undo.
    Unsubscribe {
        url: String,
        /// Who it unsubscribes from, for the problems list.
        sender: String,
    },
    /// A Todoist task made from a conversation. `local` is its row in `tasks`, shown at once and gone on undo; the
    /// task's id is written there once Todoist has it.
    Task {
        local: i64,
        task: crate::todoist::NewTask,
    },
    /// A task ticked off (or opened again) from the conversation; the row shows it at once, undo puts it back.
    TaskDone {
        local: i64,
        todoist_id: String,
        done: bool,
    },
    /// An mbox file's messages uploaded to a new folder. `import` is its row in `imports`, which holds the file and
    /// how far it got; undo before it starts forgets both.
    Import {
        import: i64,
        folder: String,
        total: usize,
    },
    /// A copy of a sent message for the Sent folder, exactly as it went out.
    Append {
        folder: String,
        subject: String,
        message: String,
    },
}

/// Where a folder's sync stands, kept between passes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FolderState {
    pub uid_validity: Option<u32>,
    /// UIDNEXT once every message below it is here. None while new mail is still to fetch, so the next pass looks.
    pub uid_next: Option<u32>,
    /// The modification sequence every flag change and expunge up to has been applied from (CONDSTORE/QRESYNC).
    pub highest_modseq: Option<i64>,
}

/// Queued work Tern stopped retrying, waiting for the person to retry or discard it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxProblem {
    pub id: i64,
    pub account_id: i64,
    /// What the work was, in a few words: "Send “Lunch?”", "Archive 3 messages".
    pub what: String,
    pub attempts: i64,
    pub last_error: String,
    pub gave_up_at: i64,
    /// A send that broke off after the message was handed to the server: it may well have gone out.
    pub maybe_sent: bool,
}

/// What leads a search's results: the mails that match best, and who, which files and which label its matches share.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchBest {
    pub rows: Vec<MessageRow>,
    pub person: Option<SearchPerson>,
    pub label: Option<SearchLabel>,
    /// Mails with a file whose name holds the words.
    pub files: i64,
    /// Only the newest matches were counted: the person's and the label's counts are at least that.
    pub more: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPerson {
    pub name: String,
    pub email: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchLabel {
    pub name: String,
    pub count: i64,
}

/// What a search found.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub rows: Vec<MessageRow>,
    /// The query has words, and some mail has no body here yet: words in those bodies were not searched.
    pub partial: bool,
    /// More distinct matching messages exist after this page, even if deduplication shrank `rows`.
    #[serde(default)]
    pub has_more: bool,
}

/// Queued work not yet on the server and not given up, for the "changes waiting" list.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxWaiting {
    pub id: i64,
    pub account_id: i64,
    /// As in `OutboxProblem::what`.
    pub what: String,
    /// Unix seconds when it is next tried: the end of the undo window, or of the wait after a failed try.
    pub not_before: i64,
    pub attempts: i64,
    /// Why the last try failed; empty if none did.
    pub last_error: String,
    /// The sync worker has it in hand right now.
    pub sending: bool,
    /// Whether discarding it would leave nothing stranded: not in hand, and no later work depends on it.
    pub can_discard: bool,
    /// A message sent later on purpose (`not_before` is the time picked), not work held up.
    pub scheduled: bool,
    /// A scheduled send whose time passed while Tern was closed: it waits for "Send now" or Edit.
    pub held: bool,
}

/// How a try at queued work went wrong, which decides what happens to it next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// Might work later: try again after a wait.
    Retry,
    /// The server said no in a way that trying again cannot change.
    Permanent,
    /// A send that may have gone out. Sending it again could deliver it twice, so the person decides.
    MaybeSent,
}

/// What `Store::apply` did: hand `token` to `Store::undo` to take it back, and each of `drafts` (drafts deleted
/// from a Drafts folder, which are discarded rather than queued) to `Store::undo_discard`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    pub token: Vec<i64>,
    pub accounts: Vec<i64>,
    pub drafts: Vec<i64>,
}

/// How far one account's download has come (`Store::sync_progress`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncProgress {
    pub account_id: i64,
    /// Messages here, in folders the server has counted, against that count.
    pub have: i64,
    pub total: i64,
    /// Folders not checked yet, whose size is unknown.
    pub unchecked: i64,
    /// Messages here with their text (searchable in full), out of all messages here.
    pub with_text: i64,
    pub messages: i64,
}

/// A message that just arrived, for a notification.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewMail {
    pub id: i64,
    pub account_id: i64,
    pub thread_id: String,
    pub from_name: String,
    pub from_addr: String,
    pub subject: String,
    pub snippet: String,
    /// It sits in the inbox's Other split, which notifies only for accounts set to "Important and Other".
    pub other: bool,
}

/// A saved piece of text that compose inserts when its shortcut is typed after `;`. The body is plain text with
/// `{first_name}`-style places that compose fills in.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    /// 0 for one not saved yet.
    pub id: i64,
    pub shortcut: String,
    pub name: String,
    pub body: String,
    /// Offered only when writing from this account; none for every account.
    #[serde(default)]
    pub account_id: Option<i64>,
    /// Becomes the subject when compose has none yet.
    #[serde(default)]
    pub subject: Option<String>,
    /// Added to Cc.
    #[serde(default)]
    pub cc: Vec<String>,
    /// How often it was used, and when last (Unix seconds). Counted by the store; saving leaves them be.
    #[serde(default)]
    pub used: i64,
    #[serde(default)]
    pub last_used: Option<i64>,
}

/// One of an account's signatures. An account has at most one for new mail and one for replies and forwards.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Signature {
    /// 0 for one not saved yet.
    pub id: i64,
    pub account_id: i64,
    pub name: String,
    /// The plain text; `html` too when it has formatting.
    pub body: String,
    #[serde(default)]
    pub html: Option<String>,
    /// `html` is the person's own (pasted from another mail app, with pictures and layout the compose editor can't
    /// hold): it goes out as it is, beside the text rather than in it.
    #[serde(default)]
    pub custom: bool,
    #[serde(default)]
    pub for_new: bool,
    #[serde(default)]
    pub for_reply: bool,
}
