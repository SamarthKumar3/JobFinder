import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { DATA } from "./config";

const estimate = z
  .object({
    company: z.string().min(1),
    title: z.string().min(1),
    location: z.string().min(1),
    minLpa: z.number().positive(),
    maxLpa: z.number().positive(),
    samples: z.number().int().positive(),
    experience: z.string().optional(),
    checkedAt: z.iso.date(),
  })
  .refine((row) => row.maxLpa >= row.minLpa);

const key = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/\bbengaluru\b/g, "bangalore")
    .replace(/\bgurgaon\b/g, "gurugram")
    .replace(/\s+/g, " ");

export async function attachSalaries<
  T extends {
    company: string;
    title: string;
    location: string;
    locations: string[];
  },
>(jobs: T[]) {
  let entries: z.infer<typeof estimate>[] = [];
  try {
    const parsed: unknown = JSON.parse(
      await fs.readFile(path.join(DATA, "ambitionbox-salaries.json"), "utf8"),
    );
    if (!Array.isArray(parsed))
      throw new Error("Expected an array of salary estimates");
    entries = parsed.flatMap((value) => {
      const result = estimate.safeParse(value);
      return result.success ? [result.data] : [];
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      console.warn(
        "Could not read the AmbitionBox salary cache:",
        (error as Error).message,
      );
  }
  return jobs.map((job) => {
    const locations = new Set([job.location, ...job.locations].map(key));
    const salary = entries.find(
      (row) =>
        key(row.company) === key(job.company) &&
        key(row.title) === key(job.title) &&
        locations.has(key(row.location)),
    );
    return {
      ...job,
      salary: salary ? { ...salary, source: "AmbitionBox" } : null,
    };
  });
}
