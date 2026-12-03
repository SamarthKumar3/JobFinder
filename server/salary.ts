import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { DATA } from "./config";
import { pool } from "./db";

export function salarySource(value: string) {
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.username || url.password || url.port)
    return;
  const host = url.hostname;
  if (
    /(^|\.)ambitionbox\.com$/.test(host) &&
    url.pathname.startsWith("/salaries/")
  )
    return "AmbitionBox";
  if (
    /(^|\.)indeed\.com$/.test(host) &&
    /^\/cmp\/[^/]+\/salaries\//.test(url.pathname)
  )
    return "Indeed";
  if (
    /(^|\.)glassdoor\.(com|co\.in)$/.test(host) &&
    /\/salary\//i.test(url.pathname)
  )
    return "Glassdoor";
  if (
    /(^|\.)levels\.fyi$/.test(host) &&
    /^\/companies\/[^/]+\/salaries\//.test(url.pathname)
  )
    return "Levels.fyi";
}

const fields = {
  title: z.string().trim().min(1).max(160),
  location: z.string().trim().min(1).max(160),
  minLpa: z.number().positive().max(500),
  maxLpa: z.number().positive().max(500),
  samples: z.number().int().positive().nullable().optional(),
  experience: z.string().max(80).nullable().optional(),
};
const savedEstimate = z
  .object({
    ...fields,
    company: z.string().min(1),
    matchTitle: z.string().min(1).optional(),
    checkedAt: z.iso.date(),
    sourceUrl: z
      .url()
      .refine((url) => salarySource(url) === "AmbitionBox")
      .optional(),
  })
  .refine((row) => row.maxLpa >= row.minLpa);
export const searchEstimateOutput = z.object({
  ...fields,
  samples: fields.samples.unwrap(),
  experience: fields.experience.unwrap(),
  sourceUrl: z.string(),
});
export const searchEstimate = searchEstimateOutput.refine(
  (row) => row.maxLpa > row.minLpa && Boolean(salarySource(row.sourceUrl)),
);

export type SalaryJob = {
  company: string;
  title: string;
  location: string;
  locations: string[];
};

const key = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/\bbengaluru\b/g, "bangalore")
    .replace(/\bgurgaon\b/g, "gurugram")
    .replace(/\s+/g, " ");

export function salaryLocation(job: SalaryJob) {
  return (job.location.trim() || job.locations.join(", ")).replace(
    /^([a-z]{2})(?=,\s*India\b)/i,
    (code) =>
      ({
        MH: "Maharashtra",
        KA: "Karnataka",
        DL: "Delhi",
        HR: "Haryana",
        UP: "Uttar Pradesh",
      })[code.toUpperCase()] || code,
  );
}
export const salaryQuery = (job: SalaryJob) =>
  [job.title, job.company, salaryLocation(job), '"salary"']
    .filter(Boolean)
    .join(" ");
export const salaryKey = (job: SalaryJob) =>
  JSON.stringify([job.company, job.title, salaryLocation(job)].map(key));
export function matchesSalaryLocation(job: SalaryJob, location: string) {
  const places = [job.location, salaryLocation(job), ...job.locations].flatMap(
    (place) => [place, ...place.split(",")],
  );
  return places.some((place) => key(place) === key(location));
}

export async function loadSavedSalaries() {
  try {
    const parsed: unknown = JSON.parse(
      await fs.readFile(path.join(DATA, "ambitionbox-salaries.json"), "utf8"),
    );
    if (!Array.isArray(parsed))
      throw new Error("Expected an array of salary estimates");
    return parsed.flatMap((value) => {
      const result = savedEstimate.safeParse(value);
      return result.success ? [result.data] : [];
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      console.warn(
        "Could not read the AmbitionBox salary cache:",
        (error as Error).message,
      );
  }
  return [];
}

export function savedSalaryFor(
  job: SalaryJob,
  entries: Awaited<ReturnType<typeof loadSavedSalaries>>,
) {
  const matches = entries.filter(
    (row) =>
      key(row.company) === key(job.company) &&
      key(row.matchTitle || row.title) === key(job.title) &&
      matchesSalaryLocation(job, row.location),
  );
  return matches.find((row) => key(row.location) !== "india") || matches[0];
}

export async function attachSalaries<T extends SalaryJob>(jobs: T[]) {
  if (!jobs.length) return [];
  const [entries, { rows }] = await Promise.all([
    loadSavedSalaries(),
    pool.query<{ lookup_key: string; estimate: unknown; checked_at: Date }>(
      "SELECT lookup_key,estimate,checked_at FROM salary_searches WHERE lookup_key=ANY($1::text[]) AND estimate IS NOT NULL",
      [jobs.map(salaryKey)],
    ),
  ]);
  const searched = new Map(rows.map((row) => [row.lookup_key, row]));
  return jobs.map((job) => {
    const cached = savedSalaryFor(job, entries);
    const row = searched.get(salaryKey(job));
    const parsed = searchEstimate.safeParse(row?.estimate);
    const salary = cached
      ? { ...cached, source: "AmbitionBox" }
      : parsed.success && row
        ? {
            ...parsed.data,
            source: salarySource(parsed.data.sourceUrl),
            checkedAt: row.checked_at.toISOString().slice(0, 10),
          }
        : null;
    return {
      ...job,
      salary,
      salarySearchUrl: `https://www.google.com/search?${new URLSearchParams({ q: salaryQuery(job) })}`,
    };
  });
}
