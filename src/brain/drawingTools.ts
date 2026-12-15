// Real drawing tools: search the indexed sets, read a sheet's text, LOOK at any part of a sheet,
// and put a crop on the user's phone. Answers must cite sheet + revision and use the current issue.
import { readFile } from "node:fs/promises";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { cropSheet, describeSheet, findSheet, listProjects, listSheets, locate, regionFor, scheduleRows, search, type Sheet } from "../drawings/library.js";
import { showSheet } from "./showTools.js";
import { saveTapPlan, showTapPlan } from "../drawings/tapPlan.js";
import { testSafe, type TurnCtx } from "./turn.js";

const READ = { annotations: { readOnlyHint: true } };
const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const err = (message: string) => json({ error: message });

const brief = (s: Sheet) => ({
  sheet_id: s.id,
  sheet_no: s.sheet_no,
  title: s.title,
  revision: s.revision,
  status: s.status,
  discipline: s.discipline,
  project: s.project,
  has_text: s.read_path === "text",
  confidence: s.confidence,
});

const where = {
  sheet: z.string().describe("Sheet number (e.g. A-2000) or a sheet_id from another drawing tool"),
  project: z.string().optional().describe("Drawing set / job name; needed if several jobs share sheet numbers"),
  region: z.enum(["whole", "title_block", "top_left", "top_right", "bottom_left", "bottom_right", "centre"]).optional(),
  box: z.array(z.number().min(0).max(1)).length(4).optional().describe("Exact region [x0, y0, x1, y1] as fractions of the page (0-1)"),
  around: z.string().optional().describe("Centre the view on this text, e.g. a door mark 'D2.14' or a note"),
  close: z.boolean().optional().describe("Tighter zoom around the text"),
};

