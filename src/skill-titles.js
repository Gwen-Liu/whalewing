/**
 * 随包技能的中文显示名（2026-11-18 走查：技能中心里全是 sql-optimization-patterns 这样的英文短名，员工看不出是做什么的）。
 * 技能本身的名字（目录名、SKILL.md 的 name）不改：专家和 DSH 按它加载；这里只管界面上怎么叫。
 * 新加随包技能时在这里补一行；tests/skill-titles.test.mjs 会核对每个随包技能都有中文名。
 */
export const skillTitles = Object.freeze({
  'api-design-principles': '接口设计',
  'baoyu-translate': '文章翻译',
  'codebase-design': '代码结构设计',
  'competitive-landscape': '竞争格局分析',
  copywriting: '营销文案',
  'create-prd': '产品需求文档',
  'data-storytelling': '数据汇报',
  'deployment-pipeline-design': '发布流水线设计',
  'draft-nda': '保密协议起草',
  'e2e-testing-patterns': '端到端测试',
  'frontend-slides': '网页幻灯片',
  grilling: '追问式压力测试',
  'humanizer-zh': '去掉 AI 腔',
  'incident-runbook-templates': '故障处理手册',
  'kpi-dashboard-design': '指标看板设计',
  'obsidian-bases': 'Obsidian 数据表',
  'obsidian-markdown': 'Obsidian 笔记写法',
  'postmortem-writing': '故障复盘',
  'pre-mortem': '事前验尸',
  'prioritization-frameworks': '需求优先级排序',
  'secrets-management': '密钥管理',
  'sql-optimization-patterns': 'SQL 优化',
  'ui-ux-pro-max': '界面设计与评审',
  'web-quality-audit': '网站质量审计',
  'whalewing-check': '独立检查',
  'whalewing-clarify': '先问清需求',
  'whalewing-code-review': '代码审查',
  'whalewing-coding': '写代码',
  'whalewing-data-analysis': '表格数据分析',
  'whalewing-debugging': '排查问题',
  'whalewing-frontend-design': '界面设计',
  'whalewing-knowledge': '知识积累读写',
  'whalewing-news': '每日资讯整理',
  'whalewing-plugin-management': '鲸翼插件维护',
  'whalewing-research': '调研',
  'whalewing-skill-evolution': '技能提炼',
  'whalewing-slides': '演示文稿',
  'whalewing-toolbox': '办公文件处理',
  'whalewing-ui-review': '界面验收',
  'whalewing-visual': '视觉物料',
  'whalewing-web-testing': '网页测试',
  'whalewing-writing': '文稿写作',
});

/** 界面上的名字：随包技能用中文名，其他技能（员工自己的、插件包、扩展）照它自己的名字。 */
export const skillTitle = name => (typeof name === 'string' && Object.hasOwn(skillTitles, name) ? skillTitles[name] : name);
