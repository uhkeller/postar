import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { execFile } from 'child_process';
import { tryAcquirePositronApi } from '@posit-dev/positron';
import type { GraphData, FromWebview, ToWebview } from './protocol';

const positron = tryAcquirePositronApi();

export function activate(context: vscode.ExtensionContext) {
  const ctl = new Controller(context);
  context.subscriptions.push(
    ctl,
    vscode.commands.registerCommand('postar.show', () => ctl.show()),
    vscode.commands.registerCommand('postar.refresh', () => ctl.refresh('manual')),
  );
}

export function deactivate() {}

/** R string literal */
const rstr = (s: string) => JSON.stringify(s);
const rvec = (xs: string[]) => `c(${xs.map(rstr).join(', ')})`;

class Controller implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private disposables: vscode.Disposable[] = [];
  private watchers: vscode.Disposable[] = [];
  private out = vscode.window.createOutputChannel('Postar');
  private refreshing = false;
  private pending = false;
  private timer: NodeJS.Timeout | undefined;
  private lastGraph: GraphData | undefined;
  /** Names seen in the previous graph (undefined before the first graph). */
  private known: Set<string> | undefined;
  /** Names added since the user last acknowledged new targets. */
  private newNames = new Set<string>();

  constructor(private context: vscode.ExtensionContext) {
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('postar')) this.setupWatchers();
      }),
    );
  }

  dispose() {
    this.panel?.dispose();
    this.watchers.forEach((d) => d.dispose());
    this.disposables.forEach((d) => d.dispose());
    this.out.dispose();
  }

  private get config() {
    return vscode.workspace.getConfiguration('postar');
  }

  /** The targets project directory: first workspace folder containing _targets.R. */
  private projectDir(): string | undefined {
    for (const f of vscode.workspace.workspaceFolders ?? []) {
      if (fs.existsSync(path.join(f.uri.fsPath, '_targets.R'))) return f.uri.fsPath;
    }
    return undefined;
  }

  show() {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const dir = this.projectDir();
    if (!dir) {
      vscode.window.showWarningMessage('Postar: no _targets.R found in the workspace.');
      return;
    }
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const dist = vscode.Uri.joinPath(this.context.extensionUri, 'dist');
    this.panel = vscode.window.createWebviewPanel('postar.graph', 'Targets', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [media, dist],
    });
    this.panel.iconPath = vscode.Uri.joinPath(media, 'icon.svg');
    this.panel.webview.html = this.html(this.panel.webview);
    this.panel.webview.onDidReceiveMessage((m: FromWebview) => this.onMessage(m), null, this.disposables);
    this.panel.onDidDispose(() => {
      this.panel = undefined;
      this.watchers.forEach((d) => d.dispose());
      this.watchers = [];
    }, null, this.disposables);
    this.setupWatchers();
  }

  private post(msg: ToWebview) {
    this.panel?.webview.postMessage(msg);
  }

  private html(webview: vscode.Webview): string {
    const nonce = Math.random().toString(36).slice(2);
    const js = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.js'));
    const css = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'webview.css'));
    const showFunctions = this.config.get<boolean>('showFunctions', false);
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; img-src ${webview.cspSource} data:; script-src 'nonce-${nonce}' 'wasm-unsafe-eval';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
</head>
<body>
<div id="toolbar">
  <button id="btn-refresh" title="Refresh (R)"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.61-3.89" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M12.6 1.6v3.2H9.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
  <span class="sep"></span>
  <div class="seg" id="rankdir" title="Layout direction (L toggles)">
    <button data-rankdir="LR" title="Left to right (L)">→</button><button data-rankdir="TB" title="Top down (L)">↓</button>
  </div>
  <span class="sep"></span>
  <div class="seg" id="dir" title="Highlight direction">
    <button data-dir="up" title="Upstream (U)">Up</button><button data-dir="down" title="Downstream (D)">Down</button><button data-dir="both" title="Both (B)">Both</button>
  </div>
  <label title="Depth ([ / ]), 0 = all">Depth <input id="depth" type="number" min="0" value="0"></label>
  <span class="sep"></span>
  <span class="search-wrap"><input id="search" type="search" placeholder="Search (⌘F)" spellcheck="false"><button id="btn-in-code" title="Also search target definitions: command and pattern (⌥C)">{ }</button></span>
  <label title="Show global functions and objects the targets depend on (default: setting postar.showFunctions)"><input id="show-fun" type="checkbox"${showFunctions ? ' checked' : ''}> Functions &amp; objects</label>
  <span class="sep"></span>
  <button id="btn-sel-hl" title="Turn the highlighted targets (chain or search matches) into the selection (S)">Select highlighted</button>
  <button id="btn-invert" title="Select everything that is not highlighted (I)">Invert</button>
  <span class="sep"></span>
  <button id="btn-make"title="tar_make() the selection / search matches">Make</button>
  <button id="btn-make-all" title="tar_make() everything">Make all</button>
  <label title="Run tar_make() in this R session (callr_function = NULL, use_crew = FALSE, as_job = FALSE), so browser() and debug() work"><input id="make-local" type="checkbox"> Local</label>
  <button id="btn-invalidate" title="tar_invalidate() the selection / search matches (asks first)">Invalidate</button>
  <button id="btn-load" title="tar_load() the selection / search matches">Load</button>
  <button id="btn-read" title="tar_read() the selected target and print its value">Read</button>
  <button id="btn-load-up" title="tar_load_globals() + tar_load() all upstream targets of the selection">Load upstream</button>
  <button id="btn-ws" title="tar_workspace() for the selected target">Workspace</button>
  <button id="btn-def" title="Go to definition (double-click a node)">Definition</button>
  <button id="btn-fit" title="Zoom to fit (0)">Fit</button>
  <span id="new-chip" hidden title="Targets added since you last cleared this marker. Click to search them, ⌥-click to clear."></span>
