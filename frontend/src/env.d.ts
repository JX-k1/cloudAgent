/// <reference types="vite/client" />

declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<{}, {}, any>;
  export default component;
}

// 真实 3D 引擎只在用户点击“3D”标签后动态加载，这里只声明用到的入口
declare module "@hardware/3d-viewer" {
  import type { ComponentType } from "react";
  export const CadViewer: ComponentType<any>;
}

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_DEV_API_TARGET?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
