import { z } from "zod";
import { ask } from "./ai";
import { pool } from "./db";
import {
  loadSavedSalaries,
  matchesSalaryLocation,
  salaryKey,
  salaryLocation,
  salaryQuery,
  salarySource,
  savedSalaryFor,
  searchEstimate,
  searchEstimateOutput,
  type SalaryJob,
} from "./salary";

const response = z.object({
  results: z
    .array(
      z.object({
        index: z.number().int().nonnegative(),
        estimate: searchEstimateOutput.nullable(),
      }),
    )
    .max(10),
});
const organicResults = z.object({
  organic: z
    .array(
      z.object({
        title: z.string(),
        link: z.string(),
        snippet: z.string().optional(),
      }),
    )
    .optional(),
});

async function googleResults(
  query: string,
  apiKey: string,
  signal: AbortSignal,
) {
  const result = await fetch("https://google.serper.dev/search", {
    method: "POST",
    headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ q: query, gl: "in", hl: "en", num: 10 }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (!result.ok)
    throw new Error(`Google salary search returned HTTP ${result.status}`);
  return (organicResults.parse(await result.json()).organic || [])
    .filter(({ link }) => salarySource(link))
    .map(({ title, link, snippet }) => ({
      title,
      link,
      snippet: snippet?.slice(0, 1000),
    }));
}

export async function enrichSalaries(jobs: SalaryJob[], parent?: AbortSignal) {
  if (!jobs.length) return 0;
  const unique = new Map(
    jobs
      .filter((job) => salaryLocation(job))
      .map((job) => [salaryKey(job), job]),
  );
  const [saved, { rows }] = await Promise.all([
    loadSavedSalaries(),
    pool.query<{ lookup_key: string }>(
      `SELECT lookup_key FROM salary_searches
      WHERE lookup_key=ANY($1::text[]) AND checked_at > now() -
      CASE WHEN estimate IS NULL THEN interval '1 day' ELSE interval '30 days' END`,
      [[...unique.keys()]],
    ),
  ]);
  const recent = new Set(rows.map(({ lookup_key }) => lookup_key));
  const pending = [...unique]
    .filter(([key, job]) => !recent.has(key) && !savedSalaryFor(job, saved))
    .slice(0, 10);
  if (!pending.length) return 0;

  const deadline = AbortSignal.timeout(150000);
  const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
  const apiKey = process.env.SERPER_API_KEY?.trim();
  const batchSize = apiKey ? 10 : 3;
  const batches = Array.from(
    { length: Math.ceil(pending.length / batchSize) },
    (_, index) => pending.slice(index * batchSize, (index + 1) * batchSize),
  );
  const outcomes = await Promise.allSettled(
    batches.map((batch) => searchBatch(batch, apiKey, signal)),
  );
  const successes = outcomes.filter(
    (outcome) => outcome.status === "fulfilled",
  );
  if (!successes.length)
    throw outcomes.find((outcome) => outcome.status === "rejected")?.reason;
  if (successes.length < outcomes.length)
    console.warn("Some salary lookups were deferred after a search failure.");
  return successes.reduce((count, outcome) => count + outcome.value, 0);
}

async function searchBatch(
  pending: [string, SalaryJob][],
  apiKey: string | undefined,
  signal: AbortSignal,
) {
  const queries = await Promise.all(
    pending.map(async ([, job], index) => {
      const query = salaryQuery(job);
      return {
        index,
        query,
        company: job.company,
        title: job.title,
        location: salaryLocation(job),
        locations: job.locations,
        results: apiKey
          ? await googleResults(query, apiKey, signal)
          : undefined,
      };
    }),
  );
  const { results } = await ask(
    response,
    `Find an employee-reported INR annual salary range for each job using ${apiKey ? "only the supplied Google search result snippets" : "live web search with the supplied query. Start with one search query per job"}.
Prefer an exact employer and role on AmbitionBox, then Indeed, Glassdoor, or Levels.fyi. Prefer the requested city or state; an explicitly sourced India-wide range is acceptable when the local range is unavailable. Return the actual published role title and geographic scope. A closely related role at the same employer is acceptable only if the source does not give a range for the precise role. Never use a different employer, a different city or country, a job ad, or a standalone average. Use two explicitly sourced range endpoints from the same page, expressed in lakhs per year (annual rupees / 100000). Use the direct source URL, not the search URL. Only include sample count and experience when the source states them. Return null for any job without traceable evidence.`,
    queries,
    { webSearch: !apiKey, signal, timeout: 95000 },
  );
  let populated = 0;
  for (const [index, [key, job]] of pending.entries()) {
    const result = results.find((result) => result.index === index);
    if (!result) continue;
    const parsed = searchEstimate.safeParse(result.estimate);
    const estimate = parsed.success ? parsed.data : null;
    const matching =
      estimate &&
      matchesSalaryLocation(job, estimate.location) &&
      (!apiKey ||
        queries[index].results?.some(
          ({ link }) => link === estimate.sourceUrl,
        ));
    if (signal.aborted) break;
    await pool.query(
      `INSERT INTO salary_searches(lookup_key,estimate) VALUES($1,$2)
      ON CONFLICT (lookup_key) DO UPDATE SET estimate=coalesce(excluded.estimate,salary_searches.estimate),checked_at=now()`,
      [key, matching ? estimate : null],
    );
    if (matching) populated++;
  }
  return populated;
}
