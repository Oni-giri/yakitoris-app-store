# Sourced by Umbrel before rendering templates and starting Compose. It must not
# change shell options, exit, cd, or leave helper variables behind.

export APP_OPEN_ARCHIVER_POSTGRES_PASSWORD="$(derive_entropy "${app_entropy_identifier}-postgres-password")"
export APP_OPEN_ARCHIVER_VALKEY_PASSWORD="$(derive_entropy "${app_entropy_identifier}-valkey-password")"
export APP_OPEN_ARCHIVER_MEILI_MASTER_KEY="$(derive_entropy "${app_entropy_identifier}-meili-master-key")"
export APP_OPEN_ARCHIVER_JWT_SECRET="$(derive_entropy "${app_entropy_identifier}-jwt-secret")"
# Both ENCRYPTION_KEY and STORAGE_ENCRYPTION_KEY expect 32-byte (64-char) hex
# strings, matching derive_entropy's native output. Never change these labels
# after release, or archived files and saved credentials become unreadable.
export APP_OPEN_ARCHIVER_ENCRYPTION_KEY="$(derive_entropy "${app_entropy_identifier}-encryption-key")"
export APP_OPEN_ARCHIVER_STORAGE_ENCRYPTION_KEY="$(derive_entropy "${app_entropy_identifier}-storage-encryption-key")"

# APP_PROXY_PORT is assigned after this file is sourced: keep the manifest port
# (8784) as the fallback.
_oa_port="${APP_PROXY_PORT:-8784}"
_oa_host="${DEVICE_DOMAIN_NAME:-umbrel.local}"
export APP_OPEN_ARCHIVER_URL="https://${_oa_host}:${_oa_port}"

unset _oa_port _oa_host
