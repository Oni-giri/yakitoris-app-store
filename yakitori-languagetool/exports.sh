# Sourced by Umbrel (set -euo pipefail) before rendering templates and starting
# Compose. It must not change shell options, exit, cd, or leave helpers behind.
# Each secret has its own derivation label; never change a label after release.

# Secret path segment for the public editor/extension endpoint
# (/lt/<token>/v2/...). LanguageTool's server has no API keys, so this
# unguessable segment is what keeps the whitelisted path private on the LAN.
# derive_entropy yields 64 hex chars; 32 (128 bits) keeps the URL readable.
_lt_token="$(derive_entropy "${app_entropy_identifier}-api-path-token")"
export APP_LANGUAGETOOL_TOKEN="${_lt_token:0:32}"

unset _lt_token
