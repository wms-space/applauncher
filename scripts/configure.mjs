#!/usr/bin/env node
/**
 * AppLauncher build-time configuration.
 *
 * - Copies the static web app into `dist/`
 * - Injects the launcher shell into every HTML page
 * - Generates `src-tauri/tauri.generated.conf.json`
 * - Regenerates the app icons when the icon source changes
 *
 * Run it with `npm run configure` (or through `npm run dev` / `npm run build`).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_FILE = join(ROOT, 'app.config.json');
const DIST_DIR = join(ROOT, 'dist');
const SHELL_DIR = join(ROOT, 'shell');
const SHELL_OUT_DIR = join(DIST_DIR, '_applauncher');
const TAURI_DIR = join(ROOT, 'src-tauri');
const GENERATED_CONFIG_FILE = join(TAURI_DIR, 'tauri.generated.conf.json');

const LANGUAGES = new Set(['auto', 'zh', 'en', 'th']);

const DEFAULTS = {
  name: 'AppLauncher',
  identifier: 'com.example.applauncher',
  version: '0.1.0',
  icon: 'assets/icon.png',
  entry: 'index.html',
  webDir: 'webapp',
  language: 'auto',
  contextMenu: true,
  errorOverlay: true,
  window: {
    width: 1200,
    height: 800,
    minWidth: 480,
    minHeight: 320,
    resizable: true,
    fullscreen: false,
    maximized: false,
    center: true,
  },
};

function fail(message) {
  console.error(`\n[applauncher] ${message}\n`);
  process.exit(1);
}

function warn(message) {
  console.warn(`[applauncher] warning: ${message}`);
}

function log(message) {
  console.log(`[applauncher] ${message}`);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`cannot read ${relative(ROOT, file)}: ${error.message}`);
  }
}

function normalizeRelativePath(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`"${field}" must be a non-empty relative path.`);
  }
  const normalized = value.trim().replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    fail(`"${field}" must be relative to the project root.`);
  }
  const parts = normalized.split('/');
  if (parts.includes('..')) {
    fail(`"${field}" must not contain "..".`);
  }
  return parts.filter((part) => part !== '' && part !== '.').join('/');
}

/**
 * Resolves a user supplied input path (web directory, icon) against the
 * project root. Absolute paths, `..` and `~/` are allowed here.
 */
function resolveInputPath(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`"${field}" must be a non-empty path.`);
  }
  let input = value.trim();
  if (input === '~') {
    input = homedir();
  } else if (input.startsWith('~/') || input.startsWith('~\\')) {
    input = join(homedir(), input.slice(2));
  }
  return resolve(ROOT, input);
}

// ---------------------------------------------------------------------------
// Load and validate app.config.json
// ---------------------------------------------------------------------------
const raw = readJson(CONFIG_FILE);
const config = {
  ...DEFAULTS,
  ...raw,
  window: { ...DEFAULTS.window, ...(raw.window ?? {}) },
};

if (typeof config.name !== 'string' || config.name.trim() === '') {
  fail('"name" must be a non-empty string.');
}
config.name = config.name.trim();

if (
  typeof config.identifier !== 'string' ||
  !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(config.identifier)
) {
  fail(
    `"identifier" must be a reverse-DNS identifier using only letters, digits, hyphens and dots (got ${JSON.stringify(
      config.identifier,
    )}).`
  );
}

if (
  typeof config.version !== 'string' ||
  !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(config.version)
) {
  fail('"version" must be a semantic version such as "1.2.3".');
}

config.entry = normalizeRelativePath(config.entry, 'entry');

if (config.icon !== null && config.icon !== undefined) {
  if (typeof config.icon !== 'string' || config.icon.trim() === '') {
    fail('"icon" must be a path string or null.');
  }
} else {
  config.icon = null;
}

if (!LANGUAGES.has(config.language)) {
  fail(`"language" must be one of: ${[...LANGUAGES].join(', ')}.`);
}

for (const key of ['contextMenu', 'errorOverlay']) {
  if (typeof config[key] !== 'boolean') {
    fail(`"${key}" must be true or false.`);
  }
}

const win = config.window;
for (const key of ['width', 'height', 'minWidth', 'minHeight']) {
  const value = win[key];
  if (!Number.isFinite(value) || value < 1) {
    fail(`"window.${key}" must be a positive number.`);
  }
  win[key] = Math.round(value);
}
for (const key of ['resizable', 'fullscreen', 'maximized', 'center']) {
  if (typeof win[key] !== 'boolean') {
    fail(`"window.${key}" must be true or false.`);
  }
}
if (win.minWidth > win.width || win.minHeight > win.height) {
  warn('window.minWidth/minHeight is larger than the initial window size.');
}

const webDir = resolveInputPath(config.webDir, 'webDir');
if (!existsSync(webDir) || !statSync(webDir).isDirectory()) {
  fail(`webDir "${config.webDir}" does not exist or is not a directory.`);
}

// ---------------------------------------------------------------------------
// Assemble dist/
// ---------------------------------------------------------------------------
log(`copying ${config.webDir}/ -> dist/`);
rmSync(DIST_DIR, { recursive: true, force: true });
cpSync(webDir, DIST_DIR, { recursive: true });

