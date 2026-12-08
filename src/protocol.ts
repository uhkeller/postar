// Messages and data shared between the extension host and the webview.

export interface GraphNode {
  name: string;
  /** stem | pattern | function | object */
  type: string;
  description: string | null;
  /** uptodate | outdated | dispatched | completed | errored | canceled | none … */
  status: string;
  seconds: number | null;
  bytes: number | null;
  branches: number | null;
  command: string | null;
  pattern: string | null;
  format: string | null;
  storage: string | null;
  retrieval: string | null;
  deployment: string | null;
  cue_mode: string | null;
  error: string | null;
  iteration: string | null;
  memory: string | null;
  repository: string | null;
  workspace: boolean;
  file: string | null;
  line: number | null;
  col: number | null;
  /** exact | prefix (static branching) | factory */
  defmatch: string | null;
}

export interface GraphData {
  ok: true;
  nodes: GraphNode[];
  edges: { from: string; to: string }[];
  workspaces: string[];
  orphanWorkspaces: string[];
  elapsed: number;
}

export type ToWebview =
  | { type: 'graph'; graph: GraphData; newNames: string[]; elapsed: number }
  | { type: 'error'; message: string }
  | { type: 'busy'; busy: boolean };

export type FromWebview =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'clearNew' }
  | { type: 'make'; names: string[] | null; local: boolean }
  | { type: 'load'; names: string[] }
  | { type: 'read'; name: string }
  | { type: 'invalidate'; names: string[] }
  | { type: 'loadUpstream'; names: string[] }
  | { type: 'workspace'; name: string }
  | { type: 'open'; name: string };
