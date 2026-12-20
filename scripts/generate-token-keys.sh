#!/bin/sh
set -eu

# Generates the Ed25519 key pair used to sign Clavis access tokens:
# - token-signing-key: private PEM (api/all roles; mints access tokens)
# - token-public-key:  public PEM (decrypt-only / external verifiers)
umask 077
mkdir -p secrets

if [ ! -f secrets/token-signing-key ]; then
  openssl genpkey -algorithm ed25519 -out secrets/token-signing-key
  chmod 600 secrets/token-signing-key
fi

if [ ! -f secrets/token-public-key ]; then
  openssl pkey -in secrets/token-signing-key -pubout -out secrets/token-public-key
  chmod 644 secrets/token-public-key
fi

echo "Wrote secrets/token-signing-key and secrets/token-public-key"
