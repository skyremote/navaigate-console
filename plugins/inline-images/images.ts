export interface GeneratedImage { id: string; threadId: string; turnId: string; path: string; }
interface Row { id?: string; kind?: string; workKind?: string; status?: string; threadId?: string; turnId?: string | null; path?: string | null; error?: string | null; children?: unknown; }
export function collectImages(rows: readonly unknown[]): GeneratedImage[] {
  const found = new Map<string, GeneratedImage>();
  const walk = (items: readonly unknown[]) => {
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Row;
      if (Array.isArray(row.children)) walk(row.children);
      if (row.kind === 'work' && row.workKind === 'image-generation' && row.status === 'completed' && !row.error && row.path && row.id && row.threadId && row.turnId && /^(\/|[a-z]:[\\/])/i.test(row.path)) {
        const key = `${row.threadId}:${row.turnId}:${row.path}`;
        found.set(key, {id: row.id, threadId: row.threadId, turnId: row.turnId, path: row.path});
      }
    }
  };
  walk(rows);
  return [...found.values()];
}
export function imageUrl(image: GeneratedImage) {
  return `/api/v1/threads/${encodeURIComponent(image.threadId)}/host-files/${image.path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`;
}
export function findAnchor(doc: Document, image: GeneratedImage): HTMLElement | null {
  const rows = Array.from(doc.querySelectorAll<HTMLElement>('[data-timeline-row-id]'));
  // Collapsed activity bundles contain the turn ID. Prefer their outer measured row,
  // and never place a preview beneath a prompt from a later turn.
  const matching = rows.filter(row => {
    const id = row.dataset.timelineRowId || '';
    return id.startsWith(image.threadId + ':') && (id.includes(':' + image.turnId + ':') || id.includes('|turn:' + image.turnId + '|') || id === image.id);
  });
  const outer = matching.filter(row => !row.parentElement?.closest('[data-timeline-row-id]'));
  return outer.at(-1) || matching.at(-1) || null;
}
