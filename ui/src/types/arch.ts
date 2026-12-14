export type DecisionValue = boolean | string | string[];

export type ConditionExpr =
  | { op: 'var'; name: string }
  | { op: 'eq'; name: string; value: DecisionValue }
  | { op: 'neq'; name: string; value: DecisionValue }
  | { op: 'in'; name: string; values: string[] }
  | { op: 'not_in'; name: string; values: string[] }
  | { op: 'contains'; name: string; value: string }
  | { op: 'not'; expr: ConditionExpr }
  | { op: 'and'; left: ConditionExpr; right: ConditionExpr }
  | { op: 'or'; left: ConditionExpr; right: ConditionExpr };

export interface SourceSpan {
  file: string;
  line: number;
  col: number;
}

export interface Diagnostic {
  severity: 'error' | 'warning';
  file: string;
  line: number;
  col: number;
  message: string;
}

export interface MediaRefIr {
  kind: 'image' | 'audio' | string;
  mount: string;
  path: string;
  crop?: [number, number, number, number] | null;
  tile?: [number, number, number] | null;
  grid?: [number, number, number, number] | null;
  scale?: number | null;
  pixelated?: boolean;
  label?: string | null;
}

export interface RefTarget {
  diagram: string;
  element?: string | null;
}

export interface RepoDef {
  name: string;
  url: string;
  ref: string;
  root?: string | null;
  span?: SourceSpan | null;
}

export interface CodeAnchorIr {
  raw: string;
  label: string;
  repo?: string | null;
  ref?: string | null;
  path?: string | null;
  lineStart?: number | null;
  lineEnd?: number | null;
  url?: string | null;
}

export interface BadgeDef {
  name: string;
  color: string;
  icon?: string | null;
  weight?: number | null;
}

export interface DecisionOption {
  id: string;
  label: string;
  note?: string | null;
}

export interface DecisionDef {
  id: string;
  title: string;
  kind: 'enum' | 'bool' | 'multi' | string;
  status: 'pending' | 'confirmed' | 'deferred' | string;
  owner?: string | null;
  note?: string | null;
  defaultValue?: DecisionValue | null;
  options: DecisionOption[];
  span?: SourceSpan | null;
}

export interface PresetDef {
  name: string;
  values: Record<string, DecisionValue>;
}

export interface ContainerLayout {
  mode?: string | null;
  dir?: string | null;
  cols?: number | null;
  rows?: number | null;
  gap?: [number, number] | null;
  align?: string | null;
  width?: string | null;
  maxWidth?: number | null;
  unit?: number | null;
}

export interface NodeLayoutRule {
  at?: [number, number] | null;
  span?: [number, number] | null;
  width?: number | null;
  minHeight?: number | null;
  zIndex?: number | null;
}

export interface EdgeLayoutRule {
  fromNode: string;
  toNode: string;
  fromPort?: string | null;
  toPort?: string | null;
  route?: string | null;
  detourDir?: string | null;
  detourPx?: number | null;
  labelPos?: number | null;
  via?: [number, number][];
}

export interface LayoutSpec {
  canvas?: ContainerLayout | null;
  containers: Record<string, ContainerLayout>;
  nodes: Record<string, NodeLayoutRule>;
  edges: EdgeLayoutRule[];
  orders: { scope?: string | null; items: string[] }[];
  ranks: { kind: string; items: string[] }[];
  aligns: { axis: string; items: string[] }[];
  placements: { node: string; relation: string; anchor: string; gap?: number | null }[];
  options: Record<string, unknown>;
}

export interface GroupIr {
  id: string;
  title: string;
  parentGroup?: string | null;
  when?: ConditionExpr | null;
  badges: string[];
  note?: string | null;
  span?: SourceSpan | null;
}

export interface ChoiceGroupIr {
  id: string;
  decision: string;
  group?: string | null;
  options: string[];
  span?: SourceSpan | null;
}

export interface NodeChoiceMeta {
  choiceId: string;
  decision: string;
  option: string;
}

export interface NodeMetaItem {
  key: string;
  value: string;
}

