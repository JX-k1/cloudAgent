import { getProduct } from "../../db/products";
import { buildCapabilityCatalog, type CapabilityCatalogContext } from "./capabilityCatalog";

export async function loadChatContext(userId: number, productId: number | null, message: string) {
  let productContext: string | undefined;
  if (productId) {
    const product = await getProduct(userId, productId);
    if (product) {
      const brief = (product.brief || "").slice(0, 2000);
      // 带上产品范围：需求简报据此决定 hardwareRequirement 写不写、写多细，
      // 只软件的产品不该产出硬件需求，硬件产品也不该把固件/网页写进板级需求。
      const scopeLabel =
        product.product_scope === "software"
          ? "仅软件（不做电路/PCB）"
          : "软硬件（含电路/PCB，硬件部分单独写入 hardwareRequirement）";
      productContext = [
        "[产品项目上下文]",
        `产品名称：${product.name}`,
        `产品范围：${scopeLabel}`,
        product.reference_mode === "kicad_project"
          ? "参考模式：本地 KiCad 参考工程"
          : "",
        `产品简报：${brief || "暂无"}`,
      ]
        .filter(Boolean)
        .join("\n");
    }
  }

  // 能力目录只注入「已收录 KiCad 器件 + 产品模板 + 固件已支持模组」；
  // 芯片/云服务等能力知识由文档站（MCP）提供，后台不再配置。
  let capabilityCatalog: CapabilityCatalogContext | null = null;
  try {
    // 只发附件、没有文字时不需要能力目录（不会进入需求简报链路）
    if (message.trim()) {
      capabilityCatalog = await buildCapabilityCatalog({
        message,
        productContext,
      });
    }
  } catch {
    // 能力目录失败不阻塞对话
  }

  return { productContext, capabilityCatalog };
}
