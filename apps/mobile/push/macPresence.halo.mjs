import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

const run = NodeUtil.promisify(NodeChildProcess.execFile);

// Read focus and physical input only when a turn finishes. No Accessibility access needed.
const probe = `
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
ObjC.bindFunction("CGSessionCopyCurrentDictionary", ["id", []]);
const session = ObjC.deepUnwrap($.CGSessionCopyCurrentDictionary());
const active = ObjC.unwrap($.NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier);
const idleSeconds = $.CGEventSourceSecondsSinceLastEventType(1, 0xffffffff);
active === "com.columbuslabs.halo.desktop" &&
  session.kCGSSessionOnConsoleKey === true &&
  !session.CGSSessionScreenIsLocked &&
  idleSeconds >= 0 && idleSeconds < 300;
`;

export async function isMonitoringHalo() {
  try {
    const { stdout } = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", probe], {
      timeout: 1000,
    });
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}
