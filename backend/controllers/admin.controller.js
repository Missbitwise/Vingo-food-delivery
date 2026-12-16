import mongoose from "mongoose";
import User from "../models/user.model.js";
import Shop from "../models/shop.model.js";
import { invalidatePublicDataCache } from "../utils/publicDataCache.js";
import { notifyApplicantOfDecision } from "../services/applicationNotification.service.js";
import { withOptionalTransaction } from "../services/payment.service.js";
import logger from "../config/logger.js";

const pending = { $or: [{ verificationStatus: "pending" }, { verificationStatus: { $exists: false } }] };
const applicationDecisionError = (message, statusCode) => Object.assign(new Error(message), { statusCode });
const safeErrorDetails = (error) => ({
  name: error?.name || "Error",
  ...(error?.code !== undefined ? { code: error.code } : {}),
  message: String(error?.message || "Unknown error").replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, "[REDACTED_MONGODB_URI]").slice(0, 500),
});

export const getBulkApprovalPreview = async (_req, res) => {
  try {
    const [shops, deliveryPartners] = await Promise.all([
      Shop.find({ ...pending }).select("_id verificationStatus").lean(),
      User.find({ role: "deliveryBoy", ...pending }).select("_id verificationStatus").lean(),
    ]);
    const statusCounts = (records) => ({ pending: records.filter(({ verificationStatus }) => verificationStatus === "pending").length, legacyUnmarked: records.filter(({ verificationStatus }) => !verificationStatus).length });
    return res.status(200).json({ shopIds: shops.map(({ _id }) => String(_id)), deliveryPartnerIds: deliveryPartners.map(({ _id }) => String(_id)), shops: shops.length, deliveryPartners: deliveryPartners.length, shopStatuses: statusCounts(shops), deliveryPartnerStatuses: statusCounts(deliveryPartners) });
  } catch (error) {
    logger.error("Bulk approval preview failed", { event: "admin.bulk_approval.preview_failed", error });
    return res.status(500).json({ message: "Could not prepare the bulk approval." });
  }
};

export const bulkApproveApplications = async (req, res) => {
  const { shopIds, deliveryPartnerIds } = req.body;
  const reviewedAt = new Date();
  const update = { $set: { verificationStatus: "approved", verificationReviewedAt: reviewedAt, verificationReviewedBy: req.user._id, verificationReason: "" } };
  try {
    let approvedShops = 0;
    let approvedOwners = 0;
    let approvedDeliveryPartners = 0;
    let approvedOwnerIds = [];
    let approvedDeliveryPartnerIds = [];
    await withOptionalTransaction(async (session) => {
      const options = session ? { session } : {};
      const shopFilter = { _id: { $in: shopIds }, ...pending };
      const shops = shopIds.length ? await Shop.find(shopFilter).select("_id owner").lean() : [];
      const ownerIds = [...new Set(shops.map(({ owner }) => String(owner)).filter(Boolean))];
      const owners = ownerIds.length ? await User.find({ _id: { $in: ownerIds }, role: "owner", ...pending }).select("_id").lean() : [];
      const riders = deliveryPartnerIds.length ? await User.find({ _id: { $in: deliveryPartnerIds }, role: "deliveryBoy", ...pending }).select("_id").lean() : [];
      approvedOwnerIds = owners.map(({ _id }) => String(_id));
      approvedDeliveryPartnerIds = riders.map(({ _id }) => String(_id));
      const shopResult = shops.length ? await Shop.updateMany({ _id: { $in: shops.map(({ _id }) => _id) }, ...pending }, update, options) : { modifiedCount: 0 };
      const ownerResult = approvedOwnerIds.length ? await User.updateMany({ _id: { $in: approvedOwnerIds }, role: "owner", ...pending }, update, options) : { modifiedCount: 0 };
      const riderResult = approvedDeliveryPartnerIds.length ? await User.updateMany({ _id: { $in: approvedDeliveryPartnerIds }, role: "deliveryBoy", ...pending }, update, options) : { modifiedCount: 0 };
      approvedShops = shopResult.modifiedCount || 0;
      approvedOwners = ownerResult.modifiedCount || 0;
      approvedDeliveryPartners = riderResult.modifiedCount || 0;
      approvedOwnerIds = approvedOwners ? approvedOwnerIds : [];
      approvedDeliveryPartnerIds = approvedDeliveryPartners ? approvedDeliveryPartnerIds : [];
    });
    if (approvedShops) invalidatePublicDataCache();
    return res.status(200).json({ success: true, approvedShops, approvedOwners, approvedDeliveryPartners, approvedOwnerIds, approvedDeliveryPartnerIds });
  } catch (error) {
    logger.error("Bulk application approval failed", { event: "admin.bulk_approval.failed", error });
    return res.status(500).json({ message: "Bulk approval failed. No success was reported." });
  }
};

