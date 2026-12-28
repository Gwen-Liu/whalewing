import { automationContract } from './contract.js';
import { registerFeature } from '../../src/shell/feature.js';

/**
 * 定时任务客户端（2026-12-27 改版）：取消鲸翼独立「定时任务」页签，不再隐藏 DSH 官方「自动化任务」入口；
 * 保留 whalewingAutomation 远程服务连接，供知识积累、每日阅读、专家详情和小鲸卡片使用。
 */
export const name = 'whalewing-automation';
export const inject = ['slots', 'locale', 'remote', 'whalewingWorkbench'];
export function apply(ctx) {
  return registerFeature(ctx, 'automation', null, { contract: automationContract, namespace: 'whalewingAutomation' });
}
