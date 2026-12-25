//! What the UI can ask for. Reads answer from the store and never touch the network, except signing in to a new
//! account, a message's source on its own connection (the first open of a received attachment or of its inline
//! images, Show original, Save as .eml, an mbox export), Search the server, (opt-in) a sender's logo, fetched in the
//! background, (once connected) Todoist's projects and task states, and (opt-in, on request) AI.

use tauri::{AppHandle, Emitter, Manager, State};
use tern_core::ai::{self, providers, Provider};
use tern_core::presets::{self, Preset};
use tern_core::{
    logo, mime, secrets, sync, Account, AccountConfig, Action, AiStyle, Alias, Applied, Auth, Contact,
    ContactCard, Cursor, Draft, DraftRecord, Folder, ListTarget, Mark, MessageRow, OutboxProblem,
    OutboxWaiting, OutgoingAttachment, ReplyInit, ReplyKind, SearchResult, ThreadMessage, ThreadRow,
};

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use crate::{start_account, AppState, UNDO_SECONDS};

type Reply<T> = Result<T, String>;

fn text(e: anyhow::Error) -> String {
    format!("{e:#}")
}

#[tauri::command]
pub async fn accounts(state: State<'_, AppState>) -> Reply<Vec<Account>> {
    state.store.accounts().map_err(text)
}

/// The name on mail sent from the account; the sync worker picks it up on its next pass.
#[tauri::command]
pub async fn set_account_name(state: State<'_, AppState>, id: i64, name: String) -> Reply<()> {
    state.store.set_display_name(id, &name).map_err(text)
}

/// The account's short name for telling it from others. Only Tern shows it; the From line does not change.
#[tauri::command]
pub async fn set_account_label(state: State<'_, AppState>, id: i64, label: String) -> Reply<String> {
    state.store.set_label(id, &label).map_err(text)
}

/// The account's other From addresses; returns what was kept (trimmed, each once). The worker reads them at
/// its next pass, as it does the name.
#[tauri::command]
pub async fn set_account_aliases(
    state: State<'_, AppState>,
    id: i64,
    aliases: Vec<Alias>,
) -> Reply<Vec<Alias>> {
    state.store.set_aliases(id, &aliases).map_err(text)
}

#[tauri::command]
pub async fn folders(state: State<'_, AppState>) -> Reply<Vec<Folder>> {
    state.store.folders().map_err(text)
}

#[tauri::command]
pub async fn preset(email: String) -> Reply<Option<Preset>> {
    Ok(presets::for_email(&email))
}

/// Checks the settings against the server, then saves the account and starts syncing it.
#[tauri::command]
pub async fn add_account(
    app: AppHandle,
    state: State<'_, AppState>,
    config: AccountConfig,
    password: String,
) -> Reply<Account> {
    sync::check_login(&config, &secrets::Credential::Password(password.clone())).await.map_err(text)?;
    secrets::set_password(&config.email, &password).map_err(text)?;
    let account = state.store.add_account(&config).map_err(text)?;
    start_account(&app, &state, account.clone());
    Ok(account)
}

/// A new password for an account, when the old one changed and the server refuses it. Checked against the server
/// before it replaces the one in the keychain; the worker reads the keychain at each connect, so waking it is
/// enough.
#[tauri::command]
pub async fn set_password(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    password: String,
) -> Reply<()> {
    let account = state.store.account(id).map_err(text)?.ok_or("That account is gone")?;
    if account.config.auth == Auth::Google {
        return Err("This account signs in with Google; sign in again instead".into());
    }
    sync::check_login(&account.config, &secrets::Credential::Password(password.clone()))
        .await
        .map_err(text)?;
    secrets::set_password(&account.config.email, &password).map_err(text)?;
    if state.wakers.lock().unwrap().contains_key(&id) {
        state.wake(id);
    } else {
        // Started without a password (it was missing from the keychain): start now.
        start_account(&app, &state, account);
    }
    Ok(())
}

/// Removes an account from Tern: its mail, folders, drafts and queued changes here, its saved password or Google
/// sign-in, and its downloaded files. Nothing on the server changes.
#[tauri::command]
pub async fn remove_account(app: AppHandle, state: State<'_, AppState>, id: i64) -> Reply<()> {
    let account = state.store.account(id).map_err(text)?.ok_or("That account is gone")?;
    let store = state.store.clone();
    blocking(move || store.remove_account(id)).await?;
    // Its worker wakes, finds the account gone and stops.
    if let Some(waker) = state.wakers.lock().unwrap().remove(&id) {
        waker.notify_one();
    }
    state.states.lock().unwrap().remove(&id);
    let _ = secrets::delete_password(&account.config.email);
    let _ = secrets::delete_tokens(&account.config.email);
    crate::cache::forget_account(&app, id);
    let _ = app.emit("mail-changed", ());
    Ok(())
}

/// How much the downloaded attachments and inline images take on disk, in bytes.
#[tauri::command]
pub async fn received_cache_size(app: AppHandle) -> Reply<u64> {
    blocking(move || Ok(crate::cache::size(&app))).await
}

/// Deletes the downloaded attachments and inline images; they come down again when next opened.
#[tauri::command]
pub async fn clear_received_cache(app: AppHandle) -> Reply<()> {
    blocking(move || crate::cache::clear(&app).map_err(anyhow::Error::msg)).await
}

/// Whether this build can sign in with Google (it has a Google client; see build.rs).
#[tauri::command]
pub fn google_available() -> bool {
    crate::google().is_some()
}

/// Signs in with Google in the browser. A new address becomes a new account; an account already here (signed in
/// with Google before, or with an app password) switches to the new sign-in, and its app password is forgotten.
/// `hint` is the address expected, when signing an existing account in again.
#[tauri::command]
pub async fn google_sign_in(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    hint: Option<String>,
) -> Reply<Account> {
    use tauri_plugin_opener::OpenerExt;
    let google = crate::google().ok_or("This build of Tern has no Google sign-in")?;
    let open = |url: &str| app.opener().open_url(url, None::<&str>).map_err(anyhow::Error::from);
    let tokens = tern_core::oauth::sign_in(&google, hint.as_deref(), open, Duration::from_secs(5 * 60))
        .await
        .map_err(text)?;
    let email = tokens.email.clone().ok_or("Google did not say which account signed in")?;
    if let Some(hint) = hint.filter(|h| !h.eq_ignore_ascii_case(&email)) {
        return Err(format!("You signed in as {email}, not {hint}. Try again and pick {hint}."));
    }
    let existing = state
        .store
        .accounts()
        .map_err(text)?
        .into_iter()
        .find(|a| a.config.email.eq_ignore_ascii_case(&email));
    let preset = presets::for_email(&email).ok_or("Not an email address")?;
    let config = match &existing {
        Some(a) => AccountConfig { auth: Auth::Google, ..a.config.clone() },
        None => AccountConfig {
            email: email.clone(),
            display_name: name.trim().to_string(),
            username: email.clone(),
            imap_host: preset.imap_host,
            imap_port: preset.imap_port,
            imap_security: preset.imap_security,
            smtp_host: preset.smtp_host,
            smtp_port: preset.smtp_port,
            smtp_security: preset.smtp_security,
            auth: Auth::Google,
            label: String::new(),
            aliases: Vec::new(),
        },
    };
    let token = secrets::Credential::Token(tokens.access_token.clone());
    sync::check_login(&config, &token).await.map_err(|e| {
        if tern_core::imap::sign_in_refused(&e) {
            format!("Gmail refused the sign-in. Check that IMAP is on in Gmail's settings. ({e:#})")
        } else {
            text(e)
        }
    })?;
    secrets::set_tokens(&config.email, &tokens).map_err(text)?;
    match existing {
        Some(account) => {
            state.store.set_auth(account.id, Auth::Google).map_err(text)?;
            // Only Tern's copy: the app password itself stays valid until it is removed in the Google account.
            let _ = secrets::delete_password(&config.email);
            if state.wakers.lock().unwrap().contains_key(&account.id) {
                // The worker reads the keychain at each connect, so waking it is enough.
                state.wake(account.id);
            } else {
                start_account(&app, &state, account.clone());
            }
            Ok(Account { config, ..account })
        }
        None => {
            let account = state.store.add_account(&config).map_err(text)?;
            start_account(&app, &state, account.clone());
            Ok(account)
        }
    }
}

#[tauri::command]
pub async fn list_messages(
    state: State<'_, AppState>,
    target: ListTarget,
    before: Option<Cursor>,
    limit: i64,
) -> Reply<Vec<MessageRow>> {
    state.store.list(&target, before, limit).map_err(text)
}

#[tauri::command]
pub async fn thread(state: State<'_, AppState>, id: i64) -> Reply<Vec<ThreadMessage>> {
    let mut thread = state.store.thread(id).map_err(text)?;
    // HTML was cleaned when it was stored, by the ammonia of that day. Cleaned again on the way out, a fix in a
    // newer ammonia (or a tighter policy) covers mail stored before it too.
    for m in &mut thread {
        if let Some(html) = &m.body_html {
            m.body_html = Some(mime::sanitize_html(html));
        }
    }
    // Opened before its body came: ask the sync worker for it next. The view reloads on "mail-changed".
    let missing: Vec<i64> = thread.iter().filter(|m| !m.body_loaded).map(|m| m.row.id).collect();
    if !missing.is_empty() {
        for account in state.store.want_bodies(&missing).map_err(text)? {
            state.wake(account);
        }
    }
    Ok(thread)
}

/// "Search the server" (package 17 E): each account's server searched for the query's words in folders whose mail
/// isn't all here, on a connection of its own. Returns what it found here, newest first; sync fetches their text
/// next. An account whose server can't be reached is skipped; all of them failing is an error.
#[tauri::command]
pub async fn search_server(state: State<'_, AppState>, query: String) -> Reply<Vec<MessageRow>> {
    let accounts = state.store.accounts().map_err(text)?;
    let mut ids = Vec::new();
    let mut failed = Vec::new();
    for account in &accounts {
        match sync::search_server(&state.store, account.id, &account.config, &crate::login(account), &query)
            .await
        {
            Ok(found) => ids.extend(found),
            Err(e) => {
                log::warn!("server search on account {}: {e:#}", account.id);
                failed.push(e.to_string());
            }
        }
    }
    if ids.is_empty() && !failed.is_empty() && failed.len() == accounts.len() {
        return Err(failed.remove(0));
    }
    for account in accounts {
        state.wake(account.id);
    }
    state.store.filter_search_ids(&query, &ids).map_err(text)
}

#[tauri::command]
pub async fn search(
    state: State<'_, AppState>,
    query: String,
    before: Option<Cursor>,
    limit: i64,
) -> Reply<SearchResult> {
    state.store.search(&query, before, limit).map_err(text)
}

/// The best matches of a search, and the person, label and files among them; asked for once its results are shown.
#[tauri::command]
pub async fn search_best(state: State<'_, AppState>, query: String) -> Reply<tern_core::SearchBest> {
    state.store.search_best(&query).map_err(text)
}

