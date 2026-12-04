# Sourced by Umbrel (set -euo pipefail) before rendering templates and starting
# Compose. It must not change shell options, exit, cd, or leave helpers behind.
# Each secret has its own derivation label; never change a label after release.

# Signs dashboard sessions, OAuth state and passkey challenges. MCPHub needs a
# persistent secret of at least 32 bytes; derive_entropy yields 64 hex chars.
export APP_MCPHUB_JWT_SECRET="$(derive_entropy "${app_entropy_identifier}-jwt-secret")"
