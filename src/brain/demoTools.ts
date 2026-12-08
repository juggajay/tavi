// Harmless demo tools for the voice spike. Fixed data for a made-up job; nothing leaves the PC.
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "./turn.js";
import { requestEmailApproval, replaceEmailApproval, saveDraft } from "../broker/broker.js";
import { currentJobId } from "../store/jobs.js";
import { findAccount, isEmailAddress } from "../connectors/google.js";

const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const READ = { annotations: { readOnlyHint: true } };

export const siteTools = (ctx: TurnCtx) =>
  testSafe(ctx, [
    tool(
      "project_status",
      "DEMO DATA for a made-up job (Club weekend): plans, bookings, deliveries. Not a real job; say so if you use it.",
      {},
      async () =>
        json({
          project: "Club weekend",
          date: "Friday 6 November",
          activities: [{ time: "09:00", what: "Club walk", organiser: "Ruvo Pell" }],
          checks: [{ item: "Room booking", status: "confirmation NOT received", blocks: "Thursday meeting" }],
          deliveries: [{ time: "10:30", what: "Club notebooks", supplier: "Example Club Store" }],
          weather: "24 degrees, rain likely from 2pm (70%)",
        }),
      READ,
    ),
    tool(
      "check_calendars",
      "DEMO DATA until calendars are connected: made-up busy blocks across Work, Gmail and Hotmail. Say it's demo data if you use it.",
      { day: z.string().describe("e.g. Thursday, tomorrow, 12 Nov") },
      async ({ day }) =>
        json({
          day,
          busy: [
            { account: "Work", from: "13:00", to: "14:00", what: "Club meeting" },
            { account: "Gmail", from: "15:15", to: "15:45", what: "School pickup" },
          ],
          hotmail: "nothing",
        }),
      READ,
    ),
    tool(
      "draft_email",
      "Write an email DRAFT in one of the user's accounts and put it in front of the user for approval. " +
        "This never sends. The user sees the exact email on screen and taps Approve to send it; you cannot send it yourself.",
      {
        account: z.enum(["Work", "Gmail", "Hotmail"]),
        to: z.array(z.string()).min(1).describe("Recipient names or addresses, exactly as the user would want them"),
        cc: z.array(z.string()).optional(),
        subject: z.string(),
        body: z.string(),
        replaces: z
          .string()
          .optional()
          .describe("The approval_id of a draft still waiting, when the user asked for a change to it ('make it shorter'): it's replaced on their screen"),
      },
      async (args) => {
        const real = findAccount(args.account);
        if (real) {
          const bad = [...args.to, ...(args.cc ?? [])].filter((r) => !isEmailAddress(r));
          if (bad.length) {
            return json({
              error: `${real.label} is a real account, so recipients must be email addresses. Not addresses: ${bad.join(", ")}. ` +
                "Find the address in past emails with search_email (e.g. from:ruvo), or ask the user.",
            });
          }
        }
        const jobId = ctx.turn.job_id ?? currentJobId();
        const { replaces, ...email } = args;
        if (replaces) {
          try {
            const approval = replaceEmailApproval(replaces, email, jobId);
            return json({ approval_id: approval.id, status: "The changed draft replaced the old one on the user's screen. NOT sent.", expires_in_minutes: 15 });
          } catch (e) {
            return json({ error: e instanceof Error ? e.message : String(e) });
          }
        }
        const draftId = saveDraft({ ...email, jobId });
        const approval = requestEmailApproval(draftId, jobId);
        return json({
          draft_id: draftId,
          approval_id: approval.id,
          status: "Draft is on the user's screen waiting for them to tap Approve. NOT sent.",
          expires_in_minutes: 15,
        });
      },
    ),
  ], ["project_status", "check_calendars"]);

export const makeDemoServer = (ctx: TurnCtx) => createSdkMcpServer({ name: "site", version: "0.1.0", alwaysLoad: true, tools: siteTools(ctx) });

