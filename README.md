# BioKhoj

BioKhoj is a personal research radar for biology. It monitors genes, drugs, variants, pathways, authors, journals, and topics across PubMed and related sources, then organizes discoveries into a watchlist, reading list, trends, and digest.

This repository owns both delivery forms: the installable PWA and the Chrome, Edge, and Firefox sidebar extensions. Generated packages are not committed.

## Develop

Requirements: Node.js 20 or newer.

```sh
npm install
npm test            # build, unit and repository tests
npm run test:e2e    # browser tests (first run: npx playwright install chromium)
npm run build
```

The browser tests (`tests/e2e`) check the web app at desktop, tablet and phone widths and the sidebar at 320 and 400 px, in both themes, on every tab with data in it. They fail on a sideways scroll, a control under 24 x 24 px or without a name, text under WCAG AA contrast, or text under 11 px. They also walk through adding and checking entities, filters, search, the reading list and the theme. PubMed and the other literature sources are replaced by stand-ins (`tests/e2e/fixtures.js`), and the app's service worker is blocked so it cannot reach them itself. The sidebar runs with the real background script behind a stand-in `chrome` API.

Build outputs are written to `dist/web` and `dist/extension/{chrome,firefox,edge}`. Serve `dist/web` over HTTP to exercise the service worker and installable PWA behavior.

## Source layout

- `src/web` — PWA, storage, shared domain logic, and icons
- `src/extension/common` — common sidebar UI and help
- `src/extension/platform` — browser-specific manifests and background scripts
- `docs` — product and future native/mobile requirements
- `tests` — scoring, storage, app behavior, and repository-shape tests

BioKhoj is MIT licensed.


## History

This repository starts at the extraction. BioKhoj was developed inside the
BioLang monorepo under `website/biokhoj and website/extension/biokhoj`, and that history is
preserved there: it is reachable in
[oriclabs/biolang](https://github.com/oriclabs/biolang) up to commit
`00a624e`, the commit that removed the sources once this repository existed.
