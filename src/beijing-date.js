/**
 * 全插件统一的北京时间（UTC+8）日期单一真源。
 * 电脑系统时区可能非东八区，知识库、每日阅读、模型世界和更新脚本均按北京时间计算日界。
 */
export const beijingTimeZone = 'Asia/Shanghai';
const offsetMs = 8 * 3600 * 1000;

/** 返回给定时间点（毫秒时间戳、Date 或默认当前时间）的北京时间 YYYY-MM-DD。 */
export function beijingDate(now = Date.now()) {
  const ms = now instanceof Date ? now.getTime() : Number(now);
  return new Date(ms + offsetMs).toISOString().slice(0, 10);
}
