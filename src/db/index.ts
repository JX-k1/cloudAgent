export { initMySQL, getPool, closeMySQL } from "./connection";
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
} from "./users";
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
} from "./conversations";
export {
  upsertFeedback,
  getFeedback,
  getFeedbackBatch,
  deleteFeedback,
  listAllFeedback,
} from "./feedback";
export { listSites, getSite, getSiteCount, createSite, updateSite, deleteSite, ensureDefaultSite } from "./sites";
export {
  listAllUsers,
  adminDeleteUser,
  listAllConversations,
  adminDeleteConversation,
  getStats,
  updateUserPassword,
} from "./admin";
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
} from "./tasks";
export {
  listModuleChips,
  getModuleChipById,
  getModuleChipByName,
  createModuleChip,
  updateModuleChip,
  deleteModuleChip,
} from "./moduleChips";
export type { ModuleChipRow } from "./moduleChips";
export { insertInteractionLog, listInteractionLogs, pruneInteractionLogs } from "./interactions";
export type { InteractionLogEntry, InteractionLogRow, InteractionChannel, InteractionDirection } from "./interactions";
export {
  ensureHardwareSettings,
  getHardwareSettings,
  getHardwareSettingsSync,
  updateHardwareSettings,
} from "./hardwareSettings";
export type {
  HardwareSettings,
  HardwareSettingsInput,
  HardwareSettingsRow,
} from "./hardwareSettings";
export {
  listRecommendedQuestions,
  listAllRecommendedQuestions,
  getRecommendedQuestionById,
  createRecommendedQuestion,
  updateRecommendedQuestion,
  deleteRecommendedQuestion,
} from "./recommendedQuestions";
export type {
  RecommendedQuestion,
  RecommendedQuestionInput,
  RecommendedQuestionRow,
} from "./recommendedQuestions";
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
} from "./modelConfigs";
export type {
  ModelConfig,
  ModelConfigAdmin,
  ModelConfigInput,
  ModelConfigRow,
  ModelScope,
} from "./modelConfigs";
export {
  listVersionUpdates,
  getVersionUpdateById,
  getLatestPublishedVersion,
  hasAcknowledgedVersion,
  acknowledgeVersion,
  createVersionUpdate,
  updateVersionUpdate,
  deleteVersionUpdate,
} from "./versionUpdates";
export type { VersionUpdateRow, VersionUpdateInput } from "./versionUpdates";
export {
  listProducts,
  getProduct,
  createProduct,
  updateProduct,
  touchProduct,
  archiveProduct,
  listProductFirmware,
} from "./products";
export type {
  ProductRow,
  ProductSummary,
  ProductStatus,
  ProductFirmwareArtifact,
} from "./products";
export {
  listProductTemplates,
  listAllProductTemplates,
  getProductTemplateById,
  createProductTemplate,
  updateProductTemplate,
  deleteProductTemplate,
  ensureProductTemplates,
} from "./productTemplates";
export type {
  ProductTemplateRow,
  ProductTemplateInput,
} from "./productTemplates";
export {
  ensurePlatformSettings,
  getPlatformSettings,
  getPublicPlatformSettings,
  updatePlatformIdentity,
  updatePlatformLogo,
  updatePlatformExecution,
} from "./platformSettings";
export type {
  PlatformSettingsRow,
  PlatformSettingsPublic,
} from "./platformSettings";
