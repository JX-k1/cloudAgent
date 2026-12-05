import { createRouter, createWebHistory, type RouteRecordRaw } from "vue-router";
import { TOKEN_KEY, IS_ADMIN_KEY } from "@/config";

const routes: RouteRecordRaw[] = [
  {
    path: "/",
    name: "home",
    alias: "/home",
    component: () => import("@/views/HomeView.vue"),
    meta: { public: true },
  },
  { path: "/login", name: "login", component: () => import("@/views/LoginView.vue"), meta: { public: true } },
  {
    path: "/templates/:id",
    name: "template-detail",
    component: () => import("@/views/TemplateDetailView.vue"),
    meta: { public: true },
  },
  {
    path: "/admin/login",
    name: "admin-login",
    component: () => import("@/views/admin/AdminLoginView.vue"),
    meta: { public: true },
  },
  {
    path: "/product/:id",
    name: "product",
    component: () => import("@/views/ProductView.vue"),
  },
  {
    path: "/product/:id/chat",
    name: "product-chat",
    component: () => import("@/views/product/ProductChatView.vue"),
  },
  {
    path: "/product/:id/firmware",
    name: "product-firmware",
    component: () => import("@/views/product/ProductFirmwareView.vue"),
  },
  {
    path: "/product/:id/hardware",
    name: "product-hardware",
    component: () => import("@/views/product/ProductHardwareView.vue"),
  },
  {
    path: "/product/:id/local",
    name: "product-local",
    component: () => import("@/views/product/ProductLocalView.vue"),
  },
  { path: "/account", name: "account", component: () => import("@/views/AccountView.vue") },
  {
    path: "/devices",
    name: "devices",
    component: () => import("@/views/eda/DevicesView.vue"),
  },
  {
    path: "/help",
    name: "help",
    component: () => import("@/views/HelpView.vue"),
    meta: { public: true },
  },
  {
    path: "/devices/:id/projects",
    name: "device-projects",
    component: () => import("@/views/eda/DeviceProjectsView.vue"),
  },
  {
    path: "/account/profile",
    name: "profile",
    component: () => import("@/views/ProfileView.vue"),
  },
  {
    path: "/hardware",
    redirect: { name: "home", hash: "#products" },
  },
  {
    path: "/kicad-preview",
    name: "kicad-preview",
    component: () => import("@/views/hardware/KicadPreviewView.vue"),
    meta: { public: true },
  },
  {
    path: "/admin",
    component: () => import("@/views/admin/AdminLayout.vue"),
    meta: { requiresAdmin: true },
    children: [
      { path: "", redirect: "/admin/overview" },
      { path: "overview", name: "admin-overview", component: () => import("@/views/admin/OverviewView.vue") },
      {
        path: "eda-chats",
        name: "admin-eda-chats",
        component: () => import("@/views/admin/EdaChatsView.vue"),
      },
      {
        path: "platform-settings",
        name: "admin-platform-settings",
        component: () => import("@/views/admin/PlatformSettingsView.vue"),
      },
      {
        path: "cloud-services",
        name: "admin-cloud-services",
        component: () => import("@/views/admin/CloudServicesView.vue"),
      },
      {
        path: "version-updates",
        name: "admin-version-updates",
        component: () => import("@/views/admin/VersionUpdatesView.vue"),
      },
      {
        path: "product-templates",
        name: "admin-product-templates",
        component: () => import("@/views/admin/ProductTemplatesView.vue"),
      },
      {
        path: "model-settings",
        name: "admin-model-settings",
        component: () => import("@/views/admin/ModelSettingsView.vue"),
      },
      {
        path: "model-usage",
        name: "admin-model-usage",
        component: () => import("@/views/admin/ModelUsageView.vue"),
      },
      {
        path: "sms-settings",
        name: "admin-sms-settings",
        component: () => import("@/views/admin/SmsSettingsView.vue"),
      },
      {
        path: "software-settings",
        name: "admin-software-settings",
        component: () => import("@/views/admin/SoftwareSettingsView.vue"),
      },
      { path: "users", name: "admin-users", component: () => import("@/views/admin/UsersView.vue") },
      {
        path: "products",
        name: "admin-products",
        component: () => import("@/views/admin/ProductsView.vue"),
      },
      {
        path: "product-covers",
        name: "admin-product-covers",
        component: () => import("@/views/admin/ProductCoversView.vue"),
      },
      {
        path: "conversations",
        name: "admin-conversations",
        component: () => import("@/views/admin/ConversationsView.vue"),
      },
      {
        path: "requirement-briefs",
        name: "admin-requirement-briefs",
        component: () => import("@/views/admin/RequirementBriefsView.vue"),
      },
      {
        path: "capability-gaps",
        name: "admin-capability-gaps",
        component: () => import("@/views/admin/CapabilityGapsView.vue"),
      },
      {
        path: "capability-settings",
        name: "admin-capability-settings",
        component: () => import("@/views/admin/CapabilitySettingsView.vue"),
      },
      {
        path: "knowledge-tools",
        name: "admin-knowledge-tools",
        component: () => import("@/views/admin/KnowledgeToolsView.vue"),
      },
      {
        path: "recommended-questions",
        name: "admin-recommended-questions",
        component: () => import("@/views/admin/RecommendedQuestionsView.vue"),
      },
      { path: "feedback", name: "admin-feedback", component: () => import("@/views/admin/FeedbackView.vue") },
      { path: "nodes", name: "admin-nodes", component: () => import("@/views/admin/NodesView.vue") },
      {
        path: "coding-tasks",
        name: "admin-coding-tasks",
        component: () => import("@/views/admin/CodingTasksView.vue"),
      },
      {
        path: "interactions",
        name: "admin-interactions",
        component: () => import("@/views/admin/InteractionsView.vue"),
      },
      {
        path: "module-chips",
        name: "admin-module-chips",
        component: () => import("@/views/admin/ModuleChipsView.vue"),
      },
      {
        path: "hardware",
        name: "admin-hardware",
        component: () => import("@/views/admin/HardwareAdminView.vue"),
      },
      {
        path: "hardware-spec-parts",
        name: "admin-hardware-spec-parts",
        component: () => import("@/views/admin/HardwareSpecPartsView.vue"),
      },
      {
        path: "hardware-settings",
        redirect: { name: "admin-hardware", query: { tab: "settings" } },
      },
      {
        path: "hardware-models",
        redirect: "/admin/model-settings",
      },
      {
        path: "hardware-token-usage",
        redirect: { name: "admin-hardware", query: { tab: "tokens" } },
      },
      { path: "sites", name: "admin-sites", component: () => import("@/views/admin/SitesView.vue") },
    ],
  },
  { path: "/:pathMatch(.*)*", redirect: "/" },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior(to, _from, savedPosition) {
    if (to.hash) {
      return { el: to.hash, top: 84, behavior: "smooth" };
    }
    return savedPosition || { top: 0 };
  },
});

router.beforeEach((to) => {
  const token = localStorage.getItem(TOKEN_KEY);
  const isAdmin = localStorage.getItem(IS_ADMIN_KEY) === "1";

  // 管理员登录页：已登录的管理员直接进入后台
  if (to.name === "admin-login") {
    return token && isAdmin ? { name: "admin-overview" } : true;
  }
  // 管理后台需管理员会话，否则统一跳独立管理员登录入口
  if (to.meta.requiresAdmin && (!token || !isAdmin)) {
    return { name: "admin-login" };
  }
  // 普通登录页带 admin 参数时，改走独立管理员入口
  if (to.name === "login" && (to.query.admin === "1" || to.query.admin === "true")) {
    return { name: "admin-login" };
  }
  if (!to.meta.public && !token) {
    return { name: "login" };
  }
  if (to.name === "login" && token) {
    return { name: "home" };
  }
  return true;
});