export const getAdminOverview = async (_req, res) => {
  try {
    const [customers, owners, deliveryPartners, pendingOwners, pendingDeliveryPartners, approvedApplications, rejectedApplications] = await Promise.all([
      User.countDocuments({ role: "user" }), User.countDocuments({ role: "owner" }), User.countDocuments({ role: "deliveryBoy" }),
      User.countDocuments({ role: "owner", ...pending }), User.countDocuments({ role: "deliveryBoy", ...pending }),
      User.countDocuments({ role: { $in: ["owner", "deliveryBoy"] }, verificationStatus: "approved" }),
      User.countDocuments({ role: { $in: ["owner", "deliveryBoy"] }, verificationStatus: "rejected" }),
    ]);
    return res.status(200).json({ customers, owners, deliveryPartners, pendingOwners, pendingDeliveryPartners, approvedApplications, rejectedApplications });
  } catch (error) {
    logger.error("Admin overview lookup failed", { event: "admin.overview.failed", error });
    return res.status(500).json({ message: "Could not load the admin overview." });
  }
};

export const getApplications = async (req, res) => {
  try {
    const role = req.query.role;
    const status = req.query.status || "pending";
    const query = { role: role === "owner" ? "owner" : "deliveryBoy", ...(status === "pending" ? pending : status === "all" ? {} : { verificationStatus: status }) };
    const users = await User.find(query).select("fullName email mobile role deliveryProfile verificationStatus verificationReason createdAt").sort({ createdAt: 1 }).lean();
    const shops = role === "owner" && users.length ? await Shop.find({ owner: { $in: users.map((user) => user._id) } }).select("name image address city state verificationStatus verificationReason owner createdAt").lean() : [];
    const shopByOwner = new Map(shops.map((shop) => [String(shop.owner), shop]));
    return res.status(200).json({ applications: users.map((user) => ({ ...user, ...(role === "owner" ? { shop: shopByOwner.get(String(user._id)) || null } : {}) })) });
  } catch (error) {
    logger.error("Admin applications lookup failed", { event: "admin.applications.failed", error });
    return res.status(500).json({ message: "Could not load applications." });
  }
};

export const decideApplication = async (req, res) => {
  const { status, reason = "" } = req.body;
  if (!["approved", "rejected"].includes(status)) return res.status(400).json({ message: "Status must be approved or rejected." });
  if (status === "rejected" && !String(reason).trim()) return res.status(400).json({ message: "A rejection reason is required." });
  if (!mongoose.isValidObjectId(req.params.userId)) return res.status(400).json({ message: "A valid applicant is required." });
  try {
    const user = await User.findById(req.params.userId).select("fullName email mobile role deliveryProfile verificationStatus").lean();
    if (!user || !["owner", "deliveryBoy"].includes(user.role)) return res.status(404).json({ message: "Application not found." });
    if (user.verificationStatus && user.verificationStatus !== "pending") return res.status(409).json({ message: "This application has already been reviewed." });
    if (user.role === "owner") {
      const associatedShop = await Shop.findOne({ owner: user._id }).select("_id").lean();
      if (!associatedShop) return res.status(404).json({ message: "No shop is associated with this owner application." });
    }
    const reviewedAt = new Date();
    const update = { $set: { verificationStatus: status, verificationReviewedAt: reviewedAt, verificationReviewedBy: req.user._id, verificationReason: status === "rejected" ? String(reason).trim().slice(0, 1000) : "" } };
    let shop;
    await withOptionalTransaction(async (session) => {
      const options = session ? { session } : {};
      if (user.role === "owner") {
        if (status === "approved") {
          const result = await User.updateOne({ _id: user._id, role: user.role, ...pending }, update, options);
          if (result.matchedCount === 0) throw applicationDecisionError("This application has already been reviewed.", 409);
        }
        shop = await Shop.findOneAndUpdate({ owner: user._id }, update, { ...options, returnDocument: "after" });
        if (!shop) throw applicationDecisionError("No shop is associated with this owner application.", 404);
        if (status === "rejected") {
          const result = await User.updateOne({ _id: user._id, role: user.role, ...pending }, update, options);
          if (result.matchedCount === 0) throw applicationDecisionError("This application has already been reviewed.", 409);
        }
      } else {
        const result = await User.updateOne({ _id: user._id, role: user.role, ...pending }, update, options);
        if (result.matchedCount === 0) throw applicationDecisionError("This application has already been reviewed.", 409);
      }
    });
    if (user.role === "owner") invalidatePublicDataCache();
    notifyApplicantOfDecision({ user, approved: status === "approved", reason: String(reason).trim() }, req.app?.get?.("sendApplicationEmail"));
    return res.status(200).json({ success: true, application: { userId: String(user._id), role: user.role, verificationStatus: status, verificationReason: status === "rejected" ? String(reason).trim() : "", ...(shop ? { shopId: String(shop._id) } : {}) } });
  } catch (error) {
    logger.error("Admin application decision failed", { event: "admin.application.decision_failed", error, errorDetails: safeErrorDetails(error) });
    if (error.statusCode === 404 || error.statusCode === 409) return res.status(error.statusCode).json({ message: error.message });
    return res.status(500).json({ message: "Could not update the application." });
  }
};
