export const API_BASE = import.meta.env.VITE_API_BASE_URL || "/api";

export const TOKEN_KEY = "token";
export const IS_ADMIN_KEY = "isAdmin";
export const THEME_KEY = "theme";

/**
 * 智能公元平台官网。
 *
 * 产品版本 JSON 只是一份语音产品配置，不是可直接烧录的固件：要用户自己在这个平台
 * 「产品管理 → 导入产品」导入，才能生成 SDK / 固件并下载。所以凡是把 JSON 交给用户的
 * 界面，都要带上这个入口。
 *
 * 注意别和本服务调用的接口域名搞混（后端是 PRODUCTJSON_BASE，如
 * https://demoapi.aimachip.com/home）；这里给用户点的是官网，不是 API。
 */
export const SMART_PI_PLATFORM_NAME = "智能公元平台";
export const SMART_PI_PLATFORM_URL = "https://smartpi.cn/";
/** 平台里的导入路径，文案统一，避免各页面说法不一致 */
export const SMART_PI_IMPORT_PATH = "产品管理 → 导入产品";
