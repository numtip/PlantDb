# Project status

Session closed 29 December 2026. Nothing has been merged, published or installed on a public server.

| Stage | State |
| --- | --- |
| C5 bilingual demo site (PR #1) | open; must be merged first |
| C6 private real-data pipeline (PR #2) | done |
| C7 professional redesign with photographs and English copies (PR #2) | done; **design approved by the owner on 29 December 2026** |
| C8 owner header, logo, back-to-top, release preparation (PR #2) | done; waiting for release approval |

## Last results

| Check | Result |
| --- | --- |
| GitHub CI, demo mode, commit `cccb92e` | 4/4 passed; uploaded files and logs hold no real data |
| Real-data checks | 14/14 |
| Planted defects caught | 32/32 |
| 166 source items | 163 public records, 2 hidden, 1 About page |
| Page views, 360 to 1440 px, both languages | 130, no layout findings |
| Visitor test in a real browser | 43/43 |
| Lighthouse on real pages | performance 96–100, accessibility 100 |
| Known dependency vulnerabilities | 0 (17 before) |
| Release rehearsal on a private Apache | passed: install, 320 old addresses, automatic switch-back, rollback |
| Live legacy site compared with the data | no change |

## Next checkpoint: release approval

The owner decides:
1. the public address, the server and who administers it;
2. whether the English copies, photograph rights and personal names are approved;
3. which About text to use, because the live site now shows a different one;
4. merging PR #1, then PR #2.

Then follow [C8-RELEASE.md](C8-RELEASE.md): repeat the freshness check, build the package for the chosen
address, rehearse, install. An independent review of the C7 and C8 commits is still advisable.
