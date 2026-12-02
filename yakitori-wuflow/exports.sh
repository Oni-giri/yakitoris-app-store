# Sourced by Umbrel (set -euo pipefail) before rendering templates and starting
# Compose. It must not change shell options, exit, cd, or leave helpers behind.
# Each secret has its own derivation label; never change a label after release.

# Master key for wuFlow's domain-separated HMAC-KDF (JWT access tokens and
# refresh-token MACs). Keeping it stable preserves sessions across restarts.
export APP_WUFLOW_SECRET_KEY="$(derive_entropy "${app_entropy_identifier}-secret-key")"
