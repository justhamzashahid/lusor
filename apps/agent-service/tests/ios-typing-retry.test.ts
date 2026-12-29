import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WdaDriver } from "@lusor/local";
import { runLocal } from "../src/run-local.js";

// Exercise both the iOS punctuation fallback and the real chunk dispatcher.
// Only the phone replies are simulated.
async function append(text: string, { stealth = false, reject = "🌱" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "lusor-ios-retry-"));
  const sent: string[] = [];
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    switch (new URL(url).pathname) {
      case "/state":
        return Response.json({
          a11y_tree: "TextField, {{20, 100}, {340, 44}}, identifier: 'note', value: Draft",
          device_context: { screen_bounds: { width: 393, height: 852 } },
          phone_state: { foreground_app: "com.example.notes" },
          metrics: { settle: { settled: true } },
        });
      case "/gestures/tap":
        return Response.json({ message: "ok" });
      case "/inputs/type": {
        const { text } = JSON.parse(String(init?.body));
        sent.push(text);
        if (text.includes(reject)) {
          return Response.json({ error: `no HID key mapping for '${reject}'; nothing typed` }, { status: 400 });
        }
        return Response.json({ message: "entered text" });
      }
      default:
        throw new Error("Unexpected driver request: " + url);
    }
  }) as typeof fetch;
  try {
    const outcome = await runLocal({
      task: "Append to a note", platform: "ios", artifactDir: dir, silent: true,
      driver: new WdaDriver("http://127.0.0.1:8100", dir, { fetch: fakeFetch }),
      request: {
        read: "tree", stealth_input: stealth,
        interact_direct: { type: "fill", selector: { res: "note" }, clear: false, text },
      },
    });
    return { outcome, sent };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test.each([
  { mode: "targeted", stealth: false, first: "Please bring the projector and spare cables to the meeting. " },
  { mode: "stealth", stealth: true, first: "a".repeat(750) },
])("a later HID refusal never replays an accepted $mode append", async ({ stealth, first }) => {
  const rest = "I\u2019ll bring lunch. 🌱";
  const text = first + rest;
  const { outcome, sent } = await append(text, { stealth });
  expect(sent).toEqual([first, rest]);
  expect(outcome).toMatchObject({
    status: "resolved",
    payload: { status: "failed", message: expect.stringContaining(`${first.length} of ${text.length} characters`) },
  });
});

test("a first chunk HID refusal can still retry with plain punctuation", async () => {
  const first = "I\u2019ll bring the projector and spare cables to the meeting. ";
  const rest = "Please save a seat.";
  const { outcome, sent } = await append(first + rest, { reject: "\u2019" });
  expect(sent).toEqual([first, "I'll bring the projector and spare cables to the meeting. ", rest]);
  expect(outcome).toMatchObject({ status: "resolved", payload: { status: "completed" } });
});
