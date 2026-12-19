#!/usr/bin/env node
/**
 * Builds a standalone `webapp.pack` from `dist/`.
 *
 * Layout:
 *   [entry data ...][index JSON][index length u64 LE][magic 16 bytes]
 *
 * Each entry is either stored (already-compressed media, large files) or
 * compressed (text-like assets). The runtime reads the trailer index and serves
 * files through the custom `app://` Tauri protocol.
 */
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  writeSync,
} from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = join(ROOT, 'dist');
const MAGIC = Buffer.from('APPLAUNCHER_PACK', 'ascii');
const ALIGN = 64 * 1024;
const ALIGN_THRESHOLD = 1024 * 1024;

const outFlag = process.argv.indexOf('--out');
const OUT_FILE = outFlag === -1 ? join(ROOT, 'webapp.pack') : resolve(process.argv[outFlag + 1]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.geojson': 'application/geo+json',
  '.gltf': 'model/gltf+json',
  '.glb': 'model/gltf-binary',
  '.pbf': 'application/x-protobuf',
  '.pmtiles': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.zip': 'application/zip',
};

const TEXT_EXTENSIONS = new Set([
  '.html', '.htm', '.js', '.mjs', '.cjs', '.css', '.json', '.map', '.geojson',
  '.gltf', '.wasm', '.svg', '.xml', '.txt', '.md', '.csv', '.webmanifest',
]);

const ZSTD_AVAILABLE = typeof zlib.zstdCompressSync === 'function';

function mimeFor(file) {
  return MIME[extname(file).toLowerCase()] || 'application/octet-stream';
}

function shouldCompress(file, size) {
  return size >= 512 && TEXT_EXTENSIONS.has(extname(file).toLowerCase());
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buffer, previous = 0) {
  let c = (previous ^ 0xffffffff) >>> 0;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function* walk(directory) {
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, item.name);
    if (item.isDirectory()) yield* walk(full);
    else if (item.isFile()) yield full;
  }
}

function alignUp(value, alignment) {
  return Math.ceil(value / alignment) * alignment;
}

function resolveInputPath(value) {
  let input = value;
  if (input === '~') input = homedir();
  else if (input.startsWith('~/') || input.startsWith('~\\')) input = join(homedir(), input.slice(2));
  return resolve(ROOT, input);
}

if (!existsSync(DIST_DIR) || !statSync(DIST_DIR).isDirectory()) {
  console.error('[pack] dist/ not found. Run `npm run configure` first.');
  process.exit(1);
}

const appConfig = JSON.parse(readFileSync(join(ROOT, 'app.config.json'), 'utf8'));
const entryPage = appConfig.entry || 'index.html';

// Include the launcher icon so the runtime can set the window/taskbar icon.
let iconEntry = null;
if (appConfig.icon) {
  const iconSource = resolveInputPath(appConfig.icon);
  if (existsSync(iconSource) && extname(iconSource).toLowerCase() === '.png') {
    const target = join(DIST_DIR, '_applauncher', 'icon.png');
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(iconSource, target);
    iconEntry = '_applauncher/icon.png';
  }
}

const files = [...walk(DIST_DIR)].sort();

const out = openSync(OUT_FILE, 'w');
const zeroChunk = Buffer.alloc(ALIGN);
const entries = {};
let position = 0;
let rawBytes = 0;
let storedCount = 0;
let compressedCount = 0;

for (const file of files) {
  const path = relative(DIST_DIR, file).split(sep).join('/');
  const size = statSync(file).size;
  rawBytes += size;
  const mime = mimeFor(path);
  const compress = shouldCompress(path, size);

  if (compress) {
    const offset = position;
    const data = readFileSync(file);
    const encoded = ZSTD_AVAILABLE
      ? zlib.zstdCompressSync(data, {
          params: { [zlib.constants.ZSTD_c_compressionLevel]: 3 },
        })
      : zlib.deflateSync(data, { level: 6 });
    writeSync(out, encoded, 0, encoded.length, position);
    position += encoded.length;
    entries[path] = {
      mime,
      offset,
      size,
      stored: encoded.length,
      method: ZSTD_AVAILABLE ? 'zstd' : 'deflate',
      crc32: crc32(data),
    };
    compressedCount += 1;
  } else {
    // Only align large media entries; aligning thousands of small tiles
    // wastes a lot of space for no benefit with buffered reads.
    if (size >= ALIGN_THRESHOLD) {
      const aligned = alignUp(position, ALIGN);
      if (aligned > position) {
        writeSync(out, zeroChunk, 0, aligned - position, position);
        position = aligned;
      }
    }
    const offset = position;
    const source = openSync(file, 'r');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let readPosition = 0;
    let checksum = 0;
    for (;;) {
      const read = readSync(source, buffer, 0, buffer.length, readPosition);
      if (read === 0) break;
      const chunk = buffer.subarray(0, read);
      writeSync(out, chunk, 0, read, position);
      position += read;
      readPosition += read;
      checksum = crc32(chunk, checksum);
    }
    closeSync(source);
    entries[path] = {
      mime,
      offset,
      size,
      stored: size,
      method: 'store',
      crc32: checksum,
    };
    storedCount += 1;
  }

  const entry = entries[path];
  if (entry.offset + entry.stored !== position) {
    throw new Error(
      `internal pack error for ${path}: offset ${entry.offset} + stored ${entry.stored} != ${position}`
    );
  }
}

const index = {
  format: 'applauncher-pack',
  version: 1,
  name: appConfig.name,
  appVersion: appConfig.version,
  identifier: appConfig.identifier,
  icon: iconEntry,
  entry: entryPage,
  entries,
};
const indexBytes = Buffer.from(JSON.stringify(index));
writeSync(out, indexBytes, 0, indexBytes.length, position);
position += indexBytes.length;

const lengthBytes = Buffer.alloc(8);
lengthBytes.writeBigUInt64LE(BigInt(indexBytes.length));
writeSync(out, lengthBytes, 0, lengthBytes.length, position);
position += lengthBytes.length;
writeSync(out, MAGIC, 0, MAGIC.length, position);
position += MAGIC.length;
closeSync(out);

const packSize = statSync(OUT_FILE).size;
if (packSize !== position) {
  throw new Error(`pack size mismatch: wrote ${position} bytes, file has ${packSize}`);
}
const ratio = packSize > 0 ? rawBytes / packSize : 0;
console.log(
  `[pack] ${files.length} files, ${(rawBytes / 1048576).toFixed(2)} MiB raw -> ` +
    `${(packSize / 1048576).toFixed(2)} MiB pack (${ratio.toFixed(2)}x)`
);
console.log(`[pack] ${storedCount} stored, ${compressedCount} compressed (${ZSTD_AVAILABLE ? 'zstd' : 'deflate'})`);
console.log(`[pack] entry: ${entryPage}`);
console.log(`[pack] wrote ${relative(process.cwd(), OUT_FILE) || OUT_FILE}`);
