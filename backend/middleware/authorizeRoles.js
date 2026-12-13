import User from "../models/user.model.js";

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

export default authorizeRoles;
