'use strict';

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, dialog, ipcMain, shell, Menu } = require('electron');

const { JsonStore } = require('./store');
const { startBridge } = require('./bridgeServer');
const { scanLibrary, hashString } = require('./library');
const { findAndFetchDescription } = require('./unityAssetStore');
const { createEnrichment, mergeMetaEntry } = require('./enrichment');
const { createPathMap, mergeMetaValues, mergeTagValues } = require('./pathKeys');
const { createContentIndexer } = require('./contentIndex');
const { buildHierarchy, contentUnits } = require('./catalog');

const APP_NAME = 'Poly Vault';
const APP_VERSION = app.getVersion();

let mainWindow = null;
let settings;
let jobsStore;
let exportsStore;
let tagsStore;
let metaStore;
let favoritesStore;
let tagMap;
let metaMap;
let favMap;
let contentIndexer = null;
let bridge;

// Pre-0.3 builds used "Asset Vault" as the product name (and thus the
// userData folder).  First run on the new name carries the old data over.
function migrateUserData() {
  if (process.env.ASSETVAULT_USER_DATA) return;
  const dest = app.getPath('userData');
  if (path.basename(dest).toLowerCase() !== 'poly vault') return;
  const old = path.join(path.dirname(dest), 'Asset Vault');
  if (!fs.existsSync(old) || fs.existsSync(dest)) return;
  try {
    fs.mkdirSync(dest, { recursive: true });
    for (const f of ['asset-vault-settings.json', 'asset-vault-jobs.json', 'asset-vault-tags.json', 'asset-vault-meta.json']) {
      const src = path.join(old, f);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dest, f));
    }
    console.log('[Poly Vault] migrated user data from', old);
  } catch (err) {
    console.warn('[Poly Vault] user-data migration failed:', err);
  }
}

function getState() {
  return {
    name: APP_NAME,
    version: APP_VERSION,
    libraries: (settings.get('libraries') || []).map((l) =>
      fs.existsSync(l.path) ? l : { ...l, missing: true }
    ),
    jobs: jobsStore.get('jobs') || [],
  };
}

function persistLibraries(libs) {
  settings.set('libraries', libs);
}

function addLibrary(absPath) {
  const libs = settings.get('libraries') || [];
  if (libs.some((l) => path.resolve(l.path) === path.resolve(absPath))) {
    return libs;
  }
  const normalized = path.resolve(absPath);
  // A library whose folder is gone and that has the same folder name was most
  // likely moved: keep its id so tags, descriptions and favorites follow it.
  const moved = libs.find((l) => !fs.existsSync(l.path) && path.basename(l.path) === path.basename(normalized));
  if (moved) return relocateLibrary(moved.id, normalized);
  const lib = {
    id: `lib_${hashString(normalized)}`,
    name: path.basename(normalized) || normalized,
    path: normalized,
    addedAt: new Date().toISOString(),
  };
  libs.push(lib);
  persistLibraries(libs);
  rebaseStores();
  return libs;
}

function relocateLibrary(id, newPath) {
  const libs = settings.get('libraries') || [];
  const lib = libs.find((l) => l.id === id);
  if (!lib) throw new Error(`unknown library: ${id}`);
  const normalized = path.resolve(newPath);
  if (!fs.existsSync(normalized)) throw new Error(`folder not found: ${normalized}`);
  lib.previousPaths = Array.from(new Set([...(lib.previousPaths || []), lib.path])).slice(-5);
  lib.path = normalized;
  persistLibraries(libs);
  rebaseStores();
  return libs;
}

// Moves per-path records onto library-relative keys and re-attaches records
// left behind by a library that moved or was removed and added again.
function rebaseStores() {
  if (!tagMap || !metaMap || !favMap) return null;
  const relsByLib = new Map();
  for (const lib of settings.get('libraries') || []) {
    if (!fs.existsSync(lib.path)) continue;
    const scan = scanLibrary(lib);
    const rels = new Set();
    const walk = (nodes) => {
      for (const n of nodes) {
        rels.add(n.rel);
        if (n.children) walk(n.children);
      }
    };
    walk(scan.tree || []);
    relsByLib.set(lib.id, rels);
  }
  const stats = {
    meta: metaMap.rebase(relsByLib),
    tags: tagMap.rebase(relsByLib),
    favorites: favMap.rebase(relsByLib),
  };
  if (process.env.ASSETVAULT_DEBUG) console.log('[Poly Vault] rebase', JSON.stringify(stats));
  if (contentIndexer) contentIndexer.schedule();
  return stats;
}

