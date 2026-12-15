# Sourced by Umbrel (set -euo pipefail) before rendering templates and starting
# Compose. It must not change shell options, exit, cd, or leave helpers behind.
# Each secret has its own derivation label; never change a label after release.

export APP_OPENPENCIL_DB_PASSWORD="$(derive_entropy "${app_entropy_identifier}-db-password")"
export APP_OPENPENCIL_AUTH_SECRET="$(derive_entropy "${app_entropy_identifier}-auth-secret")"

# Garage v2.3 single-node S3 credentials and internal secrets.
# Garage key IDs must be "GK" followed by 24 hex characters; secret keys and
# rpc_secret are 64 hex characters (derive_entropy's native format).
_openpencil_s3_key_hex="$(derive_entropy "${app_entropy_identifier}-s3-access-key")"
export APP_OPENPENCIL_S3_ACCESS_KEY="GK${_openpencil_s3_key_hex:0:24}"
export APP_OPENPENCIL_S3_SECRET_KEY="$(derive_entropy "${app_entropy_identifier}-s3-secret-key")"
export APP_OPENPENCIL_GARAGE_RPC_SECRET="$(derive_entropy "${app_entropy_identifier}-garage-rpc-secret")"
export APP_OPENPENCIL_GARAGE_ADMIN_TOKEN="$(derive_entropy "${app_entropy_identifier}-garage-admin-token")"
export APP_OPENPENCIL_GARAGE_METRICS_TOKEN="$(derive_entropy "${app_entropy_identifier}-garage-metrics-token")"

# Mailpit credentials for the built-in verification-email fallback inbox.
# Password-protects both SMTP ingestion and the /_mail/ UI on umbrel_main_network.
export APP_OPENPENCIL_MAILPIT_PASSWORD="$(derive_entropy "${app_entropy_identifier}-mailpit-password")"
export APP_OPENPENCIL_MAILPIT_BASIC_AUTH="$(printf 'openpencil:%s' "${APP_OPENPENCIL_MAILPIT_PASSWORD}" | base64 | tr -d '\n')"

# Canonical HTTPS origin. APP_PROXY_PORT is assigned after exports.sh is
# sourced, so keep the manifest port as a fallback (change both together).
# Users override PUBLIC_URL (and optionally TRUSTED_ORIGINS) in App Settings.
_openpencil_port="${APP_PROXY_PORT:-8795}"
_openpencil_host="${DEVICE_DOMAIN_NAME:-umbrel.local}"
export APP_OPENPENCIL_URL="https://${_openpencil_host}:${_openpencil_port}"

unset _openpencil_s3_key_hex _openpencil_port _openpencil_host
