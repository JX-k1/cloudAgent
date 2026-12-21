import { http } from "./client";
import type {
  Product,
  ProductBriefGroups,
  ProductDetail,
  ProductFirmwareArtifact,
  ProductImage,
  ProductImageUploadInput,
  ProductOverview,
  ProductSummary,
} from "@/types";

export interface ProductInput {
  name?: string;
  brief?: string | null;
  status?: "active" | "archived";
  templateId?: number | null;
}

export async function listProducts(): Promise<ProductSummary[]> {
  const { data } = await http.get<ProductSummary[]>("/products");
  return data;
}

export interface ProductPageResult {
  items: ProductSummary[];
  total: number;
  page: number;
  pageSize: number;
  counts: { active: number; archived: number };
}

export interface LastProductChat { id: number; name: string; conversationId: number }

export async function getLastProductChat(): Promise<LastProductChat | null> {
  const { data } = await http.get<LastProductChat | null>("/products/last-chat");
  return data;
}

export interface ProductPageQuery {
  page?: number;
  pageSize?: number;
  keyword?: string;
  status?: "active" | "archived" | "all";
}

export async function listProductPage(query: ProductPageQuery = {}): Promise<ProductPageResult> {
  const { data } = await http.get<ProductPageResult>("/products/page", { params: query });
  return data;
}

export async function restoreProduct(productId: number): Promise<void> {
  await http.post(`/products/${productId}/restore`);
}

export async function deleteProduct(productId: number): Promise<void> {
  await http.delete(`/products/${productId}/permanent`);
}

export async function createProduct(input: ProductInput): Promise<Product> {
  const { data } = await http.post<Product>("/products", input);
  return data;
}

export async function getProduct(productId: number): Promise<ProductDetail> {
  const { data } = await http.get<ProductDetail>(`/products/${productId}`);
  return data;
}

/** 产品页首屏聚合：产品 + 简报分组 + 成果预览 + EDA 工程 */
export async function getProductOverview(productId: number): Promise<ProductOverview> {
  const { data } = await http.get<ProductOverview>(`/products/${productId}/overview`);
  return data;
}

/**
 * 平台（SF）交付产物：需要外部平台往返，所以从详情接口拆出来按需拉。
 * `refresh` 为真时跳过服务端 60s 缓存。
 */
export async function getProductSfArtifacts(
  productId: number,
  options: { refresh?: boolean } = {},
): Promise<{ artifacts: ProductFirmwareArtifact[]; failed: boolean }> {
  const { data } = await http.get<{
    artifacts: ProductFirmwareArtifact[];
    failed?: boolean;
  }>(
    `/products/${productId}/sf-artifacts`,
    { params: options.refresh ? { refresh: "1" } : undefined },
  );
  return { artifacts: data.artifacts ?? [], failed: data.failed === true };
}

/** 产品的需求简报分组：主需求 / 变更 / 待确认 / 历史 */
export async function getProductBriefs(productId: number): Promise<ProductBriefGroups> {
  const { data } = await http.get<ProductBriefGroups>(`/products/${productId}/briefs`);
  return data;
}

/** 指定主需求简报；传 null 恢复默认（最早确认的一份） */
export async function setProductPrimaryBrief(
  productId: number,
  briefId: string | null,
): Promise<void> {
  await http.post(`/products/${productId}/primary-brief`, { briefId });
}

export async function updateProduct(
  productId: number,
  input: ProductInput,
): Promise<Product> {
  const { data } = await http.put<Product>(`/products/${productId}`, input);
  return data;
}

export async function archiveProduct(productId: number): Promise<void> {
  await http.delete(`/products/${productId}`);
}

export async function listProductImages(productId: number): Promise<ProductImage[]> {
  const { data } = await http.get<{ images: ProductImage[] }>(
    `/products/${productId}/images`,
  );
  return data.images;
}

/** 上传封面图或产品图（前端压缩后的 data URL） */
export async function uploadProductImage(
  productId: number,
  input: ProductImageUploadInput,
): Promise<{ image: ProductImage; images: ProductImage[] }> {
  const { data } = await http.post<{ image: ProductImage; images: ProductImage[] }>(
    `/products/${productId}/images`,
    input,
  );
  return data;
}

export async function updateProductImageCaption(
  productId: number,
  imageId: number,
  caption: string | null,
): Promise<ProductImage[]> {
  const { data } = await http.patch<{ images: ProductImage[] }>(
    `/products/${productId}/images/${imageId}`,
    { caption },
  );
  return data.images;
}

export async function deleteProductImage(
  productId: number,
  imageId: number,
): Promise<ProductImage[]> {
  const { data } = await http.delete<{ images: ProductImage[] }>(
    `/products/${productId}/images/${imageId}`,
  );
  return data.images;
}
