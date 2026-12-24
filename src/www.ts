// Copies the bundled story pages into the app's document folder so they open as normal web files
// (relative links between pages keep working). Only files whose content changed are copied again,
// so an EAS Update that changes a page or a picture only re-copies that file.
import { Asset } from 'expo-asset';
import * as FS from 'expo-file-system/legacy';
import { PACKS, WWW, WWW_VERSION } from './wwwManifest';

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
  // several small files travel in one pack file; unpack only the packs that hold a changed file
  const packs = PACKS.map(([mod, ent]) => ({ mod, ent: ent.filter(([p, h]) => done.files[p] !== h) })).filter((x) => x.ent.length);
  const total = todo.length + packs.reduce((a, x) => a + x.ent.length, 0);
  const dirs = new Set<string>();
  for (const [p] of [...todo, ...packs.flatMap((x) => x.ent)]) {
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
    onProgress?.(n, total);
  }
  let ok = true;
  for (const { mod, ent } of packs) {
    try {
      const a = Asset.fromModule(mod);
      await a.downloadAsync();
      const from = a.localUri || a.uri;
      for (const [p, h, position, length] of ent) {
        const data = await FS.readAsStringAsync(from, { encoding: FS.EncodingType.Base64, position, length });
        await FS.writeAsStringAsync(WWW_DIR + p, data, { encoding: FS.EncodingType.Base64 });
        done.files[p] = h;
        onProgress?.(++n, total);
      }
    } catch (e) {
      // keep the app usable and try this pack again at the next start
      console.warn('unpack failed', e);
      ok = false;
    }
  }
  if (ok) done.v = WWW_VERSION;
  await FS.writeAsStringAsync(DONE, JSON.stringify(done));
  return WWW_DIR + 'index.html';
}
