import * as readline from "readline";
import { ChatAgent } from "./agent";

const HELP_TEXT = `
可用命令:
  /clear    清除当前对话（开始新对话）
  /history  查看当前对话历史
  /list     列出所有已保存的对话
  /load <id> 加载指定对话
  /delete <id> 删除指定对话
  /tokens   查看上次请求 Token 用量
  /whoami   查看当前登录用户
  /login    重新登录
  /register 注册新账号
  /logout   退出登录
  /help     显示帮助信息
  /exit     退出程序
`;

function showBanner(): void {
  console.log("╔══════════════════════════════════════╗");
  console.log("║        AI 对话助手已启动             ║");
  console.log("║  对话自动保存到 MySQL 数据库         ║");
  console.log("║  输入 /help 查看帮助                 ║");
  console.log("╚══════════════════════════════════════╝");
  console.log();
}

export async function startChat(agent: ChatAgent): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  showBanner();
  await authPrompt(rl, agent);
}

function askQuestion(rl: readline.Interface, prompt: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(prompt, resolve);
  });
}

async function authPrompt(
  rl: readline.Interface,
  agent: ChatAgent
): Promise<void> {
  console.log("请先登录或注册:");
  console.log("  输入 1 - 登录");
  console.log("  输入 2 - 注册");
  console.log("  输入 0 - 退出");
  console.log();

  const choice = await askQuestion(rl, "> ");
  const trimmed = choice.trim();

  if (trimmed === "0") {
    console.log("再见！");
    rl.close();
    process.exit(0);
  }

  if (trimmed === "1") {
    await doLogin(rl, agent);
  } else if (trimmed === "2") {
    await doRegister(rl, agent);
  } else {
    console.log("无效选择，请重试\n");
    await authPrompt(rl, agent);
  }
}

async function doLogin(
  rl: readline.Interface,
  agent: ChatAgent
): Promise<void> {
  const username = await askQuestion(rl, "用户名: ");
  if (!username.trim()) {
    console.log("用户名不能为空\n");
    return authPrompt(rl, agent);
  }
  const password = await askQuestion(rl, "密码: ");
  if (!password.trim()) {
    console.log("密码不能为空\n");
    return authPrompt(rl, agent);
  }

  try {
    await agent.login(username.trim(), password.trim());
    console.log(`\n✓ 欢迎回来，${username.trim()}！\n`);
    startChatLoop(rl, agent);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`\n登录失败: ${msg}\n`);
    authPrompt(rl, agent);
  }
}

async function doRegister(
  rl: readline.Interface,
  agent: ChatAgent
): Promise<void> {
  const username = await askQuestion(rl, "用户名: ");
  if (!username.trim()) {
    console.log("用户名不能为空\n");
    return authPrompt(rl, agent);
  }
  const password = await askQuestion(rl, "密码: ");
  if (!password.trim()) {
    console.log("密码不能为空\n");
    return authPrompt(rl, agent);
  }

  try {
    await agent.register(username.trim(), password.trim());
    console.log(`\n✓ 注册成功，欢迎 ${username.trim()}！ Automatically logged in.\n`);
    startChatLoop(rl, agent);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`\n注册失败: ${msg}\n`);
    authPrompt(rl, agent);
  }
}

function startChatLoop(rl: readline.Interface, agent: ChatAgent): void {
  const ask = (): void => {
    const prompt = agent.isLoggedIn
      ? `${agent.currentUsername} > `
      : "你 > ";
    rl.question(prompt, async (input: string) => {
      const trimmed = input.trim();

      if (!trimmed) {
        ask();
        return;
      }

      if (trimmed.startsWith("/")) {
        await handleCommand(rl, agent, trimmed, ask);
        return;
      }

      if (!agent.isLoggedIn) {
        console.log("请先登录后再发送消息\n");
        ask();
        return;
      }

      try {
        process.stdout.write("AI > ");
        for await (const chunk of agent.chatStream(trimmed)) {
          process.stdout.write(chunk);
        }
        console.log();
        console.log();
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : String(err);
        if (msg.includes("API key")) {
          console.error("\n请求出错: API Key 无效或未配置，请检查 .env 文件");
        } else if (msg.includes("connect")) {
          console.error("\n请求出错: 网络连接失败，请检查 baseURL 和网络");
        } else {
          console.error("\n请求出错:", msg);
        }
        console.log();
      }

      ask();
    });
  };

  ask();
}

