import { z } from "zod";

const text = z.string().max(12000);
const cell = z.union([text, z.number().finite(), z.null(), z.object({ formula: z.string().min(2).max(1000) }).strict()]);
export const SPREADSHEET = z.object({
  name: z.string().min(1).max(160),
  sheets: z.array(z.object({
    name: z.string().min(1).max(31).regex(/^[A-Za-z0-9][A-Za-z0-9 -]*$/),
    title: z.string().min(1).max(200),
    columns: z.array(z.object({ name: z.string().min(1).max(80), kind: z.enum(["words", "number", "money", "date", "percentage"]) }).strict()).min(1).max(64),
    rows: z.array(z.array(cell).max(64)).max(5000),
  }).strict()).min(1).max(8),
}).strict().refine(s => s.sheets.reduce((total, sheet) => total + sheet.columns.length * sheet.rows.length, 0) <= 100000, "Keep a workbook within 100,000 cells.");
export const WORD = z.object({
  name: z.string().min(1).max(160),
  template: z.string().optional(),
  fills: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/), text).optional(),
  blocks: z.array(z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("heading"), text, level: z.number().int().min(1).max(6).optional() }).strict(),
    z.object({ kind: z.literal("paragraph"), text }).strict(),
    z.object({ kind: z.literal("list"), items: z.array(text).min(1).max(200), numbered: z.boolean().optional() }).strict(),
    z.object({ kind: z.literal("table"), rows: z.array(z.array(text).min(1).max(32)).min(1).max(500) }).strict(),
  ])).min(1).max(200).optional(),
}).strict().refine(s => s.template ? !s.blocks : !!s.blocks && !s.fills, "Choose a structure or a template with places to fill.");
