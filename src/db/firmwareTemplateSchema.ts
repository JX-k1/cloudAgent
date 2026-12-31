/** 首次安装和已有数据库共用。版本主键也是产品快照里引用的稳定标识。 */
export const firmwareTemplateSchema: string[] = [
  `CREATE TABLE IF NOT EXISTS firmware_templates (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    status ENUM('draft','published','disabled') NOT NULL DEFAULT 'draft',
    latest_version INT UNSIGNED NOT NULL DEFAULT 0,
    published_version INT UNSIGNED NULL,
    deleted_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_firmware_template_status (status, updated_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS firmware_template_versions (
    template_id INT UNSIGNED NOT NULL,
    version INT UNSIGNED NOT NULL,
    name VARCHAR(120) NOT NULL,
    description VARCHAR(500) NOT NULL,
    module_name VARCHAR(80) NOT NULL,
    summary_json JSON NOT NULL,
    editable_json JSON NOT NULL,
    doc_json JSON NOT NULL,
    images_json JSON NOT NULL,
    valid TINYINT(1) NOT NULL DEFAULT 0,
    ever_published TINYINT(1) NOT NULL DEFAULT 0,
    warnings_json JSON NOT NULL,
    errors_json JSON NOT NULL,
    build_status ENUM('untested','running','success','failed') NOT NULL DEFAULT 'untested',
    build_message VARCHAR(500) NOT NULL DEFAULT '',
    build_job_key CHAR(36) NULL,
    build_deadline DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (template_id, version),
    INDEX idx_firmware_build (template_id, build_status, build_deadline),
    CONSTRAINT fk_firmware_version_template FOREIGN KEY (template_id) REFERENCES firmware_templates(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];