async function handleCommand(
  rl: readline.Interface,
  agent: ChatAgent,
  trimmed: string,
  ask: () => void
): Promise<void> {
  const parts = trimmed.split(/\s+/);
  const cmd = parts[0];
  const arg = parts[1];

  switch (cmd) {
    case "/exit":
      console.log("再见！");
      rl.close();
      process.exit(0);

    case "/login":
      agent.logout();
      console.log();
      await authPrompt(rl, agent);
      return;

    case "/register":
      agent.logout();
      console.log();
      await authPrompt(rl, agent);
      return;

    case "/logout":
      agent.logout();
      console.log("✓ 已退出登录\n");
      await authPrompt(rl, agent);
      return;

    case "/whoami":
      if (agent.isLoggedIn) {
        console.log(`当前用户: ${agent.currentUsername} (ID: ${agent.currentUserId})\n`);
      } else {
        console.log("未登录\n");
      }
      ask();
      break;

    case "/clear":
      agent.clearHistory();
      console.log("✓ 已开始新对话\n");
      ask();
      break;

    case "/list":
      const list = await agent.listConversations();
      if (list.length === 0) {
        console.log("(暂无已保存的对话)\n");
      } else {
        console.log("--- 对话列表 ---");
        for (const c of list) {
          const marker = c.id === agent.currentConversationId ? " *" : "  ";
          console.log(
            `[${c.id}]${marker} ${c.title}  (${c.message_count} 条消息, ${c.updated_at})`
          );
        }
        console.log("  (* 表示当前对话)");
        console.log("----------------\n");
      }
      ask();
      break;

    case "/load":
      if (!arg) {
        console.log("用法: /load <对话ID>\n");
        ask();
        return;
      }
      const loadId = parseInt(arg, 10);
      if (isNaN(loadId)) {
        console.log("请输入有效的数字 ID\n");
        ask();
        return;
      }
      const loaded = await agent.loadConversation(loadId);
      if (loaded) {
        console.log(`✓ 已加载对话 [${loadId}]\n`);
      } else {
        console.log(`对话 [${loadId}] 不存在或无消息\n`);
      }
      ask();
      break;

    case "/delete":
      if (!arg) {
        console.log("用法: /delete <对话ID>\n");
        ask();
        return;
      }
      const delId = parseInt(arg, 10);
      if (isNaN(delId)) {
        console.log("请输入有效的数字 ID\n");
        ask();
        return;
      }
      const deleted = await agent.deleteConversation(delId);
      if (deleted) {
        console.log(`✓ 已删除对话 [${delId}]\n`);
      } else {
        console.log(`对话 [${delId}] 不存在\n`);
      }
      ask();
      break;

    case "/history": {
      const history = agent.getHistory();
      if (history.length === 0) {
        console.log("(暂无对话历史)\n");
      } else {
        console.log(`--- 对话历史 [${agent.currentConversationId}] ---`);
        for (const msg of history) {
          const role =
            msg.getType() === "human" ? "你" : "AI";
          const preview =
            typeof msg.content === "string"
              ? msg.content.slice(0, 80)
              : String(msg.content);
          console.log(
            `${role}: ${preview}${msg.content.length > 80 ? "..." : ""}`
          );
        }
        console.log("----------------\n");
      }
      ask();
      break;
    }

    case "/tokens": {
      const usage = agent.lastTokenUsage;
      if (usage) {
        console.log(
          `输入: ${usage.inputTokens} | 输出: ${usage.outputTokens} | 合计: ${usage.totalTokens}`
        );
      } else {
        console.log("(暂无 Token 用量数据)");
      }
      console.log();
      ask();
      break;
    }

    case "/help":
      console.log(HELP_TEXT);
      ask();
      break;

    default:
      console.log(`未知命令: ${trimmed}`);
      console.log(HELP_TEXT);
      ask();
      break;
  }
}