if (existsSync(SHELL_OUT_DIR)) {
  fail('the web app must not contain a "_applauncher" directory (it is reserved by the launcher).');
}

const entryPath = join(DIST_DIR, ...config.entry.split('/'));
if (!existsSync(entryPath) || !statSync(entryPath).isFile()) {
  fail(`entry "${config.entry}" was not found in "${config.webDir}".`);
}

const INJECT_MARKER = '<!-- applauncher:shell -->';
const INJECT_SNIPPET = [
  INJECT_MARKER,
  '<script src="/_applauncher/config.js"></script>',
  '<script src="/_applauncher/loader.js" defer></script>',
  '<!-- /applauncher:shell -->',
  '',
].join('\n');

function* walk(directory) {
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, item.name);
    if (item.isDirectory()) {
      yield* walk(fullPath);
    } else if (item.isFile()) {
      yield fullPath;
    }
  }
}

function injectShell(file) {
  // latin1 is byte-transparent: the page is only touched by inserting an
  // ASCII snippet, so whatever encoding it uses is preserved exactly.
  const html = readFileSync(file, 'latin1');
  if (html.includes(INJECT_MARKER)) {
    return false;
  }
  const eol = html.includes('\r\n') ? '\r\n' : '\n';
  const snippet = INJECT_SNIPPET.replace(/\n/g, eol);
  const bodyIndex = html.toLowerCase().lastIndexOf('</body>');
  const output =
    bodyIndex === -1
      ? `${html}${eol}${snippet}`
      : `${html.slice(0, bodyIndex)}${snippet}${html.slice(bodyIndex)}`;
  writeFileSync(file, output, 'latin1');
  return true;
}

let injectedPages = 0;
for (const file of walk(DIST_DIR)) {
  if (extname(file).toLowerCase() === '.html' && injectShell(file)) {
    injectedPages += 1;
  }
}

// The loader shell itself.
if (!existsSync(join(SHELL_DIR, 'loader.js'))) {
  fail('shell/loader.js is missing.');
}
mkdirSync(SHELL_OUT_DIR, { recursive: true });
cpSync(join(SHELL_DIR, 'loader.js'), join(SHELL_OUT_DIR, 'loader.js'));

const runtimeConfig = {
  name: config.name,
  version: config.version,
  builtAt: new Date().toISOString(),
  language: config.language,
  contextMenu: config.contextMenu,
  errorOverlay: config.errorOverlay,
};
writeFileSync(
  join(SHELL_OUT_DIR, 'config.js'),
  [
    '/* Generated by scripts/configure.mjs - do not edit. */',
    `window.__APPLAUNCHER__ = Object.freeze(${JSON.stringify(runtimeConfig, null, 2)});`,
    '',
  ].join('\n')
);

// ---------------------------------------------------------------------------
// Generate the Tauri configuration merged by the CLI (--config)
// ---------------------------------------------------------------------------
const tauriConfig = {
  $schema: 'https://schema.tauri.app/config/2',
  productName: config.name,
  version: config.version,
  identifier: config.identifier,
  app: {
    windows: [
      {
        label: 'main',
        title: config.name,
        url: config.entry,
        width: win.width,
        height: win.height,
        minWidth: win.minWidth,
        minHeight: win.minHeight,
        resizable: win.resizable,
        fullscreen: win.fullscreen,
        maximized: win.maximized,
        center: win.center,
        dragDropEnabled: false,
        // Page zoom hotkeys are disabled: on macOS trackpad pinch they call
        // plugin:webview|set_webview_zoom (blocked by the default ACL) and
        // they also conflict with map/drawing pinch-to-zoom.
        zoomHotkeysEnabled: false,
      },
    ],
  },
};
writeFileSync(GENERATED_CONFIG_FILE, `${JSON.stringify(tauriConfig, null, 2)}\n`);

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------
function generateIcons() {
  if (!config.icon) {
    return;
  }
  const source = resolveInputPath(config.icon, 'icon');
  if (!existsSync(source)) {
    fail(`icon "${config.icon}" does not exist.`);
  }

  const hash = createHash('sha256').update(readFileSync(source)).digest('hex');
  const marker = join(TAURI_DIR, '.icon-source-hash');
  const icons = join(TAURI_DIR, 'icons');
  const upToDate =
    existsSync(marker) &&
    readFileSync(marker, 'utf8').trim() === hash &&
    existsSync(join(icons, 'icon.ico')) &&
    existsSync(join(icons, 'icon.icns'));

  if (upToDate) {
    return;
  }

  const cli = join(ROOT, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  if (!existsSync(cli)) {
    warn('Tauri CLI not installed; keeping the existing icons. Run "npm install" and retry.');
    return;
  }

  log('generating app icons ...');
  const result = spawnSync(
    process.execPath,
    [cli, 'icon', source, '--output', icons],
    { cwd: ROOT, stdio: 'inherit' }
  );
  if (result.status !== 0) {
    fail('icon generation failed.');
  }
  writeFileSync(marker, `${hash}\n`);
}

generateIcons();

log(`app:       ${config.name} ${config.version}`);
log(`entry:     ${config.entry}`);
log(`pages:     ${injectedPages} HTML file(s) instrumented`);
log(`config:    ${relative(ROOT, GENERATED_CONFIG_FILE)}`);
log('done.');
