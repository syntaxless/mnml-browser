# Releasing MNML (on your Mac)

## One-time setup

1. Get a **Developer ID Application** certificate (developer.apple.com > Certificates) and install it in your login keychain. Check with `security find-identity -v -p codesigning`.
2. Make an **app-specific password** at appleid.apple.com > Sign-In and Security.
3. Find your 10-character **Team ID** at developer.apple.com > Membership.

## Build a signed, notarized .dmg

```sh
export APPLE_ID="you@example.com"
export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"
export APPLE_TEAM_ID="ABCDE12345"
npm run release:mac
```

Nothing is stored in files. The script builds the universal app, signs it, submits it to Apple for notarization (takes a few minutes), staples the ticket, verifies it with `codesign`/`spctl`/`stapler`, and writes `dist/MNML-<version>.dmg` (the version is in the filename so releases never get mixed up). Bump `version` in `package.json` first for a new release.

## Publish

1. Upload `dist/MNML-<version>.dmg` anywhere that serves files over HTTPS (GitHub Releases, S3/R2, your own server).

## Notes

- There is no app icon yet; add `build/icon.png` (1024x1024) before a public release.
- The existing `macOS build` workflow is still an unsigned CI smoke build, if you ever push to GitHub.
