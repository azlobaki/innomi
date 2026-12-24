# Innomi

[![CI](https://github.com/azlobaki/innomi/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/azlobaki/innomi/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)

Innomi removes sensitive values from text and documents before you share them,
with an AI assistant for example, and puts the real values back in the reply.
Everything happens in your browser: there is no account, no backend, and nothing
is uploaded.

**[Open Innomi](https://innomi.vercel.app)** (in English and French)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img src="docs/screenshot-light.png" alt="Innomi with two rules on the left, the original text with its matches highlighted in the middle, and the anonymized text with numbered markers on the right.">
</picture>

## Contents

- [How it works](#how-it-works)
- [Features](#features)
- [Supported files](#supported-files)
- [Limits](#limits)
- [Privacy](#privacy)
- [Development](#development)
- [Architecture](#architecture)
- [Hosting your own copy](#hosting-your-own-copy)
- [Contributing](#contributing)
- [License](#license)

## How it works

1. **Write rules.** Each rule pairs a text to find with its replacement, usually
   a numbered marker.
2. **Apply them** to a text or a file, read the result, then copy or download it.
3. **Restore.** Paste the reply you got back, and each marker becomes the value
   it stands for.

| Step | Text |
| --- | --- |
| Original | `Megan Ashworth disputes the invoice.` |
| Anonymized | `[ANON_1] disputes the invoice.` |
| Reply received | `Dear [ANON_1], we have reviewed your invoice.` |
| Restored | `Dear Megan Ashworth, we have reviewed your invoice.` |

## Features

- **Precise rules.** Match case, ignore accents or match whole words, rule by
  rule. An empty replacement deletes the match.
- **Numbered markers.** `#` fills in the next one, guessed from the value:
  `[ANON_1]`, `[EMAIL_2]`, `[TEL_1]`, `[IP_1]`.
- **Look-alike spellings.** A value is found across non-breaking or repeated
  spaces, a single line break, soft hyphens, zero-width characters, either form
  of accented letters, and curly or straight apostrophes.
- **Likely leftovers.** Innomi points out e-mail addresses, phone numbers, IBANs,
  IP addresses and parts of names that no rule covers. One click adds a rule;
  nothing is replaced without you.
- **Tolerant restore.** The usual ways an AI rewrites a marker (`[anon_1]`,
  `\[ANON\_1\]`, `[ANON 1]`) are understood. Unknown markers are pointed out, and
  a rule warns you when its restore could go wrong.
- **Document clean-up.** Innomi lists what a file holds besides its visible text,
  and strips what you choose.
- **Final check.** The finished document is opened again and searched for every
  value your rules name. Anything left is reported with its place.
- **Templates.** Save a set of rules under a name, reload it in one click, and
  move it to another browser as a file.
- **Undo** for loaded templates, deleted rules, and cleared or replaced text.

`Ctrl`/`Cmd` + `Enter` applies the rules. "Live preview" recomputes the result on
every keystroke instead.

## Supported files

| Format | What the rules reach | What can be stripped |
| --- | --- | --- |
| Word (`.docx`) | Body, headers, footers, footnotes, comments, text boxes, form fields, equations, charts, alt text, links, styles, custom XML | Metadata, comments, tracked changes, hidden text, pictures, embedded objects |
| Excel (`.xlsx`) | Cells, comments, charts, links, sheet, table and column names and the formulas that use them, pivot caches, linked and embedded workbooks | Metadata, comments, pictures, embedded objects, formulas |
| CSV and TSV (`.csv`, `.tsv`) | The whole content | |
| Text (`.txt`, `.md`, `.json`, `.log`…) | The whole content, including names behind JSON escapes, HTML entities or a quoted-printable e-mail | |

Rules also apply to the file name. Office formatting is kept, and a name split
over several formatting runs is still found. Text files keep their encoding.

## Limits

**Innomi only replaces what your rules name.** The list of likely leftovers is
never complete, so read every result before you share it. Until a person has done
so, the output is not anonymised in the GDPR sense.

- PDF is not supported.
- Legacy (`.doc`, `.xls`), macro-enabled and password-protected files are refused.
  Save them as `.docx` or `.xlsx` first.
- Files over 100 MB, or over 300 MB once unpacked, are refused, as are files whose
  content Innomi does not recognize.
- Text inside pictures is not read.
- Embedded files in other formats are kept unless you strip them; the app names
  them.
- Spreadsheet numbers are only replaced when a rule names the whole value, so a
  rule "45" cannot turn a date into text.
- Hidden sheets are anonymized, not deleted.

## Privacy

- **No server.** The app is a static export: plain HTML, CSS and JavaScript, with
  no API routes and no server-side rendering at runtime.
- **Texts and files stay in memory.** They are never written to `localStorage`,
  a cookie or the URL, and reloading the page wipes them. Documents are processed
  by a worker, a second thread of the same page, which keeps nothing between two
  requests.
- **At most two keys are stored**, both in your browser's `localStorage`:

  | Key | Content | Written when |
  | --- | --- | --- |
  | `innomi.templates.v1` | The rules you saved, including the values they look for | You save or import a template |
  | `innomi.settings.v1` | The interface language | You use the FR \| EN switch |

- **Exported templates hold their values in clear.** The app says so before it
  writes the file.
- **No third-party requests.** Fonts are self-hosted. There is no analytics, CDN
  or tracker.
- **The browser enforces it.** The Content Security Policy sets
  `connect-src 'none'` and `form-action 'none'`, so even a bug could not open a
  connection.

### Check it yourself

- Open the browser's **Network** tab, paste a text and apply your rules: nothing
  new is requested.
- Open **Application → Local Storage**: it stays empty until you save or
  import a template, or use the FR | EN switch.
- Once the page is loaded, disconnect from the network: texts and documents still
  work. Reloading does need the network, since nothing is installed.
- Read [`src/app/page.tsx`](src/app/page.tsx), which holds the state of the app.

## Development

You need Node.js (CI uses version 26) and, for the browser test, Chromium or
Chrome.

```bash
git clone https://github.com/azlobaki/innomi.git
cd innomi
npm install
npm run dev
```

The app is then served at <http://localhost:3000>.

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the development server |
| `npm test` | Runs the unit tests |
| `npm run lint` | Runs ESLint |
| `npx tsc --noEmit` | Checks the types |
| `npm run build` | Writes the static site to `out/` |
| `npm run smoke` | Tests `out/` in headless Chromium; build first |

### Browser test

`npm run smoke` runs five independent parts side by side: `desktop`, `document`,
`journeys`, `phone` and `french`. Among other things, it fails if a request
leaves the page, if text reaches `localStorage`, if the layout breaks, or if a
downloaded Word file still holds an original value.

```bash
node scripts/smoke.mjs document             # run a single part
CHROME=/path/to/chromium npm run smoke      # choose the browser
```

Screenshots are written to `.smoke/`.

### Continuous integration

- [`ci.yml`](.github/workflows/ci.yml) checks types, unit tests, lint, the build,
  the browser test and known vulnerabilities in dependencies. It runs on pull
  requests, on pushes to `main` and every Monday.
- [`deployed.yml`](.github/workflows/deployed.yml) checks the public site and its
  security headers after each production deployment.
- Dependabot proposes dependency updates every week.

## Architecture

Innomi is built with Next.js, React and Tailwind CSS. The only other runtime
dependency is [fflate](https://github.com/101arrowz/fflate), which unzips and
zips Office files.

```
src/
  app/                 the page, the legal notice, global styles
  components/          rules panel, work area, document view, notices
  hooks/               open document, saved templates, settings
  i18n/                French and English messages
  lib/anonymize.ts     replacement engine
  lib/fold.ts          look-alike spellings
  lib/restore.ts       markers back to values, rule warnings
  lib/suggest.ts       likely leftovers
  lib/transfer.ts      template import and export
  lib/csp.ts           Content Security Policy of the page
  lib/documents/       Word, Excel, CSV and text files, run in a worker
scripts/               browser test, its fixtures, check of the deployed site
```

**Single-pass replacement.** Every rule reads the original text, never the output
of another rule. Chained replacements would turn Alice into Carol with the rules
`Alice → Bob` and `Bob → Carol`; Innomi gives Bob. When matches overlap, the
leftmost wins, then the longest, then the first rule in the list.

**Minimal changes to Office files.** A small XML parser written for Innomi
writes back the exact bytes of every part it does not change, which keeps the
document's formatting intact.

## Hosting your own copy

`npm run build` produces a static site in `out/` that any web server can serve.
On Vercel, import the repository: no configuration or environment variable is
needed.

1. **Send the headers of [`vercel.json`](vercel.json).** Vercel does it for you;
   other hosts need them configured. The page carries its own policy, but the
   worker that reads documents only obeys the one sent as a header.
2. **Replace the legal notice** in
   [`src/app/mentions-legales/page.tsx`](src/app/mentions-legales/page.tsx) with
   your own details. The French text is the legally binding one.
3. **Link to your source.** If you modified Innomi, set `SOURCE_URL` in
   [`src/components/Footer.tsx`](src/components/Footer.tsx) to your repository, as
   section 13 of the license requires.
4. **Check the result** with `node scripts/check-deployed.mjs https://your-site.example`.

## Contributing

Bug reports and suggestions are welcome in the
[issues](https://github.com/azlobaki/innomi/issues). Never attach a real
document or real personal data: reproduce the problem with made-up values.

Before you open a pull request:

- run the unit tests, the linter, the type check, the build and the browser test;
- write every visible text in both languages, in
  [`src/i18n/messages.ts`](src/i18n/messages.ts);
- if the change touches a privacy promise, update this file, the legal notice and
  the browser test together;
- discuss any new runtime dependency in an issue first.

## License

Copyright © 2026 Innomi contributors. Innomi is released under the
[GNU Affero General Public License v3.0](LICENSE). You may use, study, modify and
share it. If you offer a modified version as a hosted service, you must publish
your changes under the same license, so that its privacy claims stay verifiable.