function removeLibrary(id) {
  const libs = (settings.get('libraries') || []).filter((l) => l.id !== id);
  persistLibraries(libs);
  return libs;
}

function createWindow() {
  Menu.setApplicationMenu(null); // no File/Edit/View/Window menu bar in a normal desktop app
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 600,
    title: APP_NAME,
    backgroundColor: '#1e1f24',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, '..', '..', 'ui', 'index.html'));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (process.env.ASSETVAULT_DEBUG) {
    mainWindow.webContents.on('console-message', (e) => console.log('[renderer]', e.level, e.message));
  }
}

function registerIpc() {
  ipcMain.handle('assetvault:addLibrary', async () => {
    const win = BrowserWindow.getFocusedWindow() || mainWindow;
    if (!win) return getState();
    const result = await dialog.showOpenDialog(win, {
      title: 'Add asset library folder',
      properties: ['openDirectory'],
      buttonLabel: 'Add library',
    });
    if (result.canceled || !result.filePaths.length) return getState();
    addLibrary(result.filePaths[0]);
    return getState();
  });

  ipcMain.handle('assetvault:removeLibrary', (_evt, id) => {
    removeLibrary(id);
    return getState();
  });

  ipcMain.handle('assetvault:getState', () => getState());
  ipcMain.handle('assetvault:getServerInfo', () => ({
    host: bridge.host,
    port: bridge.port,
  }));

  ipcMain.handle('assetvault:openPath', async (_evt, target) => {
    const p = String(target || '').trim();
    if (!p || !fs.existsSync(p)) return { ok: false, error: 'path not found' };
    const err = await shell.openPath(p);
    return { ok: !err, error: err || '' };
  });

  ipcMain.handle('assetvault:fetchUnityDescription', (_evt, name) =>
    findAndFetchDescription(name)
  );
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    // Dev/testing override so a run can be fully headless.
    if (process.env.ASSETVAULT_USER_DATA) {
      app.setPath('userData', process.env.ASSETVAULT_USER_DATA);
    }

    migrateUserData();

    settings = new JsonStore(path.join(app.getPath('userData'), 'asset-vault-settings.json'), {
      libraries: [],
      server: { host: '127.0.0.1', port: 7100 },
    });
    jobsStore = new JsonStore(path.join(app.getPath('userData'), 'asset-vault-jobs.json'), { jobs: [] });
    exportsStore = new JsonStore(path.join(app.getPath('userData'), 'asset-vault-exports.json'), { exports: [] });
    tagsStore = new JsonStore(path.join(app.getPath('userData'), 'asset-vault-tags.json'), { tags: {} });
    metaStore = new JsonStore(path.join(app.getPath('userData'), 'asset-vault-meta.json'), { meta: {} });
    favoritesStore = new JsonStore(path.join(app.getPath('userData'), 'asset-vault-favorites.json'), { favorites: {} });

    // ---- Description & tag enrichment engine -------------------------------
    // Newly discovered assets run through the store lookup in the MAIN process
    // (headless, throttled, survives UI reloads). A fetched description is
    // persisted into the meta store and derived tags are merged into the tag
    // store. Assets keep a fetchedAt marker so they are never re-fetched on
    // every scan poll.
    const libsNow = () => settings.get('libraries') || [];
    tagMap = createPathMap({ store: tagsStore, field: 'tags', getLibraries: libsNow, merge: mergeTagValues });
    metaMap = createPathMap({ store: metaStore, field: 'meta', getLibraries: libsNow, merge: mergeMetaValues });
    favMap = createPathMap({ store: favoritesStore, field: 'favorites', getLibraries: libsNow, merge: (a, b) => a || b });

    const metaOf = (p) => metaMap.get(p) || null;
    const writeMetaEntry = (p, entry) => metaMap.set(p, mergeMetaEntry(metaMap.get(p), entry));
    const tagsMap = () => tagMap.getAll();
    const tagOf = (p) => {
      const v = tagMap.get(p);
      return Array.isArray(v) ? v : [];
    };
    const setTagsFor = (entries) => {
      tagMap.setMany(entries.map((e) => ({ path: e.path, value: e.tags && e.tags.length ? e.tags : null })));
    };

    const enrichment = createEnrichment({
      getMeta: (p) => metaOf(p),
      setMeta: (p, entry) => writeMetaEntry(p, entry),
      getTags: (p) => tagOf(p),
      setTags: (entries) => setTagsFor(entries),
      lookup: (name) => findAndFetchDescription(name),
    });
    // Tests boot the app without network access; they opt out of store lookups.
    const enrichmentEnabled = process.env.ASSETVAULT_NO_ENRICH !== '1';

    // ---- Scoped update (rescan + enrich) -----------------------------------
    const findNodeByRel = (nodes, rel) => {
      for (const n of nodes) {
        if (n.rel === rel) return n;
        if (n.children) {
          const hit = findNodeByRel(n.children, rel);
          if (hit) return hit;
        }
      }
      return null;
    };
    const collectAssetPaths = (node, out = []) => {
      if (node.type === 'asset') out.push(node.path);
      else for (const c of node.children || []) collectAssetPaths(c, out);
      return out;
    };
    const scanWithTagsAndMeta = () => {
      const tagView = tagsMap();
      const metaView = metaMap.getAll();
      const getTagsFor = (absPath) => {
        const v = tagView[path.resolve(absPath)];
        return Array.isArray(v) ? v : [];
      };
      const getMetaFor = (absPath) => {
        const e = metaView[path.resolve(absPath)];
        return e && e.description ? e.description : '';
      };
      return (settings.get('libraries') || []).map((lib) =>
        scanLibrary(lib, { getTags: getTagsFor, getMeta: getMetaFor })
      );
    };
    const runUpdate = async (scope) => {
      const libraries = scanWithTagsAndMeta();
      const targets = [];
      for (const lib of libraries) {
        if (scope.type === 'all' || (scope.type === 'library' && lib.id === (scope.libId || null))) {
          targets.push(...(lib.assets || []).map((a) => ({ path: a.folder, name: a.name })));
        }
      }
      if ((scope.type === 'asset' || scope.type === 'container') && scope.libId) {
        const lib = libraries.find((l) => l.id === scope.libId);
        if (lib) {
          const node = findNodeByRel(lib.tree || [], scope.rel);
          if (node) {
            if (node.type === 'asset') {
              targets.push({ path: node.path, name: node.name });
            } else {
              const paths = new Set(collectAssetPaths(node));
              for (const a of lib.assets || []) {
                if (paths.has(a.folder)) targets.push({ path: a.folder, name: a.name });
              }
            }
          }
        }
      }
      return { libraries, targets };
    };

    // Dev/testing hook: register a library at boot without touching the UI.
    if (process.env.ASSETVAULT_BOOT_LIBRARY) {
      addLibrary(process.env.ASSETVAULT_BOOT_LIBRARY);
    }

    // ---- Pack content index (files inside archives and folders) -----------
    contentIndexer = createContentIndexer({
      cacheDir: path.join(app.getPath('userData'), 'content-index'),
      getUnits: () => {
        const units = [];
        for (const lib of settings.get('libraries') || []) {
          if (!fs.existsSync(lib.path)) continue;
          units.push(...contentUnits(buildHierarchy(scanLibrary(lib))));
        }
        return units;
      },
      concurrency: 2,
    });
    rebaseStores();
    if (process.env.ASSETVAULT_NO_CONTENT_INDEX !== '1') {
      contentIndexer.schedule(5000);
      setInterval(() => contentIndexer.schedule(0), 15 * 60 * 1000).unref();
    }

    const serverCfg = settings.get('server') || { host: '127.0.0.1', port: 7100 };
    bridge = startBridge({
      host: serverCfg.host || '127.0.0.1',
      port: serverCfg.port || 7100,
      getState,
      tags: {
        getAll: () => tagMap.getAll(),
        set: (targetPath, list) => {
          tagMap.set(targetPath, list && list.length ? list : null);
          return tagMap.get(targetPath) || [];
        },
        applyBulk: (entries) => {
          setTagsFor(entries);
          return entries.length;
        },
      },
      meta: {
        getAll: () => metaMap.getAll(),
        set: (targetPath, description) => {
          const prev = metaMap.get(targetPath) || {};
          // Clearing the description keeps the rest of the record (source
          // link, fetch marker); the record is dropped only once it is empty.
          if (!description && !prev.url && !prev.fetchedAt) metaMap.set(targetPath, null);
          else metaMap.set(targetPath, { ...prev, description: description || '' });
          const now = metaMap.get(targetPath);
          return now ? now.description : '';
        },
        // Sets (or clears, with '') a hand-entered source link. A manual link
        // wins over the one the store lookup found, and later lookups never
        // replace it. Clearing it removes the link altogether.
        setUrl: (targetPath, url) => {
          const next = { ...(metaMap.get(targetPath) || {}) };
          if (url) {
            next.url = url;
            next.urlManual = true;
          } else {
            delete next.url;
            delete next.urlManual;
          }
          if (!next.description && !next.url && !next.fetchedAt) metaMap.set(targetPath, null);
          else metaMap.set(targetPath, next);
          const now = metaMap.get(targetPath);
          return now && now.url ? now.url : '';
        },
      },
      favorites: {
        getAll: () => favMap.getAll(),
        set: (targetPath, favorite) => {
          favMap.set(targetPath, favorite ? true : null);
          return !!favMap.get(targetPath);
        },
      },
      libraries: {
        relocate: (id, newPath) => relocateLibrary(id, newPath),
      },
      contentIndex: () => contentIndexer,
      enrichment: enrichmentEnabled
        ? {
          request: (items, opts) => enrichment.request(items, opts),
          status: () => enrichment.status(),
        }
        : null,
      update: {
        run: (scope) => runUpdate(scope),
      },
      onJobsChanged: () => jobsStore.save(),
      agentExports: {
        getAll: () => exportsStore.get('exports') || [],
        add: (record) => {
          const all = exportsStore.get('exports') || [];
          all.push(record);
          exportsStore.set('exports', all.slice(-200));
        },
      },
      onDiag: async (action = '') => {
        if (!mainWindow || mainWindow.isDestroyed()) return { error: 'no window' };
        try {
          if (action.startsWith('resize:')) {
            const [w, h] = action.slice('resize:'.length).split(':').map(Number);
            mainWindow.setContentSize(w, h);
            await new Promise((r) => setTimeout(r, 250));
            return { ok: true, w, h };
          }
          if (action.startsWith('capture:')) {
            const relOrAbs = action.slice('capture:'.length);
            const targetPath = path.isAbsolute(relOrAbs) ? relOrAbs : path.join(process.cwd(), relOrAbs);
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            const img = await mainWindow.webContents.capturePage();
            fs.writeFileSync(targetPath, img.toPNG());
            return { ok: true, file: targetPath };
          }
          let actionJs = '';
          if (action.startsWith('selectRel:')) {
            const rel = action.slice('selectRel:'.length);
            actionJs = `(()=>{const rows=[...document.querySelectorAll('.tree-row')];const r=rows.find(x=>{const n=x.querySelector('.tree-name');return n&&n.textContent===${JSON.stringify(rel)}});if(r)r.click();})();`;
          } else if (action === 'selectFirstCard') {
            actionJs = `(()=>{const c=document.querySelector('.card');if(c)c.click();})();`;
          } else if (action === 'selectLib') {
            // Breadcrumb library crumb -> back to the whole-library view
            actionJs = `(()=>{const c=document.querySelector('#breadcrumb .crumb');if(c)c.click();})();`;
          } else if (action.startsWith('selectCard:')) {
            const name = action.slice('selectCard:'.length);
            actionJs = `(()=>{const cards=[...document.querySelectorAll('.card')];const c=cards.find(x=>{const n=x.querySelector('.card-name');return n&&n.textContent===${JSON.stringify(name)}});if(c)c.click();})();`;
          } else if (action === 'update' || action === 'rescan') {
            actionJs = `(()=>{const b=document.getElementById('btn-update');if(b)b.click();})();`;
          } else if (action === 'agentspop') {
            actionJs = `(()=>{const p=document.getElementById('agents-popover');if(p&&p.classList.contains('hidden')){const b=document.getElementById('btn-agents');if(b)b.click();}})();`;
          } else if (action === 'agentspopoff') {
            actionJs = `(()=>{const p=document.getElementById('agents-popover');if(p)p.classList.add('hidden');})();`;
          } else if (action === 'tagpop') {
            actionJs = `(()=>{const p=document.getElementById('tag-popover');if(p)p.classList.remove('hidden');if(window.renderTagPopover)window.renderTagPopover();})();`;
          } else if (action === 'tagpopoff') {
            actionJs = `(()=>{const p=document.getElementById('tag-popover');if(p)p.classList.add('hidden');})();`;
          } else if (action === 'toggleInspector') {
            actionJs = `(()=>{const b=document.getElementById('btn-toggle-inspector');if(b)b.click();})();`;
          } else if (action.startsWith('search:')) {
            const q = action.slice('search:'.length);
            actionJs = `(()=>{const s=document.getElementById('search');if(s){s.value=${JSON.stringify(q)};s.dispatchEvent(new Event('input'));}})();`;
          } else {
            const tagAction = action.match(/^tag:(.+)$/);
            if (tagAction) {
              const name = decodeURIComponent(tagAction[1]);
              actionJs = `toggleTag(${JSON.stringify(name)});`;
            }
            const themeAction = action.match(/^theme:(.+)$/);
            if (themeAction) {
              actionJs = `(()=>{const s=document.getElementById('theme-select');if(s){s.value=${JSON.stringify(themeAction[1])};s.dispatchEvent(new Event('change'));}})();`;
            }
          }
          const raw = await mainWindow.webContents.executeJavaScript(
            `(async()=>{${actionJs};if(${JSON.stringify(Boolean(actionJs))})await new Promise(r=>setTimeout(r,80));return JSON.stringify((()=>{const q=(s)=>document.querySelectorAll(s).length;const dc=document.getElementById('detail-content');return{libs:q('.lib'),treeRows:q('.tree-row'),cards:q('.card'),dot:(document.getElementById('server-dot')||{}).className||'',detail:(document.querySelector('#detail-content h2')||{}).textContent||'',view:(dc?dc.dataset.view:null)||'',metaRows:q('.meta-row'),descEditors:q('.desc-editor'),tagInputs:q('#detail-content .tag-add-row input'),cascadeToggles:q('#detail-content .cascade-toggle'),tagSuggestions:q('#detail-content .tag-suggest-item'),contTagChips:q('#detail-content .detail-tags .detail-tag'),updateBtn:(document.getElementById('btn-update')||{}).textContent||'',updateStatus:(document.getElementById('update-status')||{}).textContent||'',updateStatusShown:!!(document.getElementById('update-status')&&!document.getElementById('update-status').classList.contains('hidden')),importHeading:[...document.querySelectorAll('#detail-content .detail-section-title')].map(e=>e.textContent).filter(t=>/^Import/i.test(t))[0]||'',importBtn:(document.querySelector('.import-btn')||{}).textContent||'',importBtnDisabled:!!(document.querySelector('.import-btn')||{}).disabled,importFiles:[...document.querySelectorAll('#detail-content .file-list .importable-file')].map(e=>e.textContent),fileRows:q('#detail-content .file-list li'),openPathBtns:q('#detail-content .open-path-btn'),pathTexts:q('#detail-content .path-text'),agentsBtn:((document.getElementById('btn-agents')||{}).textContent||'').trim(),agentsCount:(document.getElementById('agents-count')||{}).textContent||'',agentRows:q('#agents-popover .agent-row'),exportRows:q('#agents-popover .export-row'),agentsOpen:!!(document.getElementById('agents-popover')&&!document.getElementById('agents-popover').classList.contains('hidden')),agentsHit:(()=>{const p=document.getElementById('agents-popover');if(!p||p.classList.contains('hidden'))return false;const r=p.getBoundingClientRect();const e=document.elementFromPoint(r.left+r.width/2,r.top+Math.min(40,r.height/2));return !!(e&&p.contains(e));})(),theme:document.documentElement.dataset.theme||'',splitters:q('.splitter'),sbW:parseInt(getComputedStyle(document.getElementById('sidebar')).width)||0,trw:[...document.querySelectorAll('.tree-row')].slice(0,8).map(r=>r.style.paddingLeft),rr:window.__pvRenders||0,brandImg:(document.querySelector('.brand-mark')||{}).getAttribute&&(document.querySelector('.brand-mark').getAttribute('src')||'').split('/').pop()||'',brandW:(document.querySelector('.brand-mark')||{}).naturalWidth||0,accent:getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),font:getComputedStyle(document.body).fontFamily.split(',')[0].replace(/['"]/g,'').trim(),bg:getComputedStyle(document.body).backgroundColor,text:getComputedStyle(document.body).color,popRows:q('.pop-row'),cnt:(document.getElementById('filter-count')||{}).textContent||'',unity:(document.getElementById('unity-state')||{}).textContent||'',unityDot:(document.getElementById('unity-dot')||{}).className||''};})())})()`
          );
          return JSON.parse(raw);
        } catch (err) {
          return { error: String((err && err.message) || err) };
        }
      },
    });
    bridge.listen().catch((err) => {
      console.error('Bridge failed to start:', err);
    });

    registerIpc();
    createWindow();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      try { bridge.server.close(); } catch (_) { /* ignore */ }
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}