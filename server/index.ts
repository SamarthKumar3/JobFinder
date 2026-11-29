import express from "express";
import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import cron from "node-cron";
import { CronExpressionParser } from "cron-parser";
import { z } from "zod";
import { DATA, ROOT, prepareDirectories, searchConfig } from "./config";
import { migrate, pool } from "./db";
import { filterClause, jobSchema } from "./domain";
import {
  ingest,
  runWorkflow,
  companyUrls,
  reconcileWorkflowRuns,
  rescreenStoredJobs,
} from "./workflow";
import {
  archiveOldJobs,
  listJobs,
  querySchema,
  visibleJobs,
} from "./jobs-query";
import { createSubmission, drainSubmissions } from "./submissions";
import { drainArtifacts } from "./documents";
import { artifactName } from "./artifact-name";
const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  const host = req.headers.host?.split(":")[0];
  if (!["localhost", "127.0.0.1"].includes(host || ""))
    return res.status(403).json({ error: "Local access only" });
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const origin = req.headers.origin;
    if (
      origin &&
      ![
        "http://127.0.0.1:4100",
        "http://localhost:4100",
        "http://127.0.0.1:5173",
        "http://localhost:5173",
      ].includes(origin)
    )
      return res.status(403).json({ error: "Cross-origin request denied" });
    if (req.headers["x-jobfinder-request"] !== "1")
      return res
        .status(403)
        .json({ error: "X-JobFinder-Request header required" });
  }
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
});
app.use(express.json({ limit: "5mb" }));
const uuid = (value: unknown) => z.uuid().parse(value);
const schedule = process.env.SCHEDULE_CRON || "0 9 * * *",
  timezone = process.env.SCHEDULE_TIMEZONE || "Asia/Kolkata";
