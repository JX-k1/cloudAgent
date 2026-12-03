# 产品与模板封面图 / 产品图

产品支持上传 1 张封面图和多张产品图（图集），用于首页产品卡片、产品页头图和产品展示；产品模板同步支持上传封面图与样例图。

## 数据模型

- `product_images`：图片元数据（不存二进制）
  - `product_id` / `user_id`：归属校验
  - `role`：`cover`（封面，每产品 1 张）或 `gallery`（产品图，最多 8 张）
  - `media_key`：随机 32 位十六进制，作为图片访问地址
  - `mime` / `size_bytes` / `caption` / `sort_order`
  - 外键 `ON DELETE CASCADE`：产品删除时元数据自动清理
- 图片文件：`data/product-images/<media_key>.<png|jpg|webp>`
  - 可用 `PRODUCT_IMAGE_DIR` 覆盖目录
  - Docker 部署挂载 `product_images:/app/data/product-images`，见 `docker-compose.yml`
- 产品接口返回 `cover_url`（子查询取封面 `media_key`，相对地址），列表、分页、详情、后台产品列表都带这个字段。
- `product_template_media`：模板图片元数据（`media_key` / `mime` / `size_bytes`）
  - 文件目录：`data/product-template-images/`，可用 `PRODUCT_TEMPLATE_IMAGE_DIR` 覆盖
  - Docker 部署挂载 `product_template_images:/app/data/product-template-images`
  - 上传地址直接存进既有的 `product_templates.cover_url` 与 `gallery_json`（元素 `{url,caption}`），前台首页卡片/模板详情无需改动

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/products/media/:key` | 公开只读图片（`<img src>` 直连，`Cache-Control: immutable`） |
| GET | `/api/products/:id/images` | 当前产品的图片列表（需登录） |
| POST | `/api/products/:id/images` | 上传：`{ dataUrl, role: "cover"\|"gallery", caption? }` |
| PATCH | `/api/products/:id/images/:imageId` | 修改图片说明：`{ caption }` |
| DELETE | `/api/products/:id/images/:imageId` | 删除单张图片（同时删除文件） |

- 上传/删除/改说明前都会校验产品归属；归档产品返回 `409`，仅可查看。
- 更换封面会覆盖旧封面并清理旧文件。
- 永久删除产品或后台删除产品时，图片文件一并清理。

### 模板图片

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/product-templates/media/:key` | 公开只读模板图片（`<img src>` 直连，长期缓存） |
| POST | `/api/product-templates/media` | 管理员上传：`{ dataUrl }`，返回 `{ url }`，可直接写入 `coverUrl` / `gallery` |

- 上传入口在后台「产品模板 → 向导创建/编辑」的基本信息（封面）与高级步骤（样例图，最多 8 张）。
- 模板保存时只存 URL；未被任何模板或历史版本引用的上传文件，会在之后的上传/保存/启动时按 24 小时（启动时 7 天）宽限期清理。

## 限制与校验

- 前端只接受 PNG / JPEG / WebP，原图 ≤20MB；上传结果必须 ≤2MB。图片本身 ≤2MB 且最长边 ≤1600px 时原样上传，否则缩放/转 WebP 并逐步降质量与尺寸，直到 ≤2MB。
- 服务端按 data URL 解码并核对文件头（magic bytes），单图 ≤2MB；声明格式与真实内容不一致会拒绝。
- 产品图上限 8 张、模板样例图上限 8 张（后端与前端双重提示）。

## 前端入口

- `frontend/src/components/ProductImages.vue`：产品页「产品图片」面板，管理封面、产品图、说明与预览大图。
- `frontend/src/components/TemplateWizard.vue`：产品模板向导，封面图上传 + 样例图上传/说明/删除。
- `frontend/src/utils/imageUpload.ts`：上传前压缩与格式校验（产品图、模板图共用）。
- 首页产品卡片展示封面（`HomeView.vue` + `styles/home.css`），产品页头图与后台产品列表封面见 `ProductView.vue`、`admin/ProductsView.vue`；模板封面在 `admin/ProductTemplatesView.vue` 列表与首页模板卡片展示。

## 验证

- 单元测试：`tests/product-image-data.test.ts`（文件头识别、格式不一致、超限、说明归一化）、`tests/template-media.test.ts`（模板图片地址解析与去重）。
- 手工验证：产品页上传封面/产品图 → 首页卡片出现封面 → 归档后仅可查看 → 删除产品后图片地址返回 404；后台模板向导上传封面/样例图 → 保存草稿 → 模板列表与首页模板卡片显示封面。
