#!/bin/sh
set -eu

# Generates local development secrets: platform root key, Ed25519 token keys,
# Git credential encryption key, and a local Swagger bearer token.
# Never commit this file; it is listed in .gitignore.
umask 077
mkdir -p secrets
if [ ! -f secrets/platform-root-key ]; then
  openssl rand -base64 32 > secrets/platform-root-key
fi
if [ ! -f secrets/git-credential-encryption-key ]; then
  openssl rand -base64 32 > secrets/git-credential-encryption-key
fi

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ ! -f secrets/token-signing-key ]; then
  sh "$SCRIPT_DIR/generate-token-keys.sh"
fi
node "$SCRIPT_DIR/generate-local-jwt.mjs"
