const fs = require('fs');
const https = require('https');
const path = require('path');
const { readJsonSafe, normalizeFsPath } = require('../upmIndexLoader');

const OPENUPM_EXTRA_URL = 'https://api.openupm.com/packages/extra';
const OPENUPM_REGISTRY_URL = 'https://package.openupm.com';
const OPENUPM_REGISTRY_NAME = 'package.openupm.com';
const CATALOG_CACHE_TTL_MS = 10 * 60 * 1000;

let _cachedCatalog = null;
let _cachedCatalogTimestamp = 0;

/**
 * Perform a zero-dependency HTTPS GET returning parsed JSON.
 * @param {string} url
 * @param {number} [timeoutMs]
 * @returns {Promise<any>}
 */
function fetchJsonHttps(url, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Monocle-Unity-Extension/0.7.0'
        }
      },
      (res) => {
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          res.resume();
          fetchJsonHttps(res.headers.location, timeoutMs).then(resolve, reject);
          return;
        }

        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode || 'error'} from ${url}`));
          return;
        }

        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve(JSON.parse(text));
          } catch (err) {
            reject(err);
          }
        });
      }
    );

    req.on('error', reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Request to ${url} timed out after ${timeoutMs}ms.`));
    });
  });
}

/**
 * Fetch and cache the OpenUPM package catalog (`api.openupm.com/packages/extra`).
 * @param {{ forceRefresh?: boolean, timeoutMs?: number }} [options]
 * @returns {Promise<Array<{ name: string, displayName: string, description: string, latestVersion: string, repoUrl: string }>>}
 */
async function getOpenUpmCatalog(options = {}) {
  const now = Date.now();
  if (
    !options.forceRefresh &&
    _cachedCatalog &&
    now - _cachedCatalogTimestamp < CATALOG_CACHE_TTL_MS
  ) {
    return _cachedCatalog;
  }

  const raw = await fetchJsonHttps(OPENUPM_EXTRA_URL, options.timeoutMs || 10000);
  const entries = [];

  if (raw && typeof raw === 'object') {
    const values = Array.isArray(raw) ? raw : Object.entries(raw);
    for (const item of values) {
      let pkgName = '';
      let meta = null;
      if (Array.isArray(item)) {
        pkgName = String(item[0] || '').trim();
        meta = item[1] || {};
      } else if (item && typeof item === 'object') {
        pkgName = String(item.name || '').trim();
        meta = item;
      }
      if (!pkgName) continue;

      entries.push({
        name: pkgName,
        displayName:
          (typeof meta.displayName === 'string' && meta.displayName.trim()) || pkgName,
        description:
          typeof meta.description === 'string' ? meta.description.trim() : '',
        latestVersion:
          (typeof meta.ver === 'string' && meta.ver.trim()) ||
          (typeof meta.version === 'string' && meta.version.trim()) ||
          '',
        repoUrl:
          (typeof meta.repoUrl === 'string' && meta.repoUrl.trim()) || '',
        stars: typeof meta.stars === 'number' ? meta.stars : 0
      });
    }
  }

  _cachedCatalog = entries;
  _cachedCatalogTimestamp = now;
  return entries;
}

function scoreOpenUpmEntry(entry, query) {
  if (!query || !query.trim()) return 10 + Math.min(20, Math.floor((entry.stars || 0) / 100));
  const q = query.trim().toLowerCase();
  const name = (entry.name || '').toLowerCase();
  const display = (entry.displayName || '').toLowerCase();
  const desc = (entry.description || '').toLowerCase();

  if (name === q) return 100;
  if (name.startsWith(q)) return 85;
  if (name.includes(q)) return 72;
  if (display === q) return 68;
  if (display.includes(q)) return 52;
  if (desc.includes(q)) return 28;
  return -1;
}

/**
 * Search OpenUPM packages by keyword or package ID.
 * @param {string} query
 * @param {{ limit?: number, timeoutMs?: number }} [options]
 */
async function searchOpenUpmPackages(query, options = {}) {
  const limit = Math.max(1, Math.min(100, Number(options.limit) || 25));
  const catalog = await getOpenUpmCatalog({ timeoutMs: options.timeoutMs || 10000 });
  const scored = [];

  for (const entry of catalog) {
    const score = scoreOpenUpmEntry(entry, query);
    if (score >= 0) {
      scored.push({ score, entry });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if ((b.entry.stars || 0) !== (a.entry.stars || 0)) {
      return (b.entry.stars || 0) - (a.entry.stars || 0);
    }
    return a.entry.name.localeCompare(b.entry.name);
  });

  return {
    totalMatches: scored.length,
    packages: scored.slice(0, limit).map(({ entry }) => ({
      name: entry.name,
      displayName: entry.displayName,
      latestVersion: entry.latestVersion,
      latestCompatibleVersion: entry.latestVersion,
      description: entry.description,
      repoUrl: entry.repoUrl,
      stars: entry.stars,
      registry: 'openupm',
      scopedRegistryUrl: OPENUPM_REGISTRY_URL
    }))
  };
}

