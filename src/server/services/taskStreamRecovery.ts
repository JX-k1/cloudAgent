// 页面刷新/服务重启后，内存里的任务流（taskStreams）已经不存在了。
// 此时“库里仍是 running”并不等于“任务还活着”，要按执行后端区分：
//
// - sf：任务由远端 Software Factory 推进，本进程重启不影响它，只能回放阶段、等轮询器对账；
//   如果这里直接判 timeout，会把平台仍在构建的任务判死，需求简报也会一直停在“执行中”。
// - productjson：任务只存在于执行它的那个进程里，进程没了就不会再有人写终态，
//   必须回放阶段后判 timeout，否则任务永远停在 running，简报一直显示「软件执行中…」，
//   对话输入框也会因为等一条永远不会到来的终态帧而锁死。
//
// 这里只做判定，副作用（落库、回写简报、写帧）留在路由里。

import type { TaskRow } from "../../types";

export type NoStreamRecovery =
  /** 远端任务仍由平台推进：只回放阶段，不能判终态 */
  | "remote-active"
  /** 执行进程已不在（本地任务、或已无远端映射）：回放阶段并判终态 */
  | "interrupted";

export function classifyNoStreamRecovery(input: {
  executor: TaskRow["executor"];
  link: { poll_state: string } | null | undefined;
}): NoStreamRecovery {
  const { executor, link } = input;
  if (executor === "sf" && link && link.poll_state !== "done") return "remote-active";
  return "interrupted";
}