/// These messages as rows, where they are now: Recently done and All files open mail from them.
#[tauri::command]
pub async fn message_rows(state: State<'_, AppState>, ids: Vec<i64>) -> Reply<Vec<MessageRow>> {
    state.store.message_rows(&ids).map_err(text)
}

/// The conversations of these messages as list rows, each led by the message given.
#[tauri::command]
pub async fn conversations_of(state: State<'_, AppState>, ids: Vec<i64>) -> Reply<Vec<ThreadRow>> {
    state.store.conversations_of(&ids).map_err(text)
}

/// How many conversations a search finds in all, for the count over results longer than a page (idea 107).
#[tauri::command]
pub async fn search_count(state: State<'_, AppState>, query: String) -> Reply<i64> {
    state.store.search_count(&query).map_err(text)
}

#[tauri::command]
pub async fn list_threads(
    state: State<'_, AppState>,
    target: ListTarget,
    before: Option<Cursor>,
    limit: usize,
) -> Reply<Vec<ThreadRow>> {
    state.store.list_threads(&target, before, limit).map_err(text)
}

/// The rows these conversations (`account_id:thread_id`) have in `target`, to patch the list after sync changed them.
#[tauri::command]
pub async fn threads_in(
    state: State<'_, AppState>,
    target: ListTarget,
    keys: Vec<String>,
) -> Reply<Vec<ThreadRow>> {
    state.store.threads_in(&target, &keys).map_err(text)
}

/// Puts a Gmail label on these conversations, or takes it off (`label` is the label's folder id).
#[tauri::command]
pub async fn label_conversations(
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
    label: i64,
    add: bool,
) -> Reply<Applied> {
    let applied = state.store.label(&ids, label, add, UNDO_SECONDS).map_err(text)?;
    for account in &applied.accounts {
        state.wake(*account);
    }
    let _ = app.emit("mail-changed", ());
    Ok(applied)
}

/// Every unread message in a list marked read, loaded or not; one undo brings them all back.
#[tauri::command]
pub async fn mark_all_read(app: AppHandle, state: State<'_, AppState>, target: ListTarget) -> Reply<Applied> {
    let ids = state.store.unread_ids(&target).map_err(text)?;
    apply(app, state, ids, Action::MarkRead).await
}

/// An action on whole conversations (each id stands for its conversation); see `Store::conversation_ids`.
#[tauri::command]
pub async fn apply_conversations(
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
    action: Action,
    target: ListTarget,
) -> Reply<Applied> {
    // Done on a follow-up that came due dismisses it; its messages are in Sent, so nothing else moves.
    if action.moves() {
        state.store.dismiss_follow_ups(&ids).map_err(text)?;
    }
    let ids = state.store.conversation_ids(&ids, action, &target).map_err(text)?;
    apply(app, state, ids, action).await
}

/// Applies at once; the server hears about it after the undo window.
#[tauri::command]
pub async fn apply(
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
    action: Action,
) -> Reply<Applied> {
    let applied = state.store.apply(&ids, action, UNDO_SECONDS).map_err(text)?;
    for account in &applied.accounts {
        state.wake(*account);
    }
    let _ = app.emit("mail-changed", ());
    Ok(applied)
}

/// One-click unsubscribe (RFC 8058) from the list this message came from, queued with the usual undo. Returns the
/// undo token, or None when the message offers no one-click link (then its page or address is the way).
#[tauri::command]
pub async fn unsubscribe(app: AppHandle, state: State<'_, AppState>, id: i64) -> Reply<Option<Vec<i64>>> {
    let Some((account, token)) = state.store.queue_unsubscribe(id, UNDO_SECONDS).map_err(text)? else {
        return Ok(None);
    };
    state.wake(account);
    let _ = app.emit("mail-changed", ());
    Ok(Some(token))
}

/// Whether a Todoist token is in the keyring. Reads nothing from Todoist.
#[tauri::command]
pub async fn todoist_connected() -> Reply<bool> {
    Ok(secrets::password(tern_core::todoist::KEY).is_ok())
}

/// Checks the token with Todoist (it lists the projects), then keeps it in the keyring. Returns the projects.
#[tauri::command]
pub async fn todoist_connect(token: String) -> Reply<Vec<tern_core::todoist::Project>> {
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err("Paste the API token from Todoist's settings".into());
    }
    let projects = blocking({
        let token = token.clone();
        move || tern_core::todoist::projects(&token)
    })
    .await?;
    secrets::set_password(tern_core::todoist::KEY, &token).map_err(text)?;
    Ok(projects)
}

/// The projects to choose from, asked of Todoist when Settings or the task box opens.
#[tauri::command]
pub async fn todoist_projects() -> Reply<Vec<tern_core::todoist::Project>> {
    let token =
        secrets::password(tern_core::todoist::KEY).map_err(|_| "Todoist isn't connected".to_string())?;
    blocking(move || tern_core::todoist::projects(&token)).await
}

/// Forgets the token. Tasks already made stay in Todoist.
#[tauri::command]
pub async fn todoist_forget() -> Reply<()> {
    let _ = secrets::delete_password(tern_core::todoist::KEY);
    Ok(())
}

/// Queues a Todoist task from the conversation of message `id`, with the usual undo.
#[tauri::command]
pub async fn queue_task(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    task: tern_core::TaskInput,
) -> Reply<Vec<i64>> {
    let (account, token) = state.store.queue_task(id, &task, UNDO_SECONDS).map_err(text)?;
    state.wake(account);
    let _ = app.emit("mail-changed", ());
    Ok(token)
}

/// Ticks a task off (or opens it again) with the usual undo; Todoist hears of it after the undo window.
#[tauri::command]
pub async fn task_done(
    app: AppHandle,
    state: State<'_, AppState>,
    local: i64,
    done: bool,
) -> Reply<Vec<i64>> {
    let (account, token) = state.store.queue_task_done(local, done, UNDO_SECONDS).map_err(text)?;
    state.wake(account);
    let _ = app.emit("mail-changed", ());
    Ok(token)
}

/// Opening a conversation with tasks in Todoist asks Todoist where each stands (done there, or deleted), then
/// returns the conversation's tasks. Only on opening, never in the background; offline, the tasks stay as they were.
#[tauri::command]
pub async fn check_tasks(state: State<'_, AppState>, id: i64) -> Reply<Vec<tern_core::TaskRow>> {
    let open = state.store.open_todoist_tasks(id).map_err(text)?;
    if let (false, Ok(token)) = (open.is_empty(), secrets::password(tern_core::todoist::KEY)) {
        let store = state.store.clone();
        let asked = blocking(move || {
            for (local, todoist_id) in open {
                let s = tern_core::todoist::state(&token, &todoist_id)?;
                store.task_state(local, s)?;
            }
            Ok(())
        })
        .await;
        if let Err(e) = asked {
            log::info!("Todoist task states: {e}");
        }
    }
    state.store.tasks_of(id).map_err(text)
}

/// The tasks made from a conversation, for its Tasks section and the pill under its subject.
#[tauri::command]
pub async fn tasks_of(state: State<'_, AppState>, id: i64) -> Reply<Vec<tern_core::TaskRow>> {
    state.store.tasks_of(id).map_err(text)
}

#[tauri::command]
pub async fn undo(app: AppHandle, state: State<'_, AppState>, token: Vec<i64>) -> Reply<bool> {
    let undone = state.store.undo(&token).map_err(text)?;
    let _ = app.emit("mail-changed", ());
    Ok(undone)
}

/// Work Tern stopped retrying, for the person to retry or discard.
#[tauri::command]
pub async fn problems(state: State<'_, AppState>) -> Reply<Vec<OutboxProblem>> {
    state.store.outbox_problems().map_err(text)
}

#[tauri::command]
pub async fn retry_problem(app: AppHandle, state: State<'_, AppState>, id: i64) -> Reply<()> {
    let account =
        state.store.outbox_problems().map_err(text)?.into_iter().find(|p| p.id == id).map(|p| p.account_id);
    state.store.retry_outbox(id).map_err(text)?;
    if let Some(account) = account {
        state.wake(account);
    }
    let _ = app.emit("mail-changed", ());
    Ok(())
}

/// Drops the work and puts the mailbox back as it was before it, as undo would, with the later work that waited
/// on it. Returns how many later changes went too, or None while one of them is being sent.
#[tauri::command]
pub async fn discard_problem(app: AppHandle, state: State<'_, AppState>, id: i64) -> Reply<Option<usize>> {
    let gone = state.store.discard_outbox(id).map_err(text)?;
    let _ = app.emit("mail-changed", ());
    Ok(gone)
}

/// Work still on its way to the server, for the "changes waiting" list.
#[tauri::command]
pub async fn waiting(state: State<'_, AppState>) -> Reply<Vec<OutboxWaiting>> {
    state.store.outbox_waiting().map_err(text)
}

/// Takes back waiting work, as undo would. False when it was being sent meanwhile, or later work depends on it.
#[tauri::command]
pub async fn discard_waiting(app: AppHandle, state: State<'_, AppState>, id: i64) -> Reply<bool> {
    let done = state.store.discard_waiting(id).map_err(text)?;
    let _ = app.emit("mail-changed", ());
    Ok(done)
}

/// The window saw the network come back: reconnect every account now instead of after its backoff.
#[tauri::command]
pub async fn network_back() -> Reply<()> {
    sync::network_back();
    Ok(())
}

/// Queues the message; it leaves after the undo window. Returns the undo token.
#[tauri::command]
pub async fn send(
    app: AppHandle,
    account_id: i64,
    mut draft: Draft,
    delay: Option<i64>,
    draft_id: Option<i64>,
    at: Option<i64>,
    follow_up: Option<i64>,
) -> Reply<Vec<i64>> {
    own_attachments(&app, &draft)?;
    let state = app.state::<AppState>();
    // The undo window for sending is a setting (0 to 20 s, capped at 60 here); other actions keep UNDO_SECONDS.
    let delay = delay.unwrap_or(UNDO_SECONDS).clamp(0, 60);
    // Sent from a saved draft: the message keeps the draft's Message-ID, and the draft leaves Drafts.
    if let Some(saved) = draft_id.map(|id| state.store.draft(id)).transpose().map_err(text)?.flatten() {
        draft.message_id = saved.draft.message_id;
    }
    // Send later (`at`) goes at the picked time; only while Tern runs, which compose says.
    let id = state.store.queue_send_at(account_id, draft, delay, at, follow_up).map_err(text)?;
    if let Some(draft_id) = draft_id {
        state.store.draft_sent(draft_id).map_err(text)?;
    }
    state.wake(account_id);
    Ok(vec![id])
}

/// Saves what compose holds; returns the draft's id (new on the first save). `upload_now` when compose closes.
#[tauri::command]
pub async fn save_draft(
    app: AppHandle,
    state: State<'_, AppState>,
    id: Option<i64>,
    account_id: i64,
    draft: Draft,
    upload_now: bool,
) -> Reply<i64> {
    own_attachments(&app, &draft)?;
    let id = state.store.save_draft(id, account_id, draft, upload_now).map_err(text)?;
    if upload_now {
        state.wake(account_id);
    }
    Ok(id)
}

