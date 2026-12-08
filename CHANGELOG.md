# Changelog

## 0.3.1 (2026-12-08)

- Shortcut hints in the search field and toolbar tooltips show Ctrl and Alt instead of ⌘ and
  ⌥ on Windows and Linux; the README names both.

## 0.3.0 (2026-12-08)

- **Read** button: runs `tar_read()` on a single selected target.
- **Local** checkbox: runs `tar_make()` in the console's R session (`callr_function = NULL`,
  `use_crew = FALSE`, `as_job = FALSE`) so `browser()` and `debug()` work. The choice is
  remembered.
- Marketplace icon, keywords and links; README images use absolute URLs so they show in
  Open VSX; installation from Open VSX documented.

## 0.2.1 (2026-12-07)

- Reliable hover hints for the toolbar, filter row and status bar (native tooltips appeared
  only sporadically inside the webview).

## 0.2.0 (2026-12-07)

- Toolbar toggle (and `L` key) between left-to-right and top-down layout.
- `{ }` button (⌥C) to also search target commands and patterns.
- ⌘C/⌘V/⌘X/⌘Z work in the search and depth fields.
- Windows: find Rscript under `R/bin` from `R/bin/x64`, compare paths case-insensitively.
- README rewritten for general users, with a screenshot and installation section.

## 0.1.0 (2026-11-27)

- First version: dependency graph of a targets pipeline with live status, upstream and
  downstream highlighting, search, go to definition, and Make, Load and workspace actions.
- Invalidate button (with confirmation) and filters by target settings (format, storage,
  deployment, cue mode, error, iteration, retrieval, memory, repository).
- Branching filter (dynamic, static, none), node shapes following `tar_visnetwork()`, and a
  "Functions & objects" toggle.
