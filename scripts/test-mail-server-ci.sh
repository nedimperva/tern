#!/usr/bin/env bash
# CI-only isolated test mailbox. No real accounts or external mail; use the
# same checksum-pinned local server and test CA as scripts/dev-mail-server.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
export TERN_DEVMAIL="$(mktemp -d)"
pid=
cleanup() {
  local status=$?
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  if [[ $status != 0 && -f "$TERN_DEVMAIL/server.log" ]]; then
    tail -n 80 "$TERN_DEVMAIL/server.log"
  fi
  rm -rf "$TERN_DEVMAIL"
}
trap cleanup EXIT

bash scripts/dev-mail-server.sh setup
# This mailbox exercises transport and sync, not spam filtering. Do not fetch
# mutable external spam rules on startup.
cat >>"$TERN_DEVMAIL/config.toml" <<'EOF'
[version]
spam-filter = "0"
[spam-filter]
enable = false
auto-update = false
EOF
bash scripts/dev-mail-server.sh start >"$TERN_DEVMAIL/server.log" 2>&1 &
pid=$!
export SSL_CERT_FILE="$TERN_DEVMAIL/tls/trust-bundle.pem"

# Wait for an authenticated TLS IMAP connection, not a fixed startup sleep.
ready=false
for _ in $(seq 1 30); do
  kill -0 "$pid" || exit 1
  if curl --silent --fail --max-time 2 --user "test@localhost:$(cat "$TERN_DEVMAIL/test-password")" \
    --url imaps://localhost:1993/ -X 'LIST "" "*"'; then
    ready=true
    break
  fi
  sleep 1
done
[[ "$ready" == true ]] || { echo "Local IMAP server did not become ready"; exit 1; }

# The tests expect at least two current messages, an Archive folder, and a
# message older than the body sync horizon (90 days).
bash scripts/dev-mail-server.sh seed 3
python3 - <<'PY'
import datetime
import email.utils
import imaplib
import os
import pathlib
import ssl

root = pathlib.Path(os.environ["TERN_DEVMAIL"])
old = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=365)
message = (
    "From: Seed <test@localhost>\r\n"
    "To: test@localhost\r\n"
    "Subject: Old mail fixture\r\n"
    "Message-ID: <tern-ci-old@localhost>\r\n"
    f"Date: {email.utils.format_datetime(old)}\r\n"
    "Content-Type: text/plain; charset=utf-8\r\n\r\n"
    "An old message with a non-empty snippet.\r\n"
).encode()
with imaplib.IMAP4_SSL("localhost", 1993, ssl_context=ssl.create_default_context(cafile=os.environ["SSL_CERT_FILE"]), timeout=10) as imap:
    imap.login("test@localhost", (root / "test-password").read_text().strip())
    result, response = imap.append("INBOX", None, imaplib.Time2Internaldate(old), message)
    if result != "OK":
        raise RuntimeError(f"Unable to seed old mail: {response}")
PY

# One process at a time: the integration cases share a mailbox. Keep the
# unrelated live-logo test out of this loopback-only check.
cargo test -p tern-core --lib sync::tests:: -- --ignored --test-threads=1
cargo test -p tern-core --test dev_server -- --ignored --test-threads=1
