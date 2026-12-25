//! Google Calendar (package 09), read only: signing in for it, reading the ticked calendars every ten minutes while
//! Tern runs, and the commands of Settings → Calendars. The window only ever reads what is in the store; it hears of
//! changes by "calendars-changed".

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, State};
use tern_core::calendar::{self, CalendarAccount, ShownEvent};
use tern_core::secrets::{self, Login};
use tern_core::Store;

use crate::AppState;

/// How often the calendars are read again. Coming up, and pressing "Read again" in Settings, ask at once.
const EVERY: Duration = Duration::from_secs(10 * 60);
/// Looking at a screen that shows them reads them again when they are older than this, in seconds.
const STALE: i64 = 60;

type Reply<T> = Result<T, String>;

/// One reading at a time: two at once would refresh the same Google token twice.
#[derive(Default)]
pub struct Reading {
    one: tokio::sync::Mutex<()>,
    /// When the last one began, whatever came of it, so coming back to the window over and over asks once.
    tried: AtomicI64,
}

fn text(e: anyhow::Error) -> String {
    format!("{e:#}")
}

fn provider() -> Option<tern_core::oauth::Provider> {
    crate::google_for(calendar::SCOPES)
}

/// Reads every connected account's calendars, those read less than `stale` seconds ago left out, and tells the window
/// if anything changed. Returns what went wrong, if everything else did not.
async fn read_all(app: &AppHandle, stale: i64) -> anyhow::Result<()> {
    // A build without a Google client cannot refresh a sign-in; what another build read stays as it is.
    let Some(google_client) = provider() else { return Ok(()) };
    let store = app.state::<AppState>().store.clone();
    let reading = app.state::<Reading>();
    let _one = reading.one.lock().await;
    reading.tried.store(tern_core::store::now(), Ordering::Relaxed);
    let google = calendar::Google::default();
    let (mut changed, mut failed) = (false, None);
    for account in store.calendar_accounts()? {
        if account.problem.is_none() && account.read_at.is_some_and(|at| at + stale > tern_core::store::now())
        {
            continue;
        }
        let login = Login::keychain(&calendar::keyring_name(&account.email), Some(google_client.clone()));
        match calendar::refresh(&store, &google, &account.email, &login).await {
            Ok(new) => changed |= new,
            Err(e) => {
                // Not whose: addresses stay out of the log.
                log::warn!("calendars: {e:#}");
                changed = true;
                failed = Some(e);
            }
        }
    }
    if changed {
        let _ = app.emit("calendars-changed", ());
    }
    failed.map_or(Ok(()), Err)
}

/// Reads the calendars at start and every ten minutes. Pause sync pauses this too.
pub fn watch(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            if !*app.state::<AppState>().pause.borrow() {
                let _ = read_all(&app, 0).await;
            }
            tokio::time::sleep(EVERY).await;
        }
    });
}

/// The window got focus: the calendars are read if the last time is long ago, as after the computer slept.
pub fn look(app: &AppHandle) {
    let every = EVERY.as_secs() as i64;
    let paused = app.try_state::<AppState>().is_none_or(|s| *s.pause.borrow());
    if paused || app.state::<Reading>().tried.load(Ordering::Relaxed) + every > tern_core::store::now() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = read_all(&app, every).await;
    });
}

#[tauri::command]
pub async fn calendar_accounts(state: State<'_, AppState>) -> Reply<Vec<CalendarAccount>> {
    state.store.calendar_accounts().map_err(text)
}

/// What is on the ticked calendars from `since` on.
#[tauri::command]
pub async fn calendar_events(state: State<'_, AppState>, since: i64) -> Reply<Vec<ShownEvent>> {
    state.store.calendar_events(since).map_err(text)
}

/// Signs in with Google in the browser, for calendars only, and reads them. `hint` is the address expected.
#[tauri::command]
pub async fn calendar_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    hint: Option<String>,
) -> Reply<Vec<CalendarAccount>> {
    use tauri_plugin_opener::OpenerExt;
    let google = provider().ok_or("This build of Tern has no Google sign-in")?;
    let open = |url: &str| app.opener().open_url(url, None::<&str>).map_err(anyhow::Error::from);
    let tokens = tern_core::oauth::sign_in(&google, hint.as_deref(), open, Duration::from_secs(5 * 60))
        .await
        .map_err(text)?;
    let email = tokens.email.clone().ok_or("Google did not say which account signed in")?.to_lowercase();
    let name = calendar::keyring_name(&email);
    let known = state.store.calendar_accounts().map_err(text)?.iter().any(|a| a.email == email);
    {
        let reading = app.state::<Reading>();
        let _one = reading.one.lock().await;
        secrets::set_tokens(&name, &tokens).map_err(text)?;
        // Here even if the first reading fails: the sign-in is good, and trying again needs no browser.
        state.store.keep_account(&email).map_err(text)?;
        let login = Login::keychain(&name, Some(google));
        let read = calendar::refresh(&state.store, &calendar::Google::default(), &email, &login).await;
        if let Err(e) = read {
            log::warn!("calendars: {e:#}");
            // Except when a box was left unticked on Google's page: nothing came of it, so nothing stays.
            if !known && e.downcast_ref() == Some(&calendar::Refused::NotAllowed) {
                let _ = secrets::delete_tokens(&name);
                state.store.forget_calendars(&email).map_err(text)?;
                return Err(text(e));
            }
        }
    }
    let _ = app.emit("calendars-changed", ());
    state.store.calendar_accounts().map_err(text)
}

/// Forgets an account's calendars and Tern's sign-in for them. Google's side stays: taking the permission back there
/// would also end the mail's sign-in, which is the same app to Google.
#[tauri::command]
pub async fn calendar_forget(app: AppHandle, state: State<'_, AppState>, email: String) -> Reply<()> {
    let reading = app.state::<Reading>();
    let _one = reading.one.lock().await;
    let _ = secrets::delete_tokens(&calendar::keyring_name(&email));
    state.store.forget_calendars(&email).map_err(text)?;
    let _ = app.emit("calendars-changed", ());
    Ok(())
}

/// Ticks or unticks a calendar. One just ticked is read at once.
#[tauri::command]
pub async fn calendar_show(
    app: AppHandle,
    state: State<'_, AppState>,
    email: String,
    id: String,
    shown: bool,
) -> Reply<()> {
    let store: Arc<Store> = state.store.clone();
    store.show_calendar(&email, &id, shown).map_err(text)?;
    let _ = app.emit("calendars-changed", ());
    if shown {
        read_all(&app, 0).await.map_err(text)?;
    }
    Ok(())
}

/// Reads the calendars again: at once when the person asks (`now`), else only if they are a minute old.
#[tauri::command]
pub async fn calendar_read(app: AppHandle, now: bool) -> Reply<()> {
    read_all(&app, if now { 0 } else { STALE }).await.map_err(text)
}