export const TOOL_LABELS: Record<string, string> = {
  check_floor: "Setting out the floor for you to check",
  make_floor_frame: "Building the floor frame",
  change_floor_frame: "Changing the floor frame",
  check_stair: "Setting out the stair for you to check",
  make_stair: "Making the stair",
  change_stair: "Changing the stair",
  check_deck: "Setting out the deck for you to check",
  make_deck: "Building the deck",
  change_deck: "Changing the deck",
  check_pergola: "Setting out the pergola for you to check",
  make_pergola: "Building the pergola",
  change_pergola: "Changing the pergola",
  check_ceiling: "Setting out the ceiling for you to check",
  make_ceiling_frame: "Framing the ceiling",
  change_ceiling_frame: "Changing the ceiling frame",
  start_work: "Taking it away to work on",
  update_work: "Passing it on",
  progress: "Working on it",
  cancel_task: "Stopping it",
  request_action: "Putting it up for your OK",
  browser_task: "Starting that on the web",
  project_status: "Checking today's job status",
  list_drawing_sets: "Checking which drawings I have",
  list_sheets: "Looking at the drawing register",
  search_drawings: "Searching the drawings",
  read_sheet: "Reading the sheet",
  view_drawing: "Looking at the drawing",
  find_on_sheet: "Finding it on the sheet",
  schedule_rows: "Checking the schedule",
  show_drawing: "Putting it on your screen",
  bring_in_drawing: "Bringing a drawing in",
  show_card_again: "Bringing it back up",
  show_again: "Bringing it back up",
  show_list: "Putting it on your screen",
  show_table: "Putting it on your screen",
  show_note: "Putting it on your screen",
  list_shown: "Finding what I showed you",
  point_at: "Finding it on the sheet",
  pin_item: "Pinning it",
  unpin_item: "Unpinning it",
  list_pins: "Checking your pins",
  list_folders: "Checking your folders",
  list_files: "Looking through your files",
  search_files: "Searching your files",
  read_file: "Reading a file",
  view_file: "Looking at a photo",
  show_file: "Putting it on your screen",
  check_calendars: "Checking your calendars",
  draft_email: "Writing the draft",
  list_accounts: "Checking your accounts",
  search_email: "Checking your email",
  read_email: "Reading the email",
  remember: "Noting that down",
  recall: "Checking what I know",
  forget: "Forgetting that",
  add_commitment: "Adding a follow-up",
  list_commitments: "Checking what's still open",
  update_commitment: "Updating that follow-up",
  create_routine: "Setting up the routine",
  list_routines: "Checking your routines",
  update_routine: "Updating the routine",
  todays_activity: "Looking back over today",
  set_notification_rules: "Updating when I ping you",
  set_pebble_colour: "Changing colour",
  list_joints: "Checking the joints I know",
  joint_model: "Building the model",
  make_shop_drawing: "Drawing it up",
  show_shop_drawing: "Getting the drawing",
  set_drawing_status: "Reissuing the drawing",
  preview_shop_drawing: "Trying the drawing out",
  record_joint: "Noting how that joint goes",
  export_shop_drawing: "Getting the file ready",
  show_model: "Building the model",
  arrange_models: "Putting the models together",
  change_arrangement: "Changing the arrangement",
  check_walls: "Setting out the walls for you to check",
  make_wall_frame: "Framing the wall",
  make_lattice: "Laying out the lattice",
  change_wall_frame: "Changing the wall frame",
  check_roof: "Setting out the roof for you to check",
  make_roof_frame: "Framing the roof",
  change_roof_frame: "Changing the roof frame",
  save_wall_style: "Saving the framing style",
  wall_styles: "Reading the framing styles",
  look_at_model: "Having a look at the model",
  open_project_space: "Opening it in the project space",
  save_model: "Saving the model",
  list_computers: "Checking the other computer",
  list_computer_folder: "Looking on the other computer",
  find_on_computer: "Searching the other computer",
  read_from_computer: "Reading it on the other computer",
  bring_from_computer: "Bringing it across",
  name_computer: "Noting that",
  brain_status: "Checking The Brain",
  brain_jobs: "Looking at The Brain's jobs",
  brain_start_job: "Getting the job ready",
  brain_answer_gate: "Passing on your answer",
  brain_cancel_job: "Stopping it",
  brain_results: "Getting what The Brain wrote",
  // His PC (src/hq/pc), while he has opened access.
  pc_access: "Checking access to your PC",
  pc_ask_for_access: "Asking you to open your PC",
  pc_find: "Searching your PC",
  pc_list: "Looking in a folder on your PC",
  pc_read: "Reading a file on your PC",
  pc_view: "Looking at a file on your PC",
  pc_copy_to_tavi: "Copying it from your PC",
  pc_send_to_computer: "Sending it to its own computer",
  pc_write: "Writing a file on your PC",
  pc_make_folder: "Making a folder on your PC",
  pc_move: "Moving it on your PC",
  pc_copy: "Copying it on your PC",
  pc_delete: "Moving it to the Recycle Bin",
  pc_run: "Running a command on your PC",
  pc_look: "Looking at your screen",
  pc_click: "Clicking on your PC",
  pc_hover: "Pointing on your PC",
  pc_drag: "Dragging on your PC",
  pc_scroll: "Scrolling on your PC",
  pc_type: "Typing on your PC",
  pc_keys: "Pressing keys on your PC",
  pc_windows: "Checking the windows on your PC",
  pc_focus: "Bringing a window forward",
  pc_open: "Opening it on your PC",
  // The second set of hands on his PC (Cua Driver, src/hq/pc/cua), while he has opened Full hands.
  pcx_list_apps: "Checking the programs on your PC",
  pcx_list_windows: "Checking the windows on your PC",
  pcx_get_window_state: "Reading a window on your PC",
  pcx_get_desktop_state: "Looking at your screen",
  pcx_zoom: "Looking closer at a window",
  pcx_verify_state: "Checking a window on your PC",
  pcx_page: "Reading a web page on your PC",
  pcx_click: "Clicking in a window on your PC",
  pcx_double_click: "Double-clicking in a window on your PC",
  pcx_right_click: "Right-clicking in a window on your PC",
  pcx_drag: "Dragging in a window on your PC",
  pcx_scroll: "Scrolling a window on your PC",
  pcx_type_text: "Typing in a window on your PC",
  pcx_press_key: "Pressing a key in a window on your PC",
  pcx_hotkey: "Pressing keys in a window on your PC",
  pcx_set_value: "Filling in a field on your PC",
  pcx_invoke_menu: "Choosing from a menu on your PC",
  pcx_bring_to_front: "Bringing a window forward",
  pcx_launch_app: "Opening a program on your PC",
  pcx_kill_app: "Closing a program on your PC",
  pcx_clipboard_read: "Reading the clipboard",
  pcx_clipboard_write: "Putting it on the clipboard",
  pcx_run_steps: "Doing a few steps on your PC",
  pcx_get_browser_state: "Reading a browser tab on your PC",
  pcx_browser_prepare: "Getting your browser ready",
  pcx_browser_navigate: "Opening a page in your browser",
  pcx_browser_click: "Clicking on a web page",
  pcx_browser_type: "Typing on a web page",
  pcx_browser_pointer: "Pointing on a web page",
  pcx_browser_select: "Choosing on a web page",
  pcx_browser_dialog: "Answering a box on a web page",
  pcx_browser_set_input_files: "Choosing a file for a web page",
  pcx_get_guide: "Reading how the second hands work",
  WebSearch: "Searching the web",
  WebFetch: "Reading a web page",
  // The bots' own web tools (mcp__web__search, mcp__web__read) and the lead's looking tools.
  search: "Searching the web",
  read: "Reading a web page",
  search_x: "Searching X",
  read_x_post: "Reading a post on X",
  x_account_posts: "Reading an account's posts on X",
  x_search_settings: "Opening the X settings",
  look_now: "Going to look for something useful",
  finds_settings: "Changing how much it looks",
  find_reaction: "Noting what you made of it",
  sent_finds: "Checking what it has sent before",
};
