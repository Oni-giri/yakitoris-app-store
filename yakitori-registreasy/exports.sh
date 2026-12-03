# Sourced by Umbrel (set -euo pipefail) before rendering templates and starting
# Compose. It must not change shell options, exit, cd, or leave helpers behind.
# Each secret has its own derivation label; never change a label after release.

# Separate read-only pull password so anonymous pulls stay disabled by default
# (Registreasy requires PULL_PASSWORD to differ from PUSH_PASSWORD).
export APP_REGISTREASY_PULL_PASSWORD="$(derive_entropy "${app_entropy_identifier}-pull-password")"
