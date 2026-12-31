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
  getTaskByExternalId,
  getTasksByConversation,
  listAllCodingTasks,
  countRunningTasksByUser,
  listRunningTasksByConversation,
  updateTaskExternalId,
  timeoutStaleTasks,
} from "./tasks";
export {
  insertInteractionLog,
  listInteractionLogs,
  listRecentInboxNotifications,
  pruneInteractionLogs,
} from "./interactions";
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
  ensureUserModelPreferences,
  getUserModelPreferenceId,
  setUserModelPreference,
  resolveModelConfigForUser,
  listUserModelPreferences,
  getEnabledModelConfigByIdSync,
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
  UserModelChoice,
  UserModelPreferences,
  UserModelScopeOptions,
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
  getAdminPlatformSettings,
  getPublicPlatformSettings,
  updatePlatformIdentity,
  updatePlatformLogo,
  updatePlatformScope,
  updatePlatformStarterIdeas,
  updateProductInspirations,
} from "./platformSettings";
export type {
  PlatformSettingsRow,
  PlatformSettingsPublic,
} from "./platformSettings";
export {
  getDefaultBackend,
  listBackends,
  ensureDefaultBackend,
  touchBackendStatus,
} from "./executorBackends";
export type {
  ExecutorBackendKind,
  ExecutorBackendOptions,
  ExecutorBackendRow,
  UpsertBackendInput,
} from "./executorBackends";
export {
  getSfBinding,
  getSfBindingBySfUser,
  listSfBindings,
  upsertSfBinding,
  updateSfBindingKey,
  updateSfBindingProjects,
  setSfBindingState,
  touchSfBindingChecked,
} from "./sfBindings";
export type {
  SfBindingRow,
  SfBindingState,
  SfProjectEntry,
  UpsertSfBindingInput,
} from "./sfBindings";
export {
  createSfTaskLink,
  getSfTaskLink,
  getSfTaskLinkByIssue,
  listPollableSfLinks,
  listActiveSfLinks,
  claimSfPoll,
  releaseSfPoll,
  updateSfTaskLink,
  markSfLinkDone,
} from "./sfTaskLinks";
export type {
  SfTaskLinkRow,
  SfTaskLinkPatch,
  SfPollState,
  SfResultMode,
  SfArtifactMeta,
  CreateSfTaskLinkInput,
} from "./sfTaskLinks";
