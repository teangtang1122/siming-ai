/** Page names and destinations shared by workspace menus and page navigation. */
export const PAGE_NAVIGATION_OPEN = 'siming:page-navigation-open'

export const PROJECT_HUBS = [
  { key: 'writer', label: '写作', title: '正文写作' },
  { key: 'outline', label: '大纲', title: '大纲与蓝图' },
  { key: 'lore', label: '设定集', title: '故事设定集' },
  { key: 'archive', label: '档案', title: '档案与连续性' },
  { key: 'toolbox', label: '工具箱', title: '工具与扩展' },
] as const

export type ProjectHubKey = typeof PROJECT_HUBS[number]['key']

export const PROJECT_PAGES = [
  { key: 'writer', hub: 'writer', label: '写作', title: '写作工作台', group: '写作', description: '章节正文、草稿、保存与版本历史' },
  { key: 'outline', hub: 'outline', label: '卷章大纲', title: '卷章大纲', group: '大纲', description: '卷章结构与下一章规划' },
  { key: 'creation', hub: 'outline', label: '立项蓝图', title: '立项蓝图与约束', group: '大纲', description: '创作约束、创意方向与文风' },
  { key: 'characters', hub: 'lore', label: '角色', title: '角色设定', group: '设定集', description: '人物资料、关系与成长变化' },
  { key: 'world', hub: 'lore', label: '世界观', title: '世界观与势力', group: '设定集', description: '地点、势力、规则与世界设定' },
  { key: 'visualization', hub: 'lore', label: '关系图谱', title: '人物关系图谱', group: '设定集', description: '可视化查看角色与势力关系' },
  { key: 'cataloging', hub: 'archive', label: '作品建档', title: '作品建档', group: '档案', description: '章节摘要、事实提取与建档进度' },
  { key: 'governance', hub: 'archive', label: '剧情账本', title: '剧情账本（伏笔与状态）', group: '档案', description: '连续性检查、伏笔与人物状态变化' },
  { key: 'context', hub: 'archive', label: 'AI 记忆', title: 'AI 记忆与参考资料', group: '档案', description: '管理写作时 AI 可参考的作品资料' },
  { key: 'export', hub: 'toolbox', label: '导出作品', title: '导出作品', group: '工具箱', description: '导出章节与完整作品（TXT/MD/DOCX/PDF）' },
  { key: 'import', hub: 'toolbox', label: '导入文本', title: '内容导入', group: '工具箱', description: '导入已有章节与文本内容' },
  { key: 'stats', hub: 'toolbox', label: '字数统计', title: '字数与进度统计', group: '工具箱', description: '字数、每日目标与写作进度' },
  { key: 'deconstruct', hub: 'toolbox', label: '拆书分析', title: '拆书分析', group: '工具箱', description: '分析参考作品与节奏结构' },
  { key: 'skills', hub: 'toolbox', label: '写作规范', title: '写作规范与技能', group: '工具箱', description: '管理作品可用的写作技能与规则' },
  { key: 'prompts', hub: 'toolbox', label: '提示词模板', title: '提示词模板', group: '工具箱', description: '管理、导入导出与分享提示词' },
  { key: 'scheduler', hub: 'toolbox', label: '自动任务', title: '自动任务', group: '工具箱', description: '计划与管理定时任务' },
] as const

export type ProjectPageKey = typeof PROJECT_PAGES[number]['key']

export const SYSTEM_PAGES = [
  { key: 'dashboard', title: '作品库', group: '创作入口', description: '全部作品与立项草稿', path: '/dashboard' },
  { key: 'assistant', title: 'AI 立项助手', group: '创作入口', description: '讨论新小说、整理立项资料', path: '/gui', desktopOnly: true },
  { key: 'settings', title: '系统设置 · 模型 API', group: '设置与连接', description: 'API 配置、任务默认模型与上下文参数', path: '/settings?tab=ai' },
  { key: 'models', title: '本地模型', group: '设置与连接', description: '本地 GGUF 模型下载、硬件探测与运行', path: '/settings?tab=local-models', desktopOnly: true },
  { key: 'external-agent', title: '外部 MCP 接入与权限', group: '设置与连接', description: '复制标准 MCP 配置给任意 Agent，并控制权限包', path: '/settings?tab=mcp', desktopOnly: true },
  { key: 'gateway', title: '跨设备同步', group: '设置与连接', description: '手机端配对与 Gateway 同步设置', path: '/settings?tab=gateway' },
  { key: 'recycle-bin', title: '回收站', group: '系统工具', description: '恢复 7 日内删除的数据，或立即永久删除', path: '/recycle-bin' },
  { key: 'terminal', title: '运行日志', group: '系统工具', description: '查看运行信息与排障日志', path: '/settings?tab=app&section=logs', desktopOnly: true },
  { key: 'getting-started', title: '新手引导', group: '系统工具', description: '获取 API Key 并连接第一个模型', path: '/getting-started', desktopOnly: true },
  { key: 'about', title: '关于司命', group: '系统工具', description: '版本、更新与项目信息', path: '/about' },
] as const

export function projectPagePath(projectId: string, view: ProjectPageKey) {
  const base = `/project/${encodeURIComponent(projectId)}`
  return view === 'writer' ? base : `${base}?view=${view}`
}
