import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getSoftwareGuidanceFromDocs,
  getSoftwareSkillDocsText,
  searchSoftwareDocsText,
} from "../src/mcp/softwareDocs";
import { resetChipDocsGateways } from "../src/mcp/chipDocs";
import { startFakeMcpServer } from "./fixtures/fake-http-mcp";

const HITS = [
  {
    contentType: "knowledge",
    route: "/software/skills/acceptance-checklist",
    title: "软件验收清单",
    excerpt: "把需求转成可执行的验收步骤，覆盖正常、异常、权限和边界。",
    facets: { module: "software", kind: "guide", reviewStatus: "source-checked" },
  },
  {
    contentType: "knowledge",
    route: "/software/knowledge/acceptance-testing",
    title: "验收标准与测试",
    excerpt: "验收标准必须可观察、可执行。",
    facets: { module: "software", kind: "standard", reviewStatus: "source-checked" },
  },
];

const PAGE_MARKDOWN = [
  "---",
  'title: "软件验收清单"',
  "type: knowledge",
  "module: software",
  "reviewStatus: source-checked",
  "---",
  "",
  "## 步骤",
  "",
  "1. 按用户路径拆分验收场景。",
].join("\n");

function withEnv(url: string): () => void {
  const backup = {
    SMARTPI_DOCS_ENABLED: process.env.SMARTPI_DOCS_ENABLED,
    SMARTPI_DOCS_MCP_URL: process.env.SMARTPI_DOCS_MCP_URL,
    SMARTPI_DOCS_TIMEOUT_MS: process.env.SMARTPI_DOCS_TIMEOUT_MS,
    SMARTPI_DOCS_INIT_TIMEOUT_MS: process.env.SMARTPI_DOCS_INIT_TIMEOUT_MS,
  };
  process.env.SMARTPI_DOCS_ENABLED = "1";
  process.env.SMARTPI_DOCS_MCP_URL = url;
  process.env.SMARTPI_DOCS_TIMEOUT_MS = "5000";
  process.env.SMARTPI_DOCS_INIT_TIMEOUT_MS = "5000";
  resetChipDocsGateways();
  return () => {
    for (const [key, value] of Object.entries(backup)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetChipDocsGateways();
  };
}

test("软件知识检索走文档站，并限定 module=software", async () => {
  const server = await startFakeMcpServer({
    onToolCall: (name, args) => {
      assert.equal(name, "search_docs");
      assert.equal(args.query, "验收");
      assert.deepEqual(args.contentTypes, ["knowledge"]);
      assert.deepEqual(args.filters, { module: "software" });
      assert.equal(args.limit, 2);
      return { text: JSON.stringify(HITS) };
    },
  });
  const restore = withEnv(server.url);
  try {
    const text = await searchSoftwareDocsText("验收", 2);
    assert.ok(text);
    assert.match(text!, /软件验收清单/);
    assert.match(text!, /\/software\/skills\/acceptance-checklist/);
  } finally {
    restore();
    await server.close();
  }
});

test("软件 Skill 优先按 kind=guide 检索并读取第一条正文", async () => {
  const server = await startFakeMcpServer({
    onToolCall: (name, args) => {
      if (name === "search_docs") {
        assert.deepEqual(args.filters, { module: "software", kind: "guide" });
        return { text: JSON.stringify([HITS[0]]) };
      }
      if (name === "get_page") {
        assert.equal(args.route, "/software/skills/acceptance-checklist");
        return { text: PAGE_MARKDOWN };
      }
      return { text: "unknown", isError: true };
    },
  });
  const restore = withEnv(server.url);
  try {
    const text = await getSoftwareSkillDocsText("验收", 2);
    assert.ok(text);
    assert.match(text!, /【软件 Skill】软件验收清单/);
    assert.match(text!, /## 步骤/);
    assert.match(text!, /按用户路径拆分验收场景/);
  } finally {
    restore();
    await server.close();
  }
});

test("需求简报摘要使用文档站结果并返回 route", async () => {
  const server = await startFakeMcpServer({
    onToolCall: () => ({ text: JSON.stringify(HITS) }),
  });
  const restore = withEnv(server.url);
  try {
    const text = await getSoftwareGuidanceFromDocs("验收怎么做");
    assert.match(text, /软件验收清单/);
    assert.match(text, /route: \/software\/skills\/acceptance-checklist/);
  } finally {
    restore();
    await server.close();
  }
});

test("文档站不可用或未启用时返回 null，供调用方回退本地缓存", async () => {
  const restore = withEnv("http://127.0.0.1:9/mcp");
  process.env.SMARTPI_DOCS_TIMEOUT_MS = "300";
  process.env.SMARTPI_DOCS_INIT_TIMEOUT_MS = "300";
  try {
    assert.equal(await searchSoftwareDocsText("验收", 2), null);
    assert.equal(await getSoftwareSkillDocsText("验收", 2), null);
    assert.equal(await getSoftwareGuidanceFromDocs("验收"), "");
  } finally {
    restore();
  }

  const server = await startFakeMcpServer({ onToolCall: () => ({ text: "[]" }) });
  const restoreDisabled = withEnv(server.url);
  process.env.SMARTPI_DOCS_ENABLED = "0";
  try {
    assert.equal(await searchSoftwareDocsText("验收", 2), null);
  } finally {
    restoreDisabled();
    await server.close();
  }
});
