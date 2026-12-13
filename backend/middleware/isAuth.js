import jwt from "jsonwebtoken";
import User from "../models/user.model.js";
import logger from "../config/logger.js";

export const createIsAuth = ({ verify = jwt.verify, findAccount = (id) => User.findById(id).select("tokenVersion").lean(), required = true } = {}) => async (req, res, next) => {
  try {
    const token = req.cookies?.token;
    if (!token) {
      logger.debug("Authentication cookie missing", { requestId: req.requestId, path: req.path });
      if (!required) return next();
      return res.status(401).json({ message: "Token not found" });
    }

    const claims = await verify(token, process.env.JWT_SECRET);
    const userId = claims?.id || claims?._id;
    if (!userId) return required ? res.status(401).json({ message: "Invalid token" }) : next();
    const account = await findAccount(userId);
    if (!account || Number(claims.tokenVersion || 0) !== Number(account.tokenVersion || 0)) {
      if (!required) return next();
      return res.status(401).json({ message: "Unauthorized or session expired" });
    }

    // Identity only: role and permission checks remain in authorizeRoles.
    req.user = { ...claims, _id: userId };
    return next();
  } catch (error) {
    if (!required) return next();
    logger.warn("Authentication token rejected", { requestId: req.requestId, path: req.path, errorName: error.name });
    return res.status(401).json({ message: "Unauthorized or session expired" });
  }
};

const isAuth = createIsAuth();
export const optionalAuth = createIsAuth({ required: false });
export default isAuth;
