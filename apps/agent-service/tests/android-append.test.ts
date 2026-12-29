import { expect, test } from "bun:test";
import { AdbDriver } from "@lusor/local/drivers/adb";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DirectAction } from "../src/interact-direct.js";
import { runLocal } from "../src/run-local.js";

type Field = { text: string; hint?: string; id?: string; className?: string };

function fieldXml(value: string | Field): string {
  const { text, hint, id = "title", className = "EditText" }: Field = typeof value === "string" ? { text: value } : value;
  const hintAttr = hint ? ` hint="${hint}"` : "";
  return `<hierarchy><node text="${text}"${hintAttr} class="android.widget.${className}" resource-id="app:id/${id}" ` +
    'package="com.example" clickable="true" enabled="true" focused="true" bounds="[32,208][688,296]"/></hierarchy>';
}

// Exercise the direct action through the real engine, transport and ADB driver.
// Only the phone is simulated. A null result models a failed capture after typing.
async function runTyping(before: string | Field, action: DirectAction, after: string | Field | null) {
  const dir = mkdtempSync(join(tmpdir(), "lusor-append-"));
  try {
    const adb = join(dir, "adb");
    writeFileSync(adb + ".before", fieldXml(before));
    writeFileSync(adb + ".after", after === null ? "" : fieldXml(after));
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

test("an empty field showing its hint has no text to preserve", async () => {
  const hint = "Event title";
  const { outcome, inputs } = await runTyping({ text: hint, hint }, append("Planning"), { text: "Planning", hint });
  expect(outcome).toMatchObject({ status: "resolved", payload: { status: "completed" } });
  expect(inputs.filter((c) => c.startsWith("text "))).toEqual(["text Planning"]);
});

test("a hint does not excuse losing real text during an append", async () => {
  const hint = "Event title";
  const { outcome } = await runTyping({ text: "Planning", hint }, append(" draft"), { text: " draft", hint });
  expect(outcome).toMatchObject({ payload: { status: "failed", message: expect.stringContaining("could not confirm") } });
});

test("an unavailable capture after a successful append does not fail or repeat the input", async () => {
  const { outcome, inputs } = await runTyping("Planning", append(" draft"), null);
  expect(outcome).toMatchObject({ status: "resolved", payload: { status: "completed" } });
  expect(inputs.filter((c) => c.startsWith("text "))).toEqual(["text %sdraft"]);
});

test.each([
  { after: { text: "Saved", id: "label", className: "TextView" }, message: "no text field on screen" },
  { after: { text: "Other", id: "other" }, message: "input field that now has focus" },
  { after: { text: "Planning" }, message: "the field reads" },
])("preserves the append diagnostic for $message", async ({ after, message }) => {
  const { outcome, inputs } = await runTyping("Planning", append(" draft"), after);
  expect(outcome).toMatchObject({ payload: { status: "failed", message: expect.stringContaining(message) } });
  expect(inputs.filter((c) => c.startsWith("text "))).toHaveLength(1);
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
