# Postar: targets pipeline viewer for Positron

Postar shows the dependency graph of an R [targets](https://docs.ropensci.org/targets/)
pipeline inside [Positron](https://positron.posit.co/). Click a target to see what it depends
on and what depends on it, search and filter the graph, and run `tar_make()`, `tar_load()`
and friends in the R console without typing target names.

> [!NOTE]
> All code in this repository was written by Claude, an AI model made by Anthropic. No human
> has reviewed it. Use it at your own risk, and please report any problems you find.

![Postar showing a pipeline with the target "sales" selected in top-down layout: its upstream and downstream chains are highlighted](https://raw.githubusercontent.com/uhkeller/postar/main/docs/screenshot.png)

## Features

- **Live status.** Nodes are coloured by status and update while `tar_make()` runs, including
  runs you start yourself in the console.
- **Dependency highlighting.** Click a target to highlight its upstream chain, its downstream
  chain or both, to any depth. Select several targets with ⌘/Ctrl-click.
- **Search and filters.** Search by name and description, and optionally in the target's code.
  Filter by target settings such as format, storage, deployment or branching.
- **Console actions.** Make, invalidate or load the selected targets or the search matches,
  read a single target, load everything upstream of a target, or open a target's `tar_workspace()`.
- **Go to definition.** Double-click a node to jump to the `tar_target()` call that defines it.
- **Follows your theme.** Text, backgrounds, buttons and tooltips use Positron's theme colours,
  and the graph works in light and dark themes, switching along with Positron.
- **Nothing extra to install.** Graphviz is bundled, and the R side needs only `targets`.

## Requirements

- Positron. The graph would also display in VS Code, but the console actions use Positron's API.
- An R project with a `_targets.R` file and the `targets` package installed.

## Installation

Postar is published on [Open VSX](https://open-vsx.org/extension/uhkeller/postar), the
registry Positron uses: open the Extensions view in Positron, search for **Postar** and click
**Install**.

To install a `.vsix` file instead, choose **Install from VSIX…** from the `…` menu of the
Extensions view and pick the file, or run from a terminal:

    positron --install-extension postar-0.3.0.vsix

To build it from source (needs Node.js 20 or later):

    git clone https://github.com/uhkeller/postar.git && cd postar
    npm ci
    npm run package
    positron --install-extension postar-0.3.0.vsix

## Getting started

Open the project folder (the one containing `_targets.R`) in Positron and run **Postar: Show
Pipeline** from the command palette. The graph opens in an editor tab. `_targets.R` has to be
at the top level of a workspace folder; in a multi-root workspace, Postar uses the first
folder that has one.

## Reading the graph

| Colour | Status |
| --- | --- |
| Green | up to date |
| Blue | outdated |
| Red | errored |
| Orange, pulsing | running |
| Grey | not built yet |

Shapes follow `tar_visnetwork()`: ellipses are regular targets, boxes are targets with dynamic
branching (the branch count is shown in brackets), house shapes are functions and inverted
house shapes are other global objects. Functions and objects only appear when **Functions &
objects** is ticked.

A target with a bold dashed border has a saved workspace (see `tar_workspace()`). A glowing
target is new since you last cleared the "N new" marker in the toolbar; click the marker to
zoom to the new targets.

## Usage

| Action | How |
| --- | --- |
| Highlight connections | Click a node. Choose the direction with **Up**/**Down**/**Both** (`U`/`D`/`B`) and the depth with `[`/`]` (0 = all). |
| Select several targets | ⌘/Ctrl-click adds or removes a node; the chains of all selected nodes are highlighted. |
| Select highlighted | **Select highlighted** or `S` (`⌘Return`/`Ctrl+Enter` in the search field) makes the highlighted chain or the search matches the selection. |
| Invert | **Invert** or `I` selects everything that is not highlighted. |
| Select all | `⌘A`/`Ctrl+A` |
| Search | `⌘F`/`Ctrl+F`, or click the search field. Matches names and descriptions; the **{ }** button (`⌥C`/`Alt+C`) also searches each target's command and pattern. `Return` zooms to the matches. |
| Filter | The second toolbar row lists the target settings that vary in your project (branching, format, storage, deployment, cue, error handling, …), with only the values that occur. Filters combine with the search text. |
| Clear | `Esc`, or click the background. |
| Go to definition | Double-click a node, press `Return`, or click **Definition**. |
| Layout direction | **→**/**↓** in the toolbar, or `L`, switches between left-to-right and top-down. |
| Pan and zoom | Scroll or drag to pan; pinch, or scroll with ⌘/Ctrl or ⌥/Alt held, to zoom; `+`/`-`; `0`, **Fit** or double-click the background to fit. |
| Refresh | ⟳ or `R`. |

The action buttons work on the selected targets, or on the search matches while you search:

| Button | Runs in the R console |
| --- | --- |
| **Make** | `tar_make()` for these targets |
| **Make all** | `tar_make()` for the whole pipeline |
| **Local** | When ticked, Make and Make all run `tar_make(callr_function = NULL, use_crew = FALSE, as_job = FALSE)` in the console's R session, so `browser()` and `debug()` work |
| **Invalidate** | `tar_invalidate()`, after asking for confirmation |
| **Load** | `tar_load()` into the global environment |
| **Read** | `tar_read()` of a single target, printing its value |
| **Load upstream** | `tar_load_globals()` and `tar_load()` of the direct dependencies; Shift-click loads everything upstream |
| **Workspace** | `tar_workspace()` for the selected target |

## Settings

| Setting | Default | Effect |
| --- | --- | --- |
| `postar.refreshOnPipelineRun` | on | Refresh when the targets metadata changes, so the status stays current while a pipeline runs. |
| `postar.refreshOnFileChange` | off | Also refresh when R files or files under `data/` are saved. |
| `postar.autoRefreshDelay` | 1500 | Wait this many milliseconds after a change before refreshing. |
| `postar.showFunctions` | off | Show global functions and objects when the graph opens. |
| `postar.rscriptPath` | empty | Path to `Rscript`. Empty: use the one belonging to the active R session, else the one on `PATH`. |
| `postar.definitionExclude` | `^(renv\|packrat\|_targets\|\.[^/]*)/` | Regular expression for project paths that are not searched for target definitions. |

## How it works

- **Graph data** comes from targets itself. A small bundled R script runs `tar_network()`,
  `tar_manifest()` and `tar_workspaces()` with `Rscript` in the project folder, so your
  `.Rprofile` and renv setup apply. It runs in the background and never blocks the console.
- **Layout** uses Graphviz compiled to WebAssembly. When only statuses change, the layout stays
  as it is; when it does change, the selected target stays in place on screen. If a refresh
  fails, the last good graph remains and the error is shown in the status bar.
- **Actions** run visibly in the R console, so results land in your global environment. If the
  console's working directory is not the project folder, the code runs in the project folder
  and switches back afterwards.
- **Go to definition** parses the project's R files. Plain `tar_target(name, …)` and
  `tar_plan(name = …)` definitions are found exactly. Targets generated by
  `tarchetypes::tar_map()` lead to the template target, and targets from custom target
  factories lead to the factory call that mentions their name.

## Known limitations

- The background `Rscript` sees Positron's environment variables, not the ones set inside the
  R console. Pipelines that depend on `Sys.getenv()` values set in the console may look
  different in Postar.
- A refresh takes about as long as `tar_outdated()`, typically a few seconds for medium-sized
  pipelines.

## Development

    npm install
    npm run watch          # rebuild on change; or: npm run build
    npm run typecheck
    npm run package        # creates postar-<version>.vsix

## License

MIT
