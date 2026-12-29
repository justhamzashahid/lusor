import { expect, test } from "bun:test";
import { AdbDriver } from "@lusor/local/drivers/adb";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DirectAction } from "../src/interact-direct.js";
import { runLocal } from "../src/run-local.js";

// Exercise the direct action through the real engine, transport and ADB driver.
// Only the phone is simulated. Its value after typing is independent of what was sent.
async function runTyping(before: string, action: DirectAction, after: string) {
  const dir = mkdtempSync(join(tmpdir(), "lusor-append-"));
  try {
    const adb = join(dir, "adb");
    for (const [state, text] of Object.entries({ before, after })) {
      writeFileSync(adb + "." + state, `<hierarchy><node text="${text}" class="android.widget.EditText" ` +
        'resource-id="app:id/title" package="com.example" clickable="true" enabled="true" focused="true" bounds="[32,208][688,296]"/></hierarchy>');
    }
    writeFileSync(adb, `#!/bin/sh
case "$4" in
  *dumpsys*) echo 'mShowingLockscreen=false mAwake=true' ;;
  wm) echo 'Physical size: 720x1280' ;;
  getprop) echo 33 ;;
  input)
    echo "$5 $6 $7" >> "$0.log"
    if [ "$5" = text ]; then touch "$0.typed"; fi ;;
  uiautomator)
    if [ -f "$0.typed" ]; then cat "$0.after"; else cat "$0.before"; fi ;;
esac
`, { mode: 0o755 });
    const outcome = await runLocal({
      task: "Edit title", platform: "android", serial: "test", artifactDir: dir, silent: true,
      driver: new AdbDriver("test", dir, adb),
      request: { read: "tree", interact_direct: action },
    });
    return { outcome, inputs: readFileSync(adb + ".log", "utf8").trim().split("\n") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function append(text: string): DirectAction {
  return { type: "fill", selector: { res: "app:id/title" }, text, clear: false };
}

test("a targeted append focuses once and moves to the end before typing", async () => {
  const { outcome, inputs } = await runTyping("Quarterly Retrospective", append(" draft"), "Quarterly Retrospective draft");
  expect(inputs).toEqual(["tap 360 252", "keycombination 113 123", "text %sdraft"]);
  expect(outcome).toMatchObject({ status: "resolved", payload: { status: "completed" } });
});

test("plain type preserves the current cursor position", async () => {
  const { outcome, inputs } = await runTyping("abcd", { type: "type", text: "X", clear: false }, "abXcd");
  expect(inputs).toEqual(["text X"]);
  expect(outcome).toMatchObject({ status: "resolved", payload: { status: "completed" } });
});

test.each([
  ["Quarterly Retrospective", " draft", "Quarterly  draft"],
  ["cedar@example.test", ".au", ".au"],
  ["cedar@example.test.au", ".au", "cedar@example.test.au"],
  ["Quarterly", " ", "Quarterly"],
  ["Quarterly", " draft", "   "],
  ["Quarterly", " draft", "***"],
])("does not retry an unconfirmed append to '%s' with suffix '%s' and result '%s'", async (before, suffix, after) => {
  const { outcome, inputs } = await runTyping(before, append(suffix), after);
  expect(outcome).toMatchObject({
    status: "resolved",
    payload: { status: "failed", message: expect.stringContaining("could not confirm") },
  });
  expect(inputs.filter((c) => c.startsWith("text "))).toHaveLength(1);
});
