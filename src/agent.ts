import { ChatOpenAI } from "@langchain/openai";
import { ChatPromptTemplate, MessagesPlaceholder } from "@langchain/core/prompts";
import {
  HumanMessage,
  AIMessage,
  AIMessageChunk,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import type { Runnable } from "@langchain/core/runnables";
import type { AppConfig, UserRow, ConversationSummary, TokenUsage } from "./types";
import {
  initMySQL,
  createConversation,
  addMessage,
  getMessages,
  listConversations,
  deleteConversation,
  updateConversationTitle,
  registerUser,
  loginUserByIdentifier,
  ensureModelConfigs,
  getModelConfigForScopeSync,
  getModelConfigVersion,
  type ModelConfig,
} from "./db";
import {
  DEFAULT_MODEL_BASE_URL,
  DEFAULT_MODEL_MAX_HISTORY_TOKENS,
  DEFAULT_MODEL_NAME,
  DEFAULT_MODEL_SYSTEM_PROMPT,
  DEFAULT_MODEL_TEMPERATURE,
} from "./db/modelConfigs";
import {
  initRedis,
  cacheMessages,
  getCachedMessages,
  invalidateMessages,
  cacheConversationList,
  getCachedConversationList,
  invalidateConversationList,
} from "./redis";
import { streamChat } from "./server/services/chatService";

export { type BaseMessage };
export type { ConversationSummary, UserRow, TokenUsage };

const CHARS_PER_TOKEN = 3;

export function estimateTokens(messages: BaseMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    const c = typeof m.content === "string" ? m.content : "";
    chars += c.length;
  }
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

export function trimHistory(messages: BaseMessage[], maxTokens: number): BaseMessage[] {
  let total = 0;
  const result: BaseMessage[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const c = typeof messages[i].content === "string" ? messages[i].content : "";
    const t = Math.ceil(c.length / CHARS_PER_TOKEN);
    if (total + t > maxTokens) break;
    total += t;
    result.unshift(messages[i]);
  }
  return result;
}

/**
 * 用一条模型配置构建 ChatOpenAI。
 * 对话接口按用户当前选择的模型即时构建，不依赖共享实例，避免同一用户多标签页互相串模型。
 */
export function createChatModel(config: ModelConfig): ChatOpenAI {
  return new ChatOpenAI(config.modelName, {
    apiKey: config.apiKey || "not-configured",
    temperature: config.temperature,
    timeout: 120_000,
    ...(config.baseURL
      ? { configuration: { baseURL: config.baseURL } }
      : {}),
  });
}

export class ChatAgent {
  model!: ChatOpenAI;
  private activeConfig!: ModelConfig;
  private modelConfigVersion = -1;
  private history: BaseMessage[] = [];
  private _lastTokenUsage: TokenUsage | null = null;
  private conversationId: number | null = null;
  private _userId: number | null = null;
  private _username: string | null = null;

  chain!: Runnable<{ input: string; history: BaseMessage[] }, AIMessage>;

  private constructor() {}

  static async create(config: AppConfig): Promise<ChatAgent> {
    const agent = new ChatAgent();

    await initMySQL(config.mysql);
    initRedis(config.redis);
    await ensureModelConfigs();
    agent.applyModelConfig();

    return agent;
  }

  private applyModelConfig(): void {
    // 后台可能暂时没有可用模型；此时仍允许服务启动，实际对话请求会由路由返回明确错误。
    const modelConfig: ModelConfig =
      getModelConfigForScopeSync("chat") ?? {
        id: 0,
        displayName: "未配置模型",
        modelName: DEFAULT_MODEL_NAME,
        apiKey: "not-configured",
        baseURL: DEFAULT_MODEL_BASE_URL,
        temperature: DEFAULT_MODEL_TEMPERATURE,
        systemPrompt: DEFAULT_MODEL_SYSTEM_PROMPT,
        maxHistoryTokens: DEFAULT_MODEL_MAX_HISTORY_TOKENS,
        maxOutputTokens: 0,
        enabled: false,
        isDefault: false,
        sortOrder: 0,
      };
    this.activeConfig = modelConfig;
    this.modelConfigVersion = getModelConfigVersion();

    this.model = createChatModel(modelConfig);

    const prompt = ChatPromptTemplate.fromMessages([
      ["system", modelConfig.systemPrompt],
      new MessagesPlaceholder("history"),
      ["human", "{input}"],
    ]);
    this.chain = prompt.pipe(this.model);
  }

  private ensureModelCurrent(): void {
    if (this.modelConfigVersion !== getModelConfigVersion()) {
      this.applyModelConfig();
    }
  }

  /** 返回当前默认模型；管理后台更新模型配置后会自动重建 */
  getModel(): ChatOpenAI {
    this.ensureModelCurrent();
    return this.model;
  }

  /** 按调用方传入的模型配置构建实例（不改变默认模型），用于用户自选对话模型 */
  getModelFor(config: ModelConfig): ChatOpenAI {
    return createChatModel(config);
  }

  get lastTokenUsage(): TokenUsage | null {
    return this._lastTokenUsage;
  }

  get currentConversationId(): number | null {
    return this.conversationId;
  }

  get currentUserId(): number | null {
    return this._userId;
  }

  get currentUsername(): string | null {
    return this._username;
  }

  get isLoggedIn(): boolean {
    return this._userId !== null;
  }

  get userId(): number | null {
    return this._userId;
  }

  set userId(value: number | null) {
    this._userId = value;
    this._username = null;
  }

  async register(username: string, password: string): Promise<UserRow> {
    const user = await registerUser(username, password);
    this._userId = user.id;
    this._username = user.username;
    await this._autoCreate();
    return user;
  }

  async login(username: string, password: string): Promise<UserRow> {
    const user = await loginUserByIdentifier(username, password);
    if (!user) throw new Error("手机号/用户名或密码错误");
    this._userId = user.id;
    this._username = user.username;
    await this._autoCreate();
    return user;
  }

  logout(): void {
    this._userId = null;
    this._username = null;
    this.history = [];
    this._lastTokenUsage = null;
    this.conversationId = null;
  }

  async chat(input: string): Promise<string> {
    const content = await this._chat(input);
    this.history.push(new HumanMessage(input));
    this.history.push(new AIMessage(content));
    await this._autoPersist(input, content);
    return content;
  }

  async *chatStream(input: string): AsyncGenerator<string, void, undefined> {
    let fullContent = "";
    this.ensureModelCurrent();

    const result = await streamChat(
      {
        model: this.model,
        systemPrompt: this.activeConfig.systemPrompt,
        maxHistoryTokens: this.activeConfig.maxHistoryTokens,
        history: this.history,
        input,
        userId: this._userId,
        conversationId: this.conversationId,
      },
      {
        onText: (text) => {
          fullContent += text;
        },
        onToolCall: (names) => {
          void names;
        },
      }
    );

    yield fullContent;

    this.history.push(new HumanMessage(input));
    this.history.push(new AIMessage(fullContent));
    await this._autoPersist(input, fullContent);
    if (this.history.length === 2 && fullContent) {
      await this._autoTitle(input);
    }
  }

  private async _chat(input: string): Promise<string> {
    this.ensureModelCurrent();
    const result = await streamChat(
      {
        model: this.model,
        systemPrompt: this.activeConfig.systemPrompt,
        maxHistoryTokens: this.activeConfig.maxHistoryTokens,
        history: this.history,
        input,
        userId: this._userId,
        conversationId: this.conversationId,
      },
      {
        onText: () => {},
      }
    );

    return result.fullContent || "抱歉，我无法回答这个问题。";
  }

  clearHistory(): void {
    this.history = [];
    this._lastTokenUsage = null;
    this.conversationId = null;
    this._autoCreate();
  }

  getHistory(): BaseMessage[] {
    return [...this.history];
  }

  get messageCount(): number {
    return this.history.length;
  }

  async listConversations(): Promise<ConversationSummary[]> {
    if (!this._userId) return [];
    const cached = await getCachedConversationList<ConversationSummary>(this._userId);
    if (cached) return cached;

    const list = await listConversations(this._userId);
    await cacheConversationList(this._userId, list);
    return list;
  }

  async loadConversation(id: number): Promise<boolean> {
    if (!this._userId) return false;
    let msgs = await getCachedMessages(this._userId, id);
    if (!msgs) {
      const rows = await getMessages(id);
      if (!rows.length) return false;
      msgs = rows.map((r) => ({ role: r.role, content: r.content }));
      await cacheMessages(this._userId, id, msgs);
    }

    this.history = msgs
      .filter((m) => m.role === "human" || m.role === "ai")
      .map((m) => {
        if (m.role === "human") return new HumanMessage(m.content);
        return new AIMessage(m.content);
      });
    this.conversationId = id;
    this._lastTokenUsage = null;
    return true;
  }

  async deleteConversation(id: number): Promise<boolean> {
    if (!this._userId) return false;
    const deleted = await deleteConversation(this._userId, id);
    if (deleted) {
      invalidateMessages(this._userId, id);
      invalidateConversationList(this._userId);
      if (this.conversationId === id) {
        this.clearHistory();
      }
    }
    return deleted;
  }

  private async _autoCreate(): Promise<void> {
    if (!this._userId) return;
    const conv = await createConversation(this._userId);
    this.conversationId = conv.id;
  }

  private async _autoPersist(input: string, output: string): Promise<void> {
    if (!this.conversationId || !this._userId) return;
    await addMessage(this.conversationId, "human", input);
    await addMessage(this.conversationId, "ai", output);

    const cached = this.history.map((m) => ({
      role: m.getType() as string,
      content: m.content as string,
    }));
    await cacheMessages(this._userId, this.conversationId, cached);
    invalidateConversationList(this._userId);
  }

  private async _autoTitle(input: string): Promise<void> {
    if (!this.conversationId) return;
    const title = input.slice(0, 30).replace(/\n/g, " ").trim() || "新对话";
    await updateConversationTitle(this.conversationId, title);
    if (this._userId) {
      invalidateConversationList(this._userId);
    }
  }

  private _trackUsage(msg: AIMessage | AIMessageChunk): void {
    const um = msg.usage_metadata as Record<string, number> | undefined;
    if (um) {
      this._lastTokenUsage = {
        inputTokens: um.input_tokens ?? 0,
        outputTokens: um.output_tokens ?? 0,
        totalTokens: um.total_tokens ?? 0,
      };
    }
  }
}
