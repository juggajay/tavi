// The shared workspaces he is in, as lines the company tools can use (src/company/tools.ts): list_people, tell_person
// and company_messages cover them as they cover the company line. Filled in by src/spaces/index.ts when it is installed;
// empty otherwise.
import type { LineClient } from "../company/client.js";

export type SpaceLine = { id: string; name: string; client: LineClient };
let provider: (() => SpaceLine[]) | undefined;
export const setSpaceLines = (fn: (() => SpaceLine[]) | undefined) => { provider = fn; };
/** The workspaces he is in now (not those he is still waiting to be let into), each with its line. */
export const spaceLines = (): SpaceLine[] => provider?.() ?? [];
