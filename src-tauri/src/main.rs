#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cache;
mod calendars;
mod commands;
mod desktop;
mod diagnostics;
mod links;
mod omarchy;
mod status;
mod update;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tern_core::certificate::BadCertificate;
use tern_core::sync::SyncState;
use tern_core::{secrets, sync, Account, Store};
use tokio::sync::Notify;

/// Seconds an action waits in the outbox before it goes to the server: the undo window.
pub const UNDO_SECONDS: i64 = 5;

pub struct AppState {
    pub store: Arc<Store>,
    /// One per account: notify to make its sync worker look at the outbox now.
    pub wakers: Mutex<HashMap<i64, Arc<Notify>>>,
    /// The last `SyncState` each account's worker reported, for a window that asks after the event went out.
    pub states: Arc<Mutex<HashMap<i64, SyncReport>>>,
    /// Every account's sync worker waits while this is true (Pause sync). Not kept across restarts, so a
    /// forgotten pause can't stop mail for good.
    pub pause: tokio::sync::watch::Sender<bool>,
    /// Sync changed the store: `watch_changes` tells the window, at most every 100 ms.
    pub changed: Arc<Notify>,
    /// Tern's copies of files being attached, beside the database they belong to: a dev build or another store
    /// tidying the installed Tern's folder would delete files its drafts still need.
    pub attachments: std::path::PathBuf,
}

/// How long changes gather before the window hears of them: a backfill writes many batches a second, and one read
/// of what changed in that time is enough.
const CHANGE_GATHER: std::time::Duration = std::time::Duration::from_millis(100);

/// Tells the window what sync changed (package 17 B): "mail-changed" names the conversations written since the last
/// time, so the list patches those rows; a deletion, a big batch or a change outside messages sends none, and the
/// window reads its list again. New-mail notifications and the tray count follow each one.
fn watch_changes(app: &AppHandle, store: Arc<Store>, changed: Arc<Notify>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            changed.notified().await;
            tokio::time::sleep(CHANGE_GATHER).await;
            let s = store.clone();
            let changes = match tauri::async_runtime::spawn_blocking(move || s.take_changes()).await {
                Ok(Ok(c)) => c,
                _ => tern_core::store::Changes { threads: None },
            };
            let _ = app.emit("mail-changed", changes);
            desktop::mail_changed(&app);
        }
    });
}

/// `PRAGMA optimize` once a week while Tern runs, looked at every hour (it also runs at quit).
fn watch_optimize(store: Arc<Store>) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
            let s = store.clone();
            let ran = tauri::async_runtime::spawn_blocking(move || s.optimize_if_due(desktop::now())).await;
            if let Ok(Err(e)) = ran {
                log::warn!("optimize: {e:#}");
            }
        }
    });
}

/// Tidies the copies of attached files at start, then every six hours.
fn watch_attachments(store: Arc<Store>, dir: std::path::PathBuf) {
    tauri::async_runtime::spawn(async move {
        loop {
            let (s, d) = (store.clone(), dir.clone());
            let _ = tauri::async_runtime::spawn_blocking(move || cache::tidy_attachments(&s, &d)).await;
            tokio::time::sleep(std::time::Duration::from_secs(6 * 3600)).await;
        }
    });
}

/// Where an account's sync stands, with the certificate behind `SyncState::Certificate`.
#[derive(Clone, serde::Serialize)]
pub struct SyncReport {
    pub state: SyncState,
    pub certificate: Option<BadCertificate>,
}

/// What the "sync-state" event carries.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct StateEvent {
    account_id: i64,
    #[serde(flatten)]
    report: SyncReport,
}

impl AppState {
    pub fn wake(&self, account_id: i64) {
        if let Some(waker) = self.wakers.lock().unwrap_or_else(|e| e.into_inner()).get(&account_id) {
            waker.notify_one();
        }
    }

    /// Every account looks now: the window got focus, so the person is about to look at their mail.
    pub fn wake_all(&self) {
        for waker in self.wakers.lock().unwrap_or_else(|e| e.into_inner()).values() {
            waker.notify_one();
        }
    }
}

