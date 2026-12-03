import { Router } from "express";
import { requireAdmin } from "../middleware";
import { omnihilProxy, fetchNodeIds } from "../services/omnihil";

const router = Router();

router.use(requireAdmin);

router.get("/nodes", async (req, res) => {
  const keyword = ((req.query.keyword as string) || "").toLowerCase();
  const siteId = req.query.siteId ? parseInt(req.query.siteId as string) : undefined;
  const nodeList = await fetchNodeIds(siteId);
  if (!nodeList.length) return res.json({ list: [], total: 0 });

  const results = await Promise.all(
    nodeList.map(async (n) => {
      try {
        const [healthRes, infoRes] = await Promise.all([
          omnihilProxy("GET", `nodes/${n.id}/health`, undefined, undefined, siteId),
          omnihilProxy("GET", `nodes/${n.id}/info`, undefined, undefined, siteId),
        ]);
        return {
          nodeId: n.id,
          name: infoRes.status === 200 ? infoRes.data.name : n.name || n.id,
          health: healthRes.status === 200 ? healthRes.data : { status: "unknown", lastHeartbeatAt: 0 },
          deviceCount: 0, taskCount: 0, workerCount: 0,
          os: infoRes.status === 200 ? infoRes.data.os : "",
          arch: infoRes.status === 200 ? infoRes.data.arch : "",
          version: infoRes.status === 200 ? infoRes.data.version : "",
        };
      } catch { return null; }
    })
  );

  const filtered = results.filter(Boolean).filter((r: any) => !keyword || r.name.toLowerCase().includes(keyword) || r.nodeId.toLowerCase().includes(keyword));
  res.json({ list: filtered, total: filtered.length });
});

const nodeProxy = (path: string) => async (req: any, res: any) => {
  try {
    const siteId = req.query.siteId ? parseInt(req.query.siteId as string) : undefined;
    const proxy = await omnihilProxy("GET", `nodes/${req.params.nodeId}/${path}`, undefined, undefined, siteId);
    res.status(proxy.status).json(proxy.data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
};

router.get("/nodes/:nodeId/info", nodeProxy("info"));
router.get("/nodes/:nodeId/health", nodeProxy("health"));
router.get("/nodes/:nodeId/state", nodeProxy("state"));
router.get("/nodes/:nodeId/inventory", nodeProxy("inventory"));
router.get("/nodes/:nodeId/resources", nodeProxy("resources"));
router.get("/nodes/:nodeId/docker/containers", nodeProxy("containers"));
router.get("/nodes/:nodeId/docker/images", nodeProxy("images"));

// ── Chat / AutoCode ──

router.post("/chat", async (req, res) => {
  try {
    const siteId = req.query.siteId ? parseInt(req.query.siteId as string) : undefined;
    const proxy = await omnihilProxy("POST", "chat", req.body, undefined, siteId);
    res.status(proxy.status).json(proxy.data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/chat", async (req, res) => {
  try {
    const siteId = req.query.siteId ? parseInt(req.query.siteId as string) : undefined;
    const qs = Object.entries(req.query).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
    const subPath = qs ? `chat?${qs}` : "chat";
    const proxy = await omnihilProxy("GET", subPath, undefined, undefined, siteId);
    res.status(proxy.status).json(proxy.data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/chat/:taskId", async (req, res) => {
  try {
    const siteId = req.query.siteId ? parseInt(req.query.siteId as string) : undefined;
    const nodeId = req.query.nodeId as string;
    const qs = nodeId ? `?nodeId=${encodeURIComponent(nodeId)}` : "";
    const proxy = await omnihilProxy("GET", `chat/${req.params.taskId}${qs}`, undefined, undefined, siteId);
    res.status(proxy.status).json(proxy.data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/chat/:taskId/status", async (req, res) => {
  try {
    const siteId = req.query.siteId ? parseInt(req.query.siteId as string) : undefined;
    const nodeId = req.query.nodeId as string;
    const qs = nodeId ? `?nodeId=${encodeURIComponent(nodeId)}` : "";
    const proxy = await omnihilProxy("PATCH", `chat/${req.params.taskId}/status${qs}`, req.body, undefined, siteId);
    res.status(proxy.status).json(proxy.data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
