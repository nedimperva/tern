//! A settings backup (Settings → Backup). The window writes the settings part, with what the person picked of it;
//! the parts kept in the database rather than in settings (`Data`) come from the store by address. Secrets are
//! added here and only when the person ticks them: accounts with their passwords or Google sign-ins, the AI keys
//! and the Todoist token. They never pass through the window, and a file that holds any is sealed with a passphrase
//! the person chooses: PBKDF2-HMAC-SHA256 for the key, ChaCha20-Poly1305 for the contents. Both come from `ring`,
//! which is here for TLS already.

use anyhow::{anyhow, bail, Result};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, CHACHA20_POLY1305, NONCE_LEN};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use std::num::NonZeroU32;

use crate::ai::Provider;
use crate::models::AccountConfig;
use crate::oauth::Tokens;

/// OWASP's 2023 figure for PBKDF2-HMAC-SHA256: about half a second on a laptop, once per export or import.
const ROUNDS: u32 = 600_000;
const SALT_LEN: usize = 16;
/// Said when the passphrase is wrong, or the file was changed after it was sealed: the two look the same.
pub const WRONG: &str = "That passphrase doesn't open this file.";

/// One account as the backup carries it: how to reach it and what it signs in with.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountBackup {
    pub config: AccountConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<Tokens>,
}

/// One AI provider's key, as Settings → AI saved it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiKey {
    pub provider: Provider,
    pub key: String,
}

/// What the sealed part holds: the window's settings file as it wrote it, and the secrets the person ticked.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Contents {
    pub settings: serde_json::Value,
    #[serde(default)]
    pub accounts: Vec<AccountBackup>,
    #[serde(default)]
    pub ai_keys: Vec<AiKey>,
    /// The Todoist API token (keyring entry `todoist::KEY`). Files from before 2.3 have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub todoist: Option<String>,
}

/// The secrets the person ticked for a backup, one by one: which accounts, by address, and whose AI keys.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SecretPicks {
    pub accounts: Vec<String>,
    pub ai_keys: Vec<Provider>,
    pub todoist: bool,
}

impl SecretPicks {
    pub fn account(&self, email: &str) -> bool {
        self.accounts.iter().any(|a| a.eq_ignore_ascii_case(email))
    }
}

/// Which kinds of secrets to take out of a backup.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SecretParts {
    pub accounts: bool,
    pub ai_keys: bool,
    pub todoist: bool,
}

impl SecretParts {
    pub fn any(&self) -> bool {
        self.accounts || self.ai_keys || self.todoist
    }
}

/// What the person set up that lives in the database, not in settings: where senders' mail goes, their notes on
/// people and each account's writing style. Accounts are named by address, never by id, which differs from one
/// computer to the next. Not secret, so it goes in a plain file too.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Data {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub senders: Option<Vec<SenderEntry>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<Vec<PersonNote>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub styles: Option<Vec<StyleNote>>,
}

/// A sender (an address, or `@domain`) the person sent to Important or Other, or blocked, in one account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SenderEntry {
    pub account: String,
    pub addr: String,
    pub state: String,
}

/// The person's own note on someone (the companion).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonNote {
    pub email: String,
    pub body: String,
}

/// An account's writing style note (Settings → Writing style).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleNote {
    pub account: String,
    pub note: String,
    #[serde(default)]
    pub samples: i64,
}

/// What restoring `Data` added. What is here already keeps what it has; `missing` are accounts the file names
/// that aren't in Tern here, whose parts were left out.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataRestored {
    pub senders: usize,
    pub notes: usize,
    pub styles: usize,
    pub missing: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct Sealed {
    kdf: String,
    rounds: u32,
    salt: String,
    nonce: String,
    data: String,
}

/// The file on disk. `tern` and `version` match the plain settings file so either is recognised as Tern's.
#[derive(Serialize, Deserialize)]
struct File {
    tern: String,
    version: u32,
    sealed: Sealed,
}

fn key(passphrase: &str, salt: &[u8], rounds: u32) -> Result<LessSafeKey> {
    if rounds > 5_000_000 {
        bail!("That file isn't Tern settings.");
    }
    let rounds = NonZeroU32::new(rounds).ok_or_else(|| anyhow!("That file isn't Tern settings."))?;
    let mut bytes = [0u8; 32];
    ring::pbkdf2::derive(ring::pbkdf2::PBKDF2_HMAC_SHA256, rounds, salt, passphrase.as_bytes(), &mut bytes);
    let key = UnboundKey::new(&CHACHA20_POLY1305, &bytes).map_err(|_| anyhow!("key"))?;
    Ok(LessSafeKey::new(key))
}

/// The backup as the text of a file, readable only with `passphrase`.
pub fn seal(contents: &Contents, passphrase: &str) -> Result<String> {
    if passphrase.chars().count() < 8 {
        bail!("Choose a passphrase of at least 8 characters.");
    }
    let random = SystemRandom::new();
    let mut salt = [0u8; SALT_LEN];
    let mut nonce = [0u8; NONCE_LEN];
    random.fill(&mut salt).map_err(|_| anyhow!("No randomness from the system"))?;
    random.fill(&mut nonce).map_err(|_| anyhow!("No randomness from the system"))?;
    let mut data = serde_json::to_vec(contents)?;
    key(passphrase, &salt, ROUNDS)?
        .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::empty(), &mut data)
        .map_err(|_| anyhow!("Could not seal the file"))?;
    let file = File {
        tern: "settings".into(),
        version: 1,
        sealed: Sealed {
            kdf: "pbkdf2-sha256".into(),
            rounds: ROUNDS,
            salt: STANDARD.encode(salt),
            nonce: STANDARD.encode(nonce),
            data: STANDARD.encode(data),
        },
    };
    Ok(serde_json::to_string_pretty(&file)?)
}

