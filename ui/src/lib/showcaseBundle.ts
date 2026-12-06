import workspaceArch from '../../../examples/order-platform-showcase/workspace.arch?raw';
import arch01 from '../../../examples/order-platform-showcase/01-architecture.arch?raw';
import arch02 from '../../../examples/order-platform-showcase/02-jobs-timeline-seq.arch?raw';
import arch03 from '../../../examples/order-platform-showcase/03-er-tables-docs.arch?raw';
import arch04 from '../../../examples/order-platform-showcase/04-roadmap-board.arch?raw';
import serviceIconsSvg from '../../../examples/order-platform-showcase/assets/service-icons.svg?raw';

export const SHOWCASE_WORKSPACE_PATH = 'builtin://order-platform-showcase';
export const SHOWCASE_WORKSPACE_NAME = 'order-platform-showcase';

export const SHOWCASE_FILES: readonly [string, string][] = [
  ['workspace.arch', workspaceArch],
  ['01-architecture.arch', arch01],
  ['02-jobs-timeline-seq.arch', arch02],
  ['03-er-tables-docs.arch', arch03],
  ['04-roadmap-board.arch', arch04],
];

/** 内置示范工程受控静态资产 Data URL 映射（供无服务浏览器 WASM 模式零请求渲染） */
export const SHOWCASE_ASSETS: Readonly<Record<string, string>> = {
  'assets/service-icons.svg': `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serviceIconsSvg)}`,
};
