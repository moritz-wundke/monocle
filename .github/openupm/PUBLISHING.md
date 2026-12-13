# Publishing Monocle (GitHub Pages & OpenUPM)

## 1. Publish Documentation to GitHub Pages

1. On GitHub, open **`moritz-wundke/monocle` > Settings > Pages**.
2. Under **Build and deployment > Source**, select **GitHub Actions**.
3. Push changes to `main` (or trigger **Actions > Deploy Docs > Run workflow**).
4. Verify the live site at:
   - `https://moritz-wundke.github.io/monocle/`
   - `https://moritz-wundke.github.io/monocle/docs/`
   - `https://moritz-wundke.github.io/monocle/docs/changelog/`

## 2. Tag a Release (Required Before OpenUPM Submission)

OpenUPM builds package versions from SemVer Git tags (`vX.Y.Z`) matching `package.json`:

1. Ensure `version` matches in both `package.json` and `VSCodeExtension~/package.json`, and `CHANGELOG.md` has a `## [X.Y.Z]` section.
2. Commit, tag, and push:
   ```bash
   git tag -a v0.1.0 -m "Release v0.1.0"
   git push origin main --tags
   ```
3. The **Validate Package & Release** workflow (`.github/workflows/release.yml`) automatically verifies `.meta` GUIDs and the `npm pack` tarball, builds `monocle-vscode-0.1.0.vsix`, and creates the GitHub Release.

## 3. Submit to OpenUPM (One-Time Setup)

Once `moritz-wundke/monocle` is **public** on GitHub and `v0.1.0` is pushed:

- **Option A — Web Form:** Visit <https://openupm.com/packages/add/>, enter `https://github.com/moritz-wundke/monocle`, set Featured Image URL to `https://github.com/moritz-wundke/monocle/raw/main/.github/openupm/cover.jpg`, select topics (`debugging-and-logging`, `editor-enhancement`, `utilities`, `version-control`), and click **Submit** (generates the PR to `openupm/openupm` automatically).
- **Option B — Direct PR:** Fork [`openupm/openupm`](https://github.com/openupm/openupm), copy [`.github/openupm/com.moritzwundke.monocle.yml`](./com.moritzwundke.monocle.yml) to `data/packages/com.moritzwundke.monocle.yml`, and open a Pull Request.

After OpenUPM merges the PR, every future `vX.Y.Z` Git tag pushed to GitHub is detected and published to `https://package.openupm.com` automatically.
