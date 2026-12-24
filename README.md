# Innomi

Paste text, strip the sensitive parts out of it, copy the clean version back —
then paste the AI's reply and put the real values back in place of the markers.
Word, Excel, CSV and text files get the same treatment, plus a clean-up of what
they hide (author, comments, tracked changes, hidden text, pictures). Rules are
saved as reusable templates, so redacting the same kind of document twice takes
one click.

Innomi is a single static page. There is no account, no backend, and no network
call carrying your text — because there is no server to call.

## Why it is private

This is the whole point of the tool, so it is worth being precise about it.

- **No server.** The app is built with `output: "export"`, so `next build`
  produces plain HTML, CSS and JS. There are no API routes and no server-side
  rendering at runtime. Even if you wanted to send your text somewhere, there is
  nowhere for it to go.
- **The text never leaves the page.** Your input and the anonymized result live
  in React state and nowhere else —
  not in `localStorage`, not in a cookie, not in the URL. Reloading the page
  wipes both. A file you open is read into memory the same way, rewritten there,
  and handed back to your browser as a download (a `blob:` URL, revoked right
  after); it is never uploaded. Documents are read by a worker, a second thread of
  the same page, which keeps nothing between two requests.
- **Only templates and the language are stored.** At most two keys are ever
  written: `innomi.templates.v1`, which holds rules you explicitly saved, and
  `innomi.settings.v1`, which holds the interface language and is written only
  if you picked one with the FR | EN switch; never any text. That restraint is
  deliberate: a rule's "text to find" *is* the sensitive value, so nothing is
  persisted until you ask for it by name. Exporting your templates writes those
  values in clear to a file you choose; the app says so first.
- **No third-party requests.** Fonts are self-hosted by `next/font`. The page
  loads no analytics, no CDN, no tracker.
- **The browser enforces it.** The built page carries a Content Security Policy
  with `connect-src 'none'` and `form-action 'none'` (also sent as a header by
  [vercel.json](vercel.json)): even a bug could not open a connection. A worker
  only obeys the policy sent as a header, so send those headers if you host
  Innomi yourself.

### Check it yourself

Don't take the list above on faith:

- Open your browser's **Network** tab, paste something, hit Apply. Nothing new
  is requested.
- Open **Application → Local Storage**. It stays empty until you save a
  template or use the FR | EN switch, then holds at most those two keys.
- Once the page is loaded, turn off your Wi-Fi. Texts and documents keep working
  (reloading does need the network: nothing is installed on your device).
- Read [src/app/page.tsx](src/app/page.tsx): the whole state of the app is there.

## What it does

- **Rules**: pairs of "text to find" → "replacement". An empty replacement
  deletes the match. Each rule has its own toggles — match case, ignore accents
  ("Hélène" also finds "Helene"), whole word ("Paul" leaves "Paulette" alone) —
  and shows how many occurrences it hit. `#` fills in the next numbered marker,
  guessed from the value: `[ANON_1]`, `[EMAIL_2]`, `[TEL_1]`, `[IP_1]`… Select a
  word in the text and "Hide selection" makes the rule for you. "+ Add rule" sits
  at the top of the list and focuses the new rule; `Enter` moves from "find" to
  "replacement", and from the last replacement adds the next rule.
- **Look-alike spellings**: a rule finds its text across non-breaking or repeated
  spaces, a single line break, soft hyphens, zero-width characters, either form
  of accented letters, and curly or straight apostrophes.
- **Likely leftovers**: once the rules are applied, Innomi points out e-mail
  addresses, phone numbers, IBANs, IP addresses and parts of names ("Ms Martin"
  when a rule names "Alice Martin") that no rule covers. One click adds a rule;
  nothing is replaced without you, and the list is never complete.
