// A253 (2026-12-19, the user's request: "the opencast network desk external channels for the guide
// should also be able to use pdfs"): a PDF as an external station's schedule, read as a spreadsheet
// of another kind. Its text is rebuilt into rows and cells from where it sits on the page
// (lib/sheetPdf.ts), and lib/sheetSchedule.ts reads the rows as it reads any sheet. Every PDF here
// is made in the test (./pdfFixtures.ts) and made up; no network: every fetch is a fake.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { schema } from "@opencast/db";
import { readScheduleAt, type Fetch } from "../src/v1/modules/network/external.js";
import { detectScheduleFormat } from "../src/v1/lib/schedules.js";
import { isSheetAddress, kindFromName, kindFromType } from "../src/v1/lib/sheetFiles.js";
import { isPdf, PDF_WORDS, readPdf } from "../src/v1/lib/sheetPdf.js";
import { readSheetSchedule, sheetAirings, type SheetEntry } from "../src/v1/lib/sheetSchedule.js";
import { anon, createHarness, market, type Harness, type User } from "./harness.js";
import { gridText, helvetica, lockedPdf, pagesPdf, pdfOf, scannedPdf, type Placed } from "./pdfFixtures.js";

const NY = "America/New_York";
const hm = (m: number | null) => (m === null ? null : `${m >= 1440 ? "+" : ""}${String(Math.floor((m % 1440) / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
const rows = (entries: SheetEntry[]) => entries.map((e) => [e.date ?? e.day, hm(e.start), hm(e.end), e.title]);
const schedule = async (bytes: Uint8Array, now = "2026-10-04T16:00:00Z") => {
  const t = await readPdf(bytes);
  return { table: t, sheet: readSheetSchedule(t.rows, t.continues, new Date(now)) };
};

describe("a PDF's table, rebuilt from where its words sit", () => {
  it("reads a week grid with times in the cells: centred cells, a title wrapped onto two lines, a note naming the zone, a page number", async () => {
    const font = await helvetica();
    // As Excel prints it: cells centred and at the bottom of their row, so a wrapped title's first
    // line sits above the row's other cells; "Drive-" breaks at its hyphen.
    const grid = gridText(
      [
        ["Friday 10/09", "Saturday 10/10", "Sunday 10/11"],
        ["Space Rangers 6:00 AM", "Puppet Kitchen 6:00 AM", "Puppet Kitchen 6:30 AM"],
        ["Office Dogs 6:25 AM", "Garage Band Hour 6:30 AM", "Garage Band Hour 7:00 AM"],
        ["Night at the Drive-\nIn (1987) 8:30 PM", "Detective Raccoon\nat 8:40 PM", "Cooking With Grandma 8:35 PM"],
        ["Late Laughs 11:50 PM", "Late Laughs 11:45 PM", "Late Laughs 11:55 PM"],
        ["Static Hour 12:15 AM", "Night Owls 1:00 AM", "Sign-off 2:00 AM"]
      ],
      { left: 40, widths: [170, 170, 170], top: 110, align: "center", valign: "bottom" },
      font
    );
    const bytes = await pdfOf([[{ text: "Attic Channel: this week. All times eastern standard time.", x: 40, y: 60, size: 12 }, ...grid.placed, { text: "1", x: 303, y: 760, size: 8 }]]);
    const { table, sheet } = await schedule(bytes);
    expect(table).toMatchObject({ kind: "pdf", tab: null, tabs: [] });
    expect(table.continues.size).toBe(0);
    expect(table.rows).toEqual([
      ["Attic Channel: this week. All times eastern standard time."],
      // The space under the title, wider than the rows are apart: a blank row, as in a sheet.
      [],
      ["Friday 10/09", "Saturday 10/10", "Sunday 10/11"],
      ["Space Rangers 6:00 AM", "Puppet Kitchen 6:00 AM", "Puppet Kitchen 6:30 AM"],
      ["Office Dogs 6:25 AM", "Garage Band Hour 6:30 AM", "Garage Band Hour 7:00 AM"],
      ["Night at the Drive-In (1987) 8:30 PM", "Detective Raccoon at 8:40 PM", "Cooking With Grandma 8:35 PM"],
      ["Late Laughs 11:50 PM", "Late Laughs 11:45 PM", "Late Laughs 11:55 PM"],
      ["Static Hour 12:15 AM", "Night Owls 1:00 AM", "Sign-off 2:00 AM"]
    ]);
    expect(sheet).toMatchObject({ layout: "week_grid", weekly: false, firstDay: "Friday 10/09", lastDay: "Sunday 10/11", zone: NY, skippedCount: 0 });
    expect(rows(sheet.entries)).toEqual([
      ["2026-10-09", "06:00", "06:25", "Space Rangers"],
      ["2026-10-09", "06:25", "20:30", "Office Dogs"],
      ["2026-10-09", "20:30", "23:50", "Night at the Drive-In (1987)"],
      ["2026-10-09", "23:50", "+00:15", "Late Laughs"],
      ["2026-10-09", "+00:15", "+06:00", "Static Hour"],
      ["2026-10-10", "06:00", "06:30", "Puppet Kitchen"],
      ["2026-10-10", "06:30", "20:40", "Garage Band Hour"],
      ["2026-10-10", "20:40", "23:45", "Detective Raccoon"],
      ["2026-10-10", "23:45", "+01:00", "Late Laughs"],
      ["2026-10-10", "+01:00", "+06:30", "Night Owls"],
      ["2026-10-11", "06:30", "07:00", "Puppet Kitchen"],
      ["2026-10-11", "07:00", "20:35", "Garage Band Hour"],
      ["2026-10-11", "20:35", "23:55", "Cooking With Grandma"],
      ["2026-10-11", "23:55", "+02:00", "Late Laughs"],
      ["2026-10-11", "+02:00", null, "Sign-off"]
    ]);
    const airings = sheetAirings(sheet.entries, NY, new Date("2026-10-09T00:00:00Z"), new Date("2026-10-12T12:00:00Z"));
    expect(airings.slice(0, 3).map((a) => [a.summary, a.start.toISOString(), a.end?.toISOString() ?? null])).toEqual([
      ["Space Rangers", "2026-10-09T10:00:00.000Z", "2026-10-09T10:25:00.000Z"],
      ["Office Dogs", "2026-10-09T10:25:00.000Z", "2026-10-10T00:30:00.000Z"],
      ["Night at the Drive-In (1987)", "2026-10-10T00:30:00.000Z", "2026-10-10T03:50:00.000Z"]
    ]);
  });

  it("leaves a wrapped line on its own when joining it would break the show's time, and says it was skipped", async () => {
    // Left-aligned, at the top of the row (a word processor's table): the second line is "(1987)".
    const grid = gridText(
      [
        ["Mon", "Tue"],
        ["Office Dogs 6:25 AM", "News 6:00 AM"],
        ["Night at the Drive-In 8:30 PM\n(1987)", "Weather 6:30 AM"],
        ["Late Laughs 11:50 PM", "Sports 7:00 AM"]
      ],
      { widths: [200, 200], valign: "top" }
    );
    const { table, sheet } = await schedule(await pdfOf([grid.placed]));
    expect(table.rows).toEqual([
      ["Mon", "Tue"],
      ["Office Dogs 6:25 AM", "News 6:00 AM"],
      ["Night at the Drive-In 8:30 PM", "Weather 6:30 AM"],
      // Joined, "Night at the Drive-In 8:30 PM (1987)" would have its time at neither end (and be
      // skipped); the line below is as far as the next row, so it isn't joined there either.
      ["(1987)"],
      ["Late Laughs 11:50 PM", "Sports 7:00 AM"]
    ]);
    // The show stays; the line on its own is skipped (and said), so the show has no end.
    expect(sheet).toMatchObject({ weekly: true, skippedCount: 1, skipped: [{ text: "(1987)", where: "Mon, row 4", why: "no_time" }] });
    expect(rows(sheet.entries)).toEqual([
      ["mon", "06:25", "20:30", "Office Dogs"],
      ["mon", "20:30", null, "Night at the Drive-In"],
      ["mon", "23:50", null, "Late Laughs"],
      ["tue", "06:00", "06:30", "News"],
      // Tuesday's cell beside "(1987)" is blank: nothing listed until the next start.
      ["tue", "06:30", null, "Weather"],
      ["tue", "07:00", null, "Sports"]
    ]);
  });

  it("reads a week grid with a column of times down the side, the times right-aligned", async () => {
    const font = await helvetica();
    const times = gridText([["Pacific time"], ["6:00 AM"], ["6:30 AM"], ["7:00 AM"], ["10:00 AM"]], { left: 36, widths: [80], align: "right" }, font);
    const days = gridText(
      [
        ["Mon", "Tue", "Wed"],
        ["Morning News", "Morning News", "Morning News"],
        ["Cartoon Vault", "", "Cartoon Vault"],
        ["Office Dogs", "Puppet Kitchen", "Office Dogs"],
        ["Sign-off", "Sign-off", "Sign-off"]
      ],
      { left: 116, widths: [120, 120, 120] }
    );
    const { table, sheet } = await schedule(await pdfOf([[...times.placed, ...days.placed]]));
    expect(table.rows).toEqual([
      ["Pacific time", "Mon", "Tue", "Wed"],
      ["6:00 AM", "Morning News", "Morning News", "Morning News"],
      ["6:30 AM", "Cartoon Vault", "", "Cartoon Vault"],
      ["7:00 AM", "Office Dogs", "Puppet Kitchen", "Office Dogs"],
      ["10:00 AM", "Sign-off", "Sign-off", "Sign-off"]
    ]);
    expect(sheet).toMatchObject({ layout: "time_grid", weekly: true, zone: "America/Los_Angeles" });
    expect(rows(sheet.entries).filter((r) => r[0] === "tue")).toEqual([
      ["tue", "06:00", "06:30", "Morning News"],
      ["tue", "07:00", "10:00", "Puppet Kitchen"],
      ["tue", "10:00", null, "Sign-off"]
    ]);
  });

  it("reads a list under a header row (Date, Time, Title, Length), a title wrapped in its cell, across two pages with the header repeated", async () => {
    const header = ["Date", "Time", "Title", "Length"];
    const page = (top: Placed[], body: string[][], n: number) => {
      const g = gridText([header, ...body], { left: 36, widths: [90, 70, 260, 60], top: 96, valign: "top" });
      return [...top, ...g.placed, { text: `Page ${n} of 2`, x: 280, y: 765, size: 8 }];
    };
    const banner: Placed[] = [{ text: "Loma Community TV: October", x: 36, y: 60, size: 14 }];
    const bytes = await pdfOf([
      page(
        banner,
        [
          ["10/09/2026", "6:00 PM", "Loma Evening News", "30"],
          ["10/09/2026", "6:30 PM", "City Council Meeting: Budget\nHearing, Part Two (Live)", "90"],
          ["10/09/2026", "8:00 PM", "Garden Hour", ""]
        ],
        1
      ),
      page(
        banner,
        [
          ["10/10/2026", "9:00 AM", "Saturday Cartoons", "60"],
          ["10/10/2026", "10:00 AM", "High School Football", "180"]
        ],
        2
      )
    ]);
    const { table, sheet } = await schedule(bytes);
    expect(table.rows).toEqual([
      ["Loma Community TV: October"],
      [],
      ["Date", "Time", "Title", "Length"],
      ["10/09/2026", "6:00 PM", "Loma Evening News", "30"],
      ["10/09/2026", "6:30 PM", "City Council Meeting: Budget Hearing, Part Two (Live)", "90"],
      ["10/09/2026", "8:00 PM", "Garden Hour"],
      // Page 2: its banner, header row and page numbers dropped; its rows run on.
      ["10/10/2026", "9:00 AM", "Saturday Cartoons", "60"],
      ["10/10/2026", "10:00 AM", "High School Football", "180"]
    ]);
    expect(sheet).toMatchObject({ layout: "list", firstDate: "2026-10-09", lastDate: "2026-10-10" });
    expect(rows(sheet.entries)).toEqual([
      ["2026-10-09", "18:00", "18:30", "Loma Evening News"],
      ["2026-10-09", "18:30", "20:00", "City Council Meeting: Budget Hearing, Part Two (Live)"],
      ["2026-10-09", "20:00", null, "Garden Hour"],
      ["2026-10-10", "09:00", "10:00", "Saturday Cartoons"],
      ["2026-10-10", "10:00", "13:00", "High School Football"]
    ]);
  });

  it("joins a day header set over two lines, leaves sideways text out, and reads a rotated page as it's seen", async () => {
    const grid = gridText(
      [
        ["Monday\n10/05", "Tuesday\n10/06"],
        ["News 6:00 PM", "News 6:00 PM"],
        ["Film 8:00 PM", "Sports 7:00 PM"]
      ],
      { widths: [150, 150], valign: "top", top: 120 }
    );
    const { table, sheet } = await schedule(await pdfOf([[...grid.placed, { text: "DRAFT, NOT FOR AIR", x: 20, y: 400, size: 30, sideways: true }]]));
    expect(table.rows).toEqual([
      ["Monday 10/05", "Tuesday 10/06"],
      ["News 6:00 PM", "News 6:00 PM"],
      ["Film 8:00 PM", "Sports 7:00 PM"]
    ]);
    expect(sheet).toMatchObject({ firstDate: "2026-10-05", lastDate: "2026-10-06" });
    // A landscape page kept as a portrait one turned (/Rotate 90): its text, set sideways on the
    // page, reads across once turned, and the sideways text is what's left out.
    const turned = grid.placed.map((p) => ({ ...p, x: p.y, y: 792 - p.x, sideways: true }));
    const rotated = await readPdf(await pdfOf([turned], { rotate: 90 }));
    expect(rotated.rows).toEqual(table.rows);
  });
});

describe("a PDF that can't be read", () => {
  it("says a scan is a picture with no text to read; a locked PDF, a damaged one, one too long and one too big say so too", async () => {
    await expect(readPdf(await scannedPdf())).rejects.toMatchObject({ code: "scanned_pdf", message: "This PDF is a picture of the schedule (a scan), so there's no text to read. Ask for the PDF the schedule was made from, or a spreadsheet." });
    await expect(readPdf(lockedPdf())).rejects.toMatchObject({ code: "locked_pdf", message: PDF_WORDS.locked });
    await expect(readPdf(new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<< /Type /Catal"))).rejects.toMatchObject({ code: "damaged_pdf", message: PDF_WORDS.damaged });
    await expect(readPdf(new Uint8Array([1, 2, 3, 4]))).rejects.toMatchObject({ code: "damaged_pdf" });
    await expect(readPdf(new TextEncoder().encode("<!DOCTYPE html><html>Sign in</html>"))).rejects.toMatchObject({ code: "web_page" });
    await expect(readPdf(await pagesPdf(51))).rejects.toMatchObject({ code: "too_many_pages", message: PDF_WORDS.pages });
    await expect(readPdf(new Uint8Array(2 * 1024 * 1024 + 1))).rejects.toMatchObject({ code: "too_big" });
    // 50 pages is read (each only a page number: nothing left).
    expect((await readPdf(await pagesPdf(50))).rows).toEqual([]);
  });
});

describe("PDF links", () => {
  it("knows a PDF by its address, its type or its bytes", async () => {
    expect(isSheetAddress("https://attic.example.org/schedule/week-41.PDF?dl=1")).toBe(true);
    expect(kindFromName("week.pdf")).toBe("pdf");
    expect(kindFromType("application/pdf")).toBe("pdf");
    expect(isPdf(await pagesPdf(1))).toBe(true);
    expect(detectScheduleFormat("https://attic.example.org/download", "application/pdf", "%PDF-1.7")).toBe("sheet");
    expect(detectScheduleFormat("https://attic.example.org/download", "application/octet-stream", "%PDF-1.4\n%âãÏÓ")).toBe("sheet");
  });

  it("reads a link that answers with a PDF, by its type or its name, and says what's wrong with one it can't read", async () => {
    const now = new Date("2026-10-04T16:00:00Z");
    const grid = gridText([["Mon", "Tue"], ["News 6:00 PM", "News 6:00 PM"], ["Film 8:00 PM", "Film 8:00 PM"]], { widths: [150, 150] });
    const good = await pdfOf([grid.placed]);
    const serve = (body: Uint8Array, type: string): Fetch => (async () => new Response(Buffer.from(body), { headers: { "content-type": type } })) as Fetch;
    const got = await readScheduleAt("https://attic.example.org/download?id=41", null, serve(good, "application/pdf"), {}, NY, now);
    expect(got).toMatchObject({ format: "sheet", table: { kind: "pdf", tab: null, tabs: [] }, sheet: { layout: "week_grid", weekly: true } });
    const byName = await readScheduleAt("https://attic.example.org/week.pdf", "sheet", serve(good, "application/octet-stream"), {}, NY, now);
    expect(byName).toMatchObject({ format: "sheet", table: { kind: "pdf" } });
    await expect(readScheduleAt("https://attic.example.org/week.pdf", null, serve(await scannedPdf(), "application/pdf"), {}, NY, now)).rejects.toMatchObject({ code: "scanned_pdf" });
    await expect(readScheduleAt("https://attic.example.org/week.pdf", null, serve(new TextEncoder().encode("<!doctype html><html>Sign in</html>"), "text/html"), {}, NY, now)).rejects.toMatchObject({
      code: "not_a_spreadsheet"
    });
  });
});

// ---- On the desk ----

describe("a PDF as a listing's schedule", () => {
  let h: Harness;
  let dee: User;
  let marketId: string;
  let id: string;
  let weekly: Uint8Array;
  const LINK = "https://attic.example.org/schedules/loop-week.pdf";
  const fn = (async (input: RequestInfo | URL) => {
    if (String(input) !== LINK) throw new TypeError("fetch failed");
    return new Response(Buffer.from(weekly), { headers: { "content-type": "application/pdf" } });
  }) as Fetch;
  const airings = async () =>
    (await h.db.select().from(schema.listedAirings).where(eq(schema.listedAirings.listedSourceId, id)).orderBy(asc(schema.listedAirings.startsAt))).map((a) => [a.title, a.startsAt.toISOString(), a.endsAt?.toISOString() ?? null]);
  const upload = (body: Uint8Array, name: string) => dee.post(`/v1/admin/listed-sources/${id}/schedule-file`).attach("file", Buffer.from(body), name);

  beforeAll(async () => {
    h = await createHarness({ externalFetch: fn });
    // Thursday, October 8, 9:00 am in the Inland Empire (Pacific).
    h.clock.set("2026-10-08T16:00:00.000Z");
    dee = await h.signIn("Dee A.", { admin: true });
    marketId = (await market(h)).id;
    const grid = gridText(
      [
        ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
        ["", ...Array(5).fill("Morning Show 7:00 AM"), "Cartoons 8:00 AM", "Cartoons 8:00 AM"],
        ["", ...Array(5).fill("Movie 8:00 PM"), "Movie 9:00 PM", "Movie 9:00 PM"]
      ],
      { left: 20, widths: [10, 80, 80, 80, 80, 80, 80, 80], top: 90, size: 7 }
    );
    weekly = await pdfOf([[{ text: "All times Pacific", x: 36, y: 60, size: 11 }, ...grid.placed]]);
    id = (
      await dee
        .post("/v1/admin/listed-sources", { marketId, band: "tv", channel: "47.1", callSign: "LOOP", name: "Loop Channel", streamUrl: "https://attic.example.org/loop/index.m3u8", plays: "stream_link", evidence: { publicBasis: "A volunteer channel's public stream" } })
        .expect(201)
    ).body.id as string;
  }, 60_000);
  afterAll(() => h.close());

  it("previews an uploaded PDF and a PDF's link without saving either", async () => {
    const res = await dee.post("/v1/admin/listed-sources/schedule-preview").attach("file", Buffer.from(weekly), "loop-week.pdf").field("sourceId", id).expect(200);
    expect(res.body).toMatchObject({
      format: "sheet",
      upcoming: 29,
      timeZone: "America/Los_Angeles",
      sheet: { kind: "pdf", tab: null, tabs: [], layout: "week_grid", weekly: true, shows: 14, firstDay: "Mon", lastDay: "Sun", timeZoneFrom: "sheet", skippedCount: 0 }
    });
    expect(res.body.airings.slice(0, 2)).toEqual([
      { title: "Morning Show", startsAt: "2026-10-08T14:00:00.000Z", endsAt: "2026-10-09T03:00:00.000Z" },
      { title: "Movie", startsAt: "2026-10-09T03:00:00.000Z", endsAt: null }
    ]);
    const link = await dee.post("/v1/admin/listed-sources/schedule-preview").field("calendarUrl", LINK).field("marketId", marketId).expect(200);
    expect(link.body).toMatchObject({ format: "sheet", upcoming: 29, sheet: { kind: "pdf", shows: 14 } });
    expect(await airings()).toEqual([]);
  });

  it("refuses a scan, a locked PDF and a damaged one in plain words, and saves nothing", async () => {
    const scan = await dee.post("/v1/admin/listed-sources/schedule-preview").attach("file", Buffer.from(await scannedPdf()), "scan.pdf").field("sourceId", id).expect(422);
    expect(scan.body.error).toMatchObject({ code: "scanned_pdf", message: PDF_WORDS.scan });
    expect((await upload(await scannedPdf(), "scan.pdf").expect(422)).body.error.code).toBe("scanned_pdf");
    expect((await upload(lockedPdf(), "locked.pdf").expect(422)).body.error).toMatchObject({ code: "locked_pdf", message: PDF_WORDS.locked });
    expect((await upload(new TextEncoder().encode("%PDF-1.4"), "week.pdf").expect(422)).body.error.code).toBe("damaged_pdf");
    // A PDF with text but no times in it: no shows, as a sheet without them.
    const notes = await pdfOf([[{ text: "Our schedule is on the website", x: 36, y: 60 }]]);
    expect((await upload(notes, "notes.pdf").expect(422)).body.error.code).toBe("no_event_data");
    expect((await dee.get(`/v1/admin/listed-sources/${id}/changes`).expect(200)).body).toEqual([]);
  });

  it("keeps what was read from an uploaded PDF as the listing's schedule, made into airings at once", async () => {
    const res = await upload(weekly, "loop-week.pdf").expect(200);
    expect(res.body).toMatchObject({
      calendarSync: "synced",
      upcoming: 28,
      schedule: {
        source: "file",
        format: "sheet",
        file: { name: "loop-week.pdf", kind: "pdf", bytes: weekly.byteLength, uploadedBy: "Dee A." },
        sheet: { kind: "pdf", tab: null, tabs: [], layout: "week_grid", weekly: true, shows: 14, timeZone: "America/Los_Angeles", timeZoneFrom: "sheet" }
      }
    });
    const [change] = (await dee.get(`/v1/admin/listed-sources/${id}/changes`).expect(200)).body;
    expect(change.fields).toContainEqual({ field: "scheduleFile", from: null, to: "loop-week.pdf, 14 shows" });
    expect((await airings()).slice(0, 2)).toEqual([
      ["Morning Show", "2026-10-08T14:00:00.000Z", "2026-10-09T03:00:00.000Z"],
      ["Movie", "2026-10-09T03:00:00.000Z", null]
    ]);
    const dial = await anon(h).get("/v1/markets/inland-empire/dial").expect(200);
    expect(dial.body.rows.find((r: { station: { callSign: string } }) => r.station.callSign === "LOOP").external).toMatchObject({ schedule: "feed" });
  });

  it("reads a PDF's link on save and hourly, as a spreadsheet's", async () => {
    const saved = await h.services.network.updateListedSource(null, id, { schedule: { source: "feed", calendarUrl: LINK } }, fn);
    expect(saved).toMatchObject({ calendarSync: "synced", upcoming: 28, schedule: { source: "feed", format: "sheet", url: LINK, file: null, sheet: { kind: "pdf", shows: 14 } } });
    h.clock.advance(60 * 60_000);
    await h.services.network.syncExternalSchedules({ fetch: fn });
    expect((await airings()).length).toBeGreaterThan(0);
  });
});
