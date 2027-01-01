#!/usr/bin/env bash
# Run the full browser suite against a fresh loopback-only demo and the built API.
# Requires npm ci, npm run build, Playwright Core and Chrome. No persistent demo DB.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
work=$(mktemp -d)
cleanup() {
  if [[ -n ${vite:-} ]]; then kill "$vite" 2>/dev/null || true; fi
  if [[ -n ${api:-} ]]; then kill "$api" 2>/dev/null || true; fi
  wait || true
  rm -rf "$work"
}
trap cleanup EXIT

unset SERVER_ROOT DB_PATH DEMO_FORCE JWT_SECRET RESEND_API_KEY VAPID_PRIVATE_KEY VAPID_SUBJECT
unset UI_USER UI_PASS ANDROID_CERT_SHA256
export HOST=127.0.0.1 PORT=8443 HTTP_PORT=0 ADMIN_USERNAMES=demo
export DATA_DIR="$work/demo" BACKUP_INTERVAL_HOURS=0 MAIL_ENABLED=0 DEMO_UI_CHECK=1
export API_BASE=https://localhost:8443 UI_BASE=http://localhost:5173
export CERT_PATH="$work/cert.pem" KEY_PATH="$work/key.pem"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=localhost' \
  -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' -keyout "$KEY_PATH" -out "$CERT_PATH" 2>"$work/openssl.log"
npm run demo -w server --silent
(cd server && exec node dist/index.js) &
api=$!
curl --noproxy '*' --cacert "$CERT_PATH" --retry 15 --retry-connrefused --retry-delay 1 -fsS "$API_BASE/api/health"
(cd web && exec ../node_modules/.bin/vite --host "$HOST" --port 5173 --strictPort) &
vite=$!
curl --noproxy '*' --retry 15 --retry-connrefused --retry-delay 1 -fsS "$UI_BASE/api/health"
kill -0 "$api" "$vite"
npm run ui:check
