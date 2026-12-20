import express from "express";

export const createHealthRouter = (isReady) => {
  const router = express.Router(); 
  router.get("/live", (_req, res) => res.status(200).json({ status: "alive" }));
  router.get("/ready", (_req, res) => {
    const ready = Boolean(isReady());
    return res.status(ready ? 200 : 503).json({ status: ready ? "ready" : "not_ready" });
  });
  return router;
};

export const healthRouter = createHealthRouter;
