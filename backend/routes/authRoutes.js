import express from "express";
import {
  authUser,
  logoutUser,
  getMe,
  changeInitialPassword,
  getSetupStatus,
  setupInitialManager,
} from "../controllers/authController.js";
import { protect } from "../utils/authMiddleware.js";

const router = express.Router();

router.get("/setup-status", getSetupStatus);
router.post("/setup-manager", setupInitialManager);
router.post("/login", authUser);
router.post("/logout", protect, logoutUser);
router.get("/me", protect, getMe);
router.post("/change-initial-password", protect, changeInitialPassword);

export default router;
