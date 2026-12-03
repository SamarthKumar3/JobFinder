import assert from "node:assert/strict";
import test from "node:test";
import {
  matchesSalaryLocation,
  salaryQuery,
  savedSalaryFor,
  searchEstimate,
} from "../server/salary";

const job = {
  company: "Example",
  title: "Software Engineer - Backend",
  location: "MH, India",
  locations: ["Pune"],
};

test("salary search uses the role, company, and readable job location", () => {
  assert.equal(
    salaryQuery(job),
    'Software Engineer - Backend Example Maharashtra, India "salary"',
  );
  assert.equal(matchesSalaryLocation(job, "Pune"), true);
  assert.equal(matchesSalaryLocation(job, "India"), true);
  assert.equal(matchesSalaryLocation(job, "Bengaluru"), false);
});

test("a saved related role preserves the source's country-wide scope", () => {
  const national = {
    company: job.company,
    title: "Software Engineer",
    matchTitle: job.title,
    location: "India",
    minLpa: 10,
    maxLpa: 15,
    checkedAt: "2026-12-03",
  };
  assert.equal(savedSalaryFor(job, [national])?.location, "India");
  assert.equal(
    savedSalaryFor(job, [national, { ...national, location: "Pune" }])
      ?.location,
    "Pune",
  );
  assert.equal(
    savedSalaryFor({ ...job, title: "Senior Software Engineer" }, [national]),
    undefined,
  );
});

test("salary search rejects unsupported sources and invalid ranges", () => {
  const valid = {
    title: "Software Engineer",
    location: "India",
    minLpa: 10,
    maxLpa: 15,
    samples: null,
    experience: null,
    sourceUrl: "https://in.indeed.com/cmp/Example/salaries/Software-Engineer",
  };
  assert.equal(searchEstimate.safeParse(valid).success, true);
  assert.equal(
    searchEstimate.safeParse({ ...valid, maxLpa: 8 }).success,
    false,
  );
  assert.equal(
    searchEstimate.safeParse({
      ...valid,
      sourceUrl:
        "https://indeed.com.example.org/cmp/Example/salaries/Software-Engineer",
    }).success,
    false,
  );
});
