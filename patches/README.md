# Upstream Patches

This directory holds minimal, numbered `.patch` files (`001-*.patch`, `002-*.patch`, ...) **only** when an upstream hook in `vendor/ciphergap/` is strictly unavoidable.

## Current Status: **0 patches required**

All Eitaa Web enhancements, Telegram RTL UI styling, rate-limit guarding, and feature plugins attach cleanly via `packages/upstream-bridge/` (observing CipherGap's stable `eitaa.js` DOM selectors and `data-ciphergap-*` markers) and `apps/android/` (our hardened WebView shell wrapping `vendor/ciphergap/CipherGap/` directly without `AndroidUpdateInstaller`).

## Sync Rule

`scripts/sync-upstream.mjs` automatically applies `patches/*.patch` in lexical order after refreshing `vendor/ciphergap/`. Never edit files directly inside `vendor/ciphergap/`.
