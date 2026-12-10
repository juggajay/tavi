// A tool run through use_tool (core.ts), as the engine reports it, turned back into the tool itself, so every count,
// label, step row and check in the turn layer sees the real tool and its own options. Kept free of imports so the
// engine readers (engines/parser.ts, engines/session-parser.ts) stay light; core.ts says which group a bare name is in.

export const FIND_TOOLS = "find_tools";
export const USE_TOOL = "use_tool";

let homesOf: (() => ReadonlyMap<string, string | null>) | null = null;
let homes: ReadonlyMap<string, string | null> | null = null;
/** core.ts: where each tool name lives (null when two groups have a tool of that name). Asked only when first needed. */
export function setToolHomes(find: () => ReadonlyMap<string, string | null>) { homesOf = find; homes = null; }

const OURS: Record<string, string> = { notebook: "memory", public_web: "web" };
/** "model.check_floor" or "check_floor" → its group and name; null when it cannot be told. */
export function toolAddress(tool: string): { server: string; name: string } | null {
  const dot = tool.indexOf(".");
  if (dot > 0) {
    const server = tool.slice(0, dot), name = tool.slice(dot + 1);
    return /^[a-z_]+$/.test(server) && /^\w+$/.test(name) ? { server: OURS[server] ?? server, name } : null;
  }
  if (!/^\w+$/.test(tool)) return null;
  try { homes ??= homesOf?.() ?? null; } catch { homes = null; }
  const server = homes?.get(tool);
  return server ? { server, name: tool } : null;
}

/** mcp__team__use_tool with {tool, arguments} → mcp__<group>__<tool> with its arguments; anything else as it was. */
export function unwrapUse(name: string, input: unknown): { name: string; input: unknown } {
  if (!/^mcp__team__use_tool$/.test(name) || !input || typeof input !== "object" || Array.isArray(input)) return { name, input };
  const { tool, arguments: args } = input as { tool?: unknown; arguments?: unknown };
  const address = typeof tool === "string" ? toolAddress(tool.trim()) : null;
  return address ? { name: `mcp__${address.server}__${address.name}`, input: args ?? {} } : { name, input };
}
