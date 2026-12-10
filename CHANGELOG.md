# BioKhoj changelog

## 1.1.0

### Papers
- **No more duplicates:** checks that ran at the same time could store a paper twice. Existing duplicates are merged when the app opens.
- **Papers found for two watched topics** now show both. Before, the second topic was dropped, so *Multi-entity* and co-mention alerts rarely fired.
- **Plain text:** titles and abstracts show text instead of PubMed's markup, such as `<i>`, `&amp;` and `&#x2009;`.
- **New topics are checked straight away**, instead of at the next scheduled check.
- **Duplicate topics:** the same topic can't be watched twice.

### Signal score
- **Correct scores:** papers from the catch-up check all scored 50, and journals with long PubMed names, such as PNAS, got no journal points. Scores stored wrongly are corrected when the app opens.
- **Explained scores:** the breakdown lists the score's real parts in plain words, each with its maximum.

### Extension
- **Firefox:** the sidebar opens.
- **Fair checks:** topics are checked oldest first, so none are starved.
- **bioRxiv** is searched once per check, not once per topic.
- **Drug detection:** ordinary words such as kinase, polymerase and peptide are no longer read as drugs.
- **Starter lists:** a short watchlist offers one-click lists, such as cancer genomics, gene editing and single-cell.
- **Larger text and controls:** text is at least 11 px, controls at least 24 px, and contrast meets WCAG AA in both themes.

### Web app
- **New address: khoj.biolang.dev.** The web app is published from this repository; biolang.dev/biokhoj/ redirects there. On the first visit it brings your watchlist, papers, reading list and settings over from biolang.dev and then clears them there. It never overwrites data already saved at the new address. The extensions open and link to the new address.
- **Search:** available on phones, and typing on any tab opens the feed.
- **Clear states:** the feed says when a check is running, and when filters hide every paper it offers *Show all papers*.
- **No dark flash** on load for light-theme users.
- **Keyboard and screen readers:** better support throughout.
- **Offline:** cached data is used only up to a maximum age.
- **No outside requests:** styles, fonts and the Dexie and Chart.js libraries are part of the app now, so opening it contacts only the paper sources. Before, every visit loaded them from Tailwind's CDN, Google Fonts, unpkg and jsDelivr.

## 1.0.0

Published 2026-03-21.
