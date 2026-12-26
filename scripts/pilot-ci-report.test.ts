import { describe, expect, it } from "vitest";

import { describeServerLog, formatVitestFailures, summarizeVitestFailures } from "./pilot-ci-report";

describe("pilot CI failure summaries", () => {
  it("returns bounded test identifiers without failure message content", () => {
    const result = summarizeVitestFailures({
      testResults: [
        {
          name: "/home/runner/work/kyra/tests/lmc/workflow.acceptance.ts",
          status: "failed",
          assertionResults: [
            { fullName: "sends one reply", status: "failed", failureMessages: ["FORM_REPLY_NOT_SENT private customer content"], location: { line: 42, column: 7 } },
            { fullName: "sends no duplicate", status: "passed", failureMessages: [] },
          ],
        },
      ],
    }, { root: "/home/runner/work/kyra" });

    expect(result).toEqual([
      {
        path: "tests/lmc/workflow.acceptance.ts",
        tests: [{ assertionIndex: 0, title: "sends one reply", status: "failed", failureCode: "FORM_REPLY_NOT_SENT", location: { line: 42, column: 7 } }],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("private customer content");
  });

  it("names the failed test, its cause and its line in the log, but never its content", () => {
    const failures = summarizeVitestFailures({
      testResults: [{
        name: "/repo/tests/lmc/isolation-public-api.acceptance.ts",
        assertionResults: [
          { fullName: "audits resource\n boundaries", status: "failed", failureMessages: ["TypeError: fetch failed private body\n    at node:internal/undici:1:2\n    at request (/repo/tests/lmc/support/isolation-http.ts:88:28)"] },
          { fullName: "reads contacts", status: "failed", failureMessages: ["AssertionError: expected [ 'PUBLIC_READ_CONTROL:/api/v1/me' ] private body"] },
          { fullName: "answers in time", status: "failed", failureMessages: ["TimeoutError: The operation was aborted due to timeout"] },
        ],
      }],
    }, { root: "/repo" });
    expect(formatVitestFailures(failures)).toEqual([
      "Failed test: tests/lmc/isolation-public-api.acceptance.ts > audits resource boundaries [AUDIT_CONNECTION_FAILED] at tests/lmc/support/isolation-http.ts:88:28",
      "Failed test: tests/lmc/isolation-public-api.acceptance.ts > reads contacts [PUBLIC_READ_CONTROL]",
      "Failed test: tests/lmc/isolation-public-api.acceptance.ts > answers in time [AUDIT_REQUEST_TIMEOUT]",
    ]);
  });

  it("limits the number of reported suites and assertions", () => {
    const report = {
      testResults: Array.from({ length: 30 }, (_, suite) => ({
        name: `/repo/test-${suite}.test.ts`,
        status: "failed",
        assertionResults: Array.from({ length: 5 }, (_, test) => ({ fullName: `test ${test}`, status: "failed" })),
      })),
    };

    const result = summarizeVitestFailures(report, { root: "/repo" });

    expect(result).toHaveLength(20);
    expect(result.reduce((count: number, suite: { tests: unknown[] }) => count + suite.tests.length, 0)).toBe(100);
  });

  it("extracts bounded codes from suite-level failure fields", () => {
    const result = summarizeVitestFailures({
      testResults: [{
        name: "/repo/tests/lmc/workflow.acceptance.ts",
        message: "LMC_DATABASE_PERMISSION private details",
        assertionResults: [{ fullName: "setup", status: "failed", failureMessages: [] }],
      }],
    }, { root: "/repo" });

    expect(result[0]?.tests[0]).toMatchObject({ failureCode: "LMC_DATABASE_PERMISSION" });
    expect(JSON.stringify(result)).not.toContain("private details");
  });

  it("classifies timeout failures without publishing the timeout text", () => {
    const result = summarizeVitestFailures({
      testResults: [{
        name: "/repo/tests/lmc/email.acceptance.ts",
        message: "Hook timed out in 15000ms while handling private fixture data",
        assertionResults: [{ fullName: "captures a lead", status: "failed", failureMessages: [] }],
      }],
    }, { root: "/repo" });

    expect(result[0]?.tests[0]).toMatchObject({ failureCode: "LMC_ACCEPTANCE_HOOK_TIMEOUT" });
    expect(JSON.stringify(result)).not.toContain("private fixture data");
  });
});

it("describes a server log by counts, never by its text", () => {
  const described = describeServerLog("✓ Ready in 2s\n⚠ Server is approaching the used memory threshold, restarting...\n✓ Ready in 1s\nsecret@example.invalid");
  expect(described).toEqual({ memoryRestarts: 1, outOfMemory: 0, fatalErrors: 0, compileErrors: 0, serverStarts: 2 });
  expect(JSON.stringify(described)).not.toContain("secret");
});