- **Restore**: switch from "Anonymize" to "Restore", paste a text holding the
  markers (an AI's reply, typically) and every marker goes back to the value it
  replaced. Markers are matched as whole words, so `[P1]` never fires inside
  `[P10]`. The usual ways an AI rewrites a numbered marker (`[anon_1]`,
  `\[ANON\_1\]`, `[ANON 1]`) are understood, and a marker no rule knows is pointed
  out. A case-insensitive rule restores the spelling it
  actually met. Each rule warns when a restore could go wrong: a marker shared
  by two rules, a marker already present in the original text, a deletion
  (nothing left to restore), or a rule another one already covers.
- **Documents**: switch to "Document", then drop or choose a file — `.docx`,
  `.xlsx`, `.csv`, `.tsv` or text (`.txt`, `.md`, `.json`, `.log`…). Innomi
  lists what the file holds besides its visible text (pictures, comments,
  tracked changes, hidden text, embedded objects, hidden sheets, rows and
  columns, formulas, links to other files, and the metadata itself: author,
  company, the folder it was saved from…), lets you strip what you choose, and
  applies the rules to the body, headers and footers, footnotes, comments, text
  boxes, form fields, equations, charts, alt text, hyperlinks, styles, sheet,
  table and column names (and the formulas that refer to them), pivot caches,
  linked and embedded workbooks, custom XML, the file name. Then it opens the
  result again and looks for every value your rules name: anything still there
  is reported with its place, rather than left for you to discover. Formatting is
  kept: a name split over several runs ("Al" in bold, "ice" in italics) is
  still found. A text preview shows the result before you download it, and
  restoring works on documents too. Text files keep their encoding, and names
  behind JSON escapes, HTML entities or a quoted-printable e-mail are found.
- **Templates**: save the current rule list under a name ("HR data", "Network
  config") and load it back in one click. Export them to a file to keep them or
  move them to another browser; importing never replaces a template.
- **Undo**: loading a template, deleting or clearing rules, clearing or pasting
  over a text can all be undone from the message that follows.
- **Apply**: the main button, or `Ctrl`/`Cmd` + `Enter`. Switch "Live preview"
  on to recompute on every keystroke instead.
- **Highlighting**: matches are marked in yellow in the original text, their
  replacements are shown as inverted blocks in the result, and a red bar marks
  where something was deleted. Hover a highlight to see which rule caused it.
- **Layout**: on a wide screen the app is exactly one window tall. The rule
  list and both texts scroll inside their own panels, so Apply and "Add rule"
  never move, however long the text or the list. Long unbroken strings (URLs,
  hashes, base64) wrap instead of widening the page.
- **Copy**: one button puts the result on your clipboard. It waits for "Apply"
  when the text or the rules changed, and so does "Download".
- **Limits**: legacy binary formats (`.doc`, `.xls`), macro-enabled and
  password-protected files are refused: save them as `.docx` / `.xlsx` first.
  PDF is not supported yet. Files over 100 MB, or 300 MB once unpacked, are
  refused, as are files whose content Innomi does not recognize. Text inside
  pictures is not read, and embedded files in other formats are kept as they are
  (the app names them). Numbers in a spreadsheet are
  only replaced when a rule names the whole value, so a rule "45" cannot turn a
  date into text. Hidden sheets are anonymized but not deleted.
- **Languages**: French or English: the browser's language on the first visit,
  then the FR | EN switch in the header.

## Run it

```bash
npm install
npm run dev      # http://localhost:3000
npm test         # unit tests (node:test)
npm run build    # static export into out/
npm run smoke    # browser regression test against out/ (needs Chromium)
```

`npm run smoke` drives headless Chromium over the DevTools protocol, with no
extra dependency, in five independent parts run side by side (`node
scripts/smoke.mjs document` runs only one). It pastes a 160 kB text with a 5,000-character unbroken token
and 80 rules, then fails on any request leaving the page, any page error, any
text reaching `localStorage`, any horizontal scrolling (at 1440 and 390 px),
a highlight layer out of step with the text, or Apply / "Add rule" pushed off
screen. It also restores markers, and opens, cleans, anonymizes and downloads a
Word file built by [scripts/fixtures.mjs](scripts/fixtures.mjs), then unzips
the download to check nothing of the original survived. It opens documents with
the network cut, undoes what can be undone, and takes templates to a file and
back. Screenshots land in `.smoke/`. Set `CHROME` to pick the browser binary.

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs on every push to
`main`, every pull request and every Monday, in three independent jobs: type
check, unit tests and lint; build and browser test (screenshots are kept when it
fails); and a search for known vulnerabilities in the dependencies. After a
production deployment,
[.github/workflows/deployed.yml](.github/workflows/deployed.yml) checks that the
public site answers with the headers of `vercel.json`. Dependabot proposes
updates every week.

## How the replacement engine works

[src/lib/anonymize.ts](src/lib/anonymize.ts) applies every rule in a **single
pass** over the original text, instead of chaining `.replaceAll()` calls.

That matters for correctness, not just speed. With successive replacements,
`Alice → Bob` followed by `Bob → Carol` would quietly turn Alice into Carol —
text a rule just wrote would be rewritten by the next rule. Here every rule only
ever sees the source text, and overlaps are settled once: leftmost first, then
longest, then rule order.

Edge cases (mixed case sensitivity, overlapping occurrences, characters whose
lowercase form changes length like `İ`) are covered by
[src/lib/anonymize.test.ts](src/lib/anonymize.test.ts).

## Deploy

The build output is static, so anything that serves files will do.

For Vercel: push the repo, then "Add New… → Project" and import it. Next.js is
detected automatically and `output: "export"` is honoured. There is nothing to
configure — no environment variables, no external services.

For anything else, `npm run build` and serve `out/`, ideally with the headers
from [vercel.json](vercel.json).

## Legal notice

The page *Mentions légales et confidentialité* (`/mentions-legales`, linked from
every page's footer) gives the publisher and host as French law requires, the
privacy notice, and the tool's limits: Innomi only replaces what your rules
name, so its output is not anonymised in the GDPR sense until a human has read
it. The page also has an English translation, shown when the interface is in
English (the footer link then reads "Legal notice"); the French text is the
legally binding one. If you deploy your own copy, edit
[src/app/mentions-legales/page.tsx](src/app/mentions-legales/page.tsx) with your
own details.

## Project layout

```
src/
  app/page.tsx                    app state (rules, templates, text)
  app/mentions-legales/page.tsx   legal notice and privacy policy
  components/RulesPanel.tsx       left column: templates + rules
  components/ModeBar.tsx          Text | Document, Anonymize | Restore
  components/WorkArea.tsx         action bar, original and anonymized side by side
  components/DocumentArea.tsx     file picker, clean-up options, report, preview
  hooks/useDocument.ts            the open file and its result, in memory only
  hooks/documentWorker.ts         talks to the worker that reads documents
  components/Suggestions.tsx      likely leftovers, one click away from a rule
  components/Notice.tsx           what just happened, and "Undo"
  components/Highlight.tsx        renders the highlighted segments
  components/Footer.tsx           disclaimer, legal and source links
  components/ui.ts                shared class lists (colours come from globals.css)
  hooks/useLocalStorage.ts        template persistence, safe for static export
  i18n/                           dictionaries, locale context
  lib/i18n/                       language detection and helpers
  lib/settings.ts                 the saved interface language
  lib/anonymize.ts                single-pass replacement engine
  lib/fold.ts                     look-alike spellings, with their place in the text
  lib/restore.ts                  inverted rules, rule warnings, numbered markers
  lib/suggest.ts                  likely leftovers
  lib/transfer.ts                 template files, out and in
  lib/documents/                  docx, xlsx, csv and text files (run in a worker)
  lib/documents/verify.ts         searches the file handed back
  lib/csp.ts                      the page's Content Security Policy
  lib/types.ts                    Rule / Template types + localStorage validation
scripts/smoke.mjs                 browser regression test
```

Built with Next.js, React and Tailwind CSS. Office files are unzipped and
zipped with [fflate](https://github.com/101arrowz/fflate), the one runtime
dependency besides those; their XML is read by a small parser of our own that
writes back the exact bytes of every part it does not change.

## License

Copyright © 2026 Innomi contributors. Licensed under the
[GNU Affero General Public License v3.0](LICENSE).

Use it, study it, change it, share it. The one condition worth knowing: if you
deploy a modified version as a hosted service, you have to publish your changes
under the same license. That is deliberate — it is what keeps the privacy claims
above checkable on *any* Innomi someone puts in front of you, not just this one.

If you host a modified copy, set `SOURCE_URL` in
[src/components/Footer.tsx](src/components/Footer.tsx) to your repository. Every
page links to its own source, as section 13 requires.
