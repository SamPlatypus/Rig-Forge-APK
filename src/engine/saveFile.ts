import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export interface SaveStatus {
  kind: 'busy' | 'saved' | 'failed';
  message: string;
}

const listeners = new Set<(status: SaveStatus) => void>();

/** Reports saves on Android, where there is no browser to show them. Returns a function that stops it. */
export function onSaveStatus(listener: (status: SaveStatus) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const announce = (kind: SaveStatus['kind'], message: string) =>
  listeners.forEach((listener) => listener({ kind, message }));

/** Error codes of the Filesystem plugin. */
const PERMISSION_DENIED = 'OS-PLUG-FILE-0007';
const NOT_FOUND = 'OS-PLUG-FILE-0008';

const errorCode = (err: unknown) => (err as { code?: string } | null)?.code;

/** A multiple of 3, so that each piece of base64 can be decoded on its own. */
const CHUNK_BYTES = 3 * 256 * 1024;

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function writeInChunks(blob: Blob, path: string, directory: Directory): Promise<void> {
  for (let start = 0; start < blob.size; start += CHUNK_BYTES) {
    const data = await toBase64(blob.slice(start, start + CHUNK_BYTES));
    if (start === 0) await Filesystem.writeFile({ path, data, directory, recursive: true });
    else await Filesystem.appendFile({ path, data, directory });
  }
}

async function existsInDocuments(path: string): Promise<boolean> {
  try {
    await Filesystem.stat({ path, directory: Directory.Documents });
    return true;
  } catch (err) {
    if (errorCode(err) === NOT_FOUND) return false;
    throw err;
  }
}

/**
 * Writes the file under the first free name (pip.json, pip-2.json, ...), so nothing is overwritten.
 * Returns that name, or null on Android 10 and older, where the app may not write to Documents.
 */
async function saveToDocuments(blob: Blob, filename: string): Promise<string | null> {
  const dot = filename.indexOf('.');
  let failures = 0;
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? filename : `${filename.slice(0, dot)}-${n}${filename.slice(dot)}`;
    try {
      if (await existsInDocuments(name)) continue;
      await writeInChunks(blob, name, Directory.Documents);
      return name;
    } catch (err) {
      if (errorCode(err) === PERMISSION_DENIED) return null;
      // A file from an earlier install can be hidden from the app and still block its name.
      failures += 1;
      if (failures === 3) throw err;
    }
  }
}

async function openShareMenu(blob: Blob, filename: string): Promise<void> {
  const path = `exports/${filename}`;
  await writeInChunks(blob, path, Directory.Cache);
  const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache });
  await Share.share({ title: filename, files: [uri], dialogTitle: `Share ${filename}` });
}

function downloadInBrowser(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 400);
}

let saving = false;

/**
 * Saves a file the user asked for and returns whether it was saved. A browser downloads it. The
 * Android app ignores downloads, so there it goes to the Documents folder and the Share menu.
 */
export async function saveFile(blob: Blob, filename: string): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) {
    downloadInBrowser(blob, filename);
    return true;
  }
  if (saving) return false;
  saving = true;
  announce('busy', `Saving ${filename}…`);
  try {
    let savedAs: string | null = null;
    let problem = '';
    try {
      savedAs = await saveToDocuments(blob, filename);
    } catch (err) {
      problem = err instanceof Error ? ` (${err.message})` : '';
    }

    let shared = false;
    try {
      await openShareMenu(blob, filename);
      shared = true;
    } catch {
      // Closing the Share menu also ends up here. That is fine if the file is in Documents.
    }

    if (savedAs) announce('saved', `Saved to your Documents folder as ${savedAs}`);
    else if (shared) announce('saved', `Shared ${filename}`);
    else announce('failed', `${filename} was not saved${problem}. Try again and pick an app in the Share menu.`);
    return savedAs !== null || shared;
  } finally {
    saving = false;
  }
}
