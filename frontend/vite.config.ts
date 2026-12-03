import { defineConfig, loadEnv } from "vite";
import vue from "@vitejs/plugin-vue";
import path from "node:path";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const apiTarget = env.VITE_DEV_API_TARGET || "http://localhost:3000";

  return {
    plugins: [vue()],
    resolve: {
      alias: {
        "circuit-json-to-altium": path.resolve(
          __dirname,
          "src/shims/circuit-json-to-altium.ts",
        ),
        "circuit-json-to-step": path.resolve(__dirname, "src/shims/circuit-json-to-step.ts"),
        // RunFrame 仍使用空实现，避免 3D 引擎被并进 2D 预览的主 chunk；
        // 工作台的 3D 标签通过 @hardware/3d-viewer 动态加载真实引擎。
        "@tscircuit/3d-viewer": path.resolve(__dirname, "src/shims/3d-viewer.ts"),
        "@hardware/3d-viewer": path.resolve(
          __dirname,
          "node_modules/@tscircuit/3d-viewer/dist/index.js",
        ),
        "@tscircuit/assembly-viewer": path.resolve(
          __dirname,
          "src/shims/assembly-viewer.ts",
        ),
        "@": path.resolve(__dirname, "src"),
      },
    },
    server: {
      port: 5173,
      proxy: {
        "/api": {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: "dist",
      sourcemap: false,
      chunkSizeWarningLimit: 1500,
      // runframe/preview 单个 chunk 超过 10MB，统计 gzip 体积既慢又吃内存
      reportCompressedSize: false,
    },
  };
});