export interface TableRefFilter {
  tableId: string;
  diagram: string;
  nodeId: string;
  nodeTitle: string;
}

export interface NodeIr {
  id: string;
  title: string;
  group?: string | null;
  shape?: string | null;
  sub?: string | null;
  badges: string[];
  note?: string | null;
  risk?: string | null;
  impact?: string | null;
  code: string[];
  codeRefs?: CodeAnchorIr[];
  jira: string[];
  links: RefTarget[];
  drilldown?: RefTarget | null;
  media?: MediaRefIr | null;
  audio?: MediaRefIr | null;
  meta: NodeMetaItem[];
  when?: ConditionExpr | null;
  choice?: NodeChoiceMeta | null;
  span?: SourceSpan | null;
}

export interface EdgeIr {
  id: string;
  from: string;
  fromPort?: string | null;
  to: string;
  toPort?: string | null;
  kind: 'solid' | 'strong' | 'dashed' | 'both' | 'hidden' | string;
  label?: string | null;
  note?: string | null;
  when?: ConditionExpr | null;
  span?: SourceSpan | null;
}

export interface GraphIr {
  id: string;
  title: string;
  direction: string;
  groups: GroupIr[];
  choices?: ChoiceGroupIr[];
  nodes: NodeIr[];
  edges: EdgeIr[];
  layout: LayoutSpec;
  span?: SourceSpan | null;
}

export interface SequenceIr {
  id: string;
  title: string;
  participants: {
    id: string;
    title: string;
    shape?: string | null;
    badges: string[];
    code?: string[];
    codeRefs?: CodeAnchorIr[];
    links: RefTarget[];
  }[];
  steps: (
    | {
        kind: 'message';
        id: string;
        from: string;
        to: string;
        arrow: string;
        label: string;
        note?: string | null;
        code?: string[];
        codeRefs?: CodeAnchorIr[];
        when?: ConditionExpr | null;
      }
    | { kind: 'note'; id: string; over: string[]; text: string; when?: ConditionExpr | null }
  )[];
  layout: LayoutSpec;
}

export interface ErIr {
  id: string;
  title: string;
  entities: {
    id: string;
    title: string;
    badges: string[];
    note?: string | null;
    code?: string[];
    codeRefs?: CodeAnchorIr[];
    fields: { name: string; fieldType: string; tags: string[]; note?: string | null; when?: ConditionExpr | null }[];
    when?: ConditionExpr | null;
  }[];
  relations: { id: string; from: string; to: string; cardinality: string; label?: string | null; when?: ConditionExpr | null }[];
  layout: LayoutSpec;
}

export interface TimelineIr {
  id: string;
  title: string;
  axisKind?: 'time' | 'stages' | string;
  stages?: string[];
  axisStart: string;
  axisEnd: string;
  tick?: string | null;
  lanes: {
    id: string;
    title: string;
    bars: {
      id: string;
      title: string;
      start: string;
      end: string;
      badges: string[];
      note?: string | null;
      risk?: string | null;
      tentative?: boolean;
      code?: string[];
      codeRefs?: CodeAnchorIr[];
      links: RefTarget[];
      when?: ConditionExpr | null;
    }[];
  }[];
  milestones: { id: string; title: string; at: string; badges: string[]; note?: string | null; when?: ConditionExpr | null }[];
  edges: EdgeIr[];
  layout: LayoutSpec;
}

export interface TableRowIr {
  id: string;
  cells: string[];
  when?: ConditionExpr | null;
  refs: RefTarget[];
  code?: string[];
  codeRefs?: CodeAnchorIr[];
  span?: SourceSpan | null;
}

export interface TableIr {
  id: string;
  title: string;
  columns: string[];
  rows: TableRowIr[];
}

export interface ChartSourceRef {
  kind: 'graph' | 'table' | 'board' | string;
  id: string;
  label?: string | null;
}

