import { createApp } from "vue";
import { createPinia } from "pinia";

import "@/styles/tokens.css";
import "@/styles/code-highlight.css";
import "@/styles/chat.css";
import "@/styles/home.css";
import "@/styles/hardware.css";
import "@/styles/product-shell.css";
import "@/styles/admin.css";
import "@/styles/admin-hardware.css";
import "@/styles/account.css";

import App from "./App.vue";
import { router } from "./router";
import { setUnauthorizedHandler } from "@/api/client";
import { useAuthStore } from "@/stores/auth";

const app = createApp(App);
const pinia = createPinia();

app.use(pinia);
app.use(router);
// 注意：Element Plus 仅在管理后台按需加载（见 AdminLayout.vue），避免污染聊天页体积

// 401 统一处理：清理会话并跳转登录
setUnauthorizedHandler(() => {
  const auth = useAuthStore();
  auth.clear();
  // 公开页面（首页、使用说明等）里的 401（例如未登录时的埋点请求）不强制跳登录
  if (router.currentRoute.value.meta.public) return;
  if (router.currentRoute.value.name !== "login") {
    router.push({ name: "login" });
  }
});

app.mount("#app");
