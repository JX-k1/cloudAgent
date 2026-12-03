// 分页参数归一化（纯函数，便于单测）。
// 后台列表接口用它把 page/pageSize 夹到合理范围，避免 offset 过大或一次拉太多。

export interface PagingInput {
  page?: unknown;
  pageSize?: unknown;
}

export interface Paging {
  page: number;
  pageSize: number;
  offset: number;
}

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

export function normalizePaging(input: PagingInput = {}): Paging {
  const rawPage = Math.trunc(Number(input.page));
  const rawSize = Math.trunc(Number(input.pageSize));

  const pageSize = Number.isFinite(rawSize)
    ? Math.min(MAX_PAGE_SIZE, Math.max(1, rawSize))
    : DEFAULT_PAGE_SIZE;
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  return { page, pageSize, offset: (page - 1) * pageSize };
}