/// The file is a sealed backup (it needs a passphrase), not plain settings.
pub fn is_sealed(text: &str) -> bool {
    serde_json::from_str::<File>(text).is_ok()
}

/// What a sealed backup holds, or why it can't be read.
pub fn open(text: &str, passphrase: &str) -> Result<Contents> {
    let file: File = serde_json::from_str(text).map_err(|_| anyhow!("That file isn't Tern settings."))?;
    if file.tern != "settings" || file.sealed.kdf != "pbkdf2-sha256" {
        bail!("That file isn't Tern settings.");
    }
    if file.version != 1 {
        bail!("That file comes from a newer Tern. Update Tern, then import it.");
    }
    let decode = |s: &str| STANDARD.decode(s).map_err(|_| anyhow!("That file isn't Tern settings."));
    let salt = decode(&file.sealed.salt)?;
    let nonce: [u8; NONCE_LEN] =
        decode(&file.sealed.nonce)?.try_into().map_err(|_| anyhow!("That file isn't Tern settings."))?;
    let mut data = decode(&file.sealed.data)?;
    let plain = key(passphrase, &salt, file.sealed.rounds)?
        .open_in_place(Nonce::assume_unique_for_key(nonce), Aad::empty(), &mut data)
        .map_err(|_| anyhow!(WRONG))?;
    serde_json::from_slice(plain).map_err(|_| anyhow!("That file isn't Tern settings."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{Auth, Security};

    fn contents() -> Contents {
        Contents {
            settings: serde_json::json!({ "tern": "settings", "version": 1, "settings": { "theme": "dark" } }),
            accounts: vec![AccountBackup {
                config: AccountConfig {
                    email: "ada@example.com".into(),
                    display_name: "Ada".into(),
                    username: "ada".into(),
                    imap_host: "imap.example.com".into(),
                    imap_port: 993,
                    imap_security: Security::Tls,
                    smtp_host: "smtp.example.com".into(),
                    smtp_port: 587,
                    smtp_security: Security::Starttls,
                    auth: Auth::Password,
                    label: String::new(),
                    aliases: Vec::new(),
                },
                password: Some("hunter2 and more".into()),
                tokens: None,
            }],
            ai_keys: vec![AiKey { provider: Provider::Openai, key: "sk-test-key".into() }],
            todoist: Some("todoist-test-token".into()),
        }
    }

    #[test]
    fn a_sealed_backup_opens_with_its_passphrase_only() {
        let text = seal(&contents(), "correct horse").unwrap();
        assert!(is_sealed(&text));
        assert!(!text.contains("hunter2"), "the password is in the file as written");
        assert!(!text.contains("ada@example.com"), "the address is in the file as written");
        assert!(!text.contains("sk-test-key"), "the AI key is in the file as written");
        assert!(!text.contains("todoist-test-token"), "the Todoist token is in the file as written");
        let back = open(&text, "correct horse").unwrap();
        assert_eq!(back.accounts.len(), 1);
        assert_eq!(back.accounts[0].config.email, "ada@example.com");
        assert_eq!(back.accounts[0].config.smtp_security, Security::Starttls);
        assert_eq!(back.accounts[0].password.as_deref(), Some("hunter2 and more"));
        assert_eq!(back.ai_keys[0].provider, Provider::Openai);
        assert_eq!(back.ai_keys[0].key, "sk-test-key");
        assert_eq!(back.todoist.as_deref(), Some("todoist-test-token"));
        assert_eq!(back.settings, contents().settings);
        assert_eq!(open(&text, "correct horsE").unwrap_err().to_string(), WRONG);
    }

    #[test]
    fn only_the_accounts_and_keys_picked_are_in() {
        let picks: SecretPicks = serde_json::from_value(
            serde_json::json!({ "accounts": ["Ada@Example.com"], "aiKeys": ["gemini"] }),
        )
        .unwrap();
        assert!(picks.account("ada@example.com"));
        assert!(!picks.account("ada@work.example"));
        assert_eq!(picks.ai_keys, [Provider::Gemini]);
        assert!(!picks.todoist);
        assert!(!SecretPicks::default().account("ada@example.com"));
    }

    #[test]
    fn a_backup_from_before_todoist_still_opens() {
        // 2.2 sealed `settings`, `accounts` and `aiKeys` only.
        let old = serde_json::json!({ "settings": {}, "accounts": [], "aiKeys": [] });
        let back: Contents = serde_json::from_value(old).unwrap();
        assert!(back.todoist.is_none() && back.accounts.is_empty());
        let none: Contents = serde_json::from_value(serde_json::json!({ "settings": {} })).unwrap();
        assert!(none.ai_keys.is_empty());
    }

    #[test]
    fn a_changed_file_does_not_open() {
        let text = seal(&contents(), "correct horse").unwrap();
        let mut file: serde_json::Value = serde_json::from_str(&text).unwrap();
        let data = file["sealed"]["data"].as_str().unwrap().to_string();
        let mut bytes = STANDARD.decode(data).unwrap();
        bytes[3] ^= 1;
        file["sealed"]["data"] = STANDARD.encode(bytes).into();
        assert_eq!(open(&file.to_string(), "correct horse").unwrap_err().to_string(), WRONG);
    }

    #[test]
    fn plain_settings_and_short_passphrases_are_told_apart() {
        assert!(!is_sealed(r#"{"tern":"settings","version":1,"settings":{}}"#));
        assert!(seal(&contents(), "short").is_err());
        assert!(open("not json", "correct horse").is_err());
    }
}
