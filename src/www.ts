// Copies the bundled story pages into the app's document folder so they open as normal web files
// (relative links between pages keep working). Only files whose content changed are copied again,
// so an EAS Update that changes a page or a picture only re-copies that file.
import { Asset } from 'expo-asset';
import * as FS from 'expo-file-system/legacy';
import { WWW, WWW_VERSION } from './wwwManifest';

export const WWW_DIR = FS.documentDirectory + 'www/';
const DONE = FS.documentDirectory + 'www.json';

type Done = { v: string; files: Record<string, string> };

async function readDone(): Promise<Done> {
  try {
    return JSON.parse(await FS.readAsStringAsync(DONE));
  } catch {
    return { v: '', files: {} };
  }
}

export async function installWww(onProgress?: (n: number, total: number) => void): Promise<string> {
  const done = await readDone();
  if (done.v === WWW_VERSION) return WWW_DIR + 'index.html';
  const todo = WWW.filter(([p, h]) => done.files[p] !== h);
  const dirs = new Set<string>();
  for (const [p] of todo) {
    const i = p.lastIndexOf('/');
    if (i > 0) dirs.add(p.slice(0, i));
  }
  await FS.makeDirectoryAsync(WWW_DIR, { intermediates: true }).catch(() => {});
  for (const d of dirs) await FS.makeDirectoryAsync(WWW_DIR + d, { intermediates: true }).catch(() => {});
  let n = 0;
  const step = 8;
  for (let i = 0; i < todo.length; i += step) {
    await Promise.all(
      todo.slice(i, i + step).map(async ([p, h, mod]) => {
        const a = Asset.fromModule(mod);
        await a.downloadAsync();
        const to = WWW_DIR + p;
        await FS.deleteAsync(to, { idempotent: true });
        await FS.copyAsync({ from: a.localUri || a.uri, to });
        done.files[p] = h;
      }),
    );
    n = Math.min(todo.length, i + step);
    onProgress?.(n, todo.length);
  }
  done.v = WWW_VERSION;
  await FS.writeAsStringAsync(DONE, JSON.stringify(done));
  return WWW_DIR + 'index.html';
}
