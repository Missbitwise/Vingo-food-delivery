import express from "express";
import { 
    createEditShop, 
    getMyShop, 
    getAllShops,
    getSupportedCities,
    getCityHomeData,
    getShopMenu,
} from "../controllers/shop.controller.js";
import isAuth from "../middleware/isAuth.js";
import authorizeRoles from "../middleware/authorizeRoles.js";
import upload  from "../middleware/multer.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { createShopSchema, shopListQuerySchema, shopMenuSchema } from "../validations/shop.validation.js";
const shopRouter = express.Router();

// Public route - anyone can see the list of shops
shopRouter.get("/all", validateRequest(shopListQuerySchema, ["query"]), getAllShops);
shopRouter.get("/cities", getSupportedCities);
shopRouter.get("/city-home", validateRequest(shopListQuerySchema, ["query"]), getCityHomeData);
shopRouter.get("/:shopId/menu", validateRequest(shopMenuSchema, ["params", "query"]), getShopMenu);

// Protected routes - requires login
shopRouter.post("/create-edit", isAuth, authorizeRoles("owner"), upload.single("image"), validateRequest(createShopSchema), createEditShop);
shopRouter.get("/get-my", isAuth, authorizeRoles("owner"), getMyShop);

export default shopRouter;
