#!/bin/sh
set -eu

# Generates all local development secrets: platform root key, Ed25519 token
# signing keys, Git credential encryption key, and a short-lived bootstrap token.
# Never commit generated files; secrets/ is listed in .gitignore.
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
umask 077
node "$SCRIPT_DIR/generate-keys.mjs" "$SCRIPT_DIR/../secrets"
node "$SCRIPT_DIR/generate-bootstrap-token.mjs"
