import workspaceArch from '../../../examples/order-platform-showcase/workspace.arch?raw';
import arch01 from '../../../examples/order-platform-showcase/01-architecture.arch?raw';
import arch02 from '../../../examples/order-platform-showcase/02-jobs-timeline-seq.arch?raw';
import arch03 from '../../../examples/order-platform-showcase/03-er-tables-docs.arch?raw';
import arch04 from '../../../examples/order-platform-showcase/04-roadmap-board.arch?raw';
import arch05 from '../../../examples/order-platform-showcase/05-ui-prototypes.arch?raw';
import serviceIconsSvg from '../../../examples/order-platform-showcase/assets/service-icons.svg?raw';

export const SHOWCASE_WORKSPACE_PATH = 'builtin://order-platform-showcase';
export const SHOWCASE_WORKSPACE_NAME = 'order-platform-showcase';

export const SHOWCASE_FILES: readonly [string, string][] = [
  ['workspace.arch', workspaceArch],
  ['01-architecture.arch', arch01],
  ['02-jobs-timeline-seq.arch', arch02],
  ['03-er-tables-docs.arch', arch03],
  ['04-roadmap-board.arch', arch04],
  ['05-ui-prototypes.arch', arch05],
];

import type { CommentsStore } from '../types/arch';

/** 内置示范工程默认评论种子（演示待处理与已解决评论的红绿双角标及详情联动） */
export const SHOWCASE_COMMENTS: CommentsStore = {
  schemaVersion: 1,
  comments: [
    {
      id: 'c_demo_01',
      status: 'open',
      createdAt: '2026-04-02T09:30:00Z',
      author: 'Reviewer',
      activeDecisions: {},
      target: { kind: 'node', diagram: 'checkout_flow', id: 'N_ORD' },
      body: '建议补充订单状态机在超时取消与支付回调并发到达时的幂等锁粒度说明。',
      resolution: null,
    },
    {
      id: 'c_demo_02',
      status: 'resolved',
      createdAt: '2026-04-01T14:10:00Z',
      author: 'Reviewer',
      activeDecisions: {},
      target: { kind: 'node', diagram: 'checkout_flow', id: 'N_ORD' },
      body: '库存预占与主单落库是否在同一个事务边界内？',
      resolution: {
        resolvedAt: '2026-04-01T16:20:00Z',
        note: '已在子图 @order_core_detail 明确主单本地事务落库，库存预占走 TCC 独立确认。',
      },
    },
    {
      id: 'c_demo_03',
      status: 'resolved',
      createdAt: '2026-04-01T10:00:00Z',
      author: 'Architect',
      activeDecisions: {},
      target: { kind: 'node', diagram: 'checkout_flow', id: 'N_GW' },
      body: '网关侧需要透传幂等令牌给下游订单服务。',
      resolution: {
        resolvedAt: '2026-04-01T11:15:00Z',
        note: '已补充 GatewayAuthFilter 幂等令牌校验与 Header 透传说明。',
      },
    },
  ],
};

/** 内置示范工程受控静态资产 Data URL 映射（供无服务浏览器 WASM 模式零请求渲染） */
export const SHOWCASE_ASSETS: Readonly<Record<string, string>> = {
  'assets/service-icons.svg': `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serviceIconsSvg)}`,
};
