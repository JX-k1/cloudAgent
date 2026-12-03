<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useVersionStore } from "@/stores/version";
import { renderMarkdown } from "@/utils/markdown";

const version = useVersionStore();
const closeBtn = ref<HTMLButtonElement | null>(null);
const titleId = "version-update-title";

const html = computed(() => renderMarkdown(version.current?.content || ""));
const publishedText = computed(() => {
  const value = version.current?.published_at;
  return value ? value.slice(0, 16).replace(/-/g, ".") : "";
});

let previousOverflow = "";

function onKeydown(event: KeyboardEvent) {
  if (event.key !== "Escape" || !version.dialogVisible) return;
  event.preventDefault();
  version.close();
}

watch(
  () => version.dialogVisible,
  async (visible) => {
    if (visible) {
      previousOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      await nextTick();
      closeBtn.value?.focus({ preventScroll: true });
    } else {
      document.body.style.overflow = previousOverflow;
    }
  },
);

onMounted(() => document.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => {
  document.removeEventListener("keydown", onKeydown);
  document.body.style.overflow = previousOverflow;
});
</script>

<template>
  <Teleport to="body">
    <Transition name="vu-fade">
      <div v-if="version.dialogVisible" class="vu-overlay" @click.self="version.close()">
        <section class="vu-card" role="dialog" aria-modal="true" :aria-labelledby="titleId">
          <div class="vu-top">
            <div class="vu-meta">
              <span v-if="version.current" class="vu-version">{{ version.versionLabel }}</span>
              <span v-if="publishedText" class="vu-date">发布于 {{ publishedText }}</span>
            </div>
            <button
              ref="closeBtn"
              class="vu-close"
              type="button"
              aria-label="关闭版本更新"
              @click="version.close()"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12"></path>
              </svg>
            </button>
          </div>

          <div v-if="version.current" class="vu-body">
            <p class="vu-kicker">版本更新</p>
            <h2 :id="titleId" class="vu-title">{{ version.current.title }}</h2>
            <div class="vu-markdown" v-html="html"></div>
          </div>
          <div v-else class="vu-body vu-empty">
            <p class="vu-kicker">版本更新</p>
            <h2 :id="titleId" class="vu-title">暂无版本更新信息</h2>
            <p>管理员发布新版本后，会在这里展示重要更新内容。</p>
          </div>

          <footer class="vu-footer">
            <!-- <span class="vu-hint">每个版本仅提醒一次</span> -->
            <button class="vu-primary" type="button" @click="version.close()">
              {{ version.current ? "我知道了" : "关闭" }}
            </button>
          </footer>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.vu-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(15, 23, 42, 0.45);
  backdrop-filter: blur(5px);
}

.vu-card {
  display: flex;
  flex-direction: column;
  width: min(580px, 100%);
  max-height: min(82vh, 760px);
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 20px;
  background: var(--bg);
  box-shadow: 0 30px 90px rgba(15, 23, 42, 0.26);
}

[data-theme="dark"] .vu-card {
  background: var(--bg-secondary);
  box-shadow: 0 30px 90px rgba(0, 0, 0, 0.55);
}

.vu-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 22px 0;
}

.vu-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.vu-version {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border: 1px solid rgba(79, 70, 229, 0.16);
  border-radius: 999px;
  background: var(--accent-light);
  color: var(--accent);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.01em;
  white-space: nowrap;
}

[data-theme="dark"] .vu-version {
  border-color: rgba(129, 140, 248, 0.22);
}

.vu-date {
  overflow: hidden;
  color: var(--text-muted);
  font-size: 11.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vu-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.vu-close:hover {
  background: var(--bg-tertiary);
  color: var(--text);
}

.vu-close:focus-visible,
.vu-primary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.vu-close svg {
  width: 16px;
  height: 16px;
}

.vu-body {
  overflow-y: auto;
  padding: 18px 30px 26px;
}

.vu-kicker {
  margin: 0 0 7px;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.09em;
  text-transform: uppercase;
}

.vu-title {
  margin: 0 0 18px;
  color: var(--text);
  font-size: 22px;
  font-weight: 650;
  letter-spacing: -0.015em;
  line-height: 1.35;
}

.vu-markdown {
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.8;
  word-break: break-word;
}

.vu-markdown :deep(p) {
  margin: 0 0 10px;
}

.vu-markdown :deep(p:last-child) {
  margin-bottom: 0;
}

.vu-markdown :deep(ul),
.vu-markdown :deep(ol) {
  margin: 4px 0 12px;
  padding-left: 20px;
}

.vu-markdown :deep(li) {
  margin: 4px 0;
}

.vu-markdown :deep(li::marker) {
  color: var(--text-muted);
}

.vu-markdown :deep(strong) {
  color: var(--text);
  font-weight: 600;
}

.vu-markdown :deep(a) {
  color: var(--accent);
  text-underline-offset: 2px;
}

.vu-markdown :deep(code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-tertiary);
  font-family: "SF Mono", "Cascadia Code", Consolas, monospace;
  font-size: 12.5px;
}

.vu-markdown :deep(h1),
.vu-markdown :deep(h2),
.vu-markdown :deep(h3) {
  margin: 18px 0 8px;
  color: var(--text);
  font-size: 15px;
  font-weight: 650;
}

.vu-empty p {
  margin: 0;
  color: var(--text-muted);
  font-size: 13.5px;
}

.vu-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 16px;
  padding: 14px 24px;
  border-top: 1px solid var(--border);
}

.vu-hint {
  color: var(--text-muted);
  font-size: 11.5px;
}

.vu-primary {
  flex-shrink: 0;
  padding: 9px 20px;
  border: 0;
  border-radius: 10px;
  background: var(--text);
  color: var(--bg);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.15s ease;
}

.vu-primary:hover {
  opacity: 0.85;
}

.vu-fade-enter-active,
.vu-fade-leave-active {
  transition: opacity 0.18s ease;
}

.vu-fade-enter-from,
.vu-fade-leave-to {
  opacity: 0;
}

.vu-fade-enter-active .vu-card {
  transition: transform 0.18s ease;
}

.vu-fade-enter-from .vu-card {
  transform: translateY(8px) scale(0.985);
}

@media (max-width: 640px) {
  .vu-overlay {
    padding: 14px;
  }

  .vu-card {
    max-height: 88vh;
  }

  .vu-top {
    padding: 14px 18px 0;
  }

  .vu-body {
    padding: 16px 20px 22px;
  }

  .vu-title {
    font-size: 20px;
  }

  .vu-footer {
    padding: 12px 18px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .vu-fade-enter-active,
  .vu-fade-leave-active,
  .vu-fade-enter-active .vu-card,
  .vu-close,
  .vu-primary {
    transition: none;
  }
}
</style>