app.get("/api/health", async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ ok: true });
});
app.get("/api/status", async (_req, res) => {
  await reconcileWorkflowRuns();
  const counts = (
    await pool.query(`SELECT count(*) FILTER(WHERE ${visibleJobs})::int AS all,
    count(*) FILTER(WHERE archived_at IS NULL AND state='filtered')::int AS filtered,
    count(*) FILTER(WHERE ${visibleJobs} AND (${filterClause("apply")}))::int AS apply,
    count(*) FILTER(WHERE ${visibleJobs} AND (${filterClause("rejected")}))::int AS rejected,
    count(*) FILTER(WHERE ${visibleJobs} AND (${filterClause("pending")}))::int AS pending FROM jobs`)
  ).rows[0];
  const runs = (
    await pool.query("SELECT * FROM runs ORDER BY started_at DESC LIMIT 8")
  ).rows;
  res.json({
    counts,
    runs,
    nextRun: CronExpressionParser.parse(schedule, { tz: timezone })
      .next()
      .toISOString(),
    timezone,
  });
});
app.get("/api/jobs", async (req, res) => {
  res.json(await listJobs(querySchema.parse(req.query)));
});
app.post("/api/jobs/archive-old", async (_req, res) => {
  res.json({ archived: await archiveOldJobs() });
});
app.get("/api/runs", async (req, res) => {
  const offset = z.coerce
    .number()
    .int()
    .min(0)
    .parse(req.query.offset || 0);
  const [runs, count] = await Promise.all([
    pool.query(
      "SELECT * FROM runs ORDER BY started_at DESC,id LIMIT 50 OFFSET $1",
      [offset],
    ),
    pool.query("SELECT count(*)::int AS total FROM runs"),
  ]);
  res.json({ runs: runs.rows, total: count.rows[0].total });
});
app.get("/api/submissions", async (_req, res) => {
  res.json({
    submissions: (
      await pool.query(
        `SELECT s.id,s.url,s.state,s.job_id,s.error,s.created_at,s.finished_at,j.title,j.company,j.score,j.evaluated_at,j.application_status FROM submissions s LEFT JOIN jobs j ON j.id=s.job_id WHERE j.archived_at IS NULL ORDER BY j.evaluated_at DESC NULLS LAST,s.created_at DESC,s.id LIMIT 50`,
      )
    ).rows,
  });
});
app.post("/api/submissions", async (req, res) => {
  res.status(202).json(await createSubmission(req.body));
});
app.get("/api/jobs/:id", async (req, res) => {
  const job = (
    await pool.query("SELECT * FROM jobs WHERE id=$1", [uuid(req.params.id)])
  ).rows[0];
  if (!job) return res.status(404).json({ error: "Job not found" });
  const tasks = (
    await pool.query(
      "SELECT * FROM tasks WHERE job_id=$1 ORDER BY created_at DESC",
      [job.id],
    )
  ).rows;
  res.json({ ...job, tasks });
});
app.post("/api/jobs/import", async (req, res) => {
  const jobs = z.array(jobSchema).min(1).max(100).parse(req.body);
  const ids = [];
  for (const job of jobs) ids.push(await ingest(job));
  res.status(201).json({ ids });
});
app.post("/api/jobs/:id/application-status", async (req, res) => {
  const status = z.enum(["applied", "did_not_apply"]).parse(req.body.status);
  const result = await pool.query(
    "UPDATE jobs SET application_status=$2,application_status_updated_at=now(),archived_at=NULL WHERE id=$1 RETURNING id,application_status,application_status_updated_at",
    [uuid(req.params.id), status],
  );
  if (!result.rowCount) return res.status(404).json({ error: "Job not found" });
  res.json(result.rows[0]);
});
app.post("/api/jobs/:id/retry", async (req, res) => {
  const result = await pool.query(
    `UPDATE jobs SET state='pending',attempts=0,error=NULL,score=NULL,decision=NULL,evaluated_at=NULL WHERE id=$1 RETURNING *`,
    [uuid(req.params.id)],
  );
  if (!result.rowCount) return res.status(404).json({ error: "Job not found" });
  const job = result.rows[0];
  if (job.manual)
    await createSubmission({
      url: job.apply_url,
      title: job.title,
      company: job.company,
      location: job.location,
      description: job.description,
    });
  res.json({ queued: true });
});
app.post("/api/jobs/:id/confirm", async (req, res) => {
  const id = uuid(req.params.id),
    answer = z.string().trim().min(3).max(2000).parse(req.body.answer);
  const result = await pool.query(
    `UPDATE jobs SET metadata=jsonb_set(metadata,'{candidate_confirmation}',to_jsonb($2::text)),state='pending',attempts=0,score=NULL,decision=NULL,evaluated_at=NULL,error=NULL WHERE id=$1 AND decision='review' RETURNING *`,
    [id, answer],
  );
  if (!result.rowCount)
    return res.status(409).json({ error: "Job is not awaiting confirmation" });
  const job = result.rows[0];
  if (job.manual)
    await createSubmission({
      url: job.apply_url,
      title: job.title,
      company: job.company,
      location: job.location,
      description: job.description,
    });
  res.json({ queued: true });
});
app.post("/api/run", (_req, res) => {
  void runWorkflow("manual").catch((e) =>
    console.error("Workflow failed:", e.message),
  );
  res.status(202).json({ accepted: true });
});
app.post("/api/jobs/:id/artifacts", async (req, res) => {
  const id = uuid(req.params.id),
    kind = z.enum(["resume", "cover"]).parse(req.body.kind);
  const job = (await pool.query("SELECT * FROM jobs WHERE id=$1", [id]))
    .rows[0];
  if (!job) return res.status(404).json({ error: "Job not found" });
  if (job.state !== "evaluated" || Number(job.score) < 2)
    return res
      .status(409)
      .json({ error: "Artifacts require a completed score of 2–5" });
  const row = (
    await pool.query(
      `INSERT INTO tasks(id,job_id,kind) VALUES($1,$2,$3) ON CONFLICT(job_id,kind) WHERE state IN ('queued','running') DO UPDATE SET kind=excluded.kind RETURNING *`,
      [randomUUID(), id, kind],
    )
  ).rows[0];
  void drainArtifacts().catch(console.error);
  res.status(202).json(row);
});
app.get("/api/tasks/:id/download", async (req, res) => {
  const task = (
    await pool.query(
      `SELECT t.*,j.company,j.title FROM tasks t JOIN jobs j ON j.id=t.job_id WHERE t.id=$1 AND t.state='completed'`,
      [uuid(req.params.id)],
    )
  ).rows[0];
  if (!task) return res.status(404).json({ error: "Artifact not ready" });
  const filename = path.basename(task.result.filename);
  res.download(
    task.result.storageVersion === 2
      ? path.join(DATA, "artifacts", task.id, filename)
      : path.join(DATA, "artifacts", filename),
    artifactName(task.kind, task.company, task.title),
  );
});
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Unknown API route" });
});
app.use(express.static(path.join(ROOT, "dist")));
app.get("/{*path}", async (_req, res) => {
  try {
    await fs.access(path.join(ROOT, "dist/index.html"));
    res.sendFile(path.join(ROOT, "dist/index.html"));
  } catch {
    res.status(503).send("Run npm run build, or use npm run dev on port 5173.");
  }
});
app.use(
  (
    err: any,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    console.error(err.message);
    res.status(err instanceof z.ZodError ? 400 : 500).json({
      error:
        err instanceof z.ZodError
          ? err.issues.map((i) => i.message).join("; ")
          : err.message,
    });
  },
);
await prepareDirectories();
await migrate();
await reconcileWorkflowRuns();
await rescreenStoredJobs();
cron.schedule(
  schedule,
  () => {
    void runWorkflow("schedule").catch(console.error);
  },
  { timezone },
);
void drainArtifacts().catch(console.error);
void drainSubmissions().catch(console.error);
const server = app.listen(
  Number(process.env.PORT) || 4100,
  "127.0.0.1",
  (error?: Error) => {
    if (error) {
      console.error("Dashboard could not start:", error.message);
      process.exit(1);
    }
    console.log("JobFinder: http://127.0.0.1:4100");
  },
);
process.on("SIGTERM", () => {
  server.close(() => {
    void pool.end();
  });
});
