# C7: professional redesign with real data and photographs

For the owner's review. The site runs on private staging only; this repository holds code, no records,
photographs or translations. Runbook: [C6-STAGING.md](C6-STAGING.md).

## Design

| Decision | Reason |
| --- | --- |
| Home page opens with 30 real specimens arranged by colour | Most originals are 160–900 px wide. Side by side they are sharp; stretched into a banner they would not be. |
| Green, white and yellow, with one orchid magenta | The university's colours, plus the colour that recurs in the photographs. Magenta marks unreviewed text and focus. |
| Anuphan for headings, IBM Plex Sans Thai Looped for text | Thai and Latin drawn together; looped Thai is easier to read at length. Self-hosted, no third-party request. |
| Serif italic only for scientific names | The style itself means "scientific name" everywhere. |
| Specimen plates shown whole, other photographs cropped only in lists | A cropped plate loses its scale bar and label. |
| A record reads as a reference entry: photograph and label first, then sections | Replaces stacked cards of equal weight. |

## Data and photographs

Retrieved read-only (GET requests to public pages and images; no login, no writes).

| 166 source items | Result |
| --- | --- |
| 163 public records | Thai and English page each; text on the live site still equals the 9 October 2026 snapshot |
| 101, 111 (unpublished) | still absent from the live site, and from every file of the new one |
| 198 (CMS page) | served as the About page, as decided in C4 |

257 photographs (252 distinct files), all retrieved: every snapshot image, plus 94 gallery images the
snapshot could not list. Every public record has at least one of its own. Web copies are resized and
stripped of camera metadata, never enlarged or retouched.

## English

632 distinct Thai lines have an English copy, made by machine and **not reviewed by a person**; the other
26 are longan names whose English is already in the source. Each page that uses them says so, each translated field is marked, and the Thai original
opens beneath it. They are stored apart from the source (`translation` table, status `in-review`); setting
a row to `approved` removes its mark and protects it from reloads. Thai pages show no machine translation.

## Checks

Real data, on the staging host: 14 checks against the frozen source, 32 planted defects (all caught), a
visitor test on phone and desktop, 130 page views at 360, 390, 768, 1024 and 1440 px, and Lighthouse.
Results are in the staging folder under `reports/`. CI covers the demo build only.

## Open

Questions about individual records, photograph rights and names to check are in the private owner report on
the staging host. Still open from C6: where real data may be hosted, redirects from legacy URLs, an administrator view, and
the Astro upgrade that clears the `npm audit` findings.
