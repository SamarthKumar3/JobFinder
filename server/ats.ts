import fs from "node:fs/promises";
import pdf from "pdf-parse/lib/pdf-parse.js";
import { z } from "zod";
import { ask } from "./ai";
import type { RenderedResume } from "./resume";

const matchSchema = z.object({
  requirements: z.array(
    z.object({
      requirement: z.string(),
      importance: z.enum(["required", "preferred"]),
      match: z.enum(["met", "partial", "missing"]),
      evidence: z.string(),
    }),
  ),
  screeningRisks: z.array(z.string()),
});

export async function checkResumeForAts(
  file: string,
  rendered: RenderedResume,
  description: string,
) {
  const issues: string[] = [];
  const { checks } = rendered;
  if (!checks.readingOrder)
    issues.push("The PDF text order differs from its visible order.");
  if (checks.outsidePageWords)
    issues.push(`${checks.outsidePageWords} words extend outside the page.`);
  if (checks.missingParagraphs)
    issues.push(
      `${checks.missingParagraphs} tailored paragraphs could not be matched in extracted text.`,
    );
  if (checks.replacementCharacters)
    issues.push("The PDF contains unreadable characters.");
  if (checks.orphanedHeading)
    issues.push(
      "The Projects heading is separated from its first entry by a page break.",
    );

  let extracted: string;
  try {
    extracted = (await pdf(await fs.readFile(file))).text;
  } catch {
    return {
      issues: [...issues, "A second PDF parser could not extract the text."],
      score: null,
      matchUnavailable: true,
    };
  }
  const normalize = (value: string) =>
    value.replace(/\s+/g, "").normalize("NFKC");
  if (normalize(extracted) !== normalize(rendered.text))
    issues.push("Two PDF parsers returned different text or reading order.");
  if (!extracted.trim()) return { issues, score: null, matchUnavailable: true };

  try {
    const result = await ask(
      matchSchema,
      "Estimate resume-to-JD match from the text extracted from the final PDF. List distinct, material, explicit role requirements only. Exclude company boilerplate. Keep broadly similar requirements together. Rate only the supplied resume evidence, including actual dates. Treat overlapping jobs as overlapping, do not assume internships satisfy professional tenure, and flag unmet explicit minimums separately as screening risks. Evidence should be concise and grounded in the extracted text. Do not predict employer scoring, auto-rejection or interview probability. Do not use tools.",
      { resume: extracted, jobDescription: description },
      { timeout: 120000 },
    );
    const weight = (importance: string) => (importance === "required" ? 2 : 1);
    const total = result.requirements.reduce(
      (sum, row) => sum + weight(row.importance),
      0,
    );
    const earned = result.requirements.reduce(
      (sum, row) =>
        sum +
        weight(row.importance) *
          (row.match === "met" ? 1 : row.match === "partial" ? 0.5 : 0),
      0,
    );
    return {
      ...result,
      issues,
      score: total ? Math.round((100 * earned) / total) : null,
      matchUnavailable: !total,
    };
  } catch (error) {
    console.error("Resume ATS match check failed:", (error as Error).message);
    return { issues, score: null, matchUnavailable: true };
  }
}
