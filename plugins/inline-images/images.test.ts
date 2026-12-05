// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { collectImages, findAnchor, imageUrl } from './images';
const image = { id: 'thr_one:image:1', threadId: 'thr_one', turnId: 'turn1', path: '/home/me/a #1.png' };
const row = { ...image, kind: 'work', workKind: 'image-generation', status: 'completed' };
describe('generated image selection', () => {
  it('finds nested completed generations and deduplicates provider rows', () => {
    expect(collectImages([{kind:'turn',children:[row,{...row,id:'duplicate'}]}])).toEqual([{...image,id:'duplicate'}]);
  });
  it('does not mistake viewed images, failed generations or missing files for generated output', () => {
    expect(collectImages([{...row,workKind:'image-view'},{...row,status:'pending'},{...row,error:'failed'},{...row,path:null},{...row,path:'https://example.com/image.png'}])).toEqual([]);
  });
  it('encodes filenames without allowing URLs to change the file route', () => {
    expect(imageUrl(image)).toBe('/api/v1/threads/thr_one/host-files/home/me/a%20%231.png');
  });
});
describe('timeline anchors', () => {
  it('uses the matching outer measured row even if activity has been expanded', () => {
    document.body.innerHTML='<div data-timeline-row-id="thr_one:turn1:work-summary:x"><div data-timeline-row-id="thr_one:image:1"></div></div><div data-timeline-row-id="thr_one:turn2:work-summary:y"></div>';
    expect(findAnchor(document,image)?.dataset.timelineRowId).toBe('thr_one:turn1:work-summary:x');
  });
  it('never places an old preview beneath another thread or a later turn', () => {
    document.body.innerHTML='<div data-timeline-row-id="thr_two:turn1:work-summary:x"></div><div data-timeline-row-id="thr_one:turn2:work-summary:y"></div>';
    expect(findAnchor(document,image)).toBeNull();
  });
  it('recovers the correct anchor after virtualisation replaces the row', () => {
    document.body.innerHTML='<div data-timeline-row-id="thr_one:turn1:work-summary:x"></div>';
    const previous=findAnchor(document,image);
    document.body.innerHTML='<div data-timeline-row-id="thr_one:turn1:work-summary:x"></div>';
    expect(findAnchor(document,image)).not.toBe(previous);
    expect(findAnchor(document,image)?.isConnected).toBe(true);
  });
});
