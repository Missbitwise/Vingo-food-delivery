import User from "../models/user.model.js";
import { isConfiguredAdminIdentity } from "../utils/googleIdentity.js";

/** Create/promote only the configured identity after verifyGoogleIdentity has validated its token. */
export const provisionVerifiedAdmin = async (identity, {
  UserModel = User,
  configuredEmail = process.env.ADMIN_EMAIL || "urmilarajapurkar953@gmail.com",
} = {}) => {
  const email = String(configuredEmail).trim().toLowerCase();
  if (!isConfiguredAdminIdentity(identity?.email, email)) return null;

  let user = await UserModel.findOne({ googleId: identity.googleId });
  if (user && user.email !== email) throw Object.assign(new Error("Google identity could not be linked to this account."), { statusCode: 401 });
  if (!user) {
    user = await UserModel.findOne({ email });
    if (user?.googleId && user.googleId !== identity.googleId) throw Object.assign(new Error("Google identity could not be linked to this account."), { statusCode: 401 });
  }

  if (!user) {
    user = await UserModel.create({ fullName: identity.fullName, email, mobile: `google_${identity.googleId}`, googleId: identity.googleId, role: "admin", verificationStatus: "approved" });
  } else {
    const emailOwner = await UserModel.findOne({ email });
    if (emailOwner && String(emailOwner._id) !== String(user._id)) throw Object.assign(new Error("The configured administrator email belongs to another account."), { statusCode: 401 });
    if (!["user", "admin"].includes(user.role)) throw Object.assign(new Error("The configured administrator email is attached to an existing partner account. Provision the admin identity separately before changing that account."), { statusCode: 409 });
    if (user.role !== "admin" || user.password || user.googleId !== identity.googleId) {
      user.role = "admin";
      user.email = email;
      user.password = undefined;
      user.googleId = identity.googleId;
      user.verificationStatus = "approved";
      user.tokenVersion = Number(user.tokenVersion || 0) + 1;
      await user.save();
    }
  }
  return user;
};
