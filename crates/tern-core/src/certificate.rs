//! A server whose certificate can't be trusted: which way, and since when. "Can't connect" sends the person looking
//! at their own network, when the server is there and only whoever runs it can put this right.

use anyhow::Error;
use rustls::CertificateError;

/// What is wrong with the certificate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Fault {
    Expired,
    /// It starts later than this computer's clock says now: nearly always the clock.
    NotYetValid,
    /// It is for other names than the server's.
    WrongName,
    /// Taken back by who issued it.
    Revoked,
    /// Self-signed, or from an issuer this computer doesn't know.
    Untrusted,
}

/// The server answered and its certificate was refused. Takes the place of the TLS error, so every path (sync, sending,
/// the sign-in check) says the same.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BadCertificate {
    pub host: String,
    pub fault: Fault,
    /// When it ran out, or when it starts (Unix seconds), where the system says.
    pub at: Option<i64>,
}

impl std::fmt::Display for BadCertificate {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let day = self
            .at
            .and_then(|at| chrono::DateTime::from_timestamp(at, 0))
            .map(|t| t.with_timezone(&chrono::Local).format(" on %-d %B %Y").to_string())
            .unwrap_or_default();
        let host = &self.host;
        match self.fault {
            Fault::Expired => {
                write!(f, "The certificate of {host} expired{day}. Whoever runs the server has to renew it")
            }
            Fault::NotYetValid => {
                write!(
                    f,
                    "The certificate of {host} is not valid yet. Check the date and time on this computer"
                )
            }
            Fault::WrongName => {
                write!(
                    f,
                    "The certificate at {host} is for another server. Check the server's name in Settings"
                )
            }
            Fault::Revoked => {
                write!(f, "The certificate of {host} was revoked. Whoever runs the server has to replace it")
            }
            Fault::Untrusted => {
                write!(f, "The certificate of {host} is from an issuer this computer does not trust")
            }
        }
    }
}

impl std::error::Error for BadCertificate {}

/// The refused certificate behind an error, if that is what it was.
pub fn bad_certificate(e: &Error) -> Option<&BadCertificate> {
    e.chain().find_map(|c| c.downcast_ref())
}

/// `e` as it was, or the certificate's trouble in its place. `host` is who was being connected to.
pub fn explain(e: Error, host: &str) -> Error {
    let Some((fault, at)) = e.chain().find_map(certificate_error).and_then(fault_of) else { return e };
    BadCertificate { host: host.to_string(), fault, at }.into()
}

/// rustls hands its error over inside an `io::Error`, whose `source` skips the error it wraps.
fn certificate_error<'a>(c: &'a (dyn std::error::Error + 'static)) -> Option<&'a CertificateError> {
    let tls = c.downcast_ref::<rustls::Error>().or_else(|| {
        let inner: &(dyn std::error::Error + 'static) = c.downcast_ref::<std::io::Error>()?.get_ref()?;
        inner.downcast_ref()
    })?;
    match tls {
        rustls::Error::InvalidCertificate(e) => Some(e),
        _ => None,
    }
}

fn fault_of(e: &CertificateError) -> Option<(Fault, Option<i64>)> {
    use CertificateError as C;
    let seconds = |t: &rustls::pki_types::UnixTime| i64::try_from(t.as_secs()).ok();
    Some(match e {
        C::Expired => (Fault::Expired, None),
        C::ExpiredContext { not_after, .. } => (Fault::Expired, seconds(not_after)),
        C::NotValidYet => (Fault::NotYetValid, None),
        C::NotValidYetContext { not_before, .. } => (Fault::NotYetValid, seconds(not_before)),
        C::NotValidForName | C::NotValidForNameContext { .. } => (Fault::WrongName, None),
        C::Revoked => (Fault::Revoked, None),
        // Everything else (no known issuer, a bad signature, the wrong purpose) comes to the same for the person.
        _ => (Fault::Untrusted, None),
    })
}

#[cfg(test)]
mod tests {
    use anyhow::Context;
    use rustls::pki_types::UnixTime;

    use super::*;

    fn refused(e: CertificateError) -> Error {
        // As tokio-rustls gives it, with the context `imap::connect_with` adds.
        let io = std::io::Error::new(std::io::ErrorKind::InvalidData, rustls::Error::InvalidCertificate(e));
        Err::<(), _>(io).context("Could not make a secure connection").unwrap_err()
    }
    fn at(seconds: u64) -> UnixTime {
        UnixTime::since_unix_epoch(std::time::Duration::from_secs(seconds))
    }

    #[test]
    fn an_expired_certificate_says_so_and_since_when() {
        let e = refused(CertificateError::ExpiredContext {
            time: at(1_798_200_000),
            not_after: at(1_798_100_000),
        });
        let e = explain(e, "mail.example.com");
        let bad = bad_certificate(&e).unwrap();
        assert_eq!((bad.fault, bad.at), (Fault::Expired, Some(1_798_100_000)));
        let said = format!("{e:#}");
        assert!(said.starts_with("The certificate of mail.example.com expired on "), "{said}");
        assert!(said.ends_with("2026. Whoever runs the server has to renew it"), "{said}");
        assert!(!crate::imap::connection_lost(&e), "the server is there; the pass must not call it offline");
    }

    #[test]
    fn the_other_faults_are_told_apart() {
        let fault = |e| bad_certificate(&explain(refused(e), "h")).unwrap().fault;
        assert_eq!(fault(CertificateError::Expired), Fault::Expired, "Windows gives no dates");
        assert_eq!(fault(CertificateError::NotValidYet), Fault::NotYetValid);
        assert_eq!(fault(CertificateError::NotValidForName), Fault::WrongName);
        assert_eq!(fault(CertificateError::UnknownIssuer), Fault::Untrusted);
        assert_eq!(fault(CertificateError::Revoked), Fault::Revoked);
    }

    #[test]
    fn other_errors_stay_as_they_were() {
        let e = Error::from(std::io::Error::from(std::io::ErrorKind::ConnectionRefused))
            .context("Could not reach h:993");
        let e = explain(e, "h");
        assert!(bad_certificate(&e).is_none() && crate::imap::connection_lost(&e));
    }
}
