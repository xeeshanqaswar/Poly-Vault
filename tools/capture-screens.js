'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 7100;
const BASE = `http://127.0.0.1:${PORT}`;

const electronExe = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe');
const sampleLib = path.join(__dirname, '..', 'sample-library', 'Demo Assets');
const tag = process.argv[2] || 'baseline';
const outDir = path.join(__dirname, '..', 'docs', 'ux-redesign', 'screenshots', tag);
fs.mkdirSync(outDir, { recursive: true });

async function waitForServer(ms = 15000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/status`);
      if (res.ok) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('bridge did not come up');
}

async function diag(action) {
  const res = await fetch(`${BASE}/__diag?action=${encodeURIComponent(action)}`);
  return res.json();
}

async function waitForLibrary(ms = 15000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const j = await diag('');
      if (j && j.libs >= 1 && j.cards >= 1) {
        return;
      }
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 400));
  }
}

async function captureSession({ bootLib, screenshots }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assetvault-capture-'));
  const userData = path.join(root, 'userData');
  const env = {
    ...process.env,
    ASSETVAULT_USER_DATA: userData,
    ASSETVAULT_NO_ENRICH: '1',
  };
  if (bootLib) {
    env.ASSETVAULT_BOOT_LIBRARY = bootLib;
  }

  const child = spawn(electronExe, ['.', `--user-data-dir=${userData}`], {
    cwd: path.join(__dirname, '..'),
    env,
    stdio: 'ignore',
  });

  try {
    await waitForServer();
    if (bootLib) {
      await waitForLibrary();
    }
    await new Promise((r) => setTimeout(r, 1500)); // allow renderer to finish initial render
    for (const step of screenshots) {
      if (step.resize) {
        await diag(`resize:${step.resize[0]}:${step.resize[1]}`);
        await new Promise((r) => setTimeout(r, 400));
      }
      if (step.action) {
        await diag(step.action);
        await new Promise((r) => setTimeout(r, 300));
      }
      if (step.wait) {
        await new Promise((r) => setTimeout(r, step.wait));
      }
      const dest = path.join(outDir, step.file);
      await diag(`capture:${dest}`);
      console.log(`captured ${step.file}`);
    }
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 1000));
  }
}

(async () => {
  console.log('Capturing populated library screenshots...');
  await captureSession({
    bootLib: sampleLib,
    screenshots: [
      { resize: [1440, 900], file: `${tag}-1440x900-default.png` },
      { resize: [1280, 800], file: `${tag}-1280x800-default.png` },
      { resize: [1024, 720], file: `${tag}-1024x720-default.png` },
      { action: 'selectFirstCard', file: `${tag}-asset-selected.png` },
      { action: 'selectRel:Furniture', file: `${tag}-folder-selected.png` },
      { action: 'toggleInspector', file: `${tag}-inspector-collapsed.png` },
      { action: 'toggleInspector', file: `${tag}-inspector-restored.png` },
      { action: 'search:nonexistentkeyword', file: `${tag}-search-empty-state.png` },
      { action: 'search:', file: `${tag}-search-cleared.png` },
      { action: 'tagpop', file: `${tag}-tag-popover.png` },
      { action: 'tagpopoff', file: `${tag}-tag-popover-closed.png` },
      { action: 'agentspop', file: `${tag}-agents-popover.png` },
      { action: 'agentspopoff', file: `${tag}-agents-popover-closed.png` },
      { action: 'theme:dark', file: `${tag}-theme-dark.png` },
      { action: 'theme:light', file: `${tag}-theme-light.png` },
    ],
  });

  console.log('Capturing empty library screenshots...');
  await captureSession({
    bootLib: null,
    screenshots: [
      { resize: [1280, 800], file: `${tag}-empty-library.png` },
    ],
  });

  console.log('Done capturing screenshots!');
  process.exit(0);
})().catch((err) => {
  console.error('Capture failed:', err);
  process.exit(1);
});