/**
 * Fetch exact package metadata and version list from `package.openupm.com/<packageId>`.
 * Returns `null` if the package does not exist on OpenUPM.
 * @param {string} packageId
 * @param {number} [timeoutMs]
 */
async function lookupOpenUpmPackageMetadata(packageId, timeoutMs = 6000) {
  const cleanId = String(packageId || '').trim();
  if (!cleanId) return null;

  try {
    const meta = await fetchJsonHttps(
      `${OPENUPM_REGISTRY_URL}/${encodeURIComponent(cleanId)}`,
      timeoutMs
    );
    if (!meta || typeof meta !== 'object' || !meta.name) return null;
    const distTags = meta['dist-tags'] || {};
    const versionsObj = meta.versions || {};
    const allVersions = Object.keys(versionsObj);
    const latest = distTags.latest || allVersions[allVersions.length - 1] || '';
    const latestPkg = (latest && versionsObj[latest]) || {};

    return {
      name: meta.name,
      displayName: latestPkg.displayName || meta.displayName || meta.name,
      description: latestPkg.description || meta.description || '',
      latestVersion: latest,
      recentVersions: allVersions.slice(-15).reverse(),
      registry: 'openupm',
      scopedRegistryUrl: OPENUPM_REGISTRY_URL
    };
  } catch {
    return null;
  }
}

/**
 * Check whether `packageId` is already covered by a scoped registry in `Packages/manifest.json`.
 * @param {string} projectRoot
 * @param {string} packageId
 * @returns {boolean}
 */
function isPackageCoveredByScopedRegistry(projectRoot, packageId) {
  if (!projectRoot || !packageId) return false;
  const manifestPath = path.join(normalizeFsPath(projectRoot), 'Packages', 'manifest.json');
  const manifest = readJsonSafe(manifestPath);
  if (!manifest || !Array.isArray(manifest.scopedRegistries)) return false;

  const lowerId = packageId.toLowerCase();
  for (const reg of manifest.scopedRegistries) {
    if (!reg || !Array.isArray(reg.scopes)) continue;
    for (const rawScope of reg.scopes) {
      const scope = String(rawScope || '').trim().toLowerCase();
      if (!scope) continue;
      if (lowerId === scope || lowerId.startsWith(`${scope}.`)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Ensure `scopedRegistries` in `Packages/manifest.json` includes `scopes` under `{ name, url }`
 * on disk (used when Unity Editor is offline or before triggering UPM resolution).
 */
function mergeScopedRegistryOnDisk(
  projectRoot,
  {
    name = OPENUPM_REGISTRY_NAME,
    url = OPENUPM_REGISTRY_URL,
    scopes = []
  } = {}
) {
  const normRoot = normalizeFsPath(projectRoot);
  const manifestPath = path.join(normRoot, 'Packages', 'manifest.json');
  const manifest = readJsonSafe(manifestPath) || { dependencies: {} };

  if (!Array.isArray(manifest.scopedRegistries)) {
    manifest.scopedRegistries = [];
  }

  const cleanUrl = String(url || OPENUPM_REGISTRY_URL).trim().replace(/\/+$/, '');
  const cleanScopes = scopes
    .map((s) => String(s || '').trim())
    .filter(Boolean);

  if (cleanScopes.length === 0) return { modified: false, manifestPath };

  let target = manifest.scopedRegistries.find((r) => {
    if (!r || typeof r !== 'object') return false;
    const rUrl = String(r.url || '').trim().replace(/\/+$/, '');
    const rName = String(r.name || '').trim();
    return (
      rUrl.toLowerCase() === cleanUrl.toLowerCase() ||
      (name && rName.toLowerCase() === name.toLowerCase())
    );
  });

  let modified = false;
  if (!target) {
    target = {
      name: name || OPENUPM_REGISTRY_NAME,
      url: url || OPENUPM_REGISTRY_URL,
      scopes: [...cleanScopes]
    };
    manifest.scopedRegistries.push(target);
    modified = true;
  } else {
    if (!Array.isArray(target.scopes)) {
      target.scopes = [];
    }
    for (const sc of cleanScopes) {
      const exists = target.scopes.some(
        (existing) => String(existing || '').trim().toLowerCase() === sc.toLowerCase()
      );
      if (!exists) {
        target.scopes.push(sc);
        modified = true;
      }
    }
  }

  if (modified) {
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }

  return { modified, manifestPath };
}

module.exports = {
  OPENUPM_REGISTRY_URL,
  OPENUPM_REGISTRY_NAME,
  fetchJsonHttps,
  getOpenUpmCatalog,
  searchOpenUpmPackages,
  lookupOpenUpmPackageMetadata,
  isPackageCoveredByScopedRegistry,
  mergeScopedRegistryOnDisk
};
