# Ponytail debt ledger

Intentional shortcuts and upgrade triggers for the TRG site. Remove entries when resolved.

| ID    | Area           | Debt                                                                | Upgrade trigger                                            | Status                                                               |
| ----- | -------------- | ------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------- |
| D-001 | Docs           | Stale Astro starter README                                          | Replace with pointer to BLOG_PIPELINE.md on next doc touch | **closed**                                                           |
| D-002 | Scaffold       | Unused shadcn (components.json, src/lib/utils.ts, .mcp.json shadcn) | Explicit cleanup pass approval                             | open                                                                 |
| D-003 | Scripts        | One-off unify-chrome.mjs, fix-chrome-pass2.mjs                      | Confirm no CI refs then delete                             | open                                                                 |
| D-004 | Links          | Short redirect URLs in nav/blog vs canonical long URLs              | Only if redirect strategy changes                          | open                                                                 |
| D-005 | Content Engine | Fake /services/*-toronto/ links in future CE posts                  | Fix content-engine.ts in seo-dashboard-platform            | open                                                                 |
| D-006 | Blog           | Draft google-business-profile-menu-photos.mdx                       | Explicit publish request                                   | open                                                                 |
| D-007 | Phase 2        | Multi-site plug-and-play kit not yet built                          | After Phase 1 ponytail ships on TRG                        | **closed** — kit shipped 2026-06-30; GSC sprints per site still open |
| D-008 | Structured data | Breadcrumb leaf uses the document title, not the visible H1, unless a page passes `breadcrumbLabel`. Blog posts pass the H1. | When inner-page H1s are centralized | open |

Last updated: Phase 2 kit shipped — manifest, skill, dashboard seeds, ponytail on 4 client repos.
