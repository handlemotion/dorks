---
"@dorks/bridge": patch
---

Faster worker turns without long package manager waits

Workers no longer hang on Corepack download prompts or trigger full pnpm installs before running scripts, and tool hooks now run through a lightweight shim instead of loading the full bridge bundle on every call. Build images also finish warming Vite dependencies before shutting down, so dev servers and screenshots load right away.
