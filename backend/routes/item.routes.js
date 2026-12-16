import express from "express";
import isAuth from "../middleware/isAuth.js";
import authorizeRoles, { requireApprovedBusiness } from "../middleware/authorizeRoles.js";
import { itemUpload } from "../middleware/multer.js";
import { 
  addItem, 
  deleteItem, 
  editItem, 
  getItemById, 
  getApprovedFoodCatalogue,
  getItemsByCity // 1. Import the new controller
} from "../controllers/shop.controller.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { cityItemsQuerySchema, itemBodySchema, itemParamsSchema } from "../validations/item.validation.js";

const itemRouter = express.Router();
const uploadItemImage = (req, res, next) => itemUpload.single("image")(req, res, (error) => {
  if (!error) return next();
  const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
  return res.status(status).json({ message: error.message || "Invalid image upload." });
});

// Public route - No isAuth needed so the dashboard can load items immediately
itemRouter.get("/city-items", validateRequest(cityItemsQuerySchema, ["query"]), getItemsByCity);
itemRouter.get("/catalogue", validateRequest(cityItemsQuerySchema, ["query"]), getApprovedFoodCatalogue);

// Protected routes
itemRouter.post("/add-item", isAuth, authorizeRoles("owner"), requireApprovedBusiness("owner"), uploadItemImage, validateRequest(itemBodySchema), addItem);
itemRouter.put("/edit-item/:itemId", isAuth, authorizeRoles("owner"), requireApprovedBusiness("owner"), uploadItemImage, validateRequest(itemBodySchema), validateRequest(itemParamsSchema, ["params"]), editItem);
itemRouter.post("/add", isAuth, authorizeRoles("owner"), requireApprovedBusiness("owner"), uploadItemImage, validateRequest(itemBodySchema), addItem);
itemRouter.put("/edit/:itemId", isAuth, authorizeRoles("owner"), requireApprovedBusiness("owner"), uploadItemImage, validateRequest(itemBodySchema), validateRequest(itemParamsSchema, ["params"]), editItem);
itemRouter.get("/get-by-id/:itemId", isAuth, validateRequest(itemParamsSchema, ["params"]), getItemById);
itemRouter.delete("/:itemId", isAuth, authorizeRoles("owner"), requireApprovedBusiness("owner"), validateRequest(itemParamsSchema, ["params"]), deleteItem);

export default itemRouter;
