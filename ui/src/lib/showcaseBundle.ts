import workspaceArch from '../../../examples/order-platform-showcase/workspace.arch?raw';
import arch01 from '../../../examples/order-platform-showcase/01-architecture.arch?raw';
import arch02 from '../../../examples/order-platform-showcase/02-jobs-timeline-seq.arch?raw';
import arch03 from '../../../examples/order-platform-showcase/03-er-tables-docs.arch?raw';

export const SHOWCASE_WORKSPACE_PATH = 'builtin://order-platform-showcase';
export const SHOWCASE_WORKSPACE_NAME = 'order-platform-showcase';

export const SHOWCASE_FILES: readonly [string, string][] = [
  ['workspace.arch', workspaceArch],
  ['01-architecture.arch', arch01],
  ['02-jobs-timeline-seq.arch', arch02],
  ['03-er-tables-docs.arch', arch03],
];
