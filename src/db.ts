// Re-export all DB modules from the new modular structure
export { initMySQL, getPool, closeMySQL } from "./db/connection";
export {
  registerUser,
  loginUser,
  loginUserByPhone,
  loginUserByIdentifier,
  findUserByUsername,
  findUserByPhone,
  findUserById,
  updateUserProfile,
  updateUserPasswordByPhone,
  updateUserPasswordById,
  hashPassword,
  verifyPassword,
  countAdmins,
  setUserAdmin,
} from "./db/users";
export {
  createConversation,
  addMessage,
  updateMessage,
  getMessages,
  getMessageById,
  getLatestMessageId,
  listConversations,
  listConversationsByProduct,
  updateConversationProduct,
  updateConversationTitle,
  updateConversationCategory,
  deleteConversation,
  getConversation,
} from "./db/conversations";
export {
  upsertFeedback,
  getFeedback,
  getFeedbackBatch,
  deleteFeedback,
  listAllFeedback,
} from "./db/feedback";
export {
  listAllUsers,
  adminDeleteUser,
  listAllConversations,
  adminDeleteConversation,
  getStats,
  updateUserPassword,
} from "./db/admin";
export {
  createTask,
  updateTaskStatus,
  updateTaskFirmwareLink,
  updateTaskPhases,
  getTask,
  getTaskByExternalId,
  getTasksByConversation,
  listAllCodingTasks,
  countRunningTasksByUser,
  listRunningTasksByConversation,
  updateTaskExternalId,
  timeoutStaleTasks,
} from "./db/tasks";
export { insertInteractionLog, listInteractionLogs, pruneInteractionLogs } from "./db/interactions";
export type { InteractionLogEntry, InteractionLogRow, InteractionChannel, InteractionDirection } from "./db/interactions";
export {
  ensureHardwareSettings,
  getHardwareSettings,
  getHardwareSettingsSync,
  updateHardwareSettings,
} from "./db/hardwareSettings";
export type {
  HardwareSettings,
  HardwareSettingsInput,
  HardwareSettingsRow,
} from "./db/hardwareSettings";
export {
  listRecommendedQuestions,
  listAllRecommendedQuestions,
  getRecommendedQuestionById,
  createRecommendedQuestion,
  updateRecommendedQuestion,
  deleteRecommendedQuestion,
} from "./db/recommendedQuestions";
export type {
  RecommendedQuestion,
  RecommendedQuestionInput,
  RecommendedQuestionRow,
} from "./db/recommendedQuestions";
export {
  ensureModelConfigs,
  listModelConfigsAdmin,
  getModelConfigsSync,
  getEnabledModelConfigsSync,
  getDefaultModelConfigSync,
  getModelConfigForScopeSync,
  listModelScopeDefaults,
  setModelScopeDefault,
  MODEL_SCOPES,
  getModelConfigByModelNameSync,
  getModelConfigVersion,
  resolveModelConfigCandidates,
  createModelConfig,
  updateModelConfig,
  setDefaultModelConfig,
  deleteModelConfig,
} from "./db/modelConfigs";
export type {
  ModelConfig,
  ModelConfigAdmin,
  ModelScope,
  ModelConfigInput,
  ModelConfigRow,
} from "./db/modelConfigs";
export {
  listProducts,
  getProduct,
  createProduct,
  updateProduct,
  touchProduct,
  archiveProduct,
  listProductFirmware,
} from "./db/products";
export type {
  ProductRow,
  ProductSummary,
  ProductStatus,
  ProductFirmwareArtifact,
} from "./db/products";
export {
  listProductTemplates,
  listAllProductTemplates,
  getProductTemplateById,
  createProductTemplate,
  updateProductTemplate,
  deleteProductTemplate,
  ensureProductTemplates,
} from "./db/productTemplates";
export type {
  ProductTemplateRow,
  ProductTemplateInput,
} from "./db/productTemplates";
export {
  ensurePlatformSettings,
  getPlatformSettings,
  getAdminPlatformSettings,
  getPublicPlatformSettings,
  updatePlatformIdentity,
  updatePlatformLogo,
  updatePlatformScope,
  updatePlatformStarterIdeas,
  updateProductInspirations,
} from "./db/platformSettings";
// 执行后端 / SF 绑定 / SF 任务映射：统一从 db/index 的新模块转出，避免两处维护导出清单
export * from "./db/executorBackends";
export * from "./db/sfBindings";
export * from "./db/sfTaskLinks";
// Type re-exports for backwards compatibility
export type { MySQLConfig, UserRow, UserSummary, ConversationRow, ConversationSummary, MessageRow, FeedbackRow, FeedbackSummary, TaskRow, ConversationCategory } from "./types";