/// The Google client baked in at build time (see build.rs), or None: then Gmail takes an app password.
pub fn google() -> Option<tern_core::oauth::Provider> {
    google_for(tern_core::oauth::GOOGLE_MAIL_SCOPES)
}

/// The same client, asking for something else: mail and calendars are allowed one at a time.
pub fn google_for(scopes: &[&str]) -> Option<tern_core::oauth::Provider> {
    let id = option_env!("TERN_GOOGLE_CLIENT_ID")?;
    let secret = option_env!("TERN_GOOGLE_CLIENT_SECRET").filter(|s| !s.is_empty());
    Some(tern_core::oauth::Provider::google(id, secret, scopes))
}

/// How the account signs in, read from the keychain at each connect.
pub fn login(account: &Account) -> secrets::Login {
    secrets::Login::keychain(&account.config.email, google())
}

/// Starts the account's sync worker, which runs for the life of the app.
pub fn start_account(app: &AppHandle, state: &AppState, account: Account) {
    let email = &account.config.email;
    if secrets::password(email).is_err() && secrets::tokens(email).is_err() {
        log::error!("account {}: no saved password or Google sign-in", account.id);
        let refused = SyncReport { state: SyncState::AuthFailed, certificate: None };
        state.states.lock().unwrap_or_else(|e| e.into_inner()).insert(account.id, refused);
        return;
    }
    let password = login(&account);
    let wake = Arc::new(Notify::new());
    state.wakers.lock().unwrap_or_else(|e| e.into_inner()).insert(account.id, wake.clone());
    let changed = state.changed.clone();
    let on_change: Arc<dyn Fn() + Send + Sync> = Arc::new(move || changed.notify_one());
    let (handle, states, account_id) = (app.clone(), state.states.clone(), account.id);
    let on_state: Arc<dyn Fn(SyncState, Option<BadCertificate>) + Send + Sync> =
        Arc::new(move |state, certificate| {
            let report = SyncReport { state, certificate };
            states.lock().unwrap_or_else(|e| e.into_inner()).insert(account_id, report.clone());
            let _ = handle.emit("sync-state", StateEvent { account_id, report });
        });
    tauri::async_runtime::spawn(sync::run_account(
        state.store.clone(),
        account,
        password,
        wake,
        state.pause.subscribe(),
        on_change,
        on_state,
    ));
}

