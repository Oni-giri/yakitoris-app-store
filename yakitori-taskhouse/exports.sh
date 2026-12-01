# Sourced by Umbrel (set -euo pipefail) before rendering templates and starting
# Compose. It must not change shell options, exit, cd, or leave helpers behind.
# Each secret has its own derivation label; never change a label after release.

export APP_TASKHOUSE_DB_PASSWORD="$(derive_entropy "${app_entropy_identifier}-db-password")"
export APP_TASKHOUSE_SECRET_KEY="$(derive_entropy "${app_entropy_identifier}-secret-key")"