#[tauri::command]
pub async fn draft_for_message(state: State<'_, AppState>, id: i64) -> Reply<Option<DraftRecord>> {
    match state.store.draft_for_message(id).map_err(text)? {
        Some(record) => Ok(Some(record)),
        // A draft another app saved opens in compose as well.
        None => state.store.adopt_draft(id).map_err(text),
    }
}

#[tauri::command]
pub async fn draft(state: State<'_, AppState>, id: i64) -> Reply<Option<DraftRecord>> {
    state.store.draft(id).map_err(text)
}

#[tauri::command]
pub async fn discard_draft(state: State<'_, AppState>, id: i64) -> Reply<()> {
    state.store.discard_draft(id).map_err(text)
}

#[tauri::command]
pub async fn undo_discard(state: State<'_, AppState>, id: i64) -> Reply<bool> {
    state.store.undo_discard(id).map_err(text)
}

/// A refused send back as a draft, to fix and send again.
#[tauri::command]
pub async fn problem_to_draft(state: State<'_, AppState>, id: i64) -> Reply<DraftRecord> {
    state.store.problem_to_draft(id).map_err(text)
}

/// How a reply, reply-all or forward to this message starts.
#[tauri::command]
pub async fn reply_init(state: State<'_, AppState>, id: i64, kind: ReplyKind) -> Reply<ReplyInit> {
    state.store.reply_init(id, kind).map_err(text)
}

/// Sync now, from the title bar's sync button: every account looks at once rather than at its next round.
#[tauri::command]
pub fn sync_now(state: State<'_, AppState>) {
    state.wake_all();
}

/// The person opened a folder: check it now rather than on its five-minute round.
#[tauri::command]
pub async fn check_folder(state: State<'_, AppState>, id: i64) -> Reply<()> {
    sync::want_folder(id);
    state.wake_all();
    Ok(())
}

/// Each account's sync state as last reported; "sync-state" events follow.
#[tauri::command]
pub async fn sync_states(state: State<'_, AppState>) -> Reply<HashMap<i64, crate::SyncReport>> {
    Ok(state.states.lock().unwrap().clone())
}

/// How far each account's download has come, for the status strip and the search note.
#[tauri::command]
pub async fn sync_progress(state: State<'_, AppState>) -> Reply<Vec<tern_core::SyncProgress>> {
    state.store.sync_progress().map_err(text)
}

#[tauri::command]
pub async fn settings(state: State<'_, AppState>) -> Reply<HashMap<String, serde_json::Value>> {
    state.store.settings().map_err(text)
}

#[tauri::command]
pub async fn set_setting(state: State<'_, AppState>, key: String, value: serde_json::Value) -> Reply<()> {
    state.store.set_setting(&key, &value).map_err(text)
}

/// Mutes or unmutes the conversations of these messages (muting does not archive; the UI does that too).
#[tauri::command]
pub async fn mute(state: State<'_, AppState>, ids: Vec<i64>, mute: bool) -> Reply<()> {
    state.store.mute(&ids, mute).map_err(text)
}

/// Splits the conversation at message `id`: it and what follows become their own (idea 110). Local only.
#[tauri::command]
pub async fn split_conversation(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
) -> Reply<tern_core::ThreadUndo> {
    let undo = state.store.split_conversation(id).map_err(text)?;
    let _ = app.emit("mail-changed", ());
    Ok(undo)
}

/// Joins the conversations of these messages into the first one's (idea 110). Local only.
#[tauri::command]
pub async fn join_conversations(
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
) -> Reply<tern_core::ThreadUndo> {
    let undo = state.store.join_conversations(&ids).map_err(text)?;
    let _ = app.emit("mail-changed", ());
    Ok(undo)
}

/// Undoes a split or join.
#[tauri::command]
pub async fn undo_thread_moves(
    app: AppHandle,
    state: State<'_, AppState>,
    undo: tern_core::ThreadUndo,
) -> Reply<()> {
    state.store.undo_thread_moves(&undo).map_err(text)?;
    let _ = app.emit("mail-changed", ());
    Ok(())
}

/// Minutes to read each of these messages, for Read later.
#[tauri::command]
pub async fn reading_minutes(state: State<'_, AppState>, ids: Vec<i64>) -> Reply<Vec<(i64, Option<i64>)>> {
    state.store.reading_minutes(&ids).map_err(text)
}

/// Every muted conversation, newest first, for Settings → Senders.
#[tauri::command]
pub async fn muted_conversations(state: State<'_, AppState>) -> Reply<Vec<MessageRow>> {
    state.store.muted_conversations().map_err(text)
}

#[tauri::command]
pub async fn muted(state: State<'_, AppState>, id: i64) -> Reply<bool> {
    state.store.muted(id).map_err(text)
}

/// Files the person handed over, in the file picker or by dropping them on the window: the only paths
/// `add_attachments` takes. The window never names a file on disk by itself, so a script that got into it could
/// not attach (and send) any other file.
#[derive(Default)]
pub struct Offered(Mutex<HashSet<std::path::PathBuf>>);

impl Offered {
    pub fn offer(&self, paths: impl IntoIterator<Item = std::path::PathBuf>) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).extend(paths);
    }
}

/// Files dropped on the window: offered, then told to that window, which attaches them while compose is open.
pub fn files_dropped(window: &tauri::Window, paths: &[std::path::PathBuf], at: tauri::PhysicalPosition<f64>) {
    let app = window.app_handle();
    app.state::<Offered>().offer(paths.iter().cloned());
    let shown: Vec<String> = paths.iter().map(|p| p.display().to_string()).collect();
    // Where they were dropped, in the window's pixels: pictures dropped on compose's text go in it.
    let _ = app.emit_to(
        window.label(),
        "files-dropped",
        serde_json::json!({ "paths": shown, "x": at.x, "y": at.y }),
    );
}

/// The system's file picker, for attaching. The paths picked are offered for `add_attachments`.
#[tauri::command]
pub async fn pick_files(app: AppHandle) -> Reply<Vec<String>> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_title("Attach files");
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_files(move |picked| {
        let _ = tx.send(picked);
    });
    let picked = rx.await.ok().flatten().unwrap_or_default();
    let paths: Vec<std::path::PathBuf> = picked.into_iter().filter_map(|p| p.into_path().ok()).collect();
    app.state::<Offered>().offer(paths.iter().cloned());
    Ok(paths.iter().map(|p| p.display().to_string()).collect())
}

/// Tern's own folder for files being attached.
fn attachments_dir(app: &AppHandle) -> Reply<std::path::PathBuf> {
    Ok(app.state::<AppState>().attachments.clone())
}

/// Refuses a draft that names a file outside Tern's folder for attachments: every attachment is a copy made
/// there by `add_attachments`, so anything else did not come from the person.
fn own_attachments(app: &AppHandle, draft: &Draft) -> Reply<()> {
    if draft.attachments.is_empty() {
        return Ok(());
    }
    let base = attachments_dir(app)?.canonicalize().map_err(|e| e.to_string())?;
    for file in &draft.attachments {
        let inside = std::path::Path::new(&file.path).canonicalize().is_ok_and(|p| p.starts_with(&base));
        if !inside {
            return Err(format!("{} is not a file Tern attached; attach it again", file.name));
        }
    }
    Ok(())
}

/// Copies files into Tern's own folder for attachments, so a draft keeps them whatever happens to the
/// originals (moved, deleted, on a drive that is gone). Each file gets a folder of its own, so names never clash.
/// Only files the person picked or dropped (`Offered`), each once.
#[tauri::command]
pub async fn add_attachments(
    app: AppHandle,
    offered: State<'_, Offered>,
    paths: Vec<String>,
) -> Reply<Vec<OutgoingAttachment>> {
    let base = attachments_dir(&app)?;
    let mut added = Vec::new();
    for path in paths {
        let source = std::path::PathBuf::from(&path);
        if !offered.0.lock().unwrap_or_else(|e| e.into_inner()).remove(&source) {
            return Err(format!("{path}: pick the file or drop it on the window to attach it"));
        }
        let name = source.file_name().map(|n| n.to_string_lossy().into_owned()).ok_or("Not a file")?;
        let copy = new_folder(&base).map_err(|e| format!("{name}: {e}"))?.join(&name);
        let size = std::fs::copy(&source, &copy).map_err(|e| format!("{name}: {e}"))?;
        added.push(OutgoingAttachment {
            path: copy.display().to_string(),
            mime: mime_for(&name).into(),
            name,
            size,
            cid: None,
        });
    }
    Ok(added)
}

/// A folder of its own under `base` for one file being attached, so names never clash.
fn new_folder(base: &std::path::Path) -> std::io::Result<std::path::PathBuf> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let stamp =
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    let folder = base.join(format!("{stamp}-{}", NEXT.fetch_add(1, Ordering::Relaxed)));
    std::fs::create_dir_all(&folder)?;
    Ok(folder)
}

/// A picture pasted into compose's text, kept like an attached file. The window hands over the bytes (from the
/// clipboard), never a path, and only a picture of a size the preview can show.
#[tauri::command]
pub async fn add_image(app: AppHandle, request: tauri::ipc::Request<'_>) -> Reply<OutgoingAttachment> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("No picture came".into()) };
    let mime = request.headers().get("x-mime").and_then(|v| v.to_str().ok()).unwrap_or("");
    let ext = match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        _ => return Err("Only PNG, JPEG, GIF and WebP pictures go in the text".into()),
    };
    if bytes.len() as u64 > PREVIEW_LIMIT {
        return Err("That picture is too big to put in the text; attach it instead".into());
    }
    let name = format!("image.{ext}");
    let path = new_folder(&attachments_dir(&app)?).map_err(|e| e.to_string())?.join(&name);
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(OutgoingAttachment {
        path: path.display().to_string(),
        name,
        mime: mime.into(),
        size: bytes.len() as u64,
        cid: None,
    })
}

/// A file's type from its extension: the common ones, else a plain stream of bytes.
fn mime_for(name: &str) -> &'static str {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "txt" | "md" | "log" => "text/plain",
        "csv" => "text/csv",
        "html" | "htm" => "text/html",
        "ics" => "text/calendar",
        "zip" => "application/zip",
        "json" => "application/json",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odt" => "application/vnd.oasis.opendocument.text",
        "ods" => "application/vnd.oasis.opendocument.spreadsheet",
        "mp3" => "audio/mpeg",
        "mp4" => "video/mp4",
        _ => "application/octet-stream",
    }
}

/// Recipients to suggest for what is typed in a To, Cc or Bcc field.
#[tauri::command]
pub async fn contacts(state: State<'_, AppState>, query: String) -> Reply<Vec<Contact>> {
    state.store.contacts(&query, 5).map_err(text)
}

