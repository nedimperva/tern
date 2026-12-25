//! Tern's mail engine. The UI only ever reads from [`store::Store`], which answers in microseconds; the network
//! happens behind it in [`sync::run_account`], and everything a person does goes through the outbox so it shows at
//! once, can be undone for a few seconds, and survives being offline.

pub mod ai;
pub mod backup;
pub mod calendar;
pub mod certificate;
pub mod imap;
pub mod logo;
pub mod mailto;
pub mod mbox;
pub mod mime;
pub mod models;
pub mod oauth;
pub mod otp;
pub mod presets;
pub mod query;
#[cfg(test)]
mod scripted;
pub mod secrets;
pub mod smtp;
pub mod store;
pub mod sync;
pub mod todoist;
pub mod triage;
pub mod unsubscribe;

pub use models::*;
pub use store::{Store, ThreadUndo};