export const drawingTools = (ctx: TurnCtx) =>
  testSafe(ctx, [
    tool(
      "list_drawing_sets",
      "List the drawing sets (jobs) Tavi has indexed, with sheet counts and any still indexing.",
      {},
      async () => json({ sets: listProjects() }),
      READ,
    ),
    tool(
      "list_sheets",
      "The drawing register for a set: sheet number, title, revision and status. Superseded sheets are hidden unless asked.",
      { project: z.string().optional(), discipline: z.string().optional(), include_superseded: z.boolean().optional() },
      async ({ project, discipline, include_superseded }) =>
        json({ sheets: listSheets({ project, discipline, includeSuperseded: include_superseded }).slice(0, 150).map(brief) }),
      READ,
    ),
    tool(
      "search_drawings",
      "Full-text search across every indexed sheet (door marks, room names, notes, specs, dimensions written as text). " +
        "Returns matching sheets with a snippet and where on the page it was found. Only the current issue unless asked.",
      { query: z.string(), project: z.string().optional(), include_superseded: z.boolean().optional() },
      async ({ query, project, include_superseded }) => json({ results: await search(query, { project, includeSuperseded: include_superseded }) }),
      READ,
    ),
    tool(
      "read_sheet",
      "Read all the text on one sheet (schedules, notes, labels). Sheets without a text layer return nothing: use view_drawing to look at them.",
      { sheet: where.sheet, project: where.project },
      async ({ sheet, project }) => {
        const s = findSheet(sheet, project);
        if (!s) return err(`No sheet "${sheet}" found. Use list_sheets or search_drawings.`);
        const { db } = await import("../store/db.js");
        const row = db.prepare("SELECT body FROM sheet_fts WHERE sheet_id = ?").get(s.id) as { body: string } | undefined;
        const text = row?.body ?? "";
        return json({
          sheet: brief(s),
          cite_as: describeSheet(s),
          // Dense schedule sheets run to ~30k characters; cutting them short drops rows.
          text: text.length > 32000 ? `${text.slice(0, 32000)}\n[... truncated; use view_drawing or search_drawings for the rest]` : text,
          note: s.read_path === "text" ? undefined : "This sheet has no text layer (outlined or scanned). Use view_drawing to look at it.",
        });
      },
      READ,
    ),
    tool(
      "view_drawing",
      "LOOK at a sheet or part of it: returns an image you can read (linework, dimensions, symbols, hatching, tags). " +
        "Start with region 'whole' for layout, then zoom with 'around' (text to centre on) or 'box'. Use this to check anything visual.",
      { ...where },
      async ({ sheet, project, region, box, around, close }) => {
        const s = findSheet(sheet, project);
        if (!s) return err(`No sheet "${sheet}" found. Use list_sheets or search_drawings.`);
        const b = await regionFor(s, { region, box, around, close });
        const c = await cropSheet(s, b);
        const data = (await readFile(c.path)).toString("base64");
        return {
          content: [
            { type: "image" as const, data, mimeType: "image/png" },
            {
              type: "text" as const,
              text: `${describeSheet(s)}. Region [${b.map((v) => v.toFixed(3)).join(", ")}] of the page (fractions, x0 y0 x1 y1). To zoom further, pass a box inside this one.`,
            },
          ],
        };
      },
      READ,
    ),
    tool(
      "find_on_sheet",
      "Where a piece of text appears on a sheet (boxes as page fractions), so you can view or show exactly that spot.",
      { sheet: where.sheet, project: where.project, text: z.string() },
      async ({ sheet, project, text }) => {
        const s = findSheet(sheet, project);
        if (!s) return err(`No sheet "${sheet}" found.`);
        return json({ sheet: brief(s), hits: await locate(s, text, 8) });
      },
      READ,
    ),
    tool(
      "schedule_rows",
      "Exact rows from every current schedule sheet of a set (door, window, finishes...). Give item numbers (door 0033.1, or " +
        "a type like D04S for every door of that type), or from_plan: a plan sheet, for every item numbered on that plan. " +
        "from_plan is how to answer 'which doors in area 1 / on level 2'. Rows come back word for word.",
      {
        project: z.string(),
        numbers: z.array(z.string()).optional(),
        from_plan: z.string().optional().describe("Plan sheet number, e.g. A2-201"),
        schedule: z.string().optional().describe("Words in the schedule sheets' title, e.g. 'door schedule'. Default 'schedule'"),
      },
      async ({ project, numbers, from_plan, schedule }) => {
        const plan = from_plan ? findSheet(from_plan, project) : undefined;
        if (from_plan && !plan) return err(`No sheet "${from_plan}" in ${project}. Use list_sheets.`);
        if (!plan && !numbers?.length) return err("Give numbers or from_plan.");
        const res = await scheduleRows(project, { numbers, fromPlan: plan, schedule });
        if (!res.schedules.length)
          return err(
            res.not_tables.length
              ? `The schedules in ${project} aren't laid out one item per row, so look them up with read_sheet or view_drawing: ${res.not_tables.slice(0, 12).join("; ")}`
              : `No schedule sheets in ${project} with "${schedule ?? "schedule"}" in the title. Use list_sheets.`,
          );
        return json({ plan: plan && describeSheet(plan), ...res });
      },
      READ,
    ),
    tool(
      "show_drawing",
      "Put a drawing on the owner's screen ('show me', 'where is it'): the real sheet, zoomable, opened at the spot that proves " +
        "your answer with what they asked about ringed. around: the text to ring and centre on (a door mark, a room name), or " +
        "several to ring more than one. Each call is one page they can swipe to (up to 5 a turn).",
      {
        sheet: where.sheet,
        project: where.project,
        region: where.region,
        box: where.box,
        around: z.union([z.string(), z.array(z.string()).max(6)]).optional().describe("Text to ring and centre on, e.g. 'D07', or ['D07', 'D08']"),
        caption: z.string().describe("One short line, e.g. 'Door D07, ground floor'"),
      },
      async ({ sheet, project, region, box, around, caption }) => {
        const r = await showSheet(ctx.turn, { sheet, project, region, box, around, caption });
        if ("error" in r) return err(r.error);
        const p = r.item.payload as { sheet_no: string | null; revision: string | null };
        return json({ showing: `${p.sheet_no ?? "sheet"} Rev ${p.revision ?? "?"}`, rings: r.marks, note: r.marks || !around ? undefined : "That text wasn't found on the sheet, so nothing is ringed." });
      },
    ),
    tool(
      "show_tap_plan",
      "Put a plan on the owner's screen that he can tap through: each item's tag on the sheet gets a light mark, and tapping " +
        "it brings up that item's details as one screen (closing it leaves the plan where it was). Use it when he wants to tap " +
        "things on a plan and see their details: door hardware by door, which window is this, the finish or fitting at each " +
        "tag. Get each item's rows word for word from schedule_rows (or read_sheet), never from memory. Each tag is found by its " +
        "exact text, whole words, everywhere it is printed on the sheet; give box for one that isn't text. picture: part of " +
        "another sheet shown on the card, e.g. the schedule's row (sheet + around: the text on that row) or a detail (sheet + " +
        "box). The answer lists tags not found: check how they are written with find_on_sheet and call again with the fixes. " +
        "For people without Tavi, save_tap_plan makes it a PDF and a web page.",
      {
        sheet: where.sheet,
        project: where.project,
        title: z.string().describe("One short line, e.g. 'Ground floor doors and their hardware'"),
        items: z.array(z.object({
          tag: z.string().min(1).max(40).describe("Exactly as printed on the plan, e.g. 'D01'"),
          title: z.string().max(200).describe("e.g. 'Store room door'"),
          rows: z.array(z.object({ label: z.string().max(200), value: z.string().max(2000) })).max(40).optional().describe("The details, label and value, e.g. {label: 'Lock', value: 'Passage set'}"),
          note: z.string().max(2000).optional(),
          box: where.box.describe("Only when the tag isn't text on the sheet: where it is, [x0, y0, x1, y1] page fractions"),
          picture: z.object({ sheet: where.sheet, project: where.project, around: z.string().optional().describe("Text on that sheet; its line is shown (a schedule's row)"), box: where.box, caption: z.string().max(200).optional() }).optional(),
        })).min(1).max(300),
      },
      async ({ sheet, project, title, items }) => {
        const r = await showTapPlan(ctx.test ? { ...ctx.turn, persist: false } : ctx.turn, { sheet, project, title, items });
        if ("error" in r) return json(r);
        const { item, ...rest } = r;
        const p = item.payload as { sheet_no: string | null; revision: string | null };
        return json({
          showing: `${p.sheet_no ?? "sheet"} Rev ${p.revision ?? "?"}`, item_id: item.id, ...rest,
          ...(rest.not_found ? { fix: "These tags weren't found on the sheet as whole words. Look them up with find_on_sheet (a tag may be written differently, or not be text), then call show_tap_plan again with the corrected tags or a box for each." } : {}),
        });
      },
    ),
    tool(
      "save_tap_plan",
      "Save a plan shown with show_tap_plan as two files for people without Tavi: a PDF (the plan with a link on each tag, and a " +
        "small phone-sized page for each item with a 'Back to plan' link) and one web page file that works the same in a " +
        "browser. Both come up on his screen to open or save (on the phone that's how he sends them on); the PDF is the one to send.",
      { item_id: z.string() },
      async ({ item_id }) => json(await saveTapPlan(ctx.test ? { ...ctx.turn, persist: false } : ctx.turn, item_id, {}, true)),
    ),
  ], ["list_drawing_sets", "list_sheets", "search_drawings", "read_sheet", "view_drawing", "find_on_sheet", "schedule_rows", "show_drawing", "show_tap_plan", "save_tap_plan"]);

export const makeDrawingServer = (ctx: TurnCtx) => createSdkMcpServer({ name: "drawings", version: "0.1.0", alwaysLoad: true, tools: drawingTools(ctx) });
