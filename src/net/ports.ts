import { execFileSync } from "node:child_process";

/** 一个监听端口的身份信息，用于把端口冲突翻译成能直接照着做的提示 */
export interface PortSpec {
  port: number;
  /** 服务名，例如 "WS 执行器网关" */
  label: string;
  /** 对应的环境变量名，例如 "WS_PORT" */
  env: string;
}

interface PortOwner {
  pid: number;
  name: string;
}

function run(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, {
      encoding: "utf8",
      timeout: 4000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function processNameWindows(pid: number): string {
  const out = run("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]);
  const line = out?.split(/\r?\n/).find((l) => l.trim().startsWith('"'));
  if (!line) return "未知进程";
  const name = line.split('","')[0];
  return name ? name.replace(/^"/, "") : "未知进程";
}

function findPortOwnerWindows(port: number): PortOwner | null {
  const out = run("netstat", ["-ano", "-p", "TCP"]);
  if (!out) return null;
  for (const line of out.split(/\r?\n/)) {
    if (!/LISTENING/i.test(line)) continue;
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5) continue;
    // netstat 列：协议 本地地址 外部地址 状态 PID
    const local = cols[1] ?? "";
    // endsWith 而不是 includes，避免 :3011 命中 :30110
    if (!local.endsWith(`:${port}`)) continue;
    const pid = Number(cols[cols.length - 1]);
    if (!Number.isFinite(pid) || pid <= 0) continue;
    return { pid, name: processNameWindows(pid) };
  }
  return null;
}

function findPortOwnerPosix(port: number): PortOwner | null {
  const out = run("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"]);
  if (!out) return null;
  let pid = 0;
  let name = "未知进程";
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith("p")) {
      const n = Number(line.slice(1));
      if (Number.isFinite(n)) pid = n;
    } else if (line.startsWith("c")) {
      name = line.slice(1).trim() || name;
    }
  }
  return pid > 0 ? { pid, name } : null;
}

/** 尽力找出占用端口的进程；查不到就返回 null（不影响启动流程） */
export function findPortOwner(port: number): PortOwner | null {
  return process.platform === "win32"
    ? findPortOwnerWindows(port)
    : findPortOwnerPosix(port);
}

function killHint(owner: PortOwner): string {
  return process.platform === "win32"
    ? `taskkill /PID ${owner.pid} /F`
    : `kill -9 ${owner.pid}`;
}

function lookupHint(port: number): string {
  return process.platform === "win32"
    ? `netstat -ano | findstr :${port}（最后一列是 PID）`
    : `lsof -nP -iTCP:${port} -sTCP:LISTEN`;
}

/**
 * 把 listen 阶段抛出的错误翻译成可直接执行的提示。
 * EADDRINUSE 是最常见的：上一次的服务没退干净，或者同一份代码起了两个实例。
 */
export function describeListenError(err: unknown, spec: PortSpec): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  const rawMessage = err instanceof Error ? err.message : String(err);

  if (code !== "EADDRINUSE") {
    return [
      `✖ ${spec.label}（端口 ${spec.port}）启动失败：${rawMessage}`,
      `  换端口：在 .env 中设置 ${spec.env}=<空闲端口> 后重启`,
    ].join("\n");
  }

  const owner = findPortOwner(spec.port);
  const lines = [
    `✖ ${spec.label}（端口 ${spec.port}）启动失败：端口已被占用`,
  ];
  if (owner) {
    lines.push(`  占用进程：${owner.name}（PID ${owner.pid}）`);
    lines.push(`  结束它：${killHint(owner)}`);
  } else {
    lines.push(`  查找占用进程：${lookupHint(spec.port)}`);
  }
  lines.push(`  或换端口：在 .env 中设置 ${spec.env}=<空闲端口> 后重启`);
  return lines.join("\n");
}

/**
 * 生成一个给 server 用的 "error" 监听器：
 * 打印可读的端口冲突提示，再以退出码 1 结束进程。
 *
 * 背景：`ws` 会把底层 http server 的 error 转发到 WebSocketServer 的 "error" 事件上，
 * 没人监听就会以 "Unhandled 'error' event" 的形式崩掉，真正的端口冲突原因被埋在堆栈里。
 */
export function fatalListenHandler(
  spec: PortSpec,
  onMessage?: (message: string) => void
): (err: unknown) => void {
  let done = false;
  return (err: unknown) => {
    if (done) return;
    done = true;
    const message = describeListenError(err, spec);
    if (onMessage) {
      onMessage(message);
      process.exit(1);
      return;
    }
    // 写回调里退出，避免管道场景下日志被截断
    process.stderr.write(`\n${message}\n\n`, () => process.exit(1));
  };
}