</div>
<div id="filters" hidden></div>
<div id="canvas"><div id="graph"></div></div>
<div id="statusbar"><span id="status">Loading…</span><span id="info"></span></div>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }

  // ---------------------------------------------------------------- watching

  private setupWatchers() {
    this.watchers.forEach((d) => d.dispose());
    this.watchers = [];
    const dir = this.projectDir();
    if (!this.panel || !dir) return;
    const exclude = new RegExp(this.config.get<string>('definitionExclude', ''));
    const onChange = (uri: vscode.Uri) => {
      const rel = path.relative(dir, uri.fsPath).split(path.sep).join('/');
      if (!rel.startsWith('_targets/meta/') && exclude.source !== '(?:)' && exclude.test(rel)) return;
      this.schedule();
    };
    const watch = (glob: string) => {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(dir, glob));
      w.onDidChange(onChange);
      w.onDidCreate(onChange);
      w.onDidDelete(onChange);
      this.watchers.push(w);
    };
    if (this.config.get<boolean>('refreshOnPipelineRun', true)) {
      watch('_targets/meta/{meta,progress}');
    }
    if (this.config.get<boolean>('refreshOnFileChange', false)) {
      watch('**/*.{R,r,Rmd,rmd,qmd}');
      // Files that conditional definitions may test for
      watch('data/**');
    }
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh('auto'), this.config.get<number>('autoRefreshDelay', 1500));
  }

  // ---------------------------------------------------------------- refresh

  private async rscript(): Promise<string> {
    const configured = this.config.get<string>('rscriptPath', '');
    if (configured) return configured;
    try {
      const s = await positron?.runtime.getForegroundSession();
      const p = s?.runtimeMetadata.languageId === 'r' ? s.runtimeMetadata.runtimePath : undefined;
      if (p) {
        // Rscript sits next to R (R/bin); on Windows also R/bin/x64 → R/bin
        const exe = process.platform === 'win32' ? 'Rscript.exe' : 'Rscript';
        for (const d of [path.dirname(p), path.dirname(path.dirname(p))]) {
          const cand = path.join(d, exe);
          if (fs.existsSync(cand)) return cand;
        }
      }
    } catch {
      /* fall through */
    }
    return 'Rscript';
  }

  async refresh(reason: 'manual' | 'auto' | 'action') {
    if (!this.panel) {
      if (reason === 'manual') this.show();
      return;
    }
    if (this.refreshing) {
      this.pending = true;
      return;
    }
    const dir = this.projectDir();
    if (!dir) return;
    this.refreshing = true;
    this.post({ type: 'busy', busy: true });
    const outfile = path.join(os.tmpdir(), `postar-${process.pid}-${Date.now()}.json`);
    const script = path.join(this.context.extensionPath, 'r', 'postar.R');
    const rscript = await this.rscript();
    const exclude = this.config.get<string>('definitionExclude', '');
    const t0 = Date.now();
    try {
      await new Promise<void>((resolve, reject) => {
        execFile(rscript, [script, 'graph', outfile, exclude], { cwd: dir, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
          if (stderr.trim()) this.out.appendLine(stderr.trim());
          if (err && !fs.existsSync(outfile)) reject(new Error(`${rscript} failed: ${err.message}\n${stderr}`));
          else resolve();
        });
      });
      const data = JSON.parse(fs.readFileSync(outfile, 'utf8'));
      if (!data.ok) throw new Error(data.error ?? 'unknown error');
      const graph = data as GraphData;
      graph.nodes = graph.nodes ?? [];
      graph.edges = graph.edges ?? [];
      // Track targets that are new since the last graph
      const names = new Set(graph.nodes.map((n) => n.name));
      if (this.known) for (const n of names) if (!this.known.has(n)) this.newNames.add(n);
      for (const n of [...this.newNames]) if (!names.has(n)) this.newNames.delete(n);
      this.known = names;
      this.lastGraph = graph;
      this.post({ type: 'graph', graph, newNames: [...this.newNames], elapsed: (Date.now() - t0) / 1000 });
    } catch (e: any) {
      this.out.appendLine(`[refresh] ${e.message}`);
      this.post({ type: 'error', message: String(e.message).split('\n')[0] });
    } finally {
      fs.rmSync(outfile, { force: true });
      this.refreshing = false;
      this.post({ type: 'busy', busy: false });
      if (this.pending) {
        this.pending = false;
        this.schedule();
      }
    }
  }

  // ---------------------------------------------------------------- actions

  private async onMessage(m: FromWebview) {
    switch (m.type) {
      case 'ready':
        if (this.lastGraph) this.post({ type: 'graph', graph: this.lastGraph, newNames: [...this.newNames], elapsed: 0 });
        else this.refresh('manual');
        break;
      case 'refresh':
        this.refresh('manual');
        break;
      case 'clearNew':
        this.newNames.clear();
        break;
      case 'make':
        await this.runInConsole(
          () => {
            const args = [
              ...(m.names ? [`names = any_of(${rvec(m.names)})`] : []),
              ...(m.local ? ['callr_function = NULL', 'use_crew = FALSE', 'as_job = FALSE'] : []),
            ];
            return `targets::tar_make(${args.join(', ')})`;
          },
          true,
        );
        break;
      case 'load':
        await this.runInConsole((env) => `targets::tar_load(any_of(${rvec(m.names)})${env})`);
        break;
      case 'read':
        await this.runInConsole(() => `targets::tar_read_raw(${rstr(m.name)})`);
        break;
      case 'invalidate': {
        const what = m.names.length === 1 ? m.names[0] : `${m.names.length} targets`;
        const ok = await vscode.window.showWarningMessage(
          `Invalidate ${what}?`,
          { modal: true, detail: 'tar_invalidate() removes their metadata, so they rerun on the next tar_make(). Stored values stay until then.' },
          'Invalidate',
        );
        if (ok === 'Invalidate') await this.runInConsole(() => `targets::tar_invalidate(any_of(${rvec(m.names)}))`, true);
        break;
      }
      case 'loadUpstream':
        await this.runInConsole(
          (env) =>
            `targets::tar_load_globals(${env.slice(2)})\n` + `targets::tar_load(any_of(${rvec(m.names)})${env})`,
        );
        break;
      case 'workspace':
        await this.runInConsole((env) => `targets::tar_workspace(${rstr(m.name)}${env})`);
        break;
      case 'open':
        await this.openDefinition(m.name);
        break;
    }
  }

  /**
   * Run code visibly in the R console of the project. `build` receives
   * `", envir = globalenv()"` when the code has to be wrapped in local() because
   * the console's working directory is not the project, else "".
   */
  private async runInConsole(build: (env: string) => string, refreshAfter = false) {
    const dir = this.projectDir();
    if (!positron) {
      vscode.window.showErrorMessage('Postar: console actions require Positron.');
      return;
    }
    if (!dir) return;
    try {
      // Commands must run in the project directory; wrap if the console is elsewhere.
      let wd: string | undefined;
      try {
        const r = await positron.runtime.evaluateCode('r', 'getwd()');
        wd = typeof r.result === 'string' ? r.result : Array.isArray(r.result) ? r.result[0] : undefined;
      } catch {
        wd = undefined;
      }
      // Windows: R reports C:/x, VS Code c:\x — compare normalised and case-insensitively
      const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
      const same = wd !== undefined && norm(wd) === norm(dir);
      const full = same
        ? build('')
        : `local({\n  .wd <- setwd(${rstr(dir)})\n  on.exit(setwd(.wd))\n  ` +
          build(', envir = globalenv()').split('\n').join('\n  ') +
          '\n})';
      await positron.runtime.executeCode('r', full, false, false, undefined, undefined, {
        onFinished: () => {
          if (refreshAfter) this.refresh('action');
        },
      });
    } catch (e: any) {
      vscode.window.showErrorMessage(`Postar: ${e.message}`);
    }
  }

  private async openDefinition(name: string) {
    const dir = this.projectDir();
    const node = this.lastGraph?.nodes.find((n) => n.name === name);
    if (!dir || !node) return;
    if (!node.file) {
      vscode.window.showInformationMessage(`Postar: no definition found for ${name}.`);
      return;
    }
    const doc = await vscode.workspace.openTextDocument(path.join(dir, node.file));
    const pos = new vscode.Position(Math.max(0, (node.line ?? 1) - 1), Math.max(0, (node.col ?? 1) - 1));
    await vscode.window.showTextDocument(doc, {
      viewColumn: vscode.ViewColumn.Beside,
      selection: new vscode.Range(pos, pos),
    });
    if (node.defmatch && node.defmatch !== 'exact') {
      vscode.window.setStatusBarMessage(
        `Postar: ${name} is generated (${node.defmatch === 'prefix' ? 'static branching' : 'target factory'}); showing the generating call`,
        5000,
      );
    }
  }
}
