# Monocle Documentation (`Documentation~`)

This folder follows the Unity Package Manager (UPM) `Documentation~` convention (ignored by the Unity Asset Importer) and houses the **Docusaurus 3** documentation site and landing page for **Monocle** (`com.moritzwundke.monocle`).

## Documentation Pages

- [Overview](./docs/index.md)
- [Installation](./docs/installation.md)
- [Getting Started](./docs/getting-started.md)
- [API, Settings & Commands Reference](./docs/api-reference.md)
- [Changelog](./docs/changelog.mdx)

## Local Development

Requires **Node.js 20+**:

```bash
cd Documentation~
npm install

# Start hot-reloading dev server at http://localhost:3000/monocle/
npm start

# Type-check & build static site into Documentation~/build/
npm run typecheck
npm run build
```
