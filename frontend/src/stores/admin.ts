import { defineStore } from "pinia";
import { ref } from "vue";
import { adminApi, type Site } from "@/api/admin";

export const useAdminStore = defineStore("admin", () => {
  const sites = ref<Site[]>([]);
  const selectedSiteId = ref<number | null>(null);

  async function loadSites() {
    const data = await adminApi.sites(1, 100);
    sites.value = data.list;
  }

  return { sites, selectedSiteId, loadSites };
});
