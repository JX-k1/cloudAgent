<script setup lang="ts">
import { computed } from "vue";
import type { FirmwareTemplateOption } from "@/api/productTemplates";
import { templateHardwareSpec, withFirmwareTemplate } from "@/utils/productTemplate";

const props = defineProps<{ options: FirmwareTemplateOption[] }>();
const specText = defineModel<string>({ required: true });
const spec = computed(() => templateHardwareSpec(specText.value));
const id = computed(() => String(spec.value?.firmwareTemplate ?? ""));
const selected = computed(() => props.options.find((item) => item.id === id.value));

function select(value: string) {
  if (!spec.value) return;
  const next = withFirmwareTemplate(spec.value, value);
  specText.value = Object.keys(next).length ? JSON.stringify(next, null, 2) : "";
}
</script>

<template>
  <el-form-item label="固件模板">
    <el-select
      :model-value="selected?.id ?? (id ? undefined : '')"
      :placeholder="id ? '原关联不在已发布列表中' : '请选择固件模板'"
      :empty-values="[null, undefined]"
      :disabled="!spec"
      style="max-width: 300px"
      @change="select"
    >
      <el-option value="" label="不关联" />
      <el-option v-for="item in options" :key="item.id" :value="item.id" :label="item.label" />
    </el-select>
    <div class="firmware-hint">
      <template v-if="!spec">请先修正高级设置中的硬件 spec JSON。</template>
      <template v-else-if="selected">{{ selected.wiring }}</template>
      <template v-else-if="id">原关联已保留。可选择已发布的固件模板，或选择“不关联”解除关联。</template>
      <template v-else-if="!options.length">暂无可选版本，请先在“固件模板”中发布。</template>
      <template v-else>根据产品需求和模组能力分配引脚。</template>
    </div>
  </el-form-item>
</template>

<style scoped>
.firmware-hint {
  width: 100%;
  margin-top: 4px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}
</style>
