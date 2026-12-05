# Third-party notices

Unless a section says otherwise, every source below is used under the MIT licence. The MIT licence text appears once at the end, after the copyright line of each source.

## bb plugin registry

The files below come from the bb plugin registry (https://github.com/get-bb/bb, `packages/plugin-registry`), added with the shadcn CLI through the `@bb` registry set in `components.json`.

- `components/ui/button.tsx`
- `components/ui/card.tsx`
- `components/ui/checkbox.tsx`
- `components/ui/coarse-pointer-sizing.ts`
- `components/ui/dialog.tsx` (differs slightly from the copy in other Console plugins: another registry version or a small local edit)
- `components/ui/hooks/use-compact-viewport.tsx`
- `components/ui/hooks/use-media-query.ts`
- `components/ui/hooks/use-pointer-coarse.ts`
- `components/ui/icon.tsx`
- `components/ui/input.tsx`
- `components/ui/motion.ts`
- `components/ui/overlay-trigger.ts`
- `components/ui/responsive-overlay.tsx` (differs slightly from the copy in other Console plugins: another registry version or a small local edit)
- `hooks/useBrowserDimmingModal.ts`
- `lib/portal-scope.ts`
- `lib/utils.ts`

## shadcn/ui

The registry components above follow the shadcn/ui component model (https://ui.shadcn.com), configured in `components.json`.

## Lucide

The icons in `icons/` reproduce Lucide icon paths (https://lucide.dev, https://github.com/lucide-icons/lucide), used under the ISC licence printed at the end. `win.svg` is the star from Feather (https://github.com/feathericons/feather), which Lucide continues and whose MIT portions that licence covers.

- `icons/brief.svg`
- `icons/chat.svg`
- `icons/compare.svg`
- `icons/decisions.svg`
- `icons/file.svg`
- `icons/history.svg`
- `icons/live.svg`
- `icons/mail.svg`
- `icons/navi.svg`
- `icons/tracker.svg`
- `icons/win.svg`

## Navi app

This plugin reads the data of Navi, a separate free, open-source app by GoodLadTom (https://github.com/GoodLadTom/navi). No Navi code is copied into this plugin; you install the app yourself.

## bb Plugin SDK

This plugin is written against the bb Plugin SDK (`@get-bb/plugin-sdk`) from the bb project (https://github.com/get-bb/bb). The SDK is a development dependency and is not copied into this plugin; the host provides it at run time.

## npm packages

The packages below are listed in `package.json` and installed from npm under their own MIT licences when the plugin is built. They are not copied into this repository.

- `@radix-ui/react-checkbox`
- `@radix-ui/react-slot`
- `zod`

## Copyright lines and licence text

- bb: Copyright (c) 2026 Michael Yong
- shadcn/ui: Copyright (c) 2023 shadcn

    MIT License

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.

    ISC License

    Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.

    Permission to use, copy, modify, and/or distribute this software for any
    purpose with or without fee is hereby granted, provided that the above
    copyright notice and this permission notice appear in all copies.

    THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
    WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
    MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
    ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
    WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
    ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
    OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
