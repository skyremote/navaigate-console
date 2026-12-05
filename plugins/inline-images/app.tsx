import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { definePluginApp, useBbContext, useSdk } from '@get-bb/plugin-sdk/app';
import { collectImages, findAnchor, imageUrl, type GeneratedImage } from './images';
import './images.css';

function ImageCard({ image }: { image: GeneratedImage }) {
  const [failed, setFailed] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const src = imageUrl(image);
  useEffect(() => { setFailed(false); }, [src]);
  const name = image.path.split(/[\\/]/).at(-1) || 'Generated image';
  return <figure className="bbi-card">
    {failed ? <p role="status">Image preview unavailable. <a href={src} target="_blank" rel="noopener noreferrer">Open original image</a></p> :
      <button className="bbi-preview" aria-label="Enlarge generated image" onClick={() => dialog.current?.showModal()}>
        <img src={src} alt="Generated image" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      </button>}
    <figcaption><span>Generated image</span><a href={src} download={name}>Download</a></figcaption>
    <dialog ref={dialog} className="bbi-dialog" aria-label="Generated image, full size" onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
      <button className="bbi-close" onClick={() => dialog.current?.close()} autoFocus>Close</button>
      <img src={src} alt="Generated image, full size" />
      <a href={src} download={name}>Download original</a>
    </dialog>
  </figure>;
}

function InlineImages() {
  const { threadId } = useBbContext();
  const sdk = useSdk();
  const sdkRef = useRef(sdk); sdkRef.current = sdk;
  const [images, setImages] = useState<GeneratedImage[]>([]);
  const [targets, setTargets] = useState<Map<string, HTMLElement>>(new Map());

  useEffect(() => {
    setImages([]);
    if (!threadId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        if (document.visibilityState !== 'hidden') {
          const timeline = await sdkRef.current.threads.timeline({ threadId: threadId!, includeNestedRows: 'true', segmentLimit: '30', deferContent: 'true', signal: controller.signal });
          if (!controller.signal.aborted) setImages(previous => {
            const next = collectImages(timeline.rows);
            return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
          });
        }
      } catch (error) {
        if (!controller.signal.aborted) console.warn('[inline-images] Cannot read generated images', error);
      } finally { if (!controller.signal.aborted) timer = setTimeout(load, 5000); }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [threadId]);

  useEffect(() => {
    const owned = new Map<string, HTMLElement>();
    let frame = 0;
    const reconcile = () => {
      frame = 0;
      const next = new Map<string, HTMLElement>();
      const turns = new Set(images.filter(i => i.threadId === threadId).map(i => i.turnId));
      for (const turn of turns) {
        const image = images.find(i => i.turnId === turn)!;
        const anchor = findAnchor(document, image);
        if (!anchor) continue;
        let node = owned.get(turn);
        if (!node) { node = document.createElement('section'); node.className = 'bbi-gallery'; node.setAttribute('aria-label', 'Generated images'); node.dataset.inlineImagesTurn = turn; owned.set(turn, node); }
        // Remain inside the measured timeline row so BB's virtualiser accounts for image height.
        if (node.parentElement !== anchor) anchor.append(node);
        next.set(turn, node);
      }
      for (const [turn, node] of owned) if (!next.has(turn)) { node.remove(); owned.delete(turn); }
      setTargets(previous => previous.size === next.size && [...next].every(([key, node]) => previous.get(key) === node) ? previous : next);
    };
    const observer = new MutationObserver(records => {
      if (records.every(record => (record.target as Element).closest?.('.bbi-gallery'))) return;
      if (!frame) frame = requestAnimationFrame(reconcile);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    reconcile();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); for (const node of owned.values()) node.remove(); };
  }, [images, threadId]);

  return <>{[...targets].map(([turnId, node]) => createPortal(images.filter(i => i.threadId === threadId && i.turnId === turnId).map(image => <ImageCard key={image.id} image={image} />), node, turnId))}</>;
}

export default definePluginApp(app => {
  app.slots.experimental_appOverlay({ id: 'generated-images', component: InlineImages });
});
