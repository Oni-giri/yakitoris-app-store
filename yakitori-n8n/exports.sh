# Sourced by Umbrel (set -euo pipefail) before rendering templates and starting
# Compose. It must not change shell options, exit, cd, or leave helpers behind.
# Each secret has its own derivation label; never change a label after release.

# Stable credential encryption key (n8n 3.x enables key rotation by default).
export APP_N8N_ENCRYPTION_KEY="$(derive_entropy "${app_entropy_identifier}-encryption-key")"

# Shared auth token between n8n's task broker (:5679) and external runners.
export APP_N8N_RUNNERS_AUTH_TOKEN="$(derive_entropy "${app_entropy_identifier}-runners-auth-token")"

# Canonical origin. APP_PROXY_PORT is assigned after this file is sourced, so
# keep the manifest port as a fallback (change both together). Users override
# N8N_EDITOR_BASE_URL or N8N_WEBHOOK_URL in the app's settings.
_n8n_port="${APP_PROXY_PORT:-8779}"
_n8n_host="${DEVICE_DOMAIN_NAME:-umbrel.local}"
export APP_N8N_HOST="${_n8n_host}"
export APP_N8N_URL="https://${_n8n_host}:${_n8n_port}"

unset _n8n_port _n8n_host
