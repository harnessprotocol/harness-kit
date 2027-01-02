import { token } from "./config.js";

export function requireToken(req, res, next) {
  if (req.get("Authorization") !== `Bearer ${token}`) {
    return res.status(401).json({ error: "unauthorized" });
  }
  next();
}
