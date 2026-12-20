import express from "express";
import isAuth from "../middleware/isAuth.js";
import authorizeRoles from "../middleware/authorizeRoles.js";
import { getNotifications, getUnreadNotificationCount, markNotificationRead, markAllNotificationsRead, getNotificationPreferences, updateNotificationPreferences, getOwnerNotifications, markOwnerNotificationRead, markAllOwnerNotificationsRead, getOwnerUnreadNotificationCount } from "../controllers/notification.controller.js";

const router = express.Router();
router.use(isAuth);
router.get("/", authorizeRoles("user"), getNotifications); 
router.get("/unread-count", authorizeRoles("user"), getUnreadNotificationCount);
router.patch("/read-all", authorizeRoles("user"), markAllNotificationsRead);
router.patch("/:notificationId/read", authorizeRoles("user"), markNotificationRead);
router.get("/preferences", authorizeRoles("user"), getNotificationPreferences);
router.patch("/preferences", authorizeRoles("user"), updateNotificationPreferences);
router.get("/shop", authorizeRoles("owner"), getOwnerNotifications);
router.get("/shop/unread-count", authorizeRoles("owner"), getOwnerUnreadNotificationCount);
router.patch("/shop/read-all", authorizeRoles("owner"), markAllOwnerNotificationsRead);
router.patch("/shop/:notificationId/read", authorizeRoles("owner"), markOwnerNotificationRead);
export default router;
