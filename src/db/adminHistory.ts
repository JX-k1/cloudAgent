// 管理台按创建时间展示最近七天，不影响产品固件和会话历史。
export const ADMIN_HISTORY_START = "DATE_SUB(NOW(), INTERVAL 7 DAY)";
