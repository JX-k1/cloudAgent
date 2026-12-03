import { ElMessageBox } from "element-plus/es/components/message-box/index.mjs";
import "element-plus/theme-chalk/base.css";
import "element-plus/theme-chalk/el-button.css";
import "element-plus/theme-chalk/el-icon.css";
import "element-plus/theme-chalk/el-message-box.css";
import "element-plus/theme-chalk/el-overlay.css";
import "element-plus/theme-chalk/dark/css-vars.css";
import "@/styles/element-dark-overrides.css";

export interface ConfirmOptions {
  title?: string;
  confirmText?: string;
  cancelText?: string;
  type?: "success" | "warning" | "info" | "error";
}

export async function confirmAction(
  message: string,
  options: ConfirmOptions = {},
): Promise<boolean> {
  try {
    await ElMessageBox.confirm(message, options.title || "确认操作", {
      confirmButtonText: options.confirmText || "确定",
      cancelButtonText: options.cancelText || "取消",
      type: options.type || "warning",
      customClass: "hw-confirm-dialog",
      autofocus: false,
      closeOnClickModal: false,
      closeOnPressEscape: true,
    });
    return true;
  } catch {
    return false;
  }
}
