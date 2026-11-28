# Releasing Notley SSH

Releases are built by GitHub Actions in the public repository
[notley-technologies/notley-ssh](https://github.com/notley-technologies/notley-ssh), and installed
apps update from its releases:

```
https://github.com/notley-technologies/notley-ssh/releases/latest/download/latest.json
```

That address is set in `src-tauri/tauri.conf.json` (`plugins.updater.endpoints`). `latest` skips
drafts and pre-releases, so an update reaches people only once you publish its release.

## One-time setup

**Signing secret.** Update bundles are signed, and the app only installs ones signed with the key
whose public half is in `tauri.conf.json`. In the GitHub repository's **Settings → Secrets and
variables → Actions**, add `TAURI_SIGNING_PRIVATE_KEY` with the contents of the private key file
(`%USERPROFILE%\.tauri\notley-ssh-updater.key`). The key has no password, so leave
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` unset.

Keep a copy of the private key somewhere safe (a password manager). If it's lost, installed copies
can't take updates until people install a build with a new public key by hand.

## Each release

1. Bump the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.
2. Commit, then tag and push to GitHub:

   ```powershell
   git tag v0.1.0
   git push github main v0.1.0
   ```

3. The **Release** workflow builds Windows, macOS and Linux installers and attaches them, with
   `latest.json`, to a **draft** release. Check it, then publish it.

Installed apps pick it up within six hours, or straight away from **Settings → Updates → Check
now**.

## Not set up yet

- **Code signing.** Windows installers aren't Authenticode-signed and macOS builds aren't
  notarized, so SmartScreen and Gatekeeper warn on first install. Updates themselves are verified
  with the key above either way.
