# Publishing Monocle (GitHub Pages & OpenUPM)

## 1. GitHub Pages Documentation

1. On GitHub, open **`moritz-wundke/monocle` > Settings > Pages**.
2. Set **Build and deployment > Source** to **GitHub Actions**.
3. Push to `main` (or trigger **Actions > Deploy Docs > Run workflow**).
4. Verify the deployed site at `https://moritz-wundke.github.io/monocle/`.

## 2. Tag a Release

OpenUPM builds releases from SemVer Git tags (`vX.Y.Z`) matching `package.json`:

1. Confirm `version` matches in `package.json` and `VSCodeExtension~/package.json`, and update `CHANGELOG.md` with a `## [X.Y.Z] - YYYY-MM-DD` section.
2. Tag and push:
   ```bash
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   git push origin main --tags
   ```
3. `.github/workflows/release.yml` validates `.meta` GUIDs and the `npm pack` tarball, builds `monocle-vscode-X.Y.Z.vsix`, and creates the GitHub Release.

## 3. OpenUPM Registration (Initial Setup Only)

- **Web Form:** Submit `https://github.com/moritz-wundke/monocle` at <https://openupm.com/packages/add/> with cover image `https://github.com/moritz-wundke/monocle/raw/main/.github/openupm/cover.jpg` and topics `debugging-and-logging`, `editor-enhancement`, `utilities`, `version-control`.
- **Direct PR:** Copy [`.github/openupm/com.moritzwundke.monocle.yml`](./com.moritzwundke.monocle.yml) to `data/packages/com.moritzwundke.monocle.yml` in a fork of [`openupm/openupm`](https://github.com/openupm/openupm).

Subsequent `vX.Y.Z` tags pushed to GitHub are published to `https://package.openupm.com` automatically.