export interface DocChartSpec {
  chartKind: 'preset_compare' | 'decision_breakdown' | 'status_summary' | 'parity_overview' | string;
  sourceKind?: 'graph' | 'table' | 'board' | string;
  sourceGraph: string;
  sources?: ChartSourceRef[];
  doneBadges?: string[];
  partialBadges?: string[];
  stackBy: string[];
  baseline?: string | null;
  unit?: string | null;
  height?: number | null;
}

export interface DocBlockIr {
  id: string;
  kind: string;
  title?: string | null;
  content: string;
  when?: ConditionExpr | null;
  cols?: string | null;
  gap?: number | null;
  children?: DocBlockIr[];
  chart?: DocChartSpec | null;
  span?: SourceSpan | null;
}

export interface DocIr {
  id: string;
  title: string;
  blocks: DocBlockIr[];
}

export interface ViewTabRef {
  kind: 'graph' | 'timeline' | 'er' | 'sequence' | 'table' | 'doc' | 'board' | 'ui' | string;
  targetId: string;
}

export interface ViewPanelIr {
  kind: 'graph' | 'timeline' | 'er' | 'sequence' | 'table' | 'doc' | 'board' | 'ui' | string;
  targetId: string;
  tabs: ViewTabRef[];
  at?: [number, number] | null;
  span?: [number, number] | null;
}

export interface ViewIr {
  id: string;
  title: string;
  pinDecisions: string[];
  mode?: string | null;
  metrics: { label: string; target: string; diagramId?: string | null; filterField?: string | null; filterValue?: string | null }[];
  gridCols?: string | null;
  gridRows?: string | null;
  gap?: number | null;
  panels: ViewPanelIr[];
}

export interface BoardColumnIr {
  id: string;
  title: string;
  color: string;
  terminal?: boolean;
}

export interface BoardSeedItemIr {
  id: string;
  title: string;
  column: string;
  priority: string;
  tags: string[];
  description: string;
  reproSteps?: string | null;
  target?: RefTarget | null;
  code?: string[];
  codeRefs?: CodeAnchorIr[];
  when?: ConditionExpr | null;
  span?: SourceSpan | null;
}

export interface BoardIr {
  id: string;
  title: string;
  kind: 'issue' | 'bug' | 'task' | string;
  prefix: string;
  columns: BoardColumnIr[];
  priorities: string[];
  tags: string[];
  items: BoardSeedItemIr[];
  span?: SourceSpan | null;
}

export interface IssueEntry {
  id: string;
  boardId: string;
  title: string;
  column: string;
  priority: string;
  tags: string[];
  description: string;
  reproSteps?: string | null;
  target?: RefTarget | null;
  author?: string | null;
  createdAt: string;
  updatedAt: string;
  resolution?: string | null;
}

export interface IssuesStore {
  schemaVersion: number;
  issues: IssueEntry[];
}

export interface UiChoiceGroupIr {
  id: string;
  decision: string;
  screen?: string | null;
  options: string[];
  span?: SourceSpan | null;
}

export interface UiTableDataIr {
  columns: string[];
  rows: string[][];
}

export interface UiNodeIr {
  id: string;
  explicitId?: boolean;
  kind: string;
  label?: string | null;
  value?: string | null;
  sub?: string | null;
  variant?: string | null;
  size?: string | null;
  cols?: string | null;
  gap?: number | null;
  spanCols?: number | null;
  align?: string | null;
  placeholder?: string | null;
  required?: boolean;
  checked?: boolean;
  disabled?: boolean;
  active?: string | null;
  icon?: string | null;
  items: string[];
  table?: UiTableDataIr | null;
  media?: MediaRefIr | null;
  go?: RefTarget | null;
  badges: string[];
  note?: string | null;
  links: RefTarget[];
  code: string[];
  codeRefs?: CodeAnchorIr[];
  when?: ConditionExpr | null;
  choice?: NodeChoiceMeta | null;
  children: UiNodeIr[];
  span?: SourceSpan | null;
}

