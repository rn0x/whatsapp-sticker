import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { safeFileStem } from './ids.mjs';

export async function ensureDirs(paths) {
  await Promise.all(
    [...new Set(paths)].map((dir) => fs.mkdir(dir, { recursive: true })),
  );
}

export async function ensureRuntimeDirs(config) {
  const dirs = [
    config.paths.dataDir,
    path.dirname(config.paths.dbPath),
    config.paths.mediaDir,
    path.join(config.paths.mediaDir, 'sources'),
    path.join(config.paths.mediaDir, 'stickers'),
    path.join(config.paths.mediaDir, 'audio'),
    config.paths.tmpDir,
    config.paths.authDataPath,
  ];
  await ensureDirs(dirs);
  return dirs;
}

export function safeJoin(baseDir, ...parts) {
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, ...parts);
  const relative = path.relative(resolvedBase, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Path traversal attempt blocked');
  }
  return resolved;
}

export function taskDir(baseTmpDir, id) {
  return safeJoin(baseTmpDir, `job-${safeFileStem(id)}-${Date.now()}`);
}

export async function pathExists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

export async function statSafe(target) {
  try {
    return await fs.stat(target);
  } catch {
    return null;
  }
}

export async function fileSize(target) {
  const stat = await statSafe(target);
  return stat?.isFile() ? stat.size : -1;
}

export async function sha256File(target) {
  const hash = createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = createReadStream(target);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', resolve);
  });
  return hash.digest('hex');
}

export async function readFileLimited(target, maxBytes) {
  const stat = await statSafe(target);
  if (!stat?.isFile()) throw new Error('File not found');
  if (stat.size > maxBytes) {
    const error = new Error(`File exceeds allowed size (${stat.size} > ${maxBytes})`);
    error.code = 'MEDIA_TOO_LARGE';
    throw error;
  }
  return fs.readFile(target);
}

export async function readBase64Limited(target, maxBytes) {
  const buffer = await readFileLimited(target, maxBytes);
  return buffer.toString('base64');
}

export async function moveFile(source, destination) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  try {
    await fs.rename(source, destination);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await fs.copyFile(source, destination);
    await fs.unlink(source);
  }
  return destination;
}

export async function copyFileSafe(source, destination) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.copyFile(source, destination);
  return destination;
}

export async function removeFile(target) {
  try {
    await fs.unlink(target);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export async function removeDir(target) {
  try {
    await fs.rm(target, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Best-effort cleanup: never fail a job because a temp folder is locked.
  }
}

export async function writeFileSafe(target, data) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, data);
  await fs.rename(temp, target);
  return target;
}

export function extensionForMime(mime) {
  const map = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'video/3gpp': '3gp',
    'audio/ogg': 'ogg',
    'audio/opus': 'opus',
    'audio/mpeg': 'mp3',
    'audio/mp4': 'm4a',
    'audio/aac': 'aac',
    'audio/wav': 'wav',
  };
  return map[mime] ?? 'bin';
}
