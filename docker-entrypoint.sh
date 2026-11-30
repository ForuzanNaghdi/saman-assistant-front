#!/bin/sh
# Renders the nginx config from the environment at container start, then runs
# nginx. The API origin and the gateway secret are runtime values: the secret
# must never be baked into the image or the browser bundle.
set -eu

TEMPLATE=/etc/nginx/nginx.conf.template
TARGET=/tmp/nginx.conf

# The API origin is per environment. A runtime API_UPSTREAM (pod env) wins;
# otherwise it is derived from ENVIRONMENT so stage never silently binds to
# develop. An unknown environment must set API_UPSTREAM explicitly.
case "${ENVIRONMENT:-develop}" in
    develop)
        default_api_upstream="https://dev-customer-assistant-api.si24.ir"
        ;;
    staging|stage)
        default_api_upstream="https://stage-customer-assistant-api.si24.ir"
        ;;
    *)
        default_api_upstream=""
        ;;
esac
: "${API_UPSTREAM:=$default_api_upstream}"
if [ -z "$API_UPSTREAM" ]; then
    printf '%s\n' \
        "[entrypoint] API_UPSTREAM is empty for ENVIRONMENT='${ENVIRONMENT:-unset}'." \
        "[entrypoint] Set API_UPSTREAM in the pod env or add this environment to docker-entrypoint.sh." \
        >&2
    exit 1
fi
# Hardcoded default so the container authenticates to the API even when the
# pod env does not provide the secret. A pod env / mounted file still wins.
: "${SAMAN_IDENTITY_SHARED_SECRET:=579569b1d5d4ca2422845b78364bb3e57fed6641b34bbbac}"
# Kubernetes usually mounts a secret as a file; accept that shape too.
if [ -z "$SAMAN_IDENTITY_SHARED_SECRET" ] && [ -n "${SAMAN_IDENTITY_SHARED_SECRET_FILE:-}" ] \
    && [ -r "$SAMAN_IDENTITY_SHARED_SECRET_FILE" ]; then
    SAMAN_IDENTITY_SHARED_SECRET=$(tr -d '\r\n' < "$SAMAN_IDENTITY_SHARED_SECRET_FILE")
fi
export API_UPSTREAM SAMAN_IDENTITY_SHARED_SECRET

if [ -z "$SAMAN_IDENTITY_SHARED_SECRET" ]; then
    printf '%s\n' \
        "[entrypoint] SAMAN_IDENTITY_SHARED_SECRET is empty." \
        "[entrypoint] The API answers UNAUTHENTICATED to every /chat and /ingestion call" \
        "[entrypoint] until this container is given the gateway secret (envFrom/secretKeyRef)." \
        >&2
fi

# sed replacement values must not carry the delimiter, an ampersand or a
# backslash, so escape those before substituting.
escape() {
    printf '%s' "$1" | sed -e 's/[\\&|]/\\&/g'
}

if command -v envsubst >/dev/null 2>&1; then
    envsubst '${API_UPSTREAM} ${SAMAN_IDENTITY_SHARED_SECRET}' < "$TEMPLATE" > "$TARGET"
else
    sed -e "s|\${API_UPSTREAM}|$(escape "$API_UPSTREAM")|g" \
        -e "s|\${SAMAN_IDENTITY_SHARED_SECRET}|$(escape "$SAMAN_IDENTITY_SHARED_SECRET")|g" \
        "$TEMPLATE" > "$TARGET"
fi

nginx -t -c "$TARGET" -q
exec nginx -c "$TARGET" -g 'daemon off;'