fn main() {
    // For a status bar: print and leave, before the single-instance check would wake the running Tern.
    if std::env::args().any(|a| a == status::ARG) {
        return status::print();
    }
    // WebKitGTK's hardware DMA-BUF path leaves the window blank or crashes on some Wayland setups (NVIDIA among
    // them). On WebKitGTK 2.52+, WEBKIT_DISABLE_DMABUF_RENDERER=1 empties the buffer transport set and leaves
    // AcceleratedBackingStore null, causing SIGSEGV on compositing entry / view transitions (WebKit #324730);
    // WEBKIT_DMABUF_RENDERER_FORCE_SHM=1 avoids hardware DMA-BUF while keeping shared-memory backing valid.
    // Set before any thread starts; someone who sets either variable themselves keeps their choice.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WAYLAND_DISPLAY").is_some()
        && std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
        && std::env::var_os("WEBKIT_DMABUF_RENDERER_FORCE_SHM").is_none()
    {
        std::env::set_var("WEBKIT_DMABUF_RENDERER_FORCE_SHM", "1");
    }
    tauri::Builder::default()
        // First, so a second start hands over its link (or just brings the window back) and exits.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            desktop::show(app);
            if argv.iter().any(|a| a == desktop::COMPOSE) {
                let _ = app.emit("compose", ());
            }
            desktop::open_emls(app, desktop::eml_paths(&argv), false);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![desktop::HIDDEN]),
        ))
        .plugin(tauri_plugin_opener::init())
        .plugin(links::plugin())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(desktop::Desktop::new())
        .manage(update::Updates::default())
        .manage(commands::Offered::default())
        .manage(commands::Locked::default())
        .manage(calendars::Reading::default())
        .setup(|app| {
            // First, so everything after it is in the log file too.
            diagnostics::start_logging(&diagnostics::log_dir(app.handle()));
            // Debug builds (`tauri dev`) keep their own store in `dev/`: a newer schema migrates the database
            // forward only, and the installed Tern could not open its mail afterwards. TERN_DB opens another store,
            // such as one from `gen_mailbox`.
            let dir = app.path().app_data_dir()?;
            let dir = if cfg!(debug_assertions) { dir.join("dev") } else { dir };
            std::fs::create_dir_all(&dir)?;
            let db = std::env::var_os("TERN_DB").map(std::path::PathBuf::from).unwrap_or(dir.join("mail.db"));
            log::info!("mail database: {}", db.display());
            let state = AppState {
                store: Arc::new(Store::open(&db)?),
                wakers: Default::default(),
                states: Default::default(),
                pause: tokio::sync::watch::channel(false).0,
                changed: Default::default(),
                attachments: db.parent().unwrap_or(&dir).join("attachments"),
            };
            watch_changes(app.handle(), state.store.clone(), state.changed.clone());
            watch_optimize(state.store.clone());
            watch_attachments(state.store.clone(), state.attachments.clone());
            // Sends scheduled for a time that passed while Tern was closed wait to be confirmed.
            let held = state.store.hold_overdue(desktop::now())?;
            if held > 0 {
                log::info!("{held} scheduled send(s) came due while Tern was closed; holding them");
            }
            let accounts = state.store.accounts()?;
            // Manage AppState before showing the window, building the tray, or starting workers so window focus
            // events, tray clicks, and IPC calls can never race against missing state.
            app.manage(state);
            {
                let state = app.state::<AppState>();
                for account in accounts {
                    start_account(app.handle(), &state, account);
                }
            }
            use tauri_plugin_deep_link::DeepLinkExt;
            let links = app.deep_link().get_current().ok().flatten().unwrap_or_default();
            let mut links: Vec<String> = links.iter().map(|u| u.to_string()).collect();
            // The launcher's Compose action: a new message, as an empty mailto: link would open.
            if std::env::args().any(|a| a == desktop::COMPOSE) {
                links.push("mailto:".into());
            }
            desktop::started_with(app.handle(), &links);
            desktop::open_emls(app.handle(), desktop::eml_paths(&std::env::args().collect::<Vec<_>>()), true);
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                desktop::open_links(&handle, &event.urls().iter().map(|u| u.to_string()).collect::<Vec<_>>())
            });
            // Tern's own title bar is for Windows. On Linux the window manager frames the window, as before it
            // (Hyprland draws no frame at all), and the UI leaves the bar out.
            #[cfg(target_os = "linux")]
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_decorations(true);
            }
            // The window starts hidden (tauri.conf.json) so a login start can stay in the tray.
            if !std::env::args().any(|a| a == desktop::HIDDEN) {
                desktop::show(app.handle());
            }
            if let Err(e) = desktop::tray(app.handle()) {
                log::warn!("no tray: {e}");
            }
            if held > 0 {
                desktop::notify_held(app.handle(), held);
            }
            // Sets the mark that later mail is measured against.
            desktop::mail_changed(app.handle());
            desktop::watch_snoozes(app.handle());
            calendars::watch(app.handle());
            update::watch(app.handle());
            omarchy::watch(app.handle());
            let handle = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || cache::tidy(&handle));
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Focused(true) => {
                if let Some(state) = window.try_state::<AppState>() {
                    state.wake_all();
                    calendars::look(window.app_handle());
                }
            }
            WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) => {
                commands::files_dropped(window, paths, *position)
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::accounts,
            commands::set_account_name,
            commands::set_account_label,
            commands::set_account_aliases,
            commands::folders,
            commands::preset,
            commands::add_account,
            commands::set_password,
            commands::remove_account,
            commands::received_cache_size,
            commands::message_source,
            commands::add_image,
            commands::export_settings,
            commands::import_settings,
            commands::unlock_settings,
            commands::restore_secrets,
            commands::forget_backup,
            commands::backup_data,
            commands::restore_data,
            commands::mark_all_read,
            commands::clear_received_cache,
            commands::google_available,
            commands::google_sign_in,
            commands::list_messages,
            commands::thread,
            commands::sender_logo,
            commands::day_start,
            commands::older_need,
            commands::ai_has_key,
            commands::ai_set_key,
            commands::ai_forget_key,
            commands::ai_models,
            commands::ai_test,
            commands::ai_cached_summary,
            commands::ai_summarize,
            commands::ai_translate,
            commands::ai_replies,
            commands::ai_ask,
            commands::ai_write,
            commands::ai_clear_cache,
            commands::ai_stats,
            commands::ai_style,
            commands::ai_learn_style,
            commands::ai_set_style,
            commands::read_later,
            commands::marks,
            commands::add_mark,
            commands::set_mark_note,
            commands::delete_mark,
            commands::search,
            commands::search_best,
            commands::search_count,
            commands::conversations_of,
            commands::message_rows,
            commands::search_server,
            commands::apply,
            commands::undo,
            commands::send,
            commands::problems,
            commands::retry_problem,
            commands::discard_problem,
            commands::waiting,
            commands::discard_waiting,
            commands::network_back,
            commands::sync_states,
            commands::sync_progress,
            commands::check_folder,
            commands::list_threads,
            commands::threads_in,
            commands::apply_conversations,
            commands::label_conversations,
            commands::settings,
            commands::set_setting,
            commands::mute,
            commands::reply_init,
            commands::save_draft,
            commands::draft,
            commands::draft_for_message,
            commands::discard_draft,
            commands::undo_discard,
            commands::problem_to_draft,
            commands::add_attachments,
            commands::pick_files,
            commands::open_attachment,
            commands::inline_images,
            commands::save_attachment,
            commands::save_eml,
            commands::export_mbox,
            commands::export_stop,
            commands::import_mbox,
            commands::sync_now,
            commands::contacts,
            commands::contact_card,
            commands::person,
            commands::set_person_note,
            commands::person_files,
            commands::all_files,
            commands::paper_candidates,
            commands::waiting_candidates,
            commands::set_follow_up,
            commands::ahead_candidates,
            commands::read_invite,
            commands::open_invite,
            commands::invite_answers,
            commands::set_invite_answer,
            commands::rules,
            commands::try_rule,
            commands::add_rule,
            commands::remove_rule,
            commands::save_text,
            commands::open_eml,
            commands::import_eml,
            commands::open_window,
            commands::reply_in_main,
            calendars::calendar_accounts,
            calendars::calendar_events,
            calendars::calendar_connect,
            calendars::calendar_forget,
            calendars::calendar_show,
            calendars::calendar_read,
            commands::todoist_connected,
            commands::todoist_connect,
            commands::todoist_projects,
            commands::todoist_forget,
            commands::queue_task,
            commands::ai_task,
            commands::ai_overnight,
            commands::ai_ask_mail,
            commands::ai_check_papers,
            commands::tasks_of,
            commands::task_done,
            commands::check_tasks,
            commands::muted,
            commands::muted_conversations,
            commands::split_conversation,
            commands::join_conversations,
            commands::undo_thread_moves,
            commands::reading_minutes,
            commands::take_mailto,
            commands::quit,
            commands::set_sync_paused,
            commands::about,
            commands::open_logs,
            omarchy::omarchy_theme,
            commands::arrivals,
            commands::senders,
            commands::send_now,
            commands::update_ready,
            commands::restart_to_update,
            commands::look_for_update,
            commands::autostart,
            commands::set_autostart,
            commands::default_mail_app,
            commands::make_default_mail_app,
            commands::set_split,
            commands::sender_of,
            commands::set_sender,
            commands::sender_choices,
            commands::new_people,
            commands::put_away,
            commands::unsubscribe,
            commands::split_unread,
            commands::snooze,
            commands::unsnooze,
            commands::parse_when,
            commands::attachment_preview,
            commands::outgoing_preview,
            commands::attachment_bytes,
            commands::snippets,
            commands::save_snippet,
            commands::delete_snippet,
            commands::snippet_used,
            commands::signatures,
            commands::save_signature,
            commands::set_signature_default,
            commands::delete_signature,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Tern")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                crate::status::clear();
                if let Some(state) = app.try_state::<AppState>() {
                    if let Err(e) = state.store.tidy_on_exit() {
                        log::warn!("tidying the database on exit: {e:#}");
                    }
                }
            }
        });
}