export interface UiScreenIr {
  id: string;
  title: string;
  device: 'desktop' | 'tablet' | 'mobile' | 'modal' | 'drawer' | string;
  badges: string[];
  note?: string | null;
  links: RefTarget[];
  code: string[];
  codeRefs?: CodeAnchorIr[];
  when?: ConditionExpr | null;
  choice?: NodeChoiceMeta | null;
  children: UiNodeIr[];
  span?: SourceSpan | null;
}

export interface UiIr {
  id: string;
  title: string;
  screens: UiScreenIr[];
  choices: UiChoiceGroupIr[];
  span?: SourceSpan | null;
}

export interface WorkspaceIr {
  workspaceDir: string;
  hash: string;
  meta: {
    title: string;
    theme: string;
    description?: string | null;
    badges: Record<string, BadgeDef>;
    assets?: Record<string, string>;
    gitHost?: string | null;
    repos?: Record<string, RepoDef>;
  };
  decisions: DecisionDef[];
  presets: PresetDef[];
  graphs: GraphIr[];
  sequences: SequenceIr[];
  ers: ErIr[];
  timelines: TimelineIr[];
  tables: TableIr[];
  docs: DocIr[];
  boards?: BoardIr[];
  uis?: UiIr[];
  views: ViewIr[];
  diagnostics: Diagnostic[];
  files: { relPath: string; bytes: number; lines: number }[];
}

export interface SavedWorkbenchLayout {
  id: string;
  name: string;
  updatedAt?: string;
  tree: unknown;
  activePaneId?: string | null;
}

export interface WorkspaceState {
  schemaVersion: number;
  decisions: Record<string, DecisionValue>;
  activePreset?: string | null;
  renderMode: 'ghost' | 'clean' | string;
  activeView?: string | null;
  activeLayoutId?: string | null;
  savedLayouts?: SavedWorkbenchLayout[];
}

export type CommentTarget =
  | { kind: 'node'; diagram: string; id: string }
  | { kind: 'edge'; diagram: string; from: string; to: string; edgeIndex?: number }
  | { kind: 'group'; diagram: string; id: string }
  | { kind: 'table_row'; table: string; rowId: string }
  | { kind: 'doc_block'; doc: string; blockId: string }
  | { kind: 'decision'; id: string }
  | { kind: 'canvas'; diagram: string; group?: string | null; x: number; y: number; nearbyNodes: string[] };

export interface CommentEntry {
  id: string;
  status: 'open' | 'resolved' | string;
  createdAt: string;
  author?: string | null;
  activeDecisions: Record<string, DecisionValue>;
  target: CommentTarget;
  body: string;
  resolution?: { resolvedAt: string; note?: string | null } | null;
}

export interface CommentsStore {
  schemaVersion: number;
  comments: CommentEntry[];
}

export interface WorkspaceBundle {
  empty?: boolean;
  ir: WorkspaceIr;
  state: WorkspaceState;
  comments: CommentsStore;
  issues?: IssuesStore;
  metrics: Record<string, { label: string; value: number }[]>;
}

export interface RecentWorkspace {
  path: string;
  title: string;
  lastOpenedAt: string;
  exists?: boolean;
}

export interface FocusRequest {
  diagram: string;
  id: string;
  kind?: 'node' | 'group' | 'edge' | 'table_row' | 'doc_block' | 'canvas';
  edgeFrom?: string;
  edgeTo?: string;
  x?: number;
  y?: number;
  seq: number;
}

export interface QuickRoot {
  label: string;
  path: string;
}

export interface ServerCapabilities {
  nativePicker: boolean;
  platform: 'macos' | 'linux' | 'windows' | string;
  homeDir?: string | null;
  quickRoots: QuickRoot[];
}

export interface FsDirEntry {
  name: string;
  path: string;
  hasArch: boolean;
  archFileCount: number;
  workspaceTitle?: string | null;
}

export interface FsListResponse {
  path: string;
  parent?: string | null;
  canGoUp: boolean;
  hasArch: boolean;
  archFileCount: number;
  workspaceTitle?: string | null;
  quickRoots: QuickRoot[];
  entries: FsDirEntry[];
}

export interface DiscoveredWorkspace {
  path: string;
  displayPath: string;
  title: string;
  archFileCount: number;
}
