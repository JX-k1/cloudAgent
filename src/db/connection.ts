import mysql from "mysql2/promise";
import type { MySQLConfig } from "../types";
import { firmwareTemplateSchema } from "./firmwareTemplateSchema";

let _pool: mysql.Pool | null = null;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(64) NOT NULL UNIQUE,
    phone VARCHAR(20) NULL,
    password_hash VARCHAR(255) NOT NULL,
    is_admin TINYINT(1) NOT NULL DEFAULT 0,
    avatar_key CHAR(32) NULL,
    avatar_mime VARCHAR(32) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE INDEX uq_users_phone (phone),
    INDEX idx_username (username),
    INDEX idx_users_avatar_key (avatar_key)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

  CREATE TABLE IF NOT EXISTS sms_verification_codes (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    phone VARCHAR(20) NOT NULL,
    purpose ENUM('register','reset_password') NOT NULL,
    code_hash CHAR(64) NOT NULL,
    expires_at DATETIME NOT NULL,
    used_at DATETIME NULL,
    attempts INT NOT NULL DEFAULT 0,
    request_ip VARCHAR(64) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_sms_phone (phone, purpose, created_at),
    INDEX idx_sms_expires (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

  CREATE TABLE IF NOT EXISTS conversations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    title VARCHAR(255) NOT NULL DEFAULT '新对话',
    category ENUM('none','chat','code') NOT NULL DEFAULT 'none',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_user_id (user_id),
    INDEX idx_updated_at (updated_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

  CREATE TABLE IF NOT EXISTS messages (
    id INT AUTO_INCREMENT PRIMARY KEY,
    conversation_id INT NOT NULL,
    role ENUM('human','ai','system') NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_conversation_id (conversation_id),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

  CREATE TABLE IF NOT EXISTS feedback (
    id INT AUTO_INCREMENT PRIMARY KEY,
    message_id INT NOT NULL,
    user_id INT NOT NULL,
    rating TINYINT NOT NULL COMMENT '1=点赞, -1=点踩',
    comment TEXT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE INDEX idx_msg_user (message_id, user_id),
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

  CREATE TABLE IF NOT EXISTS chat_attachments (
    id CHAR(32) PRIMARY KEY,
    user_id INT NOT NULL,
    conversation_id INT NULL,
    message_id INT NULL,
    kind ENUM('image','file') NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    mime VARCHAR(120) NOT NULL,
    size_bytes INT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_chat_attachments_user (user_id, created_at),
    INDEX idx_chat_attachments_message (message_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
`;

const MIGRATIONS = [
  `ALTER TABLE conversations ADD COLUMN user_id INT NULL`,
  `ALTER TABLE conversations ADD INDEX idx_user_id (user_id)`,
  `ALTER TABLE messages MODIFY COLUMN role ENUM('human','ai','system') NOT NULL`,
  `ALTER TABLE users ADD COLUMN is_admin TINYINT(1) NOT NULL DEFAULT 0`,
  `ALTER TABLE users ADD COLUMN phone VARCHAR(20) NULL AFTER username`,
  `ALTER TABLE users ADD UNIQUE INDEX uq_users_phone (phone)`,
  `ALTER TABLE users ADD COLUMN avatar_key CHAR(32) NULL`,
  `ALTER TABLE users ADD COLUMN avatar_mime VARCHAR(32) NULL`,
  `ALTER TABLE users ADD INDEX idx_users_avatar_key (avatar_key)`,
  `ALTER TABLE messages ADD COLUMN attachments JSON NULL COMMENT '用户消息附件快照（图片/文件）'`,
  `CREATE TABLE IF NOT EXISTS feedback (
    id INT AUTO_INCREMENT PRIMARY KEY,
    message_id INT NOT NULL,
    user_id INT NOT NULL,
    rating TINYINT NOT NULL COMMENT '1=点赞, -1=点踩',
    comment TEXT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE INDEX idx_msg_user (message_id, user_id),
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS tasks (
    id INT AUTO_INCREMENT PRIMARY KEY,
    task_id VARCHAR(36) NOT NULL COMMENT 'UUID',
    conversation_id INT NOT NULL,
    user_id INT NOT NULL,
    task_name VARCHAR(100) NOT NULL,
    task_description VARCHAR(500) NULL,
    user_message TEXT NULL COMMENT '用户原始消息',
    status ENUM('pending','running','completed','failed','timeout') NOT NULL DEFAULT 'pending',
    result TEXT NULL,
    error TEXT NULL,
    firmware_link VARCHAR(1000) NULL COMMENT '固件下载链接',
    phases JSON NULL COMMENT '阶段执行记录',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE INDEX idx_task_id (task_id),
    INDEX idx_conversation_id (conversation_id),
    INDEX idx_user_id (user_id),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `ALTER TABLE tasks ADD COLUMN firmware_link VARCHAR(1000) NULL COMMENT '固件下载链接' AFTER error`,
  `CREATE TABLE IF NOT EXISTS hardware_projects (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    product_id INT NULL,
    source_brief_id VARCHAR(64) NULL,
    source_prompt MEDIUMTEXT NULL,
    name VARCHAR(200) NOT NULL,
    description TEXT NULL,
    status ENUM('draft','ready','archived') NOT NULL DEFAULT 'draft',
    current_design_id INT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_hw_project_user (user_id, updated_at),
    UNIQUE INDEX uk_hw_project_source_brief (user_id, source_brief_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `  CREATE TABLE IF NOT EXISTS hardware_designs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    project_id INT NOT NULL,
    revision INT NOT NULL,
    description VARCHAR(500) NULL COMMENT '版本说明',
    spec_json JSON NULL,
    usage_json JSON NULL,
    model VARCHAR(100) NULL,
    component_count INT NULL,
    status ENUM('draft','compiled','checked','failed') NOT NULL DEFAULT 'draft',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE INDEX uq_hw_design_rev (project_id, revision),
    INDEX idx_hw_design_project (project_id),
    FOREIGN KEY (project_id) REFERENCES hardware_projects(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `ALTER TABLE hardware_designs ADD COLUMN description VARCHAR(500) NULL COMMENT '版本说明' AFTER revision`,
  `ALTER TABLE hardware_designs ADD COLUMN usage_json JSON NULL AFTER spec_json`,
  `ALTER TABLE hardware_designs ADD COLUMN model VARCHAR(100) NULL AFTER usage_json`,
  `ALTER TABLE hardware_designs ADD COLUMN component_count INT NULL AFTER model`,
  `ALTER TABLE hardware_designs ADD COLUMN design_kind VARCHAR(20) NOT NULL DEFAULT 'kicad' AFTER status`,
  `ALTER TABLE hardware_designs ADD COLUMN kicad_preview_id VARCHAR(64) NULL AFTER design_kind`,
  `ALTER TABLE hardware_designs ADD COLUMN kicad_yaml MEDIUMTEXT NULL AFTER kicad_preview_id`,
  `ALTER TABLE hardware_designs ADD COLUMN kicad_files_json JSON NULL AFTER kicad_yaml`,
  `ALTER TABLE hardware_generation_logs ADD COLUMN kind ENUM('generate','repair') NOT NULL DEFAULT 'generate' AFTER model`,
  `ALTER TABLE hardware_generation_logs ADD COLUMN input_tokens INT NULL AFTER kind`,
  `ALTER TABLE hardware_generation_logs ADD COLUMN output_tokens INT NULL AFTER input_tokens`,
  `ALTER TABLE hardware_generation_logs ADD COLUMN total_tokens INT NULL AFTER output_tokens`,
  `ALTER TABLE hardware_generation_logs ADD COLUMN duration_ms INT NULL AFTER total_tokens`,
  `ALTER TABLE hardware_generation_logs ADD COLUMN usage_json JSON NULL AFTER duration_ms`,
  // 生成结果失败也要计次数与 token：status 区分成败，error 留失败原因
  `ALTER TABLE hardware_generation_logs ADD COLUMN status ENUM('success','failed') NOT NULL DEFAULT 'success' AFTER kind`,
  `ALTER TABLE hardware_generation_logs ADD COLUMN error VARCHAR(500) NULL AFTER usage_json`,
  `CREATE TABLE IF NOT EXISTS hardware_artifacts (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    design_id INT NOT NULL,
    type VARCHAR(50) NOT NULL,
    filename VARCHAR(255) NOT NULL,
    storage_key VARCHAR(500) NOT NULL,
    sha256 CHAR(64) NOT NULL,
    size BIGINT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_hw_artifact_design (design_id),
    FOREIGN KEY (design_id) REFERENCES hardware_designs(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS hardware_generation_logs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    model VARCHAR(100) NULL,
    kind ENUM('generate','repair') NOT NULL DEFAULT 'generate',
    status ENUM('success','failed') NOT NULL DEFAULT 'success',
    input_tokens INT NULL,
    output_tokens INT NULL,
    total_tokens INT NULL,
    duration_ms INT NULL,
    usage_json JSON NULL,
    error VARCHAR(500) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_hw_generation_user (user_id, created_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS model_configs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    display_name VARCHAR(100) NOT NULL,
    model_name VARCHAR(100) NOT NULL,
    api_key VARCHAR(1000) NOT NULL DEFAULT '',
    base_url VARCHAR(500) NOT NULL DEFAULT '',
    temperature DECIMAL(3,2) NOT NULL DEFAULT 0.70,
    system_prompt TEXT NULL,
    max_history_tokens INT NOT NULL DEFAULT 64000,
    max_output_tokens INT NOT NULL DEFAULT 0,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    is_default TINYINT(1) NOT NULL DEFAULT 0,
    sort_order INT NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE INDEX uq_model_config_model_name (model_name),
    INDEX idx_model_config_enabled_sort (enabled, is_default, sort_order)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS model_configs_meta (
    id TINYINT NOT NULL PRIMARY KEY,
    migrated TINYINT(1) NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS model_scope_defaults (
    scope VARCHAR(20) NOT NULL PRIMARY KEY,
    model_config_id INT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS model_settings (
    id TINYINT NOT NULL PRIMARY KEY,
    api_key VARCHAR(1000) NOT NULL DEFAULT '',
    base_url VARCHAR(500) NOT NULL DEFAULT '',
    model_name VARCHAR(100) NOT NULL DEFAULT 'deepseek-chat',
    temperature DECIMAL(3,2) NOT NULL DEFAULT 0.70,
    system_prompt TEXT NULL,
    max_history_tokens INT NOT NULL DEFAULT 64000,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS platform_settings (
    id TINYINT NOT NULL PRIMARY KEY,
    name VARCHAR(100) NOT NULL DEFAULT 'Cloud Agent',
    version_label VARCHAR(30) NOT NULL DEFAULT '内测版',
    logo_data MEDIUMTEXT NULL,
    logo_mime VARCHAR(100) NULL,
    scope_title VARCHAR(100) NULL COMMENT '首页范围边界标题',
    scope_intro VARCHAR(500) NULL COMMENT '首页范围边界导语',
    scope_can TEXT NULL COMMENT '首页能做什么，一行一条',
    scope_cannot TEXT NULL COMMENT '首页不能做什么，一行一条',
    home_starter_ideas JSON NULL COMMENT '首页「试试」快捷灵感，[{label,prompt}]；NULL=内置默认',
    product_inspirations JSON NULL COMMENT '首页产品灵感卡片，NULL=内置默认，空数组=隐藏',
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  // 首页板块设置功能已下线，清理历史字段（新库建表时不再包含）
  `ALTER TABLE platform_settings DROP COLUMN show_software_section`,
  `ALTER TABLE platform_settings DROP COLUMN show_hardware_section`,
  `ALTER TABLE platform_settings ADD COLUMN scope_title VARCHAR(100) NULL COMMENT '首页范围边界标题' AFTER logo_mime`,
  `ALTER TABLE platform_settings ADD COLUMN scope_intro VARCHAR(500) NULL COMMENT '首页范围边界导语' AFTER scope_title`,
  `ALTER TABLE platform_settings ADD COLUMN scope_can TEXT NULL COMMENT '首页能做什么，一行一条' AFTER scope_intro`,
  `ALTER TABLE platform_settings ADD COLUMN scope_cannot TEXT NULL COMMENT '首页不能做什么，一行一条' AFTER scope_can`,
  `ALTER TABLE platform_settings ADD COLUMN home_starter_ideas JSON NULL COMMENT '首页「试试」快捷灵感，[{label,prompt}]；NULL=内置默认' AFTER scope_cannot`,
  `ALTER TABLE platform_settings ADD COLUMN product_inspirations JSON NULL COMMENT '首页产品灵感卡片，NULL=内置默认，空数组=隐藏' AFTER home_starter_ideas`,
  `CREATE TABLE IF NOT EXISTS sms_settings (
    id TINYINT NOT NULL PRIMARY KEY,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    api_id VARCHAR(100) NOT NULL DEFAULT '',
    api_key VARCHAR(255) NOT NULL DEFAULT '',
    api_url VARCHAR(500) NOT NULL DEFAULT 'https://api.ihuyi.com/sms/Submit.json',
    code_secret VARCHAR(255) NOT NULL DEFAULT '',
    code_ttl_seconds INT NOT NULL DEFAULT 600,
    code_cooldown_seconds INT NOT NULL DEFAULT 60,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  // 文档站 MCP 运行配置（单行）：后台可改，空/NULL 表示使用内置默认值
  `CREATE TABLE IF NOT EXISTS docs_settings (
    id TINYINT NOT NULL PRIMARY KEY,
    mcp_url VARCHAR(500) NOT NULL DEFAULT '' COMMENT '文档站 MCP 地址；空=使用默认值',
    site_url VARCHAR(500) NOT NULL DEFAULT '' COMMENT '文档站页面地址；空=由 MCP 地址推导',
    enabled TINYINT(1) NULL COMMENT '是否启用文档站 MCP：1 启用 / 0 停用 / NULL 使用默认值',
    request_timeout_ms INT NULL COMMENT '单次 MCP 请求超时（毫秒）；NULL 使用默认值',
    init_timeout_ms INT NULL COMMENT 'MCP 握手超时（毫秒）；NULL 使用默认值',
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS recommended_questions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    content VARCHAR(500) NOT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_rq_enabled_sort (enabled, sort_order)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS hardware_settings (
    id TINYINT NOT NULL PRIMARY KEY,
    artifact_dir VARCHAR(500) NOT NULL DEFAULT 'data/hardware',
    daily_generate_limit INT NOT NULL DEFAULT 10,
    spec_agent_deadline_seconds INT NOT NULL DEFAULT 600 COMMENT '器件选型工具循环：墙钟时间上限（秒）',
    requirement_max_chars INT NOT NULL DEFAULT 4000 COMMENT '需求简报 hardwareRequirement 字段最大字符数',
    huaqiu_search_enabled TINYINT(1) NOT NULL DEFAULT 1 COMMENT '是否启用网络器件库（Huaqiu）检索',
    part_download_quota INT NOT NULL DEFAULT 3 COMMENT '每次生成最多从网络库下载导入的器件数（0 禁止下载）',
    review_mode VARCHAR(16) NOT NULL DEFAULT 'standard',
    part_gate_mode VARCHAR(16) NOT NULL DEFAULT 'warn' COMMENT '下载件的试跑门禁：strict/warn/off',
    conversation_hardware_enabled TINYINT(1) NOT NULL DEFAULT 1 COMMENT '是否允许在对话里自动生成硬件设计（0 关闭，只跑软件）',
    spread_cost INT NOT NULL DEFAULT 0 COMMENT 'PCB 布局分散代价权重（0 关闭，20 推荐）',
    spread_min_slack INT NOT NULL DEFAULT 175 COMMENT '分散代价启用阈值：板面积/器件数（mm²/器件）',
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `ALTER TABLE hardware_settings ADD COLUMN spec_agent_deadline_seconds INT NOT NULL DEFAULT 600 AFTER daily_generate_limit`,
  `ALTER TABLE hardware_settings ADD COLUMN requirement_max_chars INT NOT NULL DEFAULT 4000 AFTER spec_agent_deadline_seconds`,
  `ALTER TABLE hardware_settings ADD COLUMN huaqiu_search_enabled TINYINT(1) NOT NULL DEFAULT 1 AFTER requirement_max_chars`,
  `ALTER TABLE hardware_settings ADD COLUMN part_download_quota INT NOT NULL DEFAULT 3 AFTER huaqiu_search_enabled`,
  `ALTER TABLE hardware_settings ADD COLUMN review_mode VARCHAR(16) NOT NULL DEFAULT 'standard'`,
  `ALTER TABLE hardware_settings ADD COLUMN part_gate_mode VARCHAR(16) NOT NULL DEFAULT 'warn' AFTER part_download_quota`,
  `ALTER TABLE hardware_settings ADD COLUMN conversation_hardware_enabled TINYINT(1) NOT NULL DEFAULT 1 AFTER part_gate_mode`,
  `ALTER TABLE hardware_settings ADD COLUMN spread_cost INT NOT NULL DEFAULT 0 AFTER conversation_hardware_enabled`,
  `ALTER TABLE hardware_settings ADD COLUMN spread_min_slack INT NOT NULL DEFAULT 175 AFTER spread_cost`,
  `ALTER TABLE product_templates ADD COLUMN category VARCHAR(60) NULL AFTER tag`,
  `ALTER TABLE product_templates ADD COLUMN scope VARCHAR(20) NOT NULL DEFAULT 'both' AFTER category`,
  `ALTER TABLE product_templates ADD COLUMN product_family VARCHAR(80) NULL AFTER scope`,
  `ALTER TABLE product_templates ADD COLUMN capabilities_json JSON NULL AFTER product_family`,
  `ALTER TABLE product_templates ADD COLUMN constraints_json JSON NULL AFTER capabilities_json`,
  `ALTER TABLE product_templates ADD COLUMN brief_json JSON NULL AFTER constraints_json`,
  `ALTER TABLE product_templates ADD COLUMN hardware_spec_json JSON NULL AFTER brief_json`,
  `ALTER TABLE product_templates ADD COLUMN deliverables_json JSON NULL AFTER hardware_spec_json`,
  `ALTER TABLE product_templates ADD COLUMN questions_json JSON NULL AFTER deliverables_json`,
  `ALTER TABLE product_templates ADD COLUMN difficulty VARCHAR(20) NOT NULL DEFAULT 'beginner' AFTER questions_json`,
  `ALTER TABLE product_templates ADD COLUMN estimated_minutes INT NULL AFTER difficulty`,
  `ALTER TABLE product_templates ADD COLUMN version INT NOT NULL DEFAULT 1 AFTER estimated_minutes`,
  `ALTER TABLE product_templates ADD COLUMN status VARCHAR(20) NOT NULL DEFAULT 'published' AFTER version`,
  `ALTER TABLE product_templates ADD COLUMN reference_mode VARCHAR(20) NOT NULL DEFAULT 'ai' AFTER status`,
  `ALTER TABLE product_templates ADD COLUMN usage_count INT NOT NULL DEFAULT 0 AFTER reference_mode`,
  `ALTER TABLE product_templates ADD COLUMN product_count INT NOT NULL DEFAULT 0 AFTER usage_count`,
  `ALTER TABLE product_templates ADD COLUMN success_count INT NOT NULL DEFAULT 0 AFTER product_count`,
  `ALTER TABLE product_templates ADD COLUMN success_by_source_json JSON NULL AFTER success_count`,
  `ALTER TABLE product_templates ADD COLUMN category_label VARCHAR(60) NULL AFTER category`,
  `ALTER TABLE product_templates ADD COLUMN cover_url VARCHAR(500) NULL AFTER description`,
  `ALTER TABLE product_templates ADD COLUMN highlights_json JSON NULL AFTER cover_url`,
  `ALTER TABLE product_templates ADD COLUMN gallery_json JSON NULL AFTER highlights_json`,
  `ALTER TABLE product_templates ADD COLUMN acceptance_json JSON NULL AFTER gallery_json`,
  `ALTER TABLE product_templates ADD COLUMN faq_json JSON NULL AFTER acceptance_json`,
  `ALTER TABLE product_templates ADD COLUMN tags_json JSON NULL AFTER faq_json`,
  `ALTER TABLE product_templates ADD COLUMN author VARCHAR(60) NULL AFTER tags_json`,
  `ALTER TABLE product_templates ADD COLUMN published_at DATETIME NULL AFTER author`,
  `ALTER TABLE product_templates ADD COLUMN demo_product_id INT NULL AFTER published_at`,
  `ALTER TABLE product_templates ADD COLUMN source_product_id INT NULL AFTER demo_product_id`,
  `ALTER TABLE product_templates ADD COLUMN source_user_id INT NULL AFTER source_product_id`,
  `ALTER TABLE product_templates ADD COLUMN derived_at DATETIME NULL AFTER source_user_id`,
  `ALTER TABLE product_templates ADD COLUMN featured TINYINT(1) NOT NULL DEFAULT 1 AFTER enabled`,
  `ALTER TABLE products ADD COLUMN template_id INT NULL AFTER status`,
  `ALTER TABLE products ADD COLUMN template_version INT NULL AFTER template_id`,
  `ALTER TABLE products ADD COLUMN template_snapshot_json LONGTEXT NULL AFTER template_version`,
  `ALTER TABLE products ADD COLUMN product_family VARCHAR(80) NULL AFTER template_snapshot_json`,
  `ALTER TABLE products ADD COLUMN product_scope VARCHAR(20) NOT NULL DEFAULT 'both' AFTER product_family`,
  `ALTER TABLE products ADD COLUMN reference_mode VARCHAR(20) NOT NULL DEFAULT 'ai' AFTER product_scope`,
  `ALTER TABLE products ADD COLUMN template_success_counted TINYINT(1) NOT NULL DEFAULT 0 AFTER reference_mode`,
  `CREATE TABLE IF NOT EXISTS product_template_versions (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    template_id INT NOT NULL,
    version INT NOT NULL,
    snapshot_json LONGTEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_product_template_versions (template_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `DELETE v FROM product_template_versions v LEFT JOIN product_templates t ON t.id = v.template_id WHERE t.id IS NULL`,
  `ALTER TABLE product_template_versions ADD CONSTRAINT fk_product_template_versions FOREIGN KEY (template_id) REFERENCES product_templates(id) ON DELETE CASCADE`,
  `CREATE TABLE IF NOT EXISTS product_template_events (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    template_id INT NOT NULL,
    product_id INT NULL,
    source VARCHAR(30) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_product_template_events (template_id, created_at),
    INDEX idx_product_template_events_source (source, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `DELETE e FROM product_template_events e LEFT JOIN product_templates t ON t.id = e.template_id WHERE t.id IS NULL`,
  `ALTER TABLE product_template_events ADD CONSTRAINT fk_product_template_events FOREIGN KEY (template_id) REFERENCES product_templates(id) ON DELETE CASCADE`,
  `CREATE TABLE IF NOT EXISTS embedding_settings (
    id TINYINT PRIMARY KEY,
    enabled TINYINT(1) NOT NULL DEFAULT 0,
    model VARCHAR(100) NOT NULL DEFAULT '',
    base_url VARCHAR(500) NOT NULL DEFAULT '',
    api_key VARCHAR(1000) NOT NULL DEFAULT '',
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `INSERT IGNORE INTO embedding_settings (id, enabled, model, base_url, api_key) VALUES (1, 0, '', '', '')`,
  `ALTER TABLE conversations ADD COLUMN category ENUM('none','chat','code') NOT NULL DEFAULT 'none' AFTER title`,
  `CREATE TABLE IF NOT EXISTS interaction_logs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    conversation_id INT NULL,
    user_id INT NULL,
    task_id VARCHAR(64) NULL,
    channel ENUM('sf') NOT NULL,
    direction ENUM('out','in') NOT NULL,
    event_type VARCHAR(100) NOT NULL,
    method VARCHAR(10) NULL,
    path VARCHAR(500) NULL,
    status_code INT NULL,
    ok TINYINT(1) NULL,
    payload MEDIUMTEXT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_il_conv (conversation_id),
    INDEX idx_il_created (created_at),
    INDEX idx_il_task (task_id),
    INDEX idx_il_kw_time (event_type, path, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS version_updates (
    id INT AUTO_INCREMENT PRIMARY KEY,
    version VARCHAR(30) NOT NULL,
    title VARCHAR(120) NOT NULL DEFAULT '版本更新',
    content TEXT NOT NULL,
    published_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    remind_from DATETIME NULL,
    remind_until DATETIME NULL,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE INDEX uq_version_update_version (version),
    INDEX idx_version_update_published (enabled, published_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS version_update_acks (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    version_update_id INT NOT NULL,
    user_id INT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE INDEX uq_version_ack_user (version_update_id, user_id),
    INDEX idx_version_ack_user (user_id),
    FOREIGN KEY (version_update_id) REFERENCES version_updates(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS products (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    name VARCHAR(200) NOT NULL,
    brief TEXT NULL COMMENT '产品想法/需求简报',
    stage VARCHAR(30) NOT NULL DEFAULT 'idea',
    status ENUM('active','archived') NOT NULL DEFAULT 'active',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_products_user (user_id, updated_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `ALTER TABLE conversations ADD COLUMN product_id INT NULL AFTER title`,
  `ALTER TABLE conversations ADD INDEX idx_conversations_product (product_id)`,
  `ALTER TABLE conversations ADD CONSTRAINT fk_conversations_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL`,
  `ALTER TABLE hardware_projects ADD COLUMN product_id INT NULL AFTER user_id`,
  `ALTER TABLE hardware_projects ADD INDEX idx_hw_project_product (product_id)`,
  `ALTER TABLE hardware_projects ADD CONSTRAINT fk_hw_project_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL`,
  `ALTER TABLE hardware_projects ADD COLUMN source_brief_id VARCHAR(64) NULL AFTER product_id`,
  `ALTER TABLE hardware_projects ADD COLUMN source_prompt MEDIUMTEXT NULL AFTER source_brief_id`,
  `ALTER TABLE hardware_projects ADD UNIQUE INDEX uk_hw_project_source_brief (user_id, source_brief_id)`,
  `CREATE TABLE IF NOT EXISTS product_templates (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    icon VARCHAR(20) NOT NULL DEFAULT '📦',
    tag VARCHAR(60) NULL,
    description VARCHAR(500) NULL,
    prompt TEXT NOT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_product_templates_sort (enabled, sort_order)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS product_templates_meta (
    id TINYINT NOT NULL PRIMARY KEY,
    seeded TINYINT(1) NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS requirement_briefs (
    id VARCHAR(36) NOT NULL PRIMARY KEY,
    conversation_id INT NOT NULL,
    product_id INT NULL,
    user_id INT NOT NULL,
    message_id INT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'clarifying',
    version INT NOT NULL DEFAULT 1,
    summary TEXT NULL,
    hardware_requirement TEXT NULL,
    software_requirement TEXT NULL,
    voice_mode VARCHAR(16) NULL,
    pwm_brightness_memory VARCHAR(16) NULL,
    pin_plan_json JSON NULL,
    goals_json LONGTEXT NULL,
    constraints_json LONGTEXT NULL,
    assumptions_json LONGTEXT NULL,
    questions_json LONGTEXT NULL,
    plan_json LONGTEXT NULL,
    deliverables_json LONGTEXT NULL,
    acceptance_json LONGTEXT NULL,
    task_name VARCHAR(100) NULL,
    task_description TEXT NULL,
    user_message TEXT NULL,
    confirmed_at DATETIME NULL,
    task_id VARCHAR(100) NULL,
    execution_status VARCHAR(30) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_requirement_briefs_conversation (conversation_id, status, updated_at),
    INDEX idx_requirement_briefs_user (user_id, updated_at),
    INDEX idx_requirement_briefs_product (product_id),
    INDEX idx_requirement_briefs_message (message_id),
    INDEX idx_requirement_briefs_task (task_id),
    CONSTRAINT fk_requirement_briefs_conversation FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    CONSTRAINT fk_requirement_briefs_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
    CONSTRAINT fk_requirement_briefs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_requirement_briefs_message FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `ALTER TABLE products ADD COLUMN primary_brief_id VARCHAR(36) NULL COMMENT '主需求简报 ID' AFTER stage`,
  `ALTER TABLE products ADD INDEX idx_products_primary_brief (primary_brief_id)`,
  `CREATE TABLE IF NOT EXISTS requirement_brief_events (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    brief_id VARCHAR(36) NOT NULL,
    conversation_id INT NOT NULL,
    user_id INT NOT NULL,
    event_type VARCHAR(32) NOT NULL,
    version INT NOT NULL,
    actor VARCHAR(32) NOT NULL DEFAULT 'system',
    payload_json LONGTEXT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_requirement_brief_events_brief (brief_id, id),
    CONSTRAINT fk_requirement_brief_events_brief FOREIGN KEY (brief_id) REFERENCES requirement_briefs(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS software_knowledge (
    id INT AUTO_INCREMENT PRIMARY KEY,
    slug VARCHAR(100) NOT NULL UNIQUE,
    title VARCHAR(200) NOT NULL,
    category VARCHAR(50) NOT NULL DEFAULT 'general',
    tags VARCHAR(500) NOT NULL DEFAULT '',
    content LONGTEXT NOT NULL,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    sort_order INT NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_software_knowledge_enabled (enabled, sort_order)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS software_skills (
    id INT AUTO_INCREMENT PRIMARY KEY,
    slug VARCHAR(100) NOT NULL UNIQUE,
    name VARCHAR(200) NOT NULL,
    description TEXT NULL,
    tags VARCHAR(500) NOT NULL DEFAULT '',
    steps_json LONGTEXT NULL,
    checklist_json LONGTEXT NULL,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    sort_order INT NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_software_skills_enabled (enabled, sort_order)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS tool_call_audits (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NULL,
    conversation_id INT NULL,
    tool_name VARCHAR(100) NOT NULL,
    permission VARCHAR(20) NOT NULL DEFAULT 'read',
    args_json LONGTEXT NULL,
    result_preview TEXT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'success',
    error TEXT NULL,
    duration_ms INT NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_tool_audits_created (created_at),
    INDEX idx_tool_audits_tool (tool_name, created_at),
    INDEX idx_tool_audits_user (user_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `ALTER TABLE firmware_templates ADD COLUMN deleted_at DATETIME NULL AFTER published_version`,
  `ALTER TABLE requirement_briefs ADD COLUMN task_id VARCHAR(100) NULL AFTER confirmed_at`,
  `ALTER TABLE requirement_briefs ADD COLUMN execution_status VARCHAR(30) NULL AFTER task_id`,
  `ALTER TABLE requirement_briefs ADD COLUMN recommendations_json LONGTEXT NULL AFTER execution_status`,
  `ALTER TABLE requirement_briefs ADD COLUMN gaps_json LONGTEXT NULL AFTER recommendations_json`,
  `ALTER TABLE requirement_briefs ADD COLUMN hardware_requirement TEXT NULL AFTER summary`,
  `ALTER TABLE requirement_briefs ADD COLUMN software_requirement TEXT NULL AFTER hardware_requirement`,
  `ALTER TABLE requirement_briefs ADD COLUMN pwm_brightness_memory VARCHAR(16) NULL AFTER software_requirement`,
  `ALTER TABLE requirement_briefs ADD COLUMN voice_mode VARCHAR(16) NULL AFTER software_requirement`,
  `ALTER TABLE requirement_briefs ADD COLUMN pin_plan_json JSON NULL AFTER pwm_brightness_memory`,
  `ALTER TABLE requirement_briefs ADD INDEX idx_requirement_briefs_task (task_id)`,
  `ALTER TABLE model_configs ALTER COLUMN max_history_tokens SET DEFAULT 64000`,
  `ALTER TABLE model_configs ADD COLUMN max_output_tokens INT NOT NULL DEFAULT 0 COMMENT '最大输出 tokens（含推理），0=自动' AFTER max_history_tokens`,
  `ALTER TABLE model_settings ALTER COLUMN max_history_tokens SET DEFAULT 64000`,
  `ALTER TABLE hardware_projects ADD COLUMN source_conversation_id INT NULL AFTER source_prompt`,
  `ALTER TABLE hardware_projects ADD INDEX idx_hw_project_conversation (source_conversation_id)`,
  `CREATE TABLE IF NOT EXISTS hardware_generation_jobs (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    base_design_id BIGINT NULL,
    project_id INT NOT NULL,
    conversation_id INT NULL,
    kind ENUM('generate','revise','preview') NOT NULL DEFAULT 'generate',
    prompt MEDIUMTEXT NULL,
    instruction TEXT NULL,
    status ENUM('queued','running','succeeded','failed','cancelled') NOT NULL DEFAULT 'queued',
    phase VARCHAR(60) NULL,
    error VARCHAR(1000) NULL,
    design_id INT NULL,
    result_json MEDIUMTEXT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_hw_jobs_project (project_id, id),
    INDEX idx_hw_jobs_user (user_id, id),
    INDEX idx_hw_jobs_status (status, id),
    FOREIGN KEY (project_id) REFERENCES hardware_projects(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  // 工作台的「生成预览」也走任务队列，任务类型增加 preview
  `ALTER TABLE hardware_generation_jobs MODIFY COLUMN kind ENUM('generate','revise','preview') NOT NULL DEFAULT 'generate'`,
  // 任务记录用户选择的硬件设计模型，执行时沿用（模型被停用时回退硬件场景默认模型）
  `ALTER TABLE hardware_generation_jobs ADD COLUMN model_name VARCHAR(100) NULL COMMENT '本次任务使用的模型标识' AFTER instruction`,
  // 旧版独立硬件模型列表已由 model_configs 取代，清理历史表
  `DROP TABLE IF EXISTS hardware_models`,
  `DROP TABLE IF EXISTS component_library`,
  `DROP TABLE IF EXISTS hardware_reference_designs`,
  `DROP TABLE IF EXISTS hardware_reference_blocks`,
  `DROP TABLE IF EXISTS hardware_reference_usage`,
  `DROP TABLE IF EXISTS hardware_messages`,
  `DROP TABLE IF EXISTS hardware_drc_issues`,
  `DROP TABLE IF EXISTS hardware_share_links`,
  `ALTER TABLE hardware_designs DROP COLUMN tsx`,
  `ALTER TABLE hardware_designs DROP COLUMN circuit_json`,
  `ALTER TABLE hardware_settings DROP COLUMN component_search_enabled`,
  `ALTER TABLE hardware_settings DROP COLUMN tsx_system_prompt`,
  `ALTER TABLE hardware_settings DROP COLUMN tsx_prompt_extra`,
  `ALTER TABLE hardware_generation_logs DROP COLUMN reference_id`,
  `ALTER TABLE hardware_generation_logs DROP COLUMN reference_name`,
  `ALTER TABLE hardware_generation_logs DROP COLUMN reference_block_ids_json`,
  `ALTER TABLE hardware_generation_logs DROP COLUMN retrieval_score`,
  `UPDATE products SET reference_mode = 'ai' WHERE reference_mode = 'tsx'`,
  `UPDATE product_templates SET reference_mode = 'ai' WHERE reference_mode = 'tsx'`,
  `ALTER TABLE products ALTER COLUMN reference_mode SET DEFAULT 'ai'`,
  `ALTER TABLE product_templates DROP COLUMN preferred_reference_id`,
  `ALTER TABLE product_templates DROP COLUMN bom_json`,
  `ALTER TABLE product_templates DROP COLUMN reference_block_ids_json`,
  `ALTER TABLE product_templates ALTER COLUMN reference_mode SET DEFAULT 'ai'`,
  `CREATE TABLE IF NOT EXISTS product_images (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    product_id INT NOT NULL,
    user_id INT NOT NULL,
    role ENUM('cover','gallery') NOT NULL DEFAULT 'gallery' COMMENT '图片用途：cover=封面图，gallery=产品图',
    media_key CHAR(32) NOT NULL COMMENT '图片访问标识（拼接在 /api/products/media/ 后）',
    mime VARCHAR(20) NOT NULL COMMENT '图片 MIME 类型',
    size_bytes INT NOT NULL DEFAULT 0 COMMENT '图片字节数',
    caption VARCHAR(200) NULL COMMENT '图片说明（封面图可留空）',
    sort_order INT NOT NULL DEFAULT 0 COMMENT '排序值，越小越靠前',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE INDEX uq_product_images_key (media_key),
    INDEX idx_product_images_product (product_id, role, sort_order),
    CONSTRAINT fk_product_images_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    CONSTRAINT fk_product_images_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS product_cover_presets (
    id INT AUTO_INCREMENT PRIMARY KEY,
    preset_key VARCHAR(64) NULL COMMENT '内置封面标识（文件名）；自定义上传为 NULL',
    label VARCHAR(60) NOT NULL DEFAULT '' COMMENT '后台展示名称',
    media_key CHAR(32) NOT NULL COMMENT '图片访问标识（拼接在 /api/product-covers/media/ 后）',
    mime VARCHAR(20) NOT NULL COMMENT '图片 MIME 类型',
    size_bytes INT NOT NULL DEFAULT 0 COMMENT '图片字节数',
    builtin TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否随版本内置：1=内置（只能停用），0=后台上传',
    enabled TINYINT(1) NOT NULL DEFAULT 1 COMMENT '是否参与随机分配：1=启用，0=停用',
    sort_order INT NOT NULL DEFAULT 0 COMMENT '后台排序值，越小越靠前',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE INDEX uq_product_cover_presets_key (preset_key),
    UNIQUE INDEX uq_product_cover_presets_media (media_key),
    INDEX idx_product_cover_presets_enabled (enabled, sort_order)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS product_template_media (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    media_key CHAR(32) NOT NULL COMMENT '图片访问标识（拼接在 /api/product-templates/media/ 后）',
    mime VARCHAR(20) NOT NULL COMMENT '图片 MIME 类型',
    size_bytes INT NOT NULL DEFAULT 0 COMMENT '图片字节数',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE INDEX uq_ptm_key (media_key),
    INDEX idx_ptm_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  // 服务端 KiCad 工程作业功能已下线：清理其历史表（无外键引用其他业务表）
  `DROP TABLE IF EXISTS kicad_verifications`,
  `DROP TABLE IF EXISTS kicad_artifacts`,
  `DROP TABLE IF EXISTS kicad_jobs`,
  // 软件固件分支（产品版本 JSON）：运行配置（单行）与用户可下载产物
  `CREATE TABLE IF NOT EXISTS software_generation_settings (
    id TINYINT NOT NULL PRIMARY KEY,
    productjson_mode VARCHAR(10) NOT NULL DEFAULT '' COMMENT 'off/auto/force；空=跟随环境变量',
    productjson_live VARCHAR(10) NOT NULL DEFAULT '' COMMENT 'off/auto/required；空=跟随环境变量',
    productjson_base VARCHAR(500) NOT NULL DEFAULT '' COMMENT '平台接口前缀；空=跟随环境变量',
    productjson_user VARCHAR(200) NOT NULL DEFAULT '' COMMENT '平台账号；空=跟随环境变量',
    productjson_pwd VARCHAR(500) NOT NULL DEFAULT '' COMMENT '平台密码；空=跟随环境变量',
    generator_dir VARCHAR(500) NOT NULL DEFAULT '' COMMENT '生成器目录；空=vendor/productjson-ts',
    artifact_dir VARCHAR(500) NOT NULL DEFAULT '' COMMENT '产品版本 JSON 落盘目录；空=data/software/productjson',
    train_timeout_seconds INT NOT NULL DEFAULT 0 COMMENT '云端训练最长等待（秒）；0=默认 1800',
    firmware_timeout_seconds INT NOT NULL DEFAULT 0 COMMENT '固件构建最长等待（秒）；0=默认 900',
    poll_interval_seconds INT NOT NULL DEFAULT 0 COMMENT '轮询间隔（秒）；0=默认 20',
    spec_attempts INT NOT NULL DEFAULT 0 COMMENT 'spec 生成/修复次数；0=默认 2',
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS software_artifacts (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    task_id VARCHAR(64) NOT NULL COMMENT '所属任务（tasks.task_id）',
    user_id INT NOT NULL,
    conversation_id INT NOT NULL,
    kind VARCHAR(30) NOT NULL DEFAULT 'product_json' COMMENT '产物类型：product_json=产品版本 JSON、doc=协议文档、doc_csv=指令表、doc_manual=说明文档',
    filename VARCHAR(255) NOT NULL DEFAULT '' COMMENT '下载时的文件名',
    storage_key VARCHAR(500) NOT NULL COMMENT '相对产物目录的路径',
    size_bytes INT NOT NULL DEFAULT 0,
    sha256 CHAR(64) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE INDEX uq_software_artifacts_task_kind (task_id, kind),
    INDEX idx_software_artifacts_conv (conversation_id),
    CONSTRAINT fk_software_artifacts_conv FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    CONSTRAINT fk_software_artifacts_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  // ── Software Factory 执行后端（SF_ENABLED=0 时仅建表，不参与派发）──
  `CREATE TABLE IF NOT EXISTS executor_backends (
    id INT AUTO_INCREMENT PRIMARY KEY,
    kind VARCHAR(16) NOT NULL DEFAULT 'sf' COMMENT '后端类型：sf=Software Factory',
    name VARCHAR(100) NOT NULL COMMENT '后端名称',
    base_url VARCHAR(500) NOT NULL COMMENT '控制面基址',
    api_key_cipher VARBINARY(2048) NULL COMMENT '集成开通密钥 sfp_ 密文',
    ingress_token_cipher VARBINARY(2048) NULL COMMENT '机对机入口令牌密文',
    integration_id CHAR(36) NULL COMMENT '对接方 integrationId',
    options_json JSON NULL COMMENT '附加配置：默认模板/执行定义/交付 profile 等',
    status VARCHAR(20) NOT NULL DEFAULT 'unknown' COMMENT '健康状态：connected/disconnected/error/unknown',
    is_default TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否默认后端：1=是',
    last_check_at DATETIME NULL COMMENT '最后健康检查时间',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_executor_backends_kind (kind, is_default)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS sf_bindings (
    user_id INT NOT NULL PRIMARY KEY COMMENT 'cloudAgent 用户 ID',
    backend_id INT NOT NULL COMMENT '所属执行后端',
    sf_user_id CHAR(36) NOT NULL COMMENT 'SF 客户 userId',
    factory_id CHAR(36) NOT NULL COMMENT 'SF 工作区 factoryId',
    default_project_id CHAR(36) NOT NULL COMMENT '默认项目 projectId',
    project_map JSON NULL COMMENT '项目映射：productId/projectId -> { project_id, lead_agent_id }',
    key_id CHAR(36) NULL COMMENT '工作区密钥 ID',
    key_cipher VARBINARY(2048) NULL COMMENT '工作区密钥 sfu_ 密文',
    key_prefix VARCHAR(20) NULL COMMENT '密钥前缀（仅展示）',
    scopes_json JSON NULL COMMENT '密钥权限集合',
    state VARCHAR(16) NOT NULL DEFAULT 'active' COMMENT '绑定状态：active/disabled/error',
    provisioned_at DATETIME NULL COMMENT '开通时间',
    rotated_at DATETIME NULL COMMENT '最近轮换时间',
    last_checked_at DATETIME NULL COMMENT '最近校验时间',
    UNIQUE KEY uk_sf_user (sf_user_id),
    CONSTRAINT fk_sf_binding_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS sf_task_links (
    task_id VARCHAR(36) NOT NULL PRIMARY KEY COMMENT '本地任务 ID（tasks.task_id）',
    backend_id INT NOT NULL COMMENT '所属执行后端',
    user_id INT NOT NULL COMMENT '发起用户 ID',
    project_id CHAR(36) NOT NULL COMMENT 'SF 项目 projectId',
    issue_id CHAR(36) NOT NULL COMMENT 'SF 任务（issue）UUID',
    result_mode VARCHAR(16) NOT NULL COMMENT '执行结果模式：analysis/code',
    definition_id CHAR(36) NULL COMMENT '执行定义 ID',
    agent_id CHAR(36) NULL COMMENT '指定 Agent ID',
    model_tier VARCHAR(10) NULL COMMENT '模型档位：fast/balanced/deep',
    binding_digest CHAR(64) NULL COMMENT '预检返回的绑定摘要',
    brief_revision INT NULL COMMENT '确认前 brief 版本',
    confirmed_revision INT NULL COMMENT '确认后 brief 版本',
    run_id CHAR(36) NULL COMMENT '分析运行 runId',
    workflow_id CHAR(36) NULL COMMENT '代码交付 workflowId',
    plan_id CHAR(36) NULL COMMENT '协作交付计划 planId',
    external_run_id VARCHAR(64) NULL COMMENT '指派产生的运行 externalRunId（取消用）',
    workflow_generation INT NULL COMMENT '工作流 generation（取消耗用）',
    workflow_revision INT NULL COMMENT '工作流 revision（取消耗用）',
    event_seq BIGINT NOT NULL DEFAULT 0 COMMENT '事件游标 seq',
    poll_state VARCHAR(16) NOT NULL DEFAULT 'idle' COMMENT '轮询状态：idle/polling/paused/done',
    pending_action VARCHAR(32) NULL COMMENT '待人工动作：hil/spec_approval/acceptance/forwarded_lead',
    pending_payload JSON NULL COMMENT '待人工动作的上下文',
    artifacts_json JSON NULL COMMENT '已抓取产物元数据',
    request_ids JSON NULL COMMENT '幂等键记录',
    elapsed_ms BIGINT NOT NULL DEFAULT 0 COMMENT '已消耗执行时长（毫秒，人工等待暂停累计）',
    claimed_at DATETIME NULL COMMENT '轮询占用标记（多实例互斥，超时自动失效）',
    last_poll_at DATETIME NULL COMMENT '最近轮询时间',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uk_sf_issue (issue_id),
    KEY idx_sf_poll (poll_state, last_poll_at),
    KEY idx_sf_user (user_id),
    CONSTRAINT fk_sf_link_task FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `ALTER TABLE tasks ADD COLUMN executor VARCHAR(16) NOT NULL DEFAULT 'sf' COMMENT '执行后端：sf/productjson' AFTER status`,
  `ALTER TABLE tasks ADD COLUMN external_id VARCHAR(64) NULL COMMENT '远端任务标识（SF issueId 等）' AFTER executor`,
  `ALTER TABLE tasks ADD COLUMN pending_action VARCHAR(32) NULL COMMENT '待人工动作：hil/spec_approval/acceptance/forwarded_lead' AFTER external_id`,
  // channel 枚举收敛见下面的 migrateInteractionLogChannel()：MODIFY COLUMN 会整表重建
  // （2 万行 / 280MB 实测 4 分钟，期间写入全部排队），必须按当前列类型判断后才执行。
  // ── Studio/OmniHIL 链路删除（2026-12-09）：清历史数据并收敛枚举 ──
  `DROP TABLE IF EXISTS sites`,
  `DELETE FROM interaction_logs WHERE channel IN ('omnihil','ws')`,
  `DELETE FROM tasks WHERE executor IN ('studio','omnihil')`,
  `ALTER TABLE tasks MODIFY COLUMN executor VARCHAR(16) NOT NULL DEFAULT 'sf' COMMENT '执行后端：sf/productjson'`,
  // 关键词检索覆盖索引：没有它 MySQL 会为 LIKE 扫整个聚簇索引（含 20KB payload），
  // 2 万行要十几秒；有它后 event_type/path 的 LIKE 能走覆盖索引，20~60ms。
  `ALTER TABLE interaction_logs ADD INDEX idx_il_kw_time (event_type, path, created_at)`,
  `ALTER TABLE executor_backends MODIFY COLUMN kind VARCHAR(16) NOT NULL DEFAULT 'sf' COMMENT '后端类型：sf=Software Factory'`,
  // 模块/芯片目录与「默认执行环境」已下线：推荐芯片改由文档站知识（MCP）提供，
  // 后台不再维护芯片目录，远端执行也不再用环境标识选执行器。
  `ALTER TABLE product_templates DROP FOREIGN KEY product_templates_ibfk_1`,
  `ALTER TABLE conversations DROP COLUMN module_chip_id`,
  `ALTER TABLE product_templates DROP COLUMN module_chip_id`,
  `ALTER TABLE platform_settings DROP COLUMN default_environment_id`,
  `DROP TABLE IF EXISTS module_chips`,
  // 能力目录下线：云服务、能力缺口不再在后台维护，能力/知识统一从文档站获取。
  `ALTER TABLE platform_settings DROP COLUMN capability_catalog_enabled`,
  `DROP TABLE IF EXISTS cloud_services`,
  `DROP TABLE IF EXISTS capability_gaps`,
];

const COLUMN_COMMENTS: Record<string, Record<string, string>> = {
  users: {
    id: "用户 ID",
    username: "用户名（唯一）",
    phone: "手机号（唯一，用于短信登录/找回密码）",
    password_hash: "密码哈希",
    is_admin: "是否管理员：1=是，0=否",
    avatar_key: "头像文件随机 key（文件存 data/user-avatars）",
    avatar_mime: "头像 MIME（image/png|jpeg|webp）",
    created_at: "创建时间",
  },
  sms_verification_codes: {
    id: "验证码记录 ID",
    phone: "接收验证码的手机号",
    purpose: "用途：register=注册，reset_password=重置密码",
    code_hash: "验证码哈希（HMAC-SHA256，不存明文）",
    expires_at: "过期时间",
    used_at: "使用时间（NULL 表示未使用）",
    attempts: "校验失败次数，达到 5 次后失效",
    request_ip: "请求来源 IP（用于每日发送次数限制）",
    created_at: "创建时间",
  },
  conversations: {
    id: "对话 ID",
    user_id: "所属用户 ID",
    title: "对话标题",
    product_id: "所属产品项目 ID",
    category: "对话分类：none=未分类，chat=聊天，code=编程",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  messages: {
    id: "消息 ID",
    conversation_id: "所属对话 ID",
    role: "消息角色：human=用户，ai=助手，system=系统",
    content: "消息内容",
    attachments: "用户消息附件快照（图片/文件，JSON 数组）",
    created_at: "创建时间",
  },
  chat_attachments: {
    id: "附件 ID（随机 32 位 hex，同时是文件内容地址末段）",
    user_id: "上传用户 ID",
    conversation_id: "绑定的对话 ID；未发送前为空",
    message_id: "绑定的消息 ID；未发送前为空",
    kind: "附件类型：image=图片，file=普通文件",
    file_name: "原始文件名",
    mime: "MIME 类型",
    size_bytes: "文件字节数",
    created_at: "上传时间",
  },
  feedback: {
    id: "反馈 ID",
    message_id: "关联消息 ID",
    user_id: "反馈用户 ID",
    rating: "评分：1=点赞，-1=点踩",
    comment: "反馈备注",
    created_at: "创建时间",
  },
  tasks: {
    id: "任务记录 ID",
    task_id: "任务 UUID",
    conversation_id: "所属对话 ID",
    user_id: "发起用户 ID",
    task_name: "任务名称",
    task_description: "任务描述",
    user_message: "用户原始消息",
    status: "任务状态：pending=等待中，running=运行中，completed=已完成，failed=失败，timeout=超时",
    executor: "执行后端：sf=Software Factory，productjson=本地产品版本 JSON 链",
    external_id: "远端任务标识（SF 的 planId）；本地链路为空",
    pending_action: "待人工动作：hil=真机验证，spec_approval=Spec 审批，acceptance=结果验收，forwarded_lead=已转交 lead agent",
    result: "任务结果",
    error: "错误信息",
    firmware_link: "固件下载链接",
    phases: "阶段执行记录（JSON）",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  hardware_projects: {
    id: "硬件项目 ID",
    user_id: "所属用户 ID",
    name: "项目名称",
    product_id: "所属产品项目 ID",
    source_brief_id: "来源需求简报 ID（同一简报只生成一个硬件草稿）",
    source_prompt: "从需求简报带入的硬件设计输入内容",
    source_conversation_id: "发起硬件设计的对话 ID（用于对话卡片和修改指令）",
    description: "项目描述",
    status: "项目状态：draft=草稿，ready=可用，archived=已归档",
    current_design_id: "当前设计版本 ID",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  hardware_designs: {
    id: "设计版本 ID",
    project_id: "所属硬件项目 ID",
    revision: "版本号（项目内递增）",
    description: "版本说明",
    spec_json: "本版本的生成信息（JSON：KiCad 预览 ID、指标、产物地址）",
    usage_json: "本次生成的 Token 用量明细（JSON）",
    model: "生成本版本使用的模型标识",
    component_count: "器件数量",
    status: "版本状态：draft=草稿，compiled=已编译，checked=已检查，failed=检查失败",
    design_kind: "生成引擎：kicad=AI 生成 KiCad 工程",
    kicad_preview_id: "KiCad 预览 ID（对应 data/kicad-previews 下的产物目录）",
    kicad_yaml: "本版本使用的 design.yaml 全文",
    kicad_files_json: "KiCad 产物地址（JSON：工程/Gerber/原理图/PCB/网表/ERC/DRC）",
    created_at: "创建时间",
  },
  hardware_artifacts: {
    id: "产物 ID",
    design_id: "所属设计版本 ID",
    type: "产物类型：kicad_project_zip / kicad_gerber_zip / kicad_schematic_svg / kicad_pcb_png / kicad_netlist_net",
    filename: "原始文件名",
    storage_key: "存储相对路径",
    sha256: "文件 SHA-256 校验值",
    size: "文件大小（字节）",
    created_at: "创建时间",
  },
  hardware_generation_jobs: {
    id: "任务 ID",
    user_id: "发起用户 ID",
    project_id: "目标硬件项目 ID",
    conversation_id: "来源对话 ID",
    kind: "任务类型：generate=生成新版本，revise=按修改要求重生成，preview=工作台生成预览（不自动保存版本）",
    prompt: "本次任务使用的需求提示词",
    instruction: "修改指令（kind=revise 时有值）",
    model_name: "本次任务使用的模型标识（用户选择的硬件设计模型；空=使用硬件场景默认模型）",
    status: "任务状态：queued=排队，running=运行中，succeeded=成功，failed=失败，cancelled=已取消",
    phase: "当前阶段：spec / compile / repair / save / done / failed",
    error: "失败原因（最多 1000 字）",
    design_id: "产出的设计版本 ID",
    result_json: "结果摘要（JSON：模型、Token 用量、耗时、轮次、指标、预览 ID）",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  hardware_job_logs: {
    id: "日志 ID",
    job_id: "所属生成任务 ID",
    message: "给用户看的生成日志（阶段、ERC/DRC、Traceforge/kicad-cli 输出）",
    created_at: "记录时间",
  },
  hardware_generation_logs: {
    id: "生成记录 ID",
    user_id: "用户 ID",
    model: "使用的模型名称",
    kind: "生成类型：generate=首次生成，repair=自动修复轮次",
    status: "生成结果：success=产出可用设计，failed=失败（仍计入次数与 token）",
    input_tokens: "输入 Token 数",
    output_tokens: "输出 Token 数",
    total_tokens: "总 Token 数",
    duration_ms: "生成耗时（毫秒）",
    usage_json: "模型返回的原始用量明细（JSON）",
    error: "失败原因（仅 status=failed）",
    created_at: "创建时间",
  },
  docs_settings: {
    id: "配置 ID（固定为 1）",
    mcp_url: "文档站 MCP 地址；空串表示使用默认值（后台预填）",
    site_url: "文档站页面地址；空串表示由 MCP 地址去掉 /mcp 推导",
    enabled: "是否启用文档站 MCP：1 启用 / 0 停用 / NULL 使用默认值",
    request_timeout_ms: "单次 MCP 请求超时（毫秒）；NULL 使用默认值",
    init_timeout_ms: "MCP 握手超时（毫秒）；NULL 使用默认值",
    updated_at: "更新时间",
  },
  hardware_settings: {
    id: "配置 ID",
    artifact_dir: "产物（KiCad 工程/Gerber/图片/网表）存储目录",
    daily_generate_limit: "每日 AI 生成次数上限，0 表示不限制",
    spec_agent_deadline_seconds: "器件选型工具循环的墙钟时间上限，单位秒（120-1800）",
    requirement_max_chars: "需求简报 hardwareRequirement 字段最大字符数（100-4000）",
    huaqiu_search_enabled: "是否启用网络器件库（Huaqiu）检索：1 启用 / 0 关闭",
    part_download_quota: "每次生成最多从网络库下载导入的器件数（0-10，0 表示禁止下载）",
    review_mode: "独立需求复核强度",
    part_gate_mode: "下载件试跑门禁：strict 不过就删 / warn 保留告警 / off 不试跑",
    conversation_hardware_enabled: "是否允许在对话里自动生成硬件设计：1 允许 / 0 关闭（只跑软件生成）",
    spread_cost: "PCB 布局分散代价权重：0 关闭（走事后铺开），20 为推荐值（0-100）",
    spread_min_slack: "分散代价启用阈值：板面积/器件数（mm²/器件，50-1000），低于它不铺开",
    updated_at: "更新时间",
  },
  model_scope_defaults: {
    scope: "模型用途：chat=对话，hardware=硬件设计，eda=工程问答",
    model_config_id: "该用途默认使用的模型配置 ID",
    updated_at: "更新时间",
  },
  embedding_settings: {
    id: "配置 ID（固定为 1）",
    enabled: "是否启用向量检索：1=启用，0=停用",
    model: "向量模型名称",
    base_url: "向量服务 OpenAI 兼容接口地址",
    api_key: "向量服务 API Key",
    updated_at: "更新时间",
  },
  product_template_events: {
    id: "事件 ID",
    template_id: "产品模板 ID",
    product_id: "关联产品 ID",
    source: "事件来源：use / success / export / kicad 等",
    created_at: "创建时间",
  },
  product_template_versions: {
    id: "快照 ID",
    template_id: "产品模板 ID",
    version: "模板版本号",
    snapshot_json: "该版本的模板快照（JSON）",
    created_at: "创建时间",
  },
  recommended_questions: {
    id: "推荐问题 ID",
    content: "推荐问题内容",
    sort_order: "排序值，越小越靠前",
    enabled: "是否启用：1=启用，0=停用",
    featured: "首页精选：1=精选，0=普通",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  platform_settings: {
    id: "配置 ID",
    name: "平台名称",
    version_label: "版本标识",
    logo_data: "Logo Data URL",
    logo_mime: "Logo MIME 类型",
    scope_title: "首页范围边界标题",
    scope_intro: "首页范围边界导语",
    scope_can: "首页能做什么（一行一条）",
    scope_cannot: "首页不能做什么（一行一条）",
    home_starter_ideas: "首页「试试」快捷灵感（JSON 数组）",
    product_inspirations: "首页产品灵感卡片（JSON 数组）",
    updated_at: "更新时间",
  },
  model_settings: {
    id: "配置 ID",
    api_key: "OpenAI 兼容接口 API Key",
    base_url: "OpenAI 兼容接口 Base URL",
    model_name: "默认对话模型标识",
    temperature: "采样温度",
    system_prompt: "系统提示词",
    max_history_tokens: "历史消息 Token 上限",
    updated_at: "更新时间",
  },
  sms_settings: {
    id: "配置 ID（固定为 1）",
    enabled: "是否启用短信验证码：1=启用，0=停用",
    api_id: "短信服务商 API ID（互亿无线 account）",
    api_key: "短信服务商 API Key（互亿无线 password）",
    api_url: "短信发送接口地址",
    code_secret: "验证码签名密钥（HMAC 用，自动生成）",
    code_ttl_seconds: "验证码有效期（秒）",
    code_cooldown_seconds: "同一手机号发送冷却时间（秒）",
    updated_at: "更新时间",
  },
  model_configs: {
    id: "模型配置 ID",
    display_name: "显示名称",
    model_name: "模型标识（唯一）",
    api_key: "API Key",
    base_url: "Base URL",
    temperature: "采样温度",
    system_prompt: "系统提示词（对话使用）",
    max_history_tokens: "历史消息 Token 上限（对话使用）",
    max_output_tokens: "最大输出 tokens（含推理），0=自动",
    enabled: "是否启用：1=启用，0=停用",
    is_default: "是否默认模型：1=是，0=否",
    sort_order: "排序值，越小越靠前",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  model_configs_meta: {
    id: "标记 ID（固定为 1）",
    migrated: "是否已完成旧版模型配置迁移：1=是，0=否",
  },
  user_model_preferences: {
    user_id: "用户 ID",
    scope: "模型用途：chat=对话，hardware=硬件设计，eda=工程问答",
    model_config_id: "用户选择的模型配置 ID",
    updated_at: "更新时间",
  },
  interaction_logs: {
    id: "交互日志 ID",
    conversation_id: "关联对话 ID",
    user_id: "关联用户 ID",
    task_id: "关联任务 ID",
    channel: "交互渠道：sf=Software Factory",
    direction: "数据方向：out=发出，in=接收",
    event_type: "事件类型",
    method: "HTTP 方法",
    path: "请求路径",
    status_code: "HTTP 状态码",
    ok: "是否成功：1=成功，0=失败",
    payload: "请求/响应内容",
    created_at: "创建时间",
  },
  version_updates: {
    id: "版本更新 ID",
    version: "版本号（唯一）",
    title: "更新标题",
    content: "重要更新内容（Markdown/多行文本）",
    published_at: "发布时间",
    remind_from: "提醒开始时间（NULL 表示立即）",
    remind_until: "提醒截止时间（NULL 表示长期有效）",
    enabled: "是否启用：1=启用，0=停用",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  version_update_acks: {
    id: "已读记录 ID",
    version_update_id: "版本更新 ID",
    user_id: "已读用户 ID",
    created_at: "已读时间",
  },
  products: {
    id: "产品项目 ID",
    user_id: "所属用户 ID",
    name: "产品名称",
    brief: "产品想法/需求简报",
    stage: "保留字段：产品阶段功能已下线，等待重新设计",
    primary_brief_id: "主需求简报 ID（产品页展示的主需求，为空时取最早确认的一份）",
    status: "状态：active=进行中，archived=已归档",
    template_id: "创建产品时使用的模板 ID",
    template_version: "创建时模板版本",
    template_snapshot_json: "创建时的模板快照（JSON）",
    product_family: "产品族，如 sensor_node/motor_driver",
    product_scope: "产品范围：software/hardware/both",
    reference_mode: "参考模式：ai=AI 生成 KiCad 工程，kicad_project=本地 KiCad 工程修改",
    template_success_counted: "是否已为该产品累计模板成功数",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  product_images: {
    id: "产品图片 ID",
    product_id: "所属产品 ID",
    user_id: "上传用户 ID",
    role: "图片用途：cover=封面图，gallery=产品图",
    media_key: "图片访问标识（拼接在 /api/products/media/ 后）",
    mime: "图片 MIME 类型（image/png、image/jpeg、image/webp）",
    size_bytes: "图片字节数",
    caption: "图片说明（封面图可留空）",
    sort_order: "排序值，越小越靠前",
    created_at: "创建时间",
  },
  product_cover_presets: {
    id: "封面预设 ID",
    preset_key: "内置封面标识（文件名）；自定义上传为 NULL",
    label: "后台展示名称",
    media_key: "图片访问标识（拼接在 /api/product-covers/media/ 后）",
    mime: "图片 MIME 类型（image/png、image/jpeg、image/webp）",
    size_bytes: "图片字节数",
    builtin: "是否随版本内置：1=内置（只能停用），0=后台上传",
    enabled: "是否参与随机分配：1=启用，0=停用",
    sort_order: "后台排序值，越小越靠前",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  product_template_media: {
    id: "模板图片 ID",
    media_key: "图片访问标识（拼接在 /api/product-templates/media/ 后）",
    mime: "图片 MIME 类型（image/png、image/jpeg、image/webp）",
    size_bytes: "图片字节数",
    created_at: "创建时间",
  },
  product_templates: {
    id: "产品模板 ID",
    name: "模板名称",
    icon: "模板图标（emoji 或短文本）",
    tag: "模板标签，如“固件 + 电路”",
    category: "模板分类，如 sensor/power/robot",
    category_label: "分类中文名，前台筛选与卡片展示用",
    cover_url: "模板封面图 URL（为空时用图标 + 渐变兜底）",
    highlights_json: "卡片卖点（JSON 字符串数组，建议 3 条）",
    gallery_json: "样例图集（JSON 数组，元素 {url,caption}）",
    acceptance_json: "验收标准示例（JSON 字符串数组）",
    faq_json: "常见问题（JSON 数组，元素 {q,a}）",
    tags_json: "标签（JSON 字符串数组，用于搜索）",
    author: "模板作者/负责人",
    published_at: "首次发布时间",
    demo_product_id: "示例产品 ID（详情页展示真实产物）",
    source_product_id: "提炼来源的产品 ID",
    source_user_id: "提炼来源的用户 ID",
    derived_at: "从产品提炼的时间",
    scope: "产品范围：software/hardware/both",
    product_family: "产品族，如 sensor_node/motor_driver",
    preferred_reference_id: "首选硬件参考设计 ID",
    capabilities_json: "能力标签（JSON 数组）",
    constraints_json: "结构化约束（JSON）",
    brief_json: "需求简报默认值（JSON）",
    hardware_spec_json: "硬件 spec 默认值（JSON）",
    deliverables_json: "交付物清单（JSON 数组）",
    questions_json: "引导问题（JSON 数组）",
    difficulty: "难度：beginner/intermediate/advanced",
    estimated_minutes: "预计完成时间（分钟）",
    version: "模板版本",
    status: "状态：draft/published/deprecated",
    reference_mode: "参考模式：ai / kicad_project",
    usage_count: "使用次数",
    product_count: "创建产品数",
    success_count: "成功产品数",
    bom_json: "从产品导入的 BOM 行（JSON）",
    reference_block_ids_json: "推荐参考块 ID（JSON 数组）",
    success_by_source_json: "按来源统计的成功事件（JSON）",
    description: "模板描述",
    prompt: "点击模板后填入的产品需求 Prompt",
    sort_order: "排序值，越小越靠前",
    enabled: "是否启用：1=启用，0=停用",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  product_templates_meta: {
    id: "标记 ID",
    seeded: "是否已完成默认模板初始化：1=是，0=否",
  },
  firmware_templates: {
    id: "固件模板 ID",
    status: "草稿、已发布或已停用",
    latest_version: "最新上传版本号",
    published_version: "发布指针，停用时保留以便恢复",
    deleted_at: "已从管理库删除的时间，仅为历史产品保留引用的版本",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  firmware_template_versions: {
    template_id: "固件模板 ID",
    version: "模板内递增版本号",
    name: "本版本的模板名称",
    description: "本版本的说明",
    module_name: "目标模组",
    summary_json: "解析后的配置摘要",
    editable_json: "允许修改的参数",
    doc_json: "脱敏后的单版本产品配置，仅服务端使用",
    images_json: "按原图名称映射的 PNG 资源，仅服务端使用",
    valid: "本地校验是否通过",
    ever_published: "是否曾发布，供产品历史快照校验",
    warnings_json: "本地校验提示",
    errors_json: "本地校验错误",
    build_status: "平台构建测试状态",
    build_message: "构建测试结果摘要",
    build_job_key: "当前构建标识，防止过期任务回写",
    build_deadline: "构建锁截止时间",
    created_at: "版本创建时间",
  },
  requirement_briefs: {
    id: "需求简报 ID（UUID）",
    conversation_id: "所属对话 ID",
    product_id: "所属产品项目 ID",
    user_id: "所属用户 ID",
    message_id: "对应的需求确认消息 ID",
    status:
      "状态：clarifying=澄清中，awaiting_confirmation=待确认，confirmed=已确认，cancelled=已取消",
    version: "版本号（每次修改递增）",
    summary: "需求摘要",
    hardware_requirement: "硬件范围需求（供硬件设计卡片作为需求输入）",
    software_requirement: "软件范围需求（供对话里的软件任务作为输入）",
    pwm_brightness_memory: "直接 PWM 恢复上次亮度需求（required / not_required，旧简报为空）",
    pin_plan_json: "当前简报版本的产品引脚分配表（JSON，未分配时为空）",
    voice_mode:
      "语音需求连接形态（软件生成分支的结构化依据）：offline=离线语音，online=在线语音，hybrid=离在线混合，not_voice=不涉及语音",
    goals_json: "目标列表（JSON 字符串数组）",
    constraints_json: "约束列表（JSON 字符串数组）",
    assumptions_json: "假设列表（JSON 字符串数组）",
    questions_json: "待确认问题列表（JSON，含问题、选项与推荐项）",
    plan_json: "执行计划步骤（JSON 字符串数组）",
    deliverables_json: "交付物列表（JSON 字符串数组）",
    acceptance_json: "验收标准列表（JSON 字符串数组）",
    task_name: "确认后生成的任务名称",
    task_description: "确认后生成的任务描述",
    user_message: "用户原始需求消息",
    confirmed_at: "确认时间（NULL 表示未确认）",
    task_id: "关联的编程任务 ID",
    execution_status:
      "执行状态：running=运行中，completed=已完成，failed=失败，timeout=超时",
    recommendations_json: "平台推荐配置（JSON 数组）",
    gaps_json: "平台能力缺口（JSON 数组）",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  requirement_brief_events: {
    id: "事件 ID",
    brief_id: "所属需求简报 ID",
    conversation_id: "所属对话 ID",
    user_id: "操作用户 ID",
    event_type: "事件类型，如 created/updated/status_changed/execution_*/backfilled",
    version: "事件发生时的需求简报版本号",
    actor: "操作方：user=用户，system=系统",
    payload_json: "事件附加数据（JSON）",
    created_at: "创建时间",
  },
  software_knowledge: {
    id: "知识条目 ID",
    slug: "英文标识（唯一）",
    title: "标题",
    category: "分类，如 architecture/security/quality/integration/operations/embedded",
    tags: "标签（英文逗号分隔）",
    content: "知识内容（Markdown）",
    enabled: "是否启用：1=启用，0=停用",
    sort_order: "排序值，越小越靠前",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  software_skills: {
    id: "技能 ID",
    slug: "英文标识（唯一）",
    name: "技能名称",
    description: "技能说明",
    tags: "标签（英文逗号分隔）",
    steps_json: "执行步骤（JSON 字符串数组）",
    checklist_json: "检查清单（JSON 字符串数组）",
    enabled: "是否启用：1=启用，0=停用",
    sort_order: "排序值，越小越靠前",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  tool_call_audits: {
    id: "审计记录 ID",
    user_id: "调用用户 ID（未登录时为 NULL）",
    conversation_id: "关联对话 ID",
    tool_name: "工具名称",
    permission: "权限级别：read=只读，write=写入，dangerous=危险",
    args_json: "调用参数（JSON，已脱敏并截断）",
    result_preview: "结果预览（最多 1000 字符）",
    status: "调用结果：success=成功，error=失败，denied=被拒绝",
    error: "错误信息",
    duration_ms: "调用耗时（毫秒）",
    created_at: "创建时间",
  },
  eda_projects: {
    id: "导入工程 ID",
    user_id: "所属用户 ID",
    device_id: "来源设备 ID",
    product_id: "关联的产品项目 ID",
    auto_apply: "是否自动应用 AI 修改：1=是，0=否",
    path_hash: "本地工程路径的 SHA-256 哈希，用于同设备内去重",
    name: "工程名称",
    kicad_version: "KiCad 版本",
    sheet_count: "图纸数量",
    component_count: "元件数量",
    net_count: "网络数量",
    projection_json: "工程投影快照（图纸/元件/网络/BOM 等 JSON）",
    last_opened_at: "最近打开时间",
    created_at: "创建时间",
  },
  eda_grants: {
    id: "授权记录 ID",
    project_id: "EDA 工程 ID",
    user_id: "被授权用户 ID",
    scope: "授权范围：meta=元数据，projection=投影快照，files=工程文件，write=写入",
    created_at: "创建时间",
  },
  eda_devices: {
    id: "设备 ID",
    user_id: "所属用户 ID",
    name: "设备名称",
    platform: "客户端平台",
    kicad_version: "KiCad 版本",
    connector_version: "EDA 连接器版本",
    token_hash: "设备访问令牌哈希",
    status: "状态：active=已启用，revoked=已吊销",
    last_seen_at: "最近在线时间",
    created_at: "创建时间",
  },
  eda_pairings: {
    id: "配对记录 ID",
    user_id: "发起配对的用户 ID",
    device_name: "设备名称（客户端上报）",
    code_hash: "配对码哈希",
    expires_at: "配对码过期时间",
    used_at: "使用时间（NULL 表示未使用）",
    created_at: "创建时间",
  },
  eda_chat_messages: {
    id: "消息 ID",
    project_id: "所属 EDA 工程 ID",
    user_id: "所属用户 ID",
    role: "消息角色：human=用户，ai=助手",
    content: "消息内容",
    created_at: "创建时间",
  },
  eda_plans: {
    id: "修改计划 ID",
    project_id: "所属 EDA 工程 ID",
    user_id: "发起用户 ID",
    channel: "修改通道：schematic=原理图，pcb=PCB",
    ops_json: "待执行的编辑操作列表（JSON）",
    diff_json: "变更预览（JSON，含逐项 diff）",
    revision: "计划生成时的工程快照哈希，应用前用于校验工程是否已变化",
    status: "状态：proposed=待确认，applied=已应用，rejected=已拒绝，failed=执行失败",
    backup_id: "执行前备份 ID",
    result_json: "执行结果（JSON，含备份与告警信息）",
    created_at: "创建时间",
    applied_at: "应用时间（NULL 表示未应用）",
    expires_at: "计划过期时间（创建后 15 分钟）",
  },
  eda_chat_usage: {
    id: "用量记录 ID",
    project_id: "所属 EDA 工程 ID",
    user_id: "调用用户 ID",
    model: "使用的模型名称",
    input_tokens: "输入 Token 数",
    output_tokens: "输出 Token 数",
    total_tokens: "总 Token 数",
    duration_ms: "调用耗时（毫秒）",
    created_at: "创建时间",
  },
  chat_usage: {
    id: "用量记录 ID",
    user_id: "调用用户 ID",
    conversation_id: "所属对话 ID",
    model: "使用的模型名称",
    kind: "调用类型：reply=对话回复，brief=需求简报，classify=任务分类，intent=硬件意图识别",
    input_tokens: "输入 Token 数",
    output_tokens: "输出 Token 数",
    total_tokens: "总 Token 数",
    duration_ms: "调用耗时（毫秒）",
    created_at: "创建时间",
  },
  eda_settings: {
    id: "配置 ID（固定为 1）",
    daily_chat_limit: "每个用户每日 EDA 对话次数上限，0 表示不限制",
    updated_at: "更新时间",
  },
};

const TABLE_COMMENTS: Record<string, string> = {
  users: "用户账号表",
  sms_verification_codes: "短信验证码表",
  conversations: "对话会话表",
  messages: "对话消息表",
  chat_attachments: "对话附件表（图片/文件的落盘元数据）",
  feedback: "消息反馈表",
  tasks: "AI 编程任务表",
  hardware_projects: "硬件设计项目表",
  hardware_designs: "硬件设计版本表（KiCad 工程 + 指标 + 产物地址）",
  hardware_artifacts: "硬件设计产物表（KiCad 工程/Gerber/图纸/网表）",
  hardware_generation_jobs: "硬件对话生成任务表（KiCad 异步生成任务）",
  hardware_job_logs: "硬件生成过程日志表（按任务增量轮询）",
  hardware_generation_logs: "硬件 AI 生成用量记录表",
  hardware_settings: "硬件设计运行配置表",
  docs_settings: "文档站 MCP 接入配置表",
  model_scope_defaults: "模型用途默认配置表（对话/硬件/工程问答）",
  embedding_settings: "向量检索配置表（历史能力，默认关闭）",
  recommended_questions: "软件设计对话推荐问题表",
  platform_settings: "平台基础配置表",
  model_settings: "对话模型配置表（旧版单模型配置）",
  sms_settings: "短信服务配置表",
  software_generation_settings: "软件固件（产品版本 JSON）运行配置表",
  software_artifacts: "软件固件产物表（产品版本 JSON 等可下载文件）",
  executor_backends: "执行后端注册表（Software Factory）",
  sf_bindings: "cloudAgent 用户与 SF 工作区/密钥绑定表",
  sf_task_links: "本地任务与 SF issue/run/workflow 映射表",
  model_configs: "多模型配置表",
  model_configs_meta: "多模型配置迁移标记表",
  user_model_preferences: "用户自选模型表（对话/硬件设计/工程问答）",
  interaction_logs: "SF 交互日志表",
  version_updates: "平台版本更新信息表",
  version_update_acks: "用户版本更新提醒已读记录表",
  products: "产品项目表（软件+硬件统一项目）",
  product_images: "产品图片表（封面图 / 产品图，文件存于 data/product-images）",
  product_cover_presets: "产品封面预设表（内置/自定义封面，新产品的随机默认封面，文件存于 data/product-covers）",
  product_template_media: "产品模板图片表（封面图 / 样例图上传，文件存于 data/product-template-images）",
  product_templates: "产品模板表（首页产品模板）",
  product_templates_meta: "产品模板初始化标记表",
  product_template_versions: "产品模板版本快照表",
  product_template_events: "产品模板使用/成功事件表",
  firmware_templates: "固件模板及发布状态",
  firmware_template_versions: "固件模板版本与验证记录",
  requirement_briefs: "需求澄清简报表",
  requirement_brief_events: "需求简报变更事件表",
  software_knowledge: "软件设计知识库表",
  software_skills: "软件设计技能表",
  tool_call_audits: "工具调用审计表",
  eda_projects: "导入的 KiCad EDA 工程表",
  eda_grants: "EDA 工程访问授权表",
  eda_devices: "KiCad 连接设备表",
  eda_pairings: "设备配对码表",
  eda_chat_messages: "EDA 工程对话消息表",
  eda_plans: "EDA 可回滚修改计划表",
  eda_chat_usage: "EDA 对话 Token 用量记录表",
  chat_usage: "对话 Token 用量记录表",
  eda_settings: "EDA 助手运行配置表",
};

interface ColumnInfoRow {
  COLUMN_NAME: string;
  COLUMN_TYPE: string;
  IS_NULLABLE: "YES" | "NO";
  COLUMN_DEFAULT: string | null;
  EXTRA: string;
  CHARACTER_SET_NAME: string | null;
  COLLATION_NAME: string | null;
  COLUMN_COMMENT: string;
}

function quoteSqlString(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
}

function buildColumnDefinition(column: ColumnInfoRow, comment: string): string {
  const numericType =
    /^(tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|float|double|real|bit|year)\b/i;
  const extra = column.EXTRA.toLowerCase();
  const parts = [column.COLUMN_TYPE];

  if (column.CHARACTER_SET_NAME) {
    parts.push(`CHARACTER SET ${column.CHARACTER_SET_NAME}`);
  }
  if (column.COLLATION_NAME) {
    parts.push(`COLLATE ${column.COLLATION_NAME}`);
  }

  parts.push(column.IS_NULLABLE === "NO" ? "NOT NULL" : "NULL");

  if (column.COLUMN_DEFAULT !== null) {
    const defaultUpper = column.COLUMN_DEFAULT.trim().toUpperCase();
    const defaultIsExpression =
      extra.includes("default_generated") ||
      /^CURRENT_TIMESTAMP(\(\d*\))?$/.test(defaultUpper) ||
      defaultUpper === "NOW()";
    if (defaultIsExpression || numericType.test(column.COLUMN_TYPE)) {
      parts.push(`DEFAULT ${column.COLUMN_DEFAULT}`);
    } else {
      parts.push(`DEFAULT ${quoteSqlString(column.COLUMN_DEFAULT)}`);
    }
  }

  if (extra.includes("auto_increment")) {
    parts.push("AUTO_INCREMENT");
  }
  if (extra.includes("on update current_timestamp")) {
    parts.push("ON UPDATE CURRENT_TIMESTAMP");
  }

  parts.push(`COMMENT ${quoteSqlString(comment)}`);
  return parts.join(" ");
}

/**
 * interaction_logs.channel 枚举收敛到 ENUM('sf')。
 *
 * 为什么不能直接写成 MIGRATIONS 里的一句 ALTER：`MODIFY COLUMN` 在 MySQL 5.7 上会
 * 整表重建，这张表 2 万行 / 280MB 实测要 4 分钟，期间 interaction_logs 的写入全部
 * 排队等 metadata lock，服务启动也会被拖住。当前列类型已经是 ENUM('sf') 时必须跳过。
 */
async function migrateInteractionLogChannel(conn: mysql.PoolConnection): Promise<void> {
  try {
    const [rows] = await conn.execute(
      `SELECT COLUMN_TYPE
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'interaction_logs' AND COLUMN_NAME = 'channel'`
    );
    const current = (rows as Array<{ COLUMN_TYPE: string }>)[0]?.COLUMN_TYPE || "";
    if (current.toLowerCase() === "enum('sf')") return;
    await conn.query(
      `ALTER TABLE interaction_logs MODIFY COLUMN channel ENUM('sf') NOT NULL COMMENT '交互渠道：sf=Software Factory'`
    );
  } catch (err: any) {
    console.warn("[DB] interaction_logs.channel 枚举收敛失败：", err?.message || err);
  }
}

/**
 * 早期版本只在会话标题 / 类型变更时才会触发 updated_at 的 ON UPDATE，
 * 新增消息后会话的更新时间并不会变化。启动时用最后一条消息的时间把
 * 存量会话的 updated_at 补正（只增不减，避免覆盖后续的会话级更新）。
 */
async function backfillConversationUpdatedAt(conn: mysql.PoolConnection): Promise<void> {
  try {
    await conn.query(
      `UPDATE conversations c
         JOIN (
           SELECT conversation_id, MAX(created_at) AS last_message_at
             FROM messages
            GROUP BY conversation_id
         ) lm ON lm.conversation_id = c.id
          SET c.updated_at = lm.last_message_at
        WHERE lm.last_message_at > c.updated_at`
    );
  } catch (err: any) {
    console.warn("[DB] 会话更新时间回填失败:", err?.message || err);
  }
}

async function applyColumnComments(conn: mysql.PoolConnection): Promise<void> {
  for (const [table, comments] of Object.entries(COLUMN_COMMENTS)) {
    if (!/^[A-Za-z0-9_]+$/.test(table)) continue;

    const [rows] = await conn.execute(
      `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA,
              CHARACTER_SET_NAME, COLLATION_NAME, COLUMN_COMMENT
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [table]
    );
    const columns = new Map(
      (rows as ColumnInfoRow[]).map((row) => [row.COLUMN_NAME, row])
    );

    for (const [columnName, comment] of Object.entries(comments)) {
      if (!/^[A-Za-z0-9_]+$/.test(columnName)) continue;
      const column = columns.get(columnName);
      if (!column || column.COLUMN_COMMENT === comment) continue;
      try {
        await conn.query(
          `ALTER TABLE \`${table}\` MODIFY COLUMN \`${columnName}\` ${buildColumnDefinition(column, comment)}`
        );
      } catch {
        // 忽略单列注释失败，避免影响服务启动
      }
    }
  }
}

async function applyTableComments(conn: mysql.PoolConnection): Promise<void> {
  for (const [table, comment] of Object.entries(TABLE_COMMENTS)) {
    if (!/^[A-Za-z0-9_]+$/.test(table)) continue;
    try {
      const [rows] = await conn.execute(
        `SELECT TABLE_COMMENT
           FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
        [table]
      );
      const current = (rows as Array<{ TABLE_COMMENT: string }>)[0];
      if (!current || current.TABLE_COMMENT === comment) continue;
      await conn.query(
        `ALTER TABLE \`${table}\` COMMENT = ${quoteSqlString(comment)}`
      );
    } catch {
      // 忽略单表注释失败，避免影响服务启动
    }
  }
}

/**
 * 同步字段说明与表说明。
 *
 * initMySQL 内已经执行过一次，但 EDA 等表是在服务启动阶段才按需创建的，
 * 因此服务启动完成建表后需要再调用一次，保证这些表也有完整注释。
 */
export async function syncDatabaseComments(): Promise<void> {
  if (!_pool) return;
  const conn = await _pool.getConnection();
  try {
    await applyColumnComments(conn);
    await applyTableComments(conn);
  } finally {
    conn.release();
  }
}

export async function initMySQL(cfg: MySQLConfig): Promise<mysql.Pool> {
  if (_pool) return _pool;

  const tryConnect = async (withDb: boolean) => {
    const pool = mysql.createPool({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password: cfg.password,
      ...(withDb ? { database: cfg.database } : {}),
      timezone: "+08:00",
      dateStrings: true,
      waitForConnections: true,
      connectionLimit: 1,
      queueLimit: 0,
    });
    try {
      const conn = await pool.getConnection();
      conn.release();
      return pool;
    } catch (err: any) {
      await pool.end();
      throw err;
    }
  };

  let ensurePool: mysql.Pool | null = null;
  try {
    ensurePool = await tryConnect(true);
  } catch (err: any) {
    if (err.code === "ER_BAD_DB_ERROR") {
      const bootPool = await tryConnect(false);
      try {
        await bootPool.query(
          `CREATE DATABASE IF NOT EXISTS \`${cfg.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
        );
      } finally {
        await bootPool.end();
      }
      ensurePool = await tryConnect(true);
    } else {
      throw err;
    }
  }

  if (ensurePool) await ensurePool.end();

  _pool = mysql.createPool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    timezone: "+08:00",
    dateStrings: true,
    waitForConnections: true,
    connectionLimit: cfg.connectionLimit,
    queueLimit: 0,
  });

  const conn = await _pool.getConnection();
  try {
    await conn.query("SET time_zone = '+08:00'");

    const statements = SCHEMA
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    for (const stmt of [...statements, ...firmwareTemplateSchema]) {
      await conn.query(stmt);
    }
    for (const stmt of MIGRATIONS) {
      try {
        await conn.query(stmt);
      } catch {
        // 忽略迁移错误（列/索引/外键可能已存在）
      }
    }
    await migrateInteractionLogChannel(conn);
    await backfillConversationUpdatedAt(conn);
    await applyColumnComments(conn);
    await applyTableComments(conn);
  } finally {
    conn.release();
  }

  return _pool;
}

export function getPool(): mysql.Pool {
  if (!_pool) throw new Error("MySQL 未初始化，请先调用 initMySQL");
  return _pool;
}

export async function getPoolStatus(): Promise<boolean> {
  if (!_pool) return false;
  try {
    const conn = await _pool.getConnection();
    await conn.ping();
    conn.release();
    return true;
  } catch {
    return false;
  }
}

export async function closeMySQL(): Promise<void> {
  if (_pool) {
    await _pool.end();
    _pool = null;
  }
}
