# Sourced by Umbrel (set -euo pipefail) before rendering templates and starting
# Compose. It must not change shell options, exit, cd, or leave helpers behind.
# Each secret has its own derivation label; never change a label after release.

export APP_ANKIBASE_SECRET_KEY="$(derive_entropy "${app_entropy_identifier}-app-secret-key")"
export APP_ANKIBASE_ANKICLI_API_KEY="$(derive_entropy "${app_entropy_identifier}-ankicli-api-key")"

# cryptography.fernet.Fernet requires 32 raw bytes encoded as URL-safe base64.
_ankibase_enc_hex="$(derive_entropy "${app_entropy_identifier}-ankiweb-encryption-key")"
export APP_ANKIBASE_ENCRYPTION_KEY="$(printf "$(printf '%s' "${_ankibase_enc_hex}" | sed 's/../\\x&/g')" | base64 | tr '+/' '-_' | tr -d '\n')"

unset _ankibase_enc_hex
