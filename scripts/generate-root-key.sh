#!/bin/sh
set -eu

# Generates local development secrets: platform root key, auth JWT secret and
# Git credential encryption key.
# Never commit this file; it is listed in .gitignore.
umask 077
mkdir -p secrets
if [ ! -f secrets/platform-root-key ]; then
  openssl rand -base64 32 > secrets/platform-root-key
fi
if [ ! -f secrets/auth-jwt-secret ]; then
  openssl rand -base64 48 > secrets/auth-jwt-secret
fi
if [ ! -f secrets/git-credential-encryption-key ]; then
  openssl rand -base64 32 > secrets/git-credential-encryption-key
fi
