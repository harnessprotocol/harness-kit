import { Router } from "express";
import { requireToken } from "../auth.js";
import { notes } from "../store.js";

export const router = Router();

router.get("/notes", (req, res) => {
  res.json(notes.list());
});

router.post("/notes", requireToken, (req, res) => {
  const { title } = req.body;
  if (!title) return res.status(422).json({ error: "title is required" });
  res.status(201).json(notes.add(title));
});

router.delete("/notes/:id", requireToken, (req, res) => {
  if (!notes.remove(req.params.id)) return res.status(404).json({ error: "not found" });
  res.status(204).end();
});
