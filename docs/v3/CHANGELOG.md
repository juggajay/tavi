# Changes

These dates describe capabilities in the source. They are not a claim that every feature has been tried on every PC or phone. Installation and release review still matter.

## 3 December 2026

- 3D viewer: a part view (one part or one piece of an arrangement lit, the rest faded) has a Show the whole model button, with Show just that part or piece to return.
- Lattice maker and lattice shop drawings. `make_lattice` builds a lattice or slatted panel for an opening from its opening, run into the rebate, slat size, spacing (centres or clear gap, square to the slats), angle and set-out (corner to corner, centred, or from a point), in one or two crossing layers: every slat its own part at its real length with its ends cut to the outline, stable ids (`L1-1-p0` is layer 1's set-out slat), nothing guessed (missing or conflicting values refused in a sentence; corner to corner in a non-square opening gives its own angle, said). It returns the angle, spacing square to the slats and along the bottom and up the sides, the gap, each layer's count, each length with its count and end cuts, and the total metres. `into` puts it in a model of its frame in place of named parts; `item` changes one, keeping its frame. A lattice model takes up to 400 parts. Shop drawings recognise alike slats as one family (a panel view at a scale where they don't fill in, else centre lines and a note; one typical slat with its end cuts; a slat schedule; one schedule row and one balloon for the run), a panel held in rebates as one joint with one section through both halves, corner half laps, plain rods (not bolts), and a fixing nobody said as TO BE CONFIRMED (never a default glue). `record_joint` records a joint's name, words, fixing and who chose it on a model without rebuilding it; `preview_shop_drawing` draws a set with its sheets as pictures and every check, without a revision or kept files. Fixed: sizes measured in a turned part's own frame (check A23), feet on a cropped real face (A9), detail letter G clashing with the general arrangement's view names (letters now skip G), markers on overall sizes (A6), a plan title inside another view, the legend into the revisions, and a scale claimed on a sheet of tables only. A piece's set is now refused before issue if checks A8, A9, A13 or A23 fail.
- Shop drawings: a set is always made for a sound model. A part view whose title names several long part names (the same part under different names) now runs its title onto more lines instead of failing the set ("part N won't fit"). Bought fixings with no cuts of their own (bolts, nuts, washers, threaded rod, screws, nails, plain round steel up to 30 across) are in the parts schedule as BOUGHT FIXING, NOT DRAWN SEPARATELY, with no part view. A part that cannot go on a sheet of its own at any scale is drawn in the general arrangement only, and its schedule row says so. 1:100 is used only when nothing fits at 1:50. A joint detail too big to sit under the joint schedule goes on the next sheet instead of off the page. A set that will not fit on A3 at all is refused in one plain sentence naming what and why, which `make_shop_drawing` and the other drawing tools return as their answer. Hidden-line removal now lists each line and face only in the cells it covers and reuses a view's split-and-test across the arrangement's tries: a set with two large lattice panels went from minutes to seconds, with identical linework.
- Bringing a drawing in: `bring_in_drawing` gives a bot with its own computer a one-time address on the toolbox listener and the line to send a downloaded PDF from its own terminal. The address works once, for 10 minutes, for that bot and that request, and never on the app's own port. The file is held outside the library and checked (at most 150 MB, starts as a PDF, opens in the project's PDF reader, not locked, not already in the library), then put to the owner as an approval that waits 30 minutes. On approval it goes into the set's folder under a cleaned name (beside, never over, a file of the same name), is read at once, and the result goes back to the bot. Declined, unanswered and leftover copies are removed. The newest PDF from a bot's own finished website job can be brought in the same way. Sites on the keep-out list are refused.
- Desktop: straight into the project space. A 3D model in a bot's Library opens in it in one click; on the Files page a model has Work on it (or double-click or Enter on its row) and Back to Tavi returns to Files. A GLB or STL made from a kept model offers Work on its model; any other 3D file says plainly that only models made in Tavi can be worked on.
- Frame drawings: `make_shop_drawing` on a wall frame or an arrangement of them draws a numbered A3 set from the same wall values as the model: a frame plan (walls at real thickness, openings as gaps, chains to the outside face of the frame, inside walls located, 1:50 or 1:100), an elevation of each wall seen from outside (openings, plates, levels, stud set-out from the set-out end, every member marked with the model's part number, member and opening tables), and a member schedule. Every set is checked before it is issued (writing clear, chains adding up, sizes measuring the model at the stated scale, plan and elevations agreeing, marks matching); a failed check is reported in plain words and nothing is issued. Reissues are revisions; earlier ones are kept. Not yet tried by a bot on a real job.
- Desktop: a project space for a 3D model. Open project space under the model fills the window with it and puts the conversation in a slim strip that folds away. Click a part, double-click for its whole piece (a wall of a set), or pick the exact spot; the pick goes with the next message, with the spot's distance along that piece and its height, so a bot can place an opening where you clicked. Tools: Select, Measure (snaps to corners and ends, true distance with its x, y and z), Slice (along, across or by height), Pieces (show, hide, only this, parts by name) and Views (Top, Front, Side, Corner and saved views). Back to Tavi or Escape returns to the three columns. Not yet tried with a real bot.
- Desktop: right-click offers Cut, Copy, Paste and Select all in a text box, Copy on selected words and Copy link on a link. Run `node scripts/tavi-desktop.mjs --install` to get it.
- See it in the room: a set on a base shows sight lines past each corner and an orange cross at its first corner, and anything as long as a room also comes at table size (1:20).
- Wall frames from a wall's description or the drawings: studs on the set-out, plates, noggings, and each opening framed (jamb and jack studs, lintel, sill trimmer, short studs). A bot first shows a table of every wall and opening with where each size came from and waits for a yes. Member sizes come only from the owner, the drawings or a saved framing style; a missing lintel size is asked for, never made up. Changes by talking, and the owner's own stud and nogging changes, are kept when a wall is remade. Walls are placed by their plan lines, and the bot is told how each corner and T meets. Arrangements now take 24 models and 1,200 parts.
- Fixed: a title block with a "1:50 @ A3" scale cell beside the sheet number no longer gives "A3" as the sheet number.
- Put several saved 3D models together in one view at real size, on a flat base if you like. A bot turns each one as asked and puts the lowest corner of its footprint at the position given, then can move, turn, swap, remove, add or refresh one by its name; it gets back each piece's size, footprint corners, any overlaps and anything past the base. Pull apart moves whole pieces, a piece can be lit by its name, and the cut list, labels and cutting layout cover every piece. See it in the room places the whole set as one true-size object with the base's outline on the floor. Up to 16 pieces and 400 parts; a single model still takes 60. Not yet tried on a real iPhone.
- Fixed: the desktop app refreshes itself after an update again. An answered approval card no longer holds the refresh back, and a part of the screens that will not load asks for the check straight away.
- Drawing or moving a line or a measurement on the sketch pad is smoother. The end used to jump onto the nearest common angle from a long way off, so you could not put it where you wanted. It now settles on level, plumb or a common angle only when you are already within a few pixels, and it will also land on a rectangle's corner or another measurement's end.
- On a call you now hear the whole answer. It used to be cut after about two sentences, with "The rest is in the conversation", so you could miss most of a reply without knowing. Anything better looked at than heard (a long list, a table) still goes on screen, and the bot says so. Siri's answers stay short.
- A model pulled apart is no longer covered in part numbers. The numbers show in the assembly view, where they match the cut list and labels, and on a part you ask for by its number.
- Tavi tells you when a newer version is available: once a day it asks the Git remote it was cloned from for the newest commit id on its branch, downloading and changing nothing, and when there is something newer one quiet line says so on the desktop, at the top of More on the phone and in `node scripts/tavi.mjs status`, with the command to run on the PC. A bot asked "am I up to date?" can say too. Turn it off in Settings on the PC, under Updates.
- A bot now sees a changed tool straight away: after an update its conversation refreshes itself when its tools have changed, and carries on with the recent messages.
- More of X through the same key and daily allowance: open a post from its link (its whole text, and the post it quotes or replies to), read one account's recent posts or its posts between two dates, and search further back than seven days when the X account allows full-archive search; if X refuses, the bot says so plainly and does not ask again that day. Looking up an account counts as two posts, as X charges about twice a post for account details. Not yet tried against the real X service.
- Search X through X's own service with your own X key: ask what is being said on X about something, or what an account has posted lately, and a bot answers with the posts, who wrote them, when and a link to each. Type the key yourself in File and travel settings on the PC; no bot ever sees it. X charges for each post read, so a daily allowance (300 posts unless you change it) stops searches for the day once it is used. Not yet tried against the real X service.
- Starting up is steadier again: a bot that has passed its safety checks keeps working while another bot is checked, two requests for the same start share one start, and an engine that cannot restart for new settings tries again by itself.
- Ask for a newsletter on any subject and under any name. The main bot gathers the stories and makes a designed A4 PDF and a single web page file you can send to anyone, with a PDF button and a Web page button on either screen. Every story links to where it came from, and a quiet day gives a shorter issue rather than padding. The PDF uses the PC's Microsoft Edge; without it, the web page is still made and the bot says why there is no PDF.
- Starting up is steadier: a question asked while other bots' computers are still starting no longer upsets the start, and stopping the app during a safety check no longer closes the safety switch. The switch still closes itself when a check really fails.
- Ask a bot that has its own computer what people are saying about something. It gathers recent Reddit threads with their comments and YouTube videos with what was said in them, and gives you the picture with links, in a minute or two. It can also read a YouTube video you point it at, or find videos on a subject. No account is signed in and no cookies are read. Reddit's part is partial, and X (Twitter) is not covered.
- Draw with a bot while you talk: say a length, ask for a door, change a note or remove the last thing. Bot changes use blue ink and take one Undo step; spoken and typed measurements stay apart from worked out sizes and labelled suggestions. Tidy cleans simple rough lines and boxes on this device, with Keep and Put it back. Draw on the part of a plan sheet you are viewing, send it and open its marks again; an older revision warns before drawing starts.

## 1 December 2026

- Keep a food record by fridge, freezer and cupboard; change amounts or tick things gone on either screen. Plan meals around what is there, review a grocery cart, and approve it with a tap or clear ordering words within the limits you choose. Grocery ordering on your word starts off. Confirmed orders show as coming food until their delivery day.

## 30 November 2026

- Keep a sketch editable: move or erase a whole thing, change its size or words, undo and redo. Draw with a finger, pen or mouse; zoom and move the paper, or fit everything back on screen.
- Draw straight lines that snap, type a real length, and use that scale on blank paper. Add measured dimensions, notes, numbered marks and angles to paper or a photo. Measurements you type and lengths worked out by the app are labelled separately; photos never supply a scale.
- Place doors, windows, openings, posts and runs of equal members, then change their sizes and turn them.
- Carry on with an unfinished drawing after reopening, retry a failed send, or open a sent drawing and make a new version. The picture and editable drawing are kept together, and the bot gets the sizes and notes in words too.

## 25 November 2026

- Pages have a cover, quick facts, grouped tick lists and clear steps, with amounts apart from names and warnings beside the action. Recipes, plans, guides and comparisons arrive as pages you can follow and keep.
- Start cooking opens a large working view. Go back, read ahead, swipe between steps on a phone, or return to All steps. Ticks and your place are remembered on this device.
- Pictures of generic dishes and methods can be made on the PC and arrive one at a time while you read. They are labelled as made by AI. Real things still use real pictures. If making pictures is unavailable, the words are ready anyway.
- Saved page files work without a connection, including pictures, ticks, search and the working view. Pictures still on their way are left out of the saved file. Printing gives a clean page with empty tick boxes.
- Timers, changing the number of serves, unit conversion and maps on a plan are not included.
- **Change a bot's look by asking.** Ask to see the choices, name a shape or icon, or say "make yourself blue". The choice stays until you change it again and appears across your open screens and the bot's computer. The phone now has the same shapes, icons and colours as the desktop, under "Change its look" in a bot's details.

## 24 November 2026

- A call starts cleanly. The screen shows it listening, and two soft notes play, only once the call's link is really up; before, words said in the first second or two could be lost. A bare hello ("hello", "can you hear me?") is answered at once without a bot's turn, in about two seconds where it took about ten.
- How long each call took to set up (microphone, the device's network check, the voice service) is kept in the record, for when a start feels slow.

## 21 November 2026

- Tavi has its own look: a family of soft, rounded bots as the mark and the icon, its own lettering, and orange with green and blue on charcoal or stone. Every icon and picture is made from the drawings by one script. Your own messages keep the colour of the bot you are talking to.
- A first-run welcome: name the main bot, sign in, choose a PIN, then the main bot gets to know you in conversation and shows a page of what it knows that you can correct. "Get to know me better", "what do you know about me?" and "forget that" work at any time.
- One command installs, checks, starts, stops, updates and removes the system (`node scripts/tavi.mjs`). It was run for real on a clean Linux space, which found and fixed six faults; it now also installs the Python tools that read documents.
- The safety switch works on the bots' own Linux space under a name that starts with `tavi-`, and refuses any other.
- A wallpaper that a strict reader refused could stop a bot's computer from starting. Fixed, and tested for every shape and colour.
- The test runner gives a failed file one more try by itself and names any test that needed it. The screen tests were brought up to date and pass in full.

## 20 November 2026

- A separate Windows program, icon and keeper can run Tavi beside an earlier app.
- Public web search and page reading check outgoing words for private details and retain source addresses.
- Bots with computers can keep answering while separate longer work runs.
- The app can refresh its build, offer provider model lists and show a smaller live screen with control access.
- Quiet looks run on the lead's own separate turn, with limits and priority for the user's requests. Scheduled looks remain a deliberate user choice.

## 19 November 2026

- A team view, independent bot conversations and job cards, model choices, fallbacks, characters and colours.
- Shared subscription sign-in, with the user doing the sign-in themselves.
- Separate safety guard with Pause, Wall off, Kill and a PIN for reopening.
- Phone team view, voice routing, group answers and watch-only screen access.
- Longer work with visible steps, limits, stop and steering; scoped memory and written hand-overs.
- Bots can ask one another bounded questions without inheriting the lead's whole conversation.
- Searchable pages with filters, pictures and a saved self-contained HTML file.
- Drawing and model tools retained, including off-screen model checks where the renderer is installed.

## 18 November 2026

- Dedicated Linux space, pinned Hermes install, ordinary bot users, network boundaries and start probes.
- Checked toolbox adapter using the shared TypeScript tools, per-bot access and approval checks inside calls.
- Queue and engine events converted to readable conversation steps and progress.

## Public edition

- Explicit copy list, exact cleaning rules, private-list and pattern scan, portable type/test proof and a last-made record.
- Separate public history; local clone update with optional local commit and no automatic push.
- Public guides and source-generated tool list. No personal data, working notes or provider sign-ins are supplied.
