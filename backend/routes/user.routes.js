import express from "express";
import { getCurrentUser, updateUserLocation } from "../controllers/user.controller.js";
import { signOut } from "../controllers/auth.controller.js";
import isAuth, { optionalAuth } from "../middleware/isAuth.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { updateLocationSchema } from "../validations/user.validation.js";

const userRouter = express.Router();

userRouter.get("/current", isAuth, getCurrentUser);
userRouter.post("/update-location", isAuth, validateRequest(updateLocationSchema), updateUserLocation);

// ADD THIS ROUTE: Handles clearing authentication cookies for any logged-in user
userRouter.post("/logout", optionalAuth, signOut);

export default userRouter;
