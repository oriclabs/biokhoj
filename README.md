# BioKhoj

BioKhoj is a personal research radar for biology. It monitors genes, drugs, variants, pathways, authors, journals, and topics across PubMed and related sources, then organizes discoveries into a watchlist, reading list, trends, and digest.

This repository owns both delivery forms: the installable PWA and the Chrome, Edge, and Firefox sidebar extensions. Generated packages are not committed.

## Develop

Requirements: Node.js 20 or newer.

```sh
npm install
npm test
npm run build
```

Build outputs are written to `dist/web` and `dist/extension/{chrome,firefox,edge}`. Serve `dist/web` over HTTP to exercise the service worker and installable PWA behavior.

## Source layout

- `src/web` — PWA, storage, shared domain logic, and icons
- `src/extension/common` — common sidebar UI and help
- `src/extension/platform` — browser-specific manifests and background scripts
- `docs` — product and future native/mobile requirements
- `tests` — scoring, storage, app behavior, and repository-shape tests

BioKhoj is MIT licensed.