/// The card for a person's name in a conversation: who they are and your latest conversations with them.
#[tauri::command]
pub async fn contact_card(state: State<'_, AppState>, email: String) -> Reply<ContactCard> {
    state.store.contact_card(&email, 5).map_err(text)
}

/// The companion's facts about a person: mail by month, who you know at their domain, your note on them.
#[tauri::command]
pub async fn person(
    state: State<'_, AppState>,
    account_id: i64,
    email: String,
) -> Reply<tern_core::PersonFacts> {
    state.store.person(account_id, &email).map_err(text)
}

/// Keeps the person's own note on someone; an empty one is none.
#[tauri::command]
pub async fn set_person_note(state: State<'_, AppState>, email: String, body: String) -> Reply<()> {
    state.store.set_person_note(&email, &body).map_err(text)
}

/// The files exchanged with a person, from every conversation, newest first.
#[tauri::command]
pub async fn person_files(state: State<'_, AppState>, email: String) -> Reply<Vec<tern_core::PersonFile>> {
    state.store.person_files(&email, 60).map_err(text)
}

/// Opens the conversation of message `id` in a window of its own (idea 123), or brings that window forward. It
/// loads the same page, which shows only that conversation (`#window=<id>`).
#[tauri::command]
pub async fn open_window(app: AppHandle, id: i64, title: String) -> Reply<()> {
    let label = format!("mail-{id}");
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.unminimize();
        return w.set_focus().map_err(|e| e.to_string());
    }
    let title: String =
        if title.trim().is_empty() { "Tern".into() } else { title.chars().take(120).collect() };
    let url = tauri::WebviewUrl::App(format!("index.html#window={id}").into());
    tauri::WebviewWindowBuilder::new(&app, label, url)
        .title(title)
        .inner_size(880.0, 860.0)
        .min_inner_size(480.0, 360.0)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// A conversation window's Reply: the main window opens the conversation and starts the reply there, where
/// compose lives.
#[tauri::command]
pub async fn reply_in_main(app: AppHandle, state: State<'_, AppState>, id: i64) -> Reply<()> {
    let row = state.store.message_rows(&[id]).map_err(text)?.pop().ok_or("That message is gone")?;
    let mail = tern_core::NewMail {
        id: row.id,
        account_id: row.account_id,
        thread_id: row.thread_id,
        from_name: row.from_name,
        from_addr: row.from_addr,
        subject: row.subject,
        snippet: row.snippet,
        other: false,
    };
    crate::desktop::show(&app);
    app.emit_to("main", "reply-mail", mail).map_err(|e| e.to_string())
}

/// Receipts, invoices and orders since `since`, with their text, for Paper trail (idea 115).
#[tauri::command]
pub async fn paper_candidates(
    state: State<'_, AppState>,
    since: i64,
) -> Reply<Vec<(tern_core::MessageRow, String)>> {
    let store = state.store.clone();
    blocking(move || store.paper_candidates(since)).await
}

#[tauri::command]
pub async fn rules(state: State<'_, AppState>) -> Reply<Vec<tern_core::Rule>> {
    state.store.rules().map_err(text)
}

/// What a rule would have caught in the last year, before it is turned on.
#[tauri::command]
pub async fn try_rule(state: State<'_, AppState>, rule: tern_core::Rule) -> Reply<tern_core::RuleCatch> {
    let store = state.store.clone();
    blocking(move || store.try_rule(&rule, tern_core::store::now())).await
}

/// Turns a rule on, and does the same to the mail in `ids` now. Returns its id and what undoes the second part.
#[tauri::command]
pub async fn add_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    rule: tern_core::Rule,
    ids: Vec<i64>,
) -> Reply<(i64, Applied)> {
    let id = state.store.add_rule(&rule, tern_core::store::now()).map_err(text)?;
    let applied = match state.store.apply_rule(&rule, &ids, UNDO_SECONDS) {
        Ok(applied) => applied,
        // Nothing half done: a rule that cannot act on today's mail could not act on tomorrow's.
        Err(e) => {
            state.store.remove_rule(id).map_err(text)?;
            return Err(text(e));
        }
    };
    for account in &applied.accounts {
        state.wake(*account);
    }
    let _ = app.emit("mail-changed", ());
    Ok((id, applied))
}

#[tauri::command]
pub async fn remove_rule(state: State<'_, AppState>, id: i64) -> Reply<()> {
    state.store.remove_rule(id).map_err(text)
}

/// The calendar part of a mail synced before Tern kept it: read from its source on the server, when the person asks
/// to see the invitation (like the first open of an attachment), then kept.
#[tauri::command]
pub async fn read_invite(state: State<'_, AppState>, id: i64) -> Reply<Option<String>> {
    let (account_id, at, _) =
        state.store.attachment_source(id).map_err(text)?.ok_or("This message is not on the server yet")?;
    let account = account_of(&state.store, account_id)?;
    let raw = sync::download(&account.config, &crate::login(&account), &at).await.map_err(text)?;
    let invite = mime::invite_of(&raw);
    if let Some(invite) = &invite {
        state.store.set_invite(id, invite).map_err(text)?;
    }
    Ok(invite)
}

/// Opens an invitation in the calendar app the system has for .ics files.
#[tauri::command]
pub async fn open_invite(app: AppHandle, state: State<'_, AppState>, id: i64) -> Reply<()> {
    use tauri_plugin_opener::OpenerExt;
    let thread = state.store.thread(id).map_err(text)?;
    let invite =
        thread.into_iter().find(|m| m.row.id == id).and_then(|m| m.invite).ok_or("No invitation here")?;
    let folder = crate::cache::received(&app)?.join("invites");
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let path = folder.join(format!("{id}.ics"));
    std::fs::write(&path, invite).map_err(|e| e.to_string())?;
    app.opener().open_path(path.display().to_string(), None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn invite_answers(state: State<'_, AppState>) -> Reply<Vec<tern_core::InviteAnswer>> {
    state.store.invite_answers().map_err(text)
}

/// Notes what the person answered. The answer itself goes out as a mail, through the outbox.
#[tauri::command]
pub async fn set_invite_answer(
    state: State<'_, AppState>,
    account_id: i64,
    uid: String,
    answer: Option<String>,
) -> Reply<()> {
    state.store.set_invite_answer(account_id, &uid, answer.as_deref()).map_err(text)
}

/// Conversations the person wrote last in, for the Waiting screen.
#[tauri::command]
pub async fn waiting_candidates(
    state: State<'_, AppState>,
    since: i64,
) -> Reply<Vec<tern_core::WaitingMail>> {
    let store = state.store.clone();
    blocking(move || store.waiting_candidates(since)).await
}

/// Reminds at `due` if nobody answers the conversation of this message; None takes the reminder off.
#[tauri::command]
pub async fn set_follow_up(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    due: Option<i64>,
) -> Reply<()> {
    state.store.set_follow_up(id, due).map_err(text)?;
    let _ = app.emit("mail-changed", ());
    Ok(())
}

/// Recent mail from people, for the Coming up screen.
#[tauri::command]
pub async fn ahead_candidates(state: State<'_, AppState>, since: i64) -> Reply<Vec<tern_core::AheadMail>> {
    let store = state.store.clone();
    blocking(move || store.ahead_candidates(since)).await
}

/// Saves text the window made (Paper trail's CSV) where the person picks. False when they cancel.
#[tauri::command]
pub async fn save_text(app: AppHandle, title: String, name: String, text: String) -> Reply<bool> {
    let Some(path) = save_path(&app, &title, &name).await else { return Ok(false) };
    std::fs::write(&path, text).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(true)
}

/// A `.eml` file opened from the file manager (idea 132), read for Tern's viewer: never stored, never sent.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmlView {
    pub path: String,
    pub subject: String,
    pub from_name: String,
    pub from_addr: String,
    pub to: String,
    pub cc: String,
    pub date: i64,
    pub text: Option<String>,
    /// Cleaned like any mail before it is shown, and shown without scripts or remote images.
    pub html: Option<String>,
    pub attachments: Vec<String>,
}

/// Reads a `.eml` file for the viewer.
#[tauri::command]
pub async fn open_eml(path: String) -> Reply<EmlView> {
    let raw = std::fs::read(&path).map_err(|e| format!("{path}: {e}"))?;
    let m =
        tern_core::mime::parse(0, &raw, true, false).ok_or("That file doesn't look like a mail message")?;
    let attachments = m
        .parts
        .iter()
        .flatten()
        .filter(|p| p.attachment)
        .map(|p| p.name.clone().unwrap_or_else(|| "attachment".into()))
        .collect();
    Ok(EmlView {
        path,
        subject: m.subject,
        from_name: m.from_name,
        from_addr: m.from_addr,
        to: m.to_addrs,
        cc: m.cc_addrs,
        date: m.date,
        text: m.body_text,
        html: m.body_html.as_deref().map(tern_core::mime::sanitize_html),
        attachments,
    })
}

/// Puts a `.eml` file's message into an account's "Imported" folder on the server, as an mbox import of one: it
/// goes up after the undo window and comes back down like any other mail.
#[tauri::command]
pub async fn import_eml(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    account: i64,
) -> Reply<Imported> {
    let raw = std::fs::read(&path).map_err(|e| format!("{path}: {e}"))?;
    let m =
        tern_core::mime::parse(0, &raw, true, false).ok_or("That file doesn't look like a mail message")?;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let dir = if cfg!(debug_assertions) { dir.join("dev") } else { dir }.join("imports");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let copy = dir.join(format!("{}-eml.mbox", tern_core::store::now()));
    let mut out = Vec::with_capacity(raw.len() + 64);
    tern_core::mbox::write_message(&mut out, &raw, &m.from_addr, m.date).map_err(|e| e.to_string())?;
    std::fs::write(&copy, out).map_err(|e| format!("{}: {e}", copy.display()))?;
    let folder = "Imported".to_string();
    let token = state
        .store
        .queue_import(account, &folder, &copy.display().to_string(), 1, UNDO_SECONDS)
        .map_err(text)?;
    state.wake(account);
    let _ = app.emit("mail-changed", ());
    Ok(Imported { token, folder, total: 1 })
}

/// Every file received or sent, newest first (All files, idea 108), from mail dated in `since..until` (seconds).
#[tauri::command]
pub async fn all_files(
    state: State<'_, AppState>,
    since: i64,
    until: i64,
) -> Reply<Vec<tern_core::PersonFile>> {
    let store = state.store.clone();
    blocking(move || store.all_files(3000, since, until)).await
}

/// The account a message belongs to, to fetch from its server.
fn account_of(store: &tern_core::Store, account_id: i64) -> Reply<Account> {
    store.account(account_id).map_err(text)?.ok_or_else(|| "The account of this message is gone".to_string())
}

/// Where a received message's downloaded files are kept: per account, under a name only that message gets.
fn received_dir(app: &AppHandle, account_id: i64, at: &tern_core::ForwardOf) -> Reply<std::path::PathBuf> {
    Ok(crate::cache::received(app)?.join(format!("a{account_id}")).join(at.cache_key(account_id)))
}

/// The `index`-th attachment of a message as a file on disk. The first time, the message comes down from the server
/// on a connection of its own (the one read the UI waits on the network for: Tern keeps no attachment bytes in the
/// store); its attachments are then kept in the cache folder, so opening one again is instant and works offline.
async fn received_file(
    app: &AppHandle,
    state: &State<'_, AppState>,
    id: i64,
    index: usize,
) -> Reply<std::path::PathBuf> {
    let (account_id, at, listed) = state
        .store
        .attachment_source(id)
        .map_err(text)?
        .ok_or("This message is not on the server yet; try again once it has synced")?;
    let name = listed.get(index).ok_or("That attachment is not in this message")?;
    let base = received_dir(app, account_id, &at)?;
    let place = |i: usize| base.join(i.to_string()).join(mime::safe_file_name(&listed[i]));
    if place(index).is_file() {
        return Ok(place(index));
    }
    let account = account_of(&state.store, account_id)?;
    let raw = sync::download(&account.config, &crate::login(&account), &at).await.map_err(text)?;
    let files = mime::attachment_files(&raw);
    for i in 0..listed.len() {
        let Some(found) = mime::pick_attachment(&files, &listed, i) else { continue };
        let path = place(i);
        let folder = path.parent().expect("a file in a folder");
        std::fs::create_dir_all(folder).map_err(|e| format!("{name}: {e}"))?;
        // Written whole, then renamed: a half-written file must never pass for the cached one.
        let partial = folder.join(".partial");
        std::fs::write(&partial, &files[found].2).map_err(|e| format!("{name}: {e}"))?;
        std::fs::rename(&partial, &path).map_err(|e| format!("{name}: {e}"))?;
    }
    if place(index).is_file() {
        Ok(place(index))
    } else {
        Err(format!("{name} was not found in the message on the server"))
    }
}

/// Most of a message's source "Show original" shows; past it a big attachment's base64 only makes the view slow.
const SOURCE_LIMIT: usize = 4_000_000;

/// A message's source as the server holds it, for "Show original": every header, then the body as it was sent. It
/// comes down on a connection of its own, like an attachment's first open, and is not kept.
#[tauri::command]
pub async fn message_source(state: State<'_, AppState>, id: i64) -> Reply<String> {
    let (account_id, at, _) = state
        .store
        .attachment_source(id)
        .map_err(text)?
        .ok_or("This message is not on the server yet; try again once it has synced")?;
    let account = account_of(&state.store, account_id)?;
    let raw = sync::download(&account.config, &crate::login(&account), &at).await.map_err(text)?;
    Ok(source_text(&raw))
}

fn source_text(raw: &[u8]) -> String {
    if raw.len() <= SOURCE_LIMIT {
        return String::from_utf8_lossy(raw).into_owned();
    }
    let mut shown = String::from_utf8_lossy(&raw[..SOURCE_LIMIT]).into_owned();
    shown.push_str(&format!("\n\n[{} more bytes not shown]\n", raw.len() - SOURCE_LIMIT));
    shown
}

/// Most a picture attachment may weigh to be shown on its card.
const PREVIEW_LIMIT: u64 = 8_000_000;

/// A picture attachment as a data: URI for its card, when it was already downloaded (opened or saved before). It
/// never downloads: expanding a message must not fetch every file it carries.
#[tauri::command]
pub async fn attachment_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    index: usize,
) -> Reply<Option<String>> {
    let Some((account_id, at, listed)) = state.store.attachment_source(id).map_err(text)? else {
        return Ok(None);
    };
    let Some(name) = listed.get(index) else { return Ok(None) };
    let mime = match name.rsplit('.').next().map(str::to_ascii_lowercase).as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        _ => return Ok(None),
    };
    let path = received_dir(&app, account_id, &at)?.join(index.to_string()).join(mime::safe_file_name(name));
    match std::fs::metadata(&path) {
        Ok(meta) if meta.is_file() && meta.len() <= PREVIEW_LIMIT => {
            let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
            Ok(Some(format!("data:{mime};base64,{}", mime::base64(&bytes))))
        }
        _ => Ok(None),
    }
}

