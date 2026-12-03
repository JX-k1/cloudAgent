import { loadConfig } from "./config";
import { ChatAgent } from "./agent";
import { startChat } from "./chat";

async function main(): Promise<void> {
  try {
    const config = loadConfig();
    const agent = await ChatAgent.create(config);
    await startChat(agent);
  } catch (err) {
    console.error(
      "启动失败:",
      err instanceof Error ? err.message : String(err)
    );
    process.exit(1);
  }
}

main();
