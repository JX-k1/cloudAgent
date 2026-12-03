import { startServer } from "./server/index";

if (
  process.argv[1] === import.meta.url ||
  process.argv[1]?.endsWith("server.ts") ||
  process.argv[1]?.endsWith("server.js")
) {
  startServer().catch((err) => {
    console.error("启动失败:", err);
    process.exit(1);
  });
}
