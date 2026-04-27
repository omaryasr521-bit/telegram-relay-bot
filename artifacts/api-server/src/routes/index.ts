import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);

router.get("/", (_req, res) => {
  res.redirect("/api/auth/login");
});

export default router;
