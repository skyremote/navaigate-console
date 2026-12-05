// The recorder runs in the native Navi app. This client can reach it only
// through its private Unix socket on the machine running BB.
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import type { CalendarAccess, UpcomingEvent } from "./navi-upcoming";

export const recordingRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }).strict(),
  // The title names the recording after a calendar meeting. Only a Navi that
  // reads the calendar accepts it, so the client leaves it out for older ones.
  z.object({ action: z.literal("start"), title: z.string().trim().min(1).max(120).optional() }).strict(),
  z.object({ action: z.literal("stop"), id: z.string().uuid() }).strict(),
]);
type RecordingRequest = z.infer<typeof recordingRequestSchema>;
type CalendarRequest = { action: "upcoming" } | { action: "calendar-access" };

const statusSchema = z.object({
  recording: z.boolean(),
  finishing: z.boolean(),
  id: z.string(),
  title: z.string(),
  elapsedMs: z.number().int().nonnegative(),
  warning: z.string(),
});
export const recordingStateSchema = statusSchema.extend({
  available: z.boolean(),
  reason: z.string().nullable(),
});
export type RecordingState = z.infer<typeof recordingStateSchema>;

const failureSchema = z.object({ ok: z.literal(false), error: z.string().min(1).max(4096) });
const replySchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), status: statusSchema }),
  failureSchema,
]);
type Reply = z.infer<typeof replySchema>;

export const upcomingEventSchema = z.object({
  key: z.string().min(1).max(400),
  title: z.string().max(200),
  startMs: z.number().int(),
  endMs: z.number().int(),
  allDay: z.boolean(),
  attendees: z.array(z.string().max(120)).max(12),
  declined: z.boolean(),
  calendar: z.string().max(120),
});
const calendarReplySchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    status: statusSchema,
    calendar: z.object({
      access: z.enum(["granted", "needed", "denied", "unsupported"]),
      events: z.array(upcomingEventSchema).max(50),
    }),
  }),
  failureSchema,
]);

export const upcomingStateSchema = z.object({
  access: z.enum(["granted", "needed", "denied", "unsupported", "update-needed", "offline"]),
  events: z.array(upcomingEventSchema),
  /** True while Navi records or is finishing a recording, straight from the recorder. */
  recording: z.boolean(),
});
export type UpcomingState = { access: CalendarAccess; events: UpcomingEvent[]; recording: boolean };

const idle = {
  recording: false,
  finishing: false,
  id: "",
  title: "",
  elapsedMs: 0,
  warning: "",
};
const offline = "Open the updated Navi app on this Mac to control recording.";
const maxReplyBytes = 16 * 1024;

class RecorderUnavailable extends Error {}

function recorderPath(db: string): string {
  const path = db.startsWith("~/") ? join(homedir(), db.slice(2)) : resolve(db);
  return join(dirname(path), "bb-meeting", "control.sock");
}

function readReply<T>(
  path: string,
  request: RecordingRequest | CalendarRequest,
  schema: { parse(value: unknown): T },
): Promise<T> {
  return new Promise((resolveReply, rejectReply) => {
    const socket = createConnection(path);
    const timer = setTimeout(() => {
      socket.destroy(new Error("Navi took too long to reply. Check the recorder status and try again."));
    }, request.action === "start" ? 12_000 : 3_000);
    socket.setEncoding("utf8");
    let output = "";
    socket.once("connect", () => socket.write(JSON.stringify(request) + "\n"));
    socket.on("data", (chunk: string) => {
      output += chunk;
      if (Buffer.byteLength(output) > maxReplyBytes) {
        socket.destroy(new Error("Navi returned an oversized recorder reply."));
        return;
      }
      const end = output.indexOf("\n");
      if (end < 0) return;
      try {
        resolveReply(schema.parse(JSON.parse(output.slice(0, end))));
      } catch {
        rejectReply(new Error("Navi returned an unreadable recorder reply."));
      } finally {
        socket.destroy();
      }
    });
    socket.once("end", () => rejectReply(new Error("Navi closed the recorder connection without replying.")));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") {
        rejectReply(new RecorderUnavailable(offline));
        return;
      }
      if (error.code) {
        rejectReply(new Error("BB couldn’t connect to Navi’s recorder on this Mac."));
        return;
      }
      rejectReply(error);
    });
    socket.once("close", () => clearTimeout(timer));
  });
}

export async function recordingControl(db: string, request: RecordingRequest): Promise<RecordingState> {
  if (process.platform !== "darwin") {
    const reason = "Recording controls in bb need the Mac Navi app. On Windows, start and stop recording in Navi itself.";
    if (request.action === "status") return { ...idle, available: false, reason };
    throw new Error(reason);
  }

  try {
    // A Navi that has not answered a calendar request may reject the extra field.
    const sent = request.action === "start" && !calendarCapable ? { action: "start" as const } : request;
    const reply: Reply = await readReply(recorderPath(db), sent, replySchema);
    if (!reply.ok) throw new Error(reply.error.replace(/\s+/g, " ").slice(0, 240));
    return { ...reply.status, available: true, reason: null };
  } catch (error) {
    if (request.action === "status" && error instanceof RecorderUnavailable) {
      return { ...idle, available: false, reason: error.message };
    }
    throw error;
  }
}

// Set once the running Navi has answered a calendar request, and cleared when
// it stops answering them (an older Navi was started instead).
let calendarCapable = false;

/**
 * Reads the upcoming meetings from Navi, or with `ask` has Navi show the
 * Mac's calendar permission prompt. Never throws: a Navi that is closed or too
 * old comes back as an access state the dropdown can explain.
 */
export async function upcomingMeetings(db: string, ask = false): Promise<UpcomingState> {
  const none = (access: CalendarAccess): UpcomingState => ({ access, events: [], recording: false });
  if (process.platform !== "darwin") return none("unsupported");
  try {
    const reply = await readReply(
      recorderPath(db),
      { action: ask ? "calendar-access" : "upcoming" },
      calendarReplySchema,
    );
    if (!reply.ok) {
      // An older Navi answers any request it does not know with an error.
      calendarCapable = false;
      return none("update-needed");
    }
    calendarCapable = true;
    return {
      access: reply.calendar.access,
      events: reply.calendar.events,
      recording: reply.status.recording || reply.status.finishing,
    };
  } catch {
    // Closed, slow or unreadable: say nothing rather than blame the version.
    return none("offline");
  }
}
