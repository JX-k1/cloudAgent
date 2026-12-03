import { defineStore } from "pinia";
import { ref } from "vue";
import { THEME_KEY } from "@/config";

function currentIsDark(): boolean {
  return document.documentElement.getAttribute("data-theme") === "dark";
}

export const useThemeStore = defineStore("theme", () => {
  const isDark = ref(currentIsDark());

  function apply(dark: boolean) {
    isDark.value = dark;
    const html = document.documentElement;
    if (dark) {
      html.setAttribute("data-theme", "dark");
      html.classList.add("dark");
      localStorage.setItem(THEME_KEY, "dark");
    } else {
      html.removeAttribute("data-theme");
      html.classList.remove("dark");
      localStorage.setItem(THEME_KEY, "light");
    }
  }

  function toggle() {
    apply(!isDark.value);
  }

  return { isDark, apply, toggle };
});
