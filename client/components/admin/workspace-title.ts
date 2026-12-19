const titles: Record<string, string> = {
  "/dashboard": "总览仪表盘",
  "/workbench": "客服工作台",
  "/cases": "会话工单",
  "/orders": "客户进程",
  "/surveys": "表单管理",
  "/automation": "自动化引擎",
  "/contracts": "确认单管理",
  "/customers": "客户档案",
  "/emails": "邮件中心",
  "/jobs": "自动化任务",
  "/account": "客服账号",
  "/statistics": "统计管理",
  "/agent-config": "智能体配置",
  "/settings": "系统配置",
}

export function getWorkspaceTitle(path: string) {
  const detail = path.match(/^\/(orders|cases|workbench)\/([^/]+)$/)
  if (detail) {
    const label = detail[1] === "orders" ? "订单" : detail[1] === "cases" ? "工单" : "会话"
    return `${label} ${detail[2]}`
  }
  return titles[path] || "工作区"
}
