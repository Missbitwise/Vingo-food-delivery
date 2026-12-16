import express from "express";
import isAuth from "../middleware/isAuth.js";
import authorizeRoles from "../middleware/authorizeRoles.js";
import { bulkApproveApplications, decideApplication, getAdminOverview, getApplications, getBulkApprovalPreview } from "../controllers/admin.controller.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { z } from "zod";

const router = express.Router();
const applicationQuery = z.object({ query: z.object({ role: z.enum(["owner", "deliveryBoy"]), status: z.enum(["pending", "approved", "rejected", "all"]).optional() }) });
const decisionBody = z.object({ body: z.object({ status: z.enum(["approved", "rejected"]), reason: z.string().trim().max(1000).optional() }) });
const objectIds = z.array(z.string().regex(/^[a-f\d]{24}$/i)).max(5000);
const bulkApprovalBody = z.object({ body: z.object({ shopIds: objectIds, deliveryPartnerIds: objectIds }) });
router.use(isAuth, authorizeRoles("admin"));
router.get("/overview", getAdminOverview);
router.get("/applications", validateRequest(applicationQuery, ["query"]), getApplications);
router.get("/applications/bulk-approve-preview", getBulkApprovalPreview);
router.post("/applications/bulk-approve", validateRequest(bulkApprovalBody), bulkApproveApplications);
router.patch("/applications/:userId", validateRequest(decisionBody), decideApplication);

export default router;
