import User from "../models/user.model.js";
import Shop from "../models/shop.model.js";

export const hasAllowedRole = (role, allowedRoles) => allowedRoles.includes(role);

/** Enforce roles from the current database account, keeping isAuth identity-only. */
export const authorizeRoles = (...allowedRoles) => async (req, res, next) => {
  try {
    if (!req.user?._id) return res.status(401).json({ success: false, message: "Authentication required." });
    const account = await User.findById(req.user._id).select("role").lean();
    if (!account || !hasAllowedRole(account.role, allowedRoles)) {
      return res.status(403).json({ success: false, message: "You are not permitted to perform this action." });
    }
    req.authRole = account.role;
    return next();
  } catch (error) {
    return next(error);
  }
};

export const requireApprovedBusiness = (kind) => async (req, res, next) => {
  try {
    const user = await User.findById(req.user?._id).select("role verificationStatus").lean();
    if (!user) return res.status(401).json({ success: false, message: "Authentication required." });
    if (kind === "delivery" && user.verificationStatus !== "approved") {
      return res.status(403).json({ success: false, code: "VERIFICATION_PENDING", message: user.verificationStatus === "rejected" ? "Your delivery profile was rejected and cannot accept assignments." : "Your delivery profile must be approved before you can accept assignments." });
    }
    if (kind === "owner") {
      const shop = await Shop.findOne({ owner: user._id }).select("verificationStatus").lean();
      if (!shop || user.verificationStatus !== "approved" || shop.verificationStatus !== "approved") {
        const status = user.verificationStatus === "rejected" || shop?.verificationStatus === "rejected" ? "rejected" : "pending";
        return res.status(403).json({ success: false, code: "VERIFICATION_PENDING", message: status === "rejected" ? "Your shop application was rejected. Update the application details or contact Vingo." : "Shop operations are available once your shop is approved." });
      }
    }
    return next();
  } catch (error) { return next(error); }
};

export default authorizeRoles;