/// A picture being attached (in compose) as a data: URI for its card. Only files Tern copied in to attach, so the
/// window can't read anything else on disk this way.
#[tauri::command]
pub async fn outgoing_preview(app: AppHandle, path: String) -> Reply<Option<String>> {
    let base = attachments_dir(&app)?;
    let file = std::path::PathBuf::from(&path);
    let (Ok(base), Ok(file)) = (base.canonicalize(), file.canonicalize()) else { return Ok(None) };
    if !file.starts_with(&base) {
        return Ok(None);
    }
    let mime = match file.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        _ => return Ok(None),
    };
    match std::fs::metadata(&file) {
        Ok(meta) if meta.len() <= PREVIEW_LIMIT => {
            let bytes = std::fs::read(&file).map_err(|e| e.to_string())?;
            Ok(Some(format!("data:{mime};base64,{}", mime::base64(&bytes))))
        }
        _ => Ok(None),
    }
}

/// Most an inline-image cache holds for one message.
const INLINE_LIMIT: usize = 20_000_000;

/// The images a message's HTML shows from its own parts (`cid:`), as Content-ID → data: URI. Like an attachment,
/// the first look downloads the message on a connection of its own; the result is cached for later opens.
#[tauri::command]
pub async fn inline_images(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
) -> Reply<HashMap<String, String>> {
    let Some((account_id, at, _)) = state.store.attachment_source(id).map_err(text)? else {
        return Ok(HashMap::new());
    };
    let cache = received_dir(&app, account_id, &at)?;
    let file = cache.join("inline.json");
    if let Ok(saved) = std::fs::read(&file) {
        if let Ok(images) = serde_json::from_slice(&saved) {
            return Ok(images);
        }
    }
    let account = account_of(&state.store, account_id)?;
    let raw = sync::download(&account.config, &crate::login(&account), &at).await.map_err(text)?;
    let images: HashMap<String, String> = mime::inline_images(&raw, INLINE_LIMIT).into_iter().collect();
    // Cached whole or not at all, as attachments are.
    std::fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
    let partial = cache.join(".inline.partial");
    std::fs::write(&partial, serde_json::to_vec(&images).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    std::fs::rename(&partial, &file).map_err(|e| e.to_string())?;
    Ok(images)
}

/// Most the viewer shows inside Tern; bigger files open in the system's program.
const VIEW_LIMIT: u64 = 60_000_000;

/// An attachment's bytes for the viewer, downloaded the first time as for opening it. Sent raw, not as JSON.
#[tauri::command]
pub async fn attachment_bytes(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    index: usize,
) -> Reply<tauri::ipc::Response> {
    let path = received_file(&app, &state, id, index).await?;
    let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
    if size > VIEW_LIMIT {
        return Err("This file is too big to show here; open it with the system instead".into());
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Opens an attachment in the program the system uses for its type. Programs and disk images are not opened
/// (the UI offers Save for them instead).
#[tauri::command]
pub async fn open_attachment(app: AppHandle, state: State<'_, AppState>, id: i64, index: usize) -> Reply<()> {
    use tauri_plugin_opener::OpenerExt;
    let path = received_file(&app, &state, id, index).await?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if mime::runs_as_program(&name) {
        return Err(format!(
            "{name} could run as a program, so Tern does not open it. Save it if you trust it."
        ));
    }
    app.opener().open_path(path.display().to_string(), None::<&str>).map_err(|e| format!("{name}: {e}"))
}

/// Saves an attachment where the person chooses in the save dialog, which opens from here so the window never
/// names a place to write. False when the dialog was cancelled.
#[tauri::command]
pub async fn save_attachment(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    index: usize,
) -> Reply<bool> {
    let (_, _, listed) =
        state.store.attachment_source(id).map_err(text)?.ok_or("This message is not on the server yet")?;
    let name = listed.get(index).ok_or("That attachment is not in this message")?;
    let Some(path) = save_path(&app, "Save attachment", name).await else { return Ok(false) };
    let file = received_file(&app, &state, id, index).await?;
    std::fs::copy(&file, &path).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(true)
}

/// Asks where to save a file, with a title and a suggested name; None when the person cancels.
async fn save_path(app: &AppHandle, title: &str, name: &str) -> Option<std::path::PathBuf> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_title(title).set_file_name(mime::safe_file_name(name));
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.save_file(move |chosen| {
        let _ = tx.send(chosen);
    });
    rx.await.ok().flatten().and_then(|p| p.into_path().ok())
}

/// A message as a `.eml` file: its source from the server, as it came. False if the person cancelled.
#[tauri::command]
pub async fn save_eml(app: AppHandle, state: State<'_, AppState>, id: i64) -> Reply<bool> {
    let (account_id, at, _) = state
        .store
        .attachment_source(id)
        .map_err(text)?
        .ok_or("This message is not on the server yet; try again once it has synced")?;
    let subject = state.store.message_rows(&[id]).map_err(text)?.pop().map(|m| m.subject).unwrap_or_default();
    let name = format!("{}.eml", if subject.trim().is_empty() { "message" } else { subject.trim() });
    let Some(path) = save_path(&app, "Save as .eml", &name).await else { return Ok(false) };
    let account = account_of(&state.store, account_id)?;
    let raw = sync::download(&account.config, &crate::login(&account), &at).await.map_err(text)?;
    std::fs::write(&path, raw).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(true)
}

/// Set by Stop while an mbox export runs.
static EXPORT_STOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// How an mbox export went.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exported {
    pub written: usize,
    /// Gone from the server, or not on it yet.
    pub missing: usize,
    pub stopped: bool,
    pub path: String,
}

/// Exports a folder or a search's results as one mbox file (package 17 I), each message's source fetched from the
/// server, as there is no other copy of it whole here. Sends "export-progress" ({done, total}) as it goes; Stop
/// (`export_stop`) ends it with what was written so far. None if the person cancelled the save dialog.
#[tauri::command]
pub async fn export_mbox(
    app: AppHandle,
    state: State<'_, AppState>,
    folder: Option<i64>,
    query: Option<String>,
    name: String,
) -> Reply<Option<Exported>> {
    let ids = match (folder, query) {
        (Some(f), _) => state.store.folder_message_ids(f).map_err(text)?,
        (None, Some(q)) => state
            .store
            .search(&q, None, 100_000)
            .map_err(text)?
            .rows
            .into_iter()
            .map(|r| r.id)
            .rev()
            .collect(),
        (None, None) => return Err("Nothing to export".into()),
    };
    if ids.is_empty() {
        return Err("There is nothing here to export".into());
    }
    let Some(path) = save_path(&app, "Export as mbox", &format!("{name}.mbox")).await else {
        return Ok(None);
    };
    let places = state.store.export_places(&ids).map_err(text)?;
    let accounts = state.store.accounts().map_err(text)?;
    let total = ids.len();
    let file = std::fs::File::create(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let out = Arc::new(Mutex::new(std::io::BufWriter::new(file)));
    let mut done = Exported {
        written: 0,
        missing: total - places.len(),
        stopped: false,
        path: path.display().to_string(),
    };
    EXPORT_STOP.store(false, std::sync::atomic::Ordering::SeqCst);
    let _ = app.emit("export-progress", serde_json::json!({ "done": 0, "total": total }));
    for account in &accounts {
        let mine: Vec<_> = places.iter().filter(|p| p.0 == account.id).collect();
        if mine.is_empty() {
            continue;
        }
        let at: Vec<_> = mine.iter().map(|p| p.1.clone()).collect();
        let (written, missing) = (Arc::new(Mutex::new(0usize)), Arc::new(Mutex::new(0usize)));
        let (w, m, o, a) = (written.clone(), missing.clone(), out.clone(), app.clone());
        let before = done.written + done.missing;
        let mut each = move |i: usize, raw: Option<Vec<u8>>| {
            match raw {
                Some(raw) => {
                    if tern_core::mbox::write_message(&mut *o.lock().unwrap(), &raw, &mine[i].2, mine[i].3)
                        .is_ok()
                    {
                        *w.lock().unwrap() += 1;
                    }
                }
                None => *m.lock().unwrap() += 1,
            }
            let _ = a.emit("export-progress", serde_json::json!({ "done": before + i + 1, "total": total }));
            !EXPORT_STOP.load(std::sync::atomic::Ordering::SeqCst)
        };
        let ran = sync::sources(&account.config, &crate::login(account), &at, &mut each).await;
        done.written += *written.lock().unwrap();
        done.missing += *missing.lock().unwrap();
        ran.map_err(text)?;
        if EXPORT_STOP.load(std::sync::atomic::Ordering::SeqCst) {
            done.stopped = true;
            break;
        }
    }
    std::io::Write::flush(&mut *out.lock().unwrap()).map_err(|e| e.to_string())?;
    Ok(Some(done))
}

/// Stops the mbox export that is running, keeping what it wrote.
#[tauri::command]
pub fn export_stop() {
    EXPORT_STOP.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// An mbox import that was queued.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    pub token: i64,
    pub folder: String,
    pub total: usize,
}

/// Imports an mbox file into a new folder of this account, named after the file (package 17 I). Tern keeps its own
/// copy, so moving or deleting the picked file later changes nothing, and the messages go up to the server with
/// the usual undo window; they come back down like any other mail. None if the person cancelled.
#[tauri::command]
pub async fn import_mbox(
    app: AppHandle,
    state: State<'_, AppState>,
    account: i64,
) -> Reply<Option<Imported>> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog =
        app.dialog().file().set_title("Import an mbox file").add_filter("mbox", &["mbox", "mbx"]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_file(move |picked| {
        let _ = tx.send(picked);
    });
    let Some(picked) = rx.await.ok().flatten().and_then(|p| p.into_path().ok()) else { return Ok(None) };
    // Counted a message at a time and copied as a file: an mbox can be many gigabytes.
    let source = picked.clone();
    let total = tauri::async_runtime::spawn_blocking(move || tern_core::mbox::count(&source))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{}: {e}", picked.display()))?;
    if total == 0 {
        return Err("There are no messages in that file".into());
    }
    // A hierarchy delimiter in the name would make a folder inside another one.
    let stem = picked.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let folder = stem.replace(['/', '\\', '.'], " ").trim().to_string();
    let folder = if folder.is_empty() { "Imported".to_string() } else { folder };
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let dir = if cfg!(debug_assertions) { dir.join("dev") } else { dir }.join("imports");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let copy = dir.join(format!("{}.mbox", tern_core::store::now()));
    let (from, to) = (picked.clone(), copy.clone());
    tauri::async_runtime::spawn_blocking(move || std::fs::copy(from, to))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{}: {e}", copy.display()))?;
    let token = state
        .store
        .queue_import(account, &folder, &copy.display().to_string(), total, UNDO_SECONDS)
        .map_err(text)?;
    state.wake(account);
    let _ = app.emit("mail-changed", ());
    Ok(Some(Imported { token, folder, total }))
}

/// Most a settings file may hold: settings, snippets and signatures are text, far below this.
const BACKUP_LIMIT: u64 = 5_000_000;

/// Saves the window's export where the person picks. False if they cancelled. With a passphrase the secrets the
/// person ticked go in too, read here from the keyring: the accounts picked with their passwords or Google sign-ins,
/// the AI keys picked, the Todoist token. Then the file is sealed (`tern_core::backup`).
#[tauri::command]
pub async fn export_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    contents: String,
    passphrase: Option<String>,
    secrets: Option<tern_core::backup::SecretPicks>,
) -> Reply<bool> {
    use tauri_plugin_dialog::DialogExt;
    // Sealed before the dialog opens, so a short passphrase is said before a file is picked.
    let contents = match passphrase {
        None => contents,
        Some(passphrase) => {
            let picks = secrets.unwrap_or_default();
            let settings = serde_json::from_str(&contents).map_err(|e| e.to_string())?;
            let sealed = tokio::task::spawn_blocking({
                let mut accounts = state.store.accounts().map_err(text)?;
                accounts.retain(|a| picks.account(&a.config.email));
                move || {
                    let accounts = accounts
                        .into_iter()
                        .map(|a| tern_core::backup::AccountBackup {
                            password: secrets::password(&a.config.email).ok(),
                            tokens: secrets::tokens(&a.config.email).ok(),
                            config: a.config,
                        })
                        .collect();
                    let ai_keys = Provider::ALL
                        .into_iter()
                        .filter(|p| picks.ai_keys.contains(p))
                        .filter_map(|provider| {
                            providers::saved_key(provider)
                                .map(|key| tern_core::backup::AiKey { provider, key })
                        })
                        .collect();
                    let todoist =
                        if picks.todoist { secrets::password(tern_core::todoist::KEY).ok() } else { None };
                    let sealed = tern_core::backup::Contents { settings, accounts, ai_keys, todoist };
                    tern_core::backup::seal(&sealed, &passphrase)
                }
            })
            .await
            .map_err(|e| e.to_string())?
            .map_err(text)?;
            sealed
        }
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Export Tern settings")
        .set_file_name("tern-settings.json")
        .add_filter("Tern settings", &["json"]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.save_file(move |chosen| {
        let _ = tx.send(chosen);
    });
    let Some(path) = rx.await.ok().flatten().and_then(|p| p.into_path().ok()) else { return Ok(false) };
    std::fs::write(&path, contents).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(true)
}

/// Sender choices, notes on people and style notes, for the window to put in a backup (`backup::Data`).
#[tauri::command]
pub fn backup_data(state: State<'_, AppState>) -> Reply<tern_core::backup::Data> {
    state.store.backup_data().map_err(text)
}

/// Adds the parts of a backup's `Data` the person picked; what is here already is kept.
#[tauri::command]
pub fn restore_data(
    app: AppHandle,
    state: State<'_, AppState>,
    data: tern_core::backup::Data,
) -> Reply<tern_core::backup::DataRestored> {
    let restored = state.store.restore_data(&data).map_err(text)?;
    if restored.senders > 0 {
        let _ = app.emit("mail-changed", ());
    }
    Ok(restored)
}

/// A sealed backup the person picked: the file until they give its passphrase, then what it holds until they say
/// which parts to take. The window never holds either.
#[derive(Default)]
pub struct Locked(Mutex<Option<Sealed>>);

enum Sealed {
    File(String),
    Opened(tern_core::backup::Contents),
}

/// The settings file the person picked: its text, or `locked` when it is sealed and needs `unlock_settings`.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picked {
    text: Option<String>,
    locked: bool,
}

/// A settings file the person picks, as text for the window to read; None if they cancelled.
#[tauri::command]
pub async fn import_settings(app: AppHandle, locked: State<'_, Locked>) -> Reply<Option<Picked>> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog =
        app.dialog().file().set_title("Import Tern settings").add_filter("Tern settings", &["json"]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_file(move |chosen| {
        let _ = tx.send(chosen);
    });
    let Some(path) = rx.await.ok().flatten().and_then(|p| p.into_path().ok()) else { return Ok(None) };
    let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
    if size > BACKUP_LIMIT {
        return Err("That file is too big to be Tern settings".into());
    }
    let text = std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    if tern_core::backup::is_sealed(&text) {
        *locked.0.lock().unwrap() = Some(Sealed::File(text));
        return Ok(Some(Picked { text: None, locked: true }));
    }
    *locked.0.lock().unwrap() = None;
    Ok(Some(Picked { text: Some(text), locked: false }))
}

/// A secret a sealed backup holds, and whether this computer has one of its own already (which is then kept).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldSecret {
    name: String,
    here: bool,
}

/// What a sealed backup holds, once opened: the settings part for the window, and its secrets by name only.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unlocked {
    text: String,
    /// The accounts, by address.
    accounts: Vec<HeldSecret>,
    /// The AI providers whose key it has.
    ai_keys: Vec<HeldSecret>,
    todoist: Option<HeldSecret>,
}

/// Opens the sealed backup picked last with its passphrase and says what it holds; nothing is taken until
/// `restore_secrets`. A wrong passphrase keeps the file, so the person can try again.
#[tauri::command]
pub async fn unlock_settings(
    state: State<'_, AppState>,
    locked: State<'_, Locked>,
    passphrase: String,
) -> Reply<Unlocked> {
    let file = match &*locked.0.lock().unwrap() {
        Some(Sealed::File(text)) => text.clone(),
        _ => return Err("Pick the file again".into()),
    };
    let here = state.store.accounts().map_err(text)?;
    let (contents, ai_here, todoist_here) = tokio::task::spawn_blocking(move || {
        tern_core::backup::open(&file, &passphrase).map(|c| {
            let ai: Vec<bool> = c.ai_keys.iter().map(|k| providers::has_key(k.provider)).collect();
            let todoist = c.todoist.is_some() && secrets::password(tern_core::todoist::KEY).is_ok();
            (c, ai, todoist)
        })
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(text)?;
    let unlocked = Unlocked {
        text: contents.settings.to_string(),
        accounts: contents
            .accounts
            .iter()
            .map(|a| HeldSecret {
                here: here.iter().any(|h| h.config.email.eq_ignore_ascii_case(&a.config.email)),
                name: a.config.email.clone(),
            })
            .collect(),
        ai_keys: contents
            .ai_keys
            .iter()
            .zip(ai_here)
            .map(|(k, here)| HeldSecret { name: k.provider.name().to_string(), here })
            .collect(),
        todoist: contents.todoist.as_ref().map(|_| HeldSecret { name: "Todoist".into(), here: todoist_here }),
    };
    *locked.0.lock().unwrap() = Some(Sealed::Opened(contents));
    Ok(unlocked)
}

/// What taking a sealed backup's secrets did. Each list names what was added, or kept because one was here.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Restored {
    added: Vec<String>,
    /// Accounts the file has that were here already; they keep their password.
    present: Vec<String>,
    ai_keys: Vec<String>,
    ai_kept: Vec<String>,
    /// "added", "kept", or None when it wasn't taken.
    todoist: Option<&'static str>,
}

/// Takes the secrets the person picked from the backup `unlock_settings` opened: accounts that aren't here yet,
/// with their passwords or Google sign-ins put in the keyring (their mail starts downloading at once), the AI keys
/// and the Todoist token where none is saved here. The opened backup is then forgotten.
#[tauri::command]
pub async fn restore_secrets(
    app: AppHandle,
    state: State<'_, AppState>,
    locked: State<'_, Locked>,
    parts: tern_core::backup::SecretParts,
) -> Reply<Restored> {
    let contents = match locked.0.lock().unwrap().take() {
        Some(Sealed::Opened(c)) => c,
        _ => return Err("Open the file again".into()),
    };
    let here = state.store.accounts().map_err(text)?;
    let mut out =
        Restored { added: vec![], present: vec![], ai_keys: vec![], ai_kept: vec![], todoist: None };
    if parts.accounts {
        for a in contents.accounts {
            let email = a.config.email.clone();
            if here.iter().any(|h| h.config.email.eq_ignore_ascii_case(&email)) {
                out.present.push(email);
                continue;
            }
            if let Some(password) = &a.password {
                secrets::set_password(&email, password).map_err(text)?;
            }
            if let Some(tokens) = &a.tokens {
                secrets::set_tokens(&email, tokens).map_err(text)?;
            }
            let account = state.store.add_account(&a.config).map_err(text)?;
            start_account(&app, &state, account);
            out.added.push(email);
        }
    }
    if parts.ai_keys {
        for k in contents.ai_keys {
            let name = k.provider.name().to_string();
            if providers::has_key(k.provider) {
                out.ai_kept.push(name);
            } else {
                providers::set_key(k.provider, &k.key).map_err(text)?;
                out.ai_keys.push(name);
            }
        }
    }
    if let (true, Some(token)) = (parts.todoist, contents.todoist) {
        if secrets::password(tern_core::todoist::KEY).is_ok() {
            out.todoist = Some("kept");
        } else {
            secrets::set_password(tern_core::todoist::KEY, &token).map_err(text)?;
            out.todoist = Some("added");
        }
    }
    Ok(out)
}

/// Forgets a sealed backup picked or opened, when the person cancels.
#[tauri::command]
pub fn forget_backup(locked: State<'_, Locked>) {
    *locked.0.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// The `mailto:` link Tern was started with, once; the window asks when it is ready.
#[tauri::command]
pub fn take_mailto(app: AppHandle) -> Option<tern_core::mailto::Mailto> {
    crate::desktop::take_pending(&app)
}

/// Quits for good (the window has saved what was being written). Closing the window only hides it.
#[tauri::command]
pub fn quit(app: AppHandle) {
    crate::status::clear();
    app.exit(0);
}

/// A scheduled send goes now, also one held because its time passed while Tern was closed.
#[tauri::command]
pub async fn send_now(state: State<'_, AppState>, id: i64) -> Reply<()> {
    if let Some(account) = state.store.send_now(id).map_err(text)? {
        state.wake(account);
    }
    Ok(())
}

/// The version, the log file and the details a bug report needs (no addresses).
#[tauri::command]
pub fn about(app: AppHandle) -> Reply<crate::diagnostics::About> {
    crate::diagnostics::about(&app).map_err(text)
}

/// Opens the folder that holds the log file.
#[tauri::command]
pub fn open_logs(app: AppHandle) -> Reply<()> {
    use tauri_plugin_opener::OpenerExt;
    let dir = crate::diagnostics::log_dir(&app);
    app.opener().open_path(dir.display().to_string(), None::<&str>).map_err(|e| e.to_string())
}

/// Pauses or resumes sync for every account; the "sync-state" events say when each one has.
#[tauri::command]
pub fn set_sync_paused(app: AppHandle, on: bool) {
    crate::desktop::set_paused(&app, on);
}

/// The version of Tern downloaded and waiting for a restart, if any.
#[tauri::command]
pub fn update_ready(app: AppHandle) -> Option<String> {
    crate::update::ready(&app)
}

/// The update channel changed: look for an update on it now.
#[tauri::command]
pub fn look_for_update(app: AppHandle) {
    crate::update::look_now(&app);
}

/// Installs the waiting update and restarts (the window has saved what was being written).
#[tauri::command]
pub fn restart_to_update(app: AppHandle) -> Reply<()> {
    crate::update::install(&app).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn autostart(app: AppHandle) -> Reply<bool> {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

/// Starts Tern at login, in the tray, or stops doing so.
#[tauri::command]
pub fn set_autostart(app: AppHandle, on: bool) -> Reply<()> {
    use tauri_plugin_autostart::ManagerExt;
    let launcher = app.autolaunch();
    if on { launcher.enable() } else { launcher.disable() }.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn default_mail_app(app: AppHandle) -> bool {
    use tauri_plugin_deep_link::DeepLinkExt;
    app.deep_link().is_registered("mailto").unwrap_or(false)
}

/// Makes Tern open `mailto:` links. Only when asked: it takes over from whatever mail app did that before. Windows
/// keeps the final say in its own settings, which this opens there.
#[tauri::command]
pub fn make_default_mail_app(app: AppHandle) -> Reply<()> {
    use tauri_plugin_deep_link::DeepLinkExt;
    app.deep_link().register("mailto").map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        use tauri_plugin_opener::OpenerExt;
        let _ = app.opener().open_url("ms-settings:defaultapps", None::<&str>);
    }
    Ok(())
}

/// Moves the senders of these messages to the inbox's Other split (or back to Important).
#[tauri::command]
pub async fn set_split(app: AppHandle, state: State<'_, AppState>, ids: Vec<i64>, other: bool) -> Reply<()> {
    state.store.set_split(&ids, other).map_err(text)?;
    let _ = app.emit("mail-changed", ());
    Ok(())
}

/// Who sent this message and where their mail goes, for the companion's choice.
#[tauri::command]
pub async fn sender_of(state: State<'_, AppState>, id: i64) -> Reply<Option<tern_core::Sender>> {
    state.store.sender_of(id).map_err(text)
}

/// Where mail from an address (or `@domain`) goes: important, other, blocked, or None to forget the choice.
#[tauri::command]
pub async fn set_sender(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: i64,
    addr: String,
    choice: Option<String>,
) -> Reply<()> {
    state.store.set_sender(account_id, &addr, choice.as_deref()).map_err(text)?;
    let _ = app.emit("mail-changed", ());
    Ok(())
}

/// How many conversations wait in New people (the screener), for its tab.
#[tauri::command]
pub async fn new_people(state: State<'_, AppState>) -> Reply<i64> {
    state.store.new_people().map_err(text)
}

/// How many conversations are snoozed and how many are on the Read later shelf.
#[tauri::command]
pub async fn put_away(state: State<'_, AppState>) -> Reply<(i64, i64)> {
    state.store.put_away().map_err(text)
}

/// Every choice made about senders, for Settings → Senders.
#[tauri::command]
pub async fn sender_choices(state: State<'_, AppState>) -> Reply<Vec<tern_core::SenderChoice>> {
    state.store.sender_choices().map_err(text)
}

/// Unread messages in the Important and Other splits.
#[tauri::command]
pub async fn split_unread(state: State<'_, AppState>) -> Reply<(i64, i64)> {
    state.store.split_unread().map_err(text)
}

/// Snoozes these conversations until `due` (Unix seconds). Tern brings them back while it runs.
#[tauri::command]
pub async fn snooze(app: AppHandle, state: State<'_, AppState>, ids: Vec<i64>, due: i64) -> Reply<()> {
    state.store.snooze(&ids, due, crate::desktop::now()).map_err(text)?;
    let _ = app.emit("mail-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn unsnooze(app: AppHandle, state: State<'_, AppState>, ids: Vec<i64>) -> Reply<()> {
    state.store.unsnooze(&ids).map_err(text)?;
    let _ = app.emit("mail-changed", ());
    Ok(())
}

/// What a typed snooze time means, in Unix seconds; `offset` is the local time's minutes east of UTC.
#[tauri::command]
pub fn parse_when(text: String, offset: i64) -> Option<i64> {
    tern_core::triage::when(&text, crate::desktop::now(), offset)
}

/// Saved snippets, the most used first.
#[tauri::command]
pub async fn snippets(state: State<'_, AppState>) -> Reply<Vec<tern_core::Snippet>> {
    state.store.snippets().map_err(text)
}

/// Adds or changes a snippet; its id comes back.
#[tauri::command]
pub async fn save_snippet(state: State<'_, AppState>, snippet: tern_core::Snippet) -> Reply<i64> {
    state.store.save_snippet(&snippet).map_err(text)
}

#[tauri::command]
pub async fn delete_snippet(state: State<'_, AppState>, id: i64) -> Reply<()> {
    state.store.delete_snippet(id).map_err(text)
}

#[tauri::command]
pub async fn snippet_used(state: State<'_, AppState>, id: i64) -> Reply<()> {
    state.store.snippet_used(id).map_err(text)
}

/// Every account's signatures.
#[tauri::command]
pub async fn signatures(state: State<'_, AppState>) -> Reply<Vec<tern_core::Signature>> {
    state.store.signatures().map_err(text)
}

/// Adds or changes a signature; its id comes back.
#[tauri::command]
pub async fn save_signature(state: State<'_, AppState>, signature: tern_core::Signature) -> Reply<i64> {
    state.store.save_signature(&signature).map_err(text)
}

/// The account's signature for new mail, or with `reply` for replies and forwards; none with no id.
#[tauri::command]
pub async fn set_signature_default(
    state: State<'_, AppState>,
    account_id: i64,
    reply: bool,
    id: Option<i64>,
) -> Reply<()> {
    state.store.set_signature_default(account_id, reply, id).map_err(text)
}

#[tauri::command]
pub async fn delete_signature(state: State<'_, AppState>, id: i64) -> Reply<()> {
    state.store.delete_signature(id).map_err(text)
}

/// How long a site's logo, or its having none, is kept before the site is asked again.
const LOGO_TTL: Duration = Duration::from_secs(30 * 24 * 3600);
/// Sites being fetched, so a conversation full of one sender asks once.
static FETCHING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// A sender's logo as a data: URI, from the cache, by their address. The first ask for a site fetches it in the background and emits
/// "logo" with the site once it is in; until then, and when the site has none, None. The UI asks only when the
/// person turned logos on (Settings → Reading).
#[tauri::command]
pub async fn sender_logo(app: AppHandle, addr: String) -> Reply<Option<String>> {
    // A bare domain (or nothing, for shared providers): also a safe file name.
    let Some(site) = logo::site(&addr) else { return Ok(None) };
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("logos");
    let file = dir.join(&site);
    if let Ok(meta) = std::fs::metadata(&file) {
        if meta.modified().ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age < LOGO_TTL) {
            let uri = std::fs::read_to_string(&file).unwrap_or_default();
            return Ok((!uri.is_empty()).then_some(uri));
        }
    }
    if FETCHING.lock().unwrap().insert(site.clone()) {
        tauri::async_runtime::spawn_blocking(move || {
            // A site that did not answer caches nothing, so the next look tries again.
            match logo::fetch(&site) {
                Ok(found) => {
                    let uri = found
                        .map(|l| format!("data:{};base64,{}", l.mime, mime::base64(&l.bytes)))
                        .unwrap_or_default();
                    if std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(&file, uri)).is_ok() {
                        let _ = app.emit("logo", &site);
                    }
                }
                Err(e) => log::debug!("No logo for {site}: {e:#}"),
            }
            FETCHING.lock().unwrap().remove(&site);
        });
    }
    Ok(None)
}

/// The start of the day: what came in since `since` (Unix seconds, when the person was last here) and what needs
/// them. Read from the store only.
#[tauri::command]
pub async fn day_start(state: State<'_, AppState>, since: i64, let_go: i64) -> Reply<tern_core::DayStart> {
    state.store.day_start(since, let_go, tern_core::store::now()).map_err(text)
}

/// The older conversations the morning screen folds into one block, to look through one at a time.
#[tauri::command]
pub async fn older_need(state: State<'_, AppState>, let_go: i64) -> Reply<Vec<ThreadRow>> {
    state.store.older_rows(let_go, tern_core::store::now()).map_err(text)
}

/// When the mail from others since `since` arrived, for the tide report.
#[tauri::command]
pub async fn arrivals(state: State<'_, AppState>, since: i64) -> Reply<Vec<i64>> {
    state.store.arrivals(since).map_err(text)
}

/// The senders who wrote most since `since` ("Who fills your inbox").
#[tauri::command]
pub async fn senders(state: State<'_, AppState>, since: i64) -> Reply<Vec<tern_core::SenderVolume>> {
    state.store.senders(since, 40).map_err(text)
}

// MARK: AI (package 10)

// Every AI command but the key's own runs only on the person's ask, and the engine checks first that AI is on and
// allowed for the feature and the account (tern_core::ai::allowed): with AI off nothing is sent anywhere.

/// Runs blocking AI work (the keyring, a streamed HTTP answer) off the async runtime.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> anyhow::Result<T> + Send + 'static) -> Reply<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?.map_err(text)
}

/// Whether a key is saved for the provider.
#[tauri::command]
pub async fn ai_has_key(provider: Provider) -> Reply<bool> {
    blocking(move || Ok(providers::has_key(provider))).await
}

#[tauri::command]
pub async fn ai_set_key(provider: Provider, key: String) -> Reply<()> {
    blocking(move || providers::set_key(provider, &key)).await
}

#[tauri::command]
pub async fn ai_forget_key(provider: Provider) -> Reply<()> {
    blocking(move || providers::delete_key(provider)).await
}

/// The models to pick from: Anthropic's own list, or what the OpenAI or Google key (typed, else saved) can use.
#[tauri::command]
pub async fn ai_models(provider: Provider, key: Option<String>) -> Reply<Vec<(String, String)>> {
    blocking(move || providers::models(provider, key.as_deref())).await
}

/// Whether the key (the one typed, else the saved one) works and may use the model; the model's name if so.
#[tauri::command]
pub async fn ai_test(provider: Provider, key: Option<String>, model: String) -> Reply<String> {
    blocking(move || providers::test(provider, key.as_deref(), &model)).await
}

/// The summary kept for the conversation as it is now, if any. Sends nothing.
#[tauri::command]
pub async fn ai_cached_summary(state: State<'_, AppState>, id: i64) -> Reply<Option<ai::Summary>> {
    ai::cached_summary(&state.store, id).map_err(text)
}

/// Summarizes the conversation of message `id`; the words stream through `on_text` as they come.
#[tauri::command]
pub async fn ai_summarize(
    state: State<'_, AppState>,
    id: i64,
    fresh: bool,
    on_text: tauri::ipc::Channel<String>,
) -> Reply<ai::Summary> {
    let store = state.store.clone();
    blocking(move || {
        ai::summarize(&store, &providers::Router, id, fresh, &mut |t| drop(on_text.send(t.to_string())))
    })
    .await
}

/// Translates message `id` into `to` (idea 122); the words stream through `on_text`.
#[tauri::command]
pub async fn ai_translate(
    state: State<'_, AppState>,
    id: i64,
    to: String,
    on_text: tauri::ipc::Channel<String>,
) -> Reply<ai::Translation> {
    let store = state.store.clone();
    blocking(move || {
        ai::translate(&store, &providers::Router, id, &to, &mut |t| drop(on_text.send(t.to_string())))
    })
    .await
}

/// Answers a question about the conversation of message `id` (the companion's Ask), with the chat so far.
#[tauri::command]
pub async fn ai_ask(
    state: State<'_, AppState>,
    id: i64,
    question: String,
    earlier: Vec<(String, String)>,
    on_text: tauri::ipc::Channel<String>,
) -> Reply<ai::Answer> {
    let store = state.store.clone();
    blocking(move || {
        ai::ask_about(&store, &providers::Router, id, &question, &earlier, &mut |t| {
            drop(on_text.send(t.to_string()))
        })
    })
    .await
}

/// The tide's Summarise: a few lines on what came in since `since`, from the accounts the AI may read.
#[tauri::command]
pub async fn ai_overnight(
    state: State<'_, AppState>,
    since: i64,
    on_text: tauri::ipc::Channel<String>,
) -> Reply<ai::Overnight> {
    let store = state.store.clone();
    blocking(move || {
        ai::overnight(&store, &providers::Router, since, &mut |t| drop(on_text.send(t.to_string())))
    })
    .await
}

/// Ask your mail: a question over all the mail the AI may read, answered from what this computer's search finds.
#[tauri::command]
pub async fn ai_ask_mail(
    state: State<'_, AppState>,
    question: String,
    earlier: Vec<(String, String)>,
    on_text: tauri::ipc::Channel<String>,
) -> Reply<ai::Answer> {
    let store = state.store.clone();
    blocking(move || {
        ai::ask_mail(&store, &providers::Router, &question, &earlier, &mut |t| {
            drop(on_text.send(t.to_string()))
        })
    })
    .await
}

/// Checks Paper trail candidates with AI to filter out statements, credit offers and reminders.
#[tauri::command]
pub async fn ai_check_papers(
    state: State<'_, AppState>,
    candidates: Vec<ai::PaperCandidate>,
) -> Reply<ai::PaperCheck> {
    let store = state.store.clone();
    blocking(move || ai::check_papers(&store, &providers::Router, &candidates)).await
}

/// A task the AI proposes from the conversation of message `id`, for the task box; nothing is created.
#[tauri::command]
pub async fn ai_task(state: State<'_, AppState>, id: i64) -> Reply<ai::TaskSuggestion> {
    let store = state.store.clone();
    blocking(move || ai::suggest_task(&store, &providers::Router, id, &mut |_| {})).await
}

/// Three replies the person could send to the conversation of message `id`.
#[tauri::command]
pub async fn ai_replies(
    state: State<'_, AppState>,
    id: i64,
    fresh: bool,
    on_text: tauri::ipc::Channel<String>,
) -> Reply<Vec<ai::Suggestion>> {
    let store = state.store.clone();
    blocking(move || {
        ai::replies(&store, &providers::Router, id, fresh, &mut |t| drop(on_text.send(t.to_string())))
    })
    .await
}

/// What Write with AI wrote, for compose to show; compose decides whether it goes in.
#[tauri::command]
pub async fn ai_write(
    state: State<'_, AppState>,
    input: ai::WriteInput,
    on_text: tauri::ipc::Channel<String>,
) -> Reply<ai::Written> {
    let store = state.store.clone();
    blocking(move || {
        ai::write(&store, &providers::Router, &input, &mut |t| drop(on_text.send(t.to_string())))
    })
    .await
}

/// What Settings → AI shows of use: tokens spent today (UTC) and the answers kept, by kind.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStats {
    tokens_today: i64,
    kept: HashMap<String, i64>,
}

#[tauri::command]
pub async fn ai_stats(state: State<'_, AppState>) -> Reply<AiStats> {
    let today = tern_core::store::now().div_euclid(86_400);
    Ok(AiStats {
        tokens_today: state.store.ai_tokens(today).map_err(text)?,
        kept: state.store.ai_kept().map_err(text)?,
    })
}

#[tauri::command]
pub async fn ai_clear_cache(state: State<'_, AppState>) -> Reply<usize> {
    state.store.ai_clear_cache().map_err(text)
}

#[tauri::command]
pub async fn ai_style(state: State<'_, AppState>, account_id: i64) -> Reply<Option<AiStyle>> {
    state.store.ai_style(account_id).map_err(text)
}

/// Learns the account's style note from its sent mail. Only on the person's ask (Settings → AI).
#[tauri::command]
pub async fn ai_learn_style(state: State<'_, AppState>, account_id: i64) -> Reply<ai::Learned> {
    let store = state.store.clone();
    blocking(move || ai::learn_style(&store, &providers::Router, account_id)).await
}

/// The person's own edit of the note. Saving nothing removes it.
#[tauri::command]
pub async fn ai_set_style(state: State<'_, AppState>, account_id: i64, note: String) -> Reply<()> {
    if note.trim().is_empty() {
        return state.store.delete_ai_style(account_id).map_err(text);
    }
    let samples = state.store.ai_style(account_id).map_err(text)?.map(|s| s.samples).unwrap_or(0);
    state.store.set_ai_style(account_id, note.trim(), samples).map_err(text)
}

/// Puts conversations on the Read later shelf, or takes them off it.
#[tauri::command]
pub async fn read_later(app: AppHandle, state: State<'_, AppState>, ids: Vec<i64>, on: bool) -> Reply<()> {
    state.store.read_later(&ids, on, crate::desktop::now()).map_err(text)?;
    let _ = app.emit("mail-changed", ());
    Ok(())
}

// MARK: Marks (reading)

/// The marks on a conversation's messages.
#[tauri::command]
pub async fn marks(state: State<'_, AppState>, message_ids: Vec<i64>) -> Reply<Vec<Mark>> {
    state.store.marks(&message_ids).map_err(text)
}

#[tauri::command]
pub async fn add_mark(
    state: State<'_, AppState>,
    message_id: i64,
    text: String,
    note: String,
) -> Reply<Mark> {
    state.store.add_mark(message_id, text.trim(), note.trim()).map_err(self::text)
}

#[tauri::command]
pub async fn set_mark_note(state: State<'_, AppState>, id: i64, note: String) -> Reply<()> {
    state.store.set_mark_note(id, note.trim()).map_err(text)
}

#[tauri::command]
pub async fn delete_mark(state: State<'_, AppState>, id: i64) -> Reply<()> {
    state.store.delete_mark(id).map_err(text)
}
