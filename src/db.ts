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
  updateConversationChip,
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
export { listSites, getSite, getSiteCount, createSite, updateSite, deleteSite, ensureDefaultSite } from "./db/sites";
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
  getTasksByConversation,
  listAllCodingTasks,
  countRunningTasksByUser,
  timeoutStaleTasks,
  timeoutOrphanTasks,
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
  getPublicPlatformSettings,
  updatePlatformIdentity,
  updatePlatformLogo,
  updatePlatformExecution,
} from "./db/platformSettings";
// Type re-exports for backwards compatibility
export type { MySQLConfig, UserRow, UserSummary, ConversationRow, ConversationSummary, MessageRow, FeedbackRow, FeedbackSummary, SiteRow, TaskRow, ConversationCategory } from "./types";
