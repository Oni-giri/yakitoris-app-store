# Sourced by Umbrel (set -euo pipefail) before rendering templates and starting
# Compose. It must not change shell options, exit, cd, or leave helpers behind.
# Each secret has its own derivation label; never change a label after release.

export APP_CONATUS_DB_PASSWORD="$(derive_entropy "${app_entropy_identifier}-db-password")"
export APP_CONATUS_AUTH_SECRET="$(derive_entropy "${app_entropy_identifier}-auth-secret")"
export APP_CONATUS_S3_SECRET="$(derive_entropy "${app_entropy_identifier}-s3-secret")"

# Canonical origin. APP_PROXY_PORT is assigned after this file is sourced, so
# keep the manifest port (4399) as a fallback and change both together.
_conatus_port="${APP_PROXY_PORT:-4399}"
_conatus_host="${DEVICE_DOMAIN_NAME:-umbrel.local}"
export APP_CONATUS_URL="https://${_conatus_host}:${_conatus_port}"
export APP_CONATUS_MCP_ORIGINS="https://${_conatus_host}:${_conatus_port},http://${_conatus_host}:${_conatus_port}"

unset _conatus_port _conatus_host
