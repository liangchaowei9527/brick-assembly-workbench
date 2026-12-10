import type { ReadLDrawPart } from './ldraw';

type Entry = [offset: number, length: number, deflate: 0 | 1];

export async function openLDrawLibrary(): Promise<ReadLDrawPart> {
  const directory = `${import.meta.env.BASE_URL}ldraw-library/`;
  let entries: Record<string, Entry> = {};
  try {
    const manifest = await fetch(`${directory}index.json`, { signal: AbortSignal.timeout(5000) });
    if (manifest.ok && manifest.headers.get('content-type')?.includes('application/json')) {
      const data: unknown = await manifest.json();
      if (data && typeof data === 'object' && !Array.isArray(data)) entries = data as Record<string, Entry>;
    }
  } catch { /* A model can still contain its own geometry when the local library is unavailable. */ }

  return async name => {
    const entry = Object.hasOwn(entries, name) && entries[name];
    if (!Array.isArray(entry)) return undefined;
    const [offset, length, deflate] = entry;
    try {
      const range = `${offset}-${offset + length - 1}`;
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1) return undefined;
      const response = await fetch(`${directory}parts.zip`, {
        headers: { Range: `bytes=${range}` }, signal: AbortSignal.timeout(10_000),
      });
      if (response.status !== 206 || !response.body || !response.headers.get('content-range')?.startsWith(`bytes ${range}/`)) {
        await response.body?.cancel();
        return undefined;
      }
      const decoded = deflate ? new Response(response.body.pipeThrough(new DecompressionStream('deflate-raw'))) : response;
      return await decoded.text();
    } catch { return undefined; }
  };
}
