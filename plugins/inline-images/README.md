# Inline Images

A bb plugin that shows the images an agent generates right in the chat, under
the turn that made them, instead of leaving them inside the collapsed activity
list.

Needs bb 0.46 or later (plugin SDK 0.6.49 or later). There is nothing to sign
in to and nothing to set up: install it and generated images start to appear.

## What it does

- **Images in the chat.** Each completed image generation appears beneath its
  turn, outside the collapsed activity, on desktop and on remote bb clients.
- **Full-size preview.** Click an image to enlarge it; Escape or Close shuts the
  preview.
- **Download.** Download keeps the original file at full quality.
- **Safe fallback.** If a file can no longer be read, the card says so and
  offers a link to the original instead of a broken image.

Only finished generations are shown. Failed or pending ones stay in bb's own
activity list.

## Settings

None. Images are read through bb's own signed-in file route for the thread, so
the usual access rules and machine routing apply. Nothing is uploaded anywhere
and no API key is needed.

## Limits

- The image file must still exist on the machine the thread ran on.
- The plugin reads the latest 30 timeline segments of the open chat every five
  seconds while the tab is visible, so very old images in a long chat may not
  show.
- It places the images by finding bb's timeline rows on the page
  (`data-timeline-row-id`) and uses bb's thread file route. Both are bb
  internals, so a later bb release may need a small update here.

## Install from source

```
npm install
bb plugin build
bb plugin install .
```

## Develop

```
npm run check   # typecheck
npm test        # image selection and placement tests
npm run build   # bb plugin build
```

`images.ts` picks the generated images out of the timeline and finds where to
place them, `app.tsx` renders the cards and the preview, and `server.ts` is an
empty backend (the plugin is front end only).

## Licence

See `LICENSE`.
