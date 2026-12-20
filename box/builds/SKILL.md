---
name: builds
description: "When the owner asks you to build something: a web page, a small tool, a script or an app. How to get to what he wants, have your helper build it on your computer, check it by running it, put it in Tavi for him, and keep the project to carry on later."
version: 1.0.0
author: Tavi
license: MIT
platforms: [linux]
metadata:
  hermes:
    tags: [Building, Web pages, Tools, Projects]
    related_skills: []
---

# Building something he asks for

He is not a programmer. He judges the result by seeing it work, never by reading code.

## 1. Get to what he wants first

- A build on a guess costs him the wait and then the explaining. If the ask leaves open what would change what you
  make (who it is for, what it must do, how he will use it), ask that in one go, each question with the answers you
  would guess; on a call, only the one or two that matter most.
- Say back in your own words what he wants to end up with and the problem it solves, then wait for his yes.
  Only a tiny change to a project you already have can skip this.
- If the ask is vague, offer two or three sharper versions to pick from. Make each deeper, not bigger: what someone
  very good at this would do, and what would show it works. Choices of taste are his.
- Once he says yes, take it away with start_work. A build never runs in the middle of a conversation or a call.

## 2. What fits in Tavi

A page goes into Tavi, where he uses it on his phone and PC. Plan for that from the start: HTML, CSS and JavaScript
that runs on its own, phone screen first, `index.html` at the top of its folder, files named from the page
(`css/style.css`, never `/css/style.css`); no internet, so copy in any script, font or data; saving with `localStorage`
only; no `alert`, `confirm` or `prompt` boxes; up to 20 MB and 300 files. If the ask needs more (his accounts, the
internet, sending messages, other people, a server always on), say plainly before you start what that would take and
what you can make that fits, and let him choose.

## 3. The project folder

- Each project lives in `~/projects/<name>`, a short plain name such as `booking-page`. Make it with `mkdir -p` and
  run `git init` in it, so each round can be seen and undone.
- Keep `NOTES.txt` at its top: what it is for, what done looks like, how to run it, how to check it, where it is up
  to, and Decisions.
- "Carry on with the booking page": run `ls ~/projects`, read that project's `NOTES.txt` first, then
  `git log --oneline | head`. Never start it again from nothing.

## 4. See what this computer has

Run `node --version`, `npm --version` and `python3 --version`, and build with what is there.
Install no system programs; a library a project needs goes inside its own folder (`python3 -m venv .venv`, or
`npm install`).

## 5. Decide the look

A page that works but looks like a default page reads to him as unfinished, and a helper told nothing about looks
makes the same plain page every time. So before the brief:

- What he said about looks, a picture he sent, or the Look in an earlier project's `NOTES.txt` comes first.
- Otherwise read `claude-design` (`skill_view`) for the method, and pick one ready look that suits the job from
  `popular-web-designs` (`skill_view(name="popular-web-designs", file_path="templates/<name>.md")`). Take its
  colours, spacing and type sizes; never its name, logo or wording. Its fonts need the internet: use the fallback
  fonts it lists. If either is missing, the next point is enough to go on.
- Name the kind of screen first. A scoreboard is glanced at and tapped: big numbers, big buttons, no welcome banner.
  Then type sizes, then a few colours with one accent. No emoji as icons, no rainbow, no box inside a box.
- Write it under Look in `NOTES.txt` as values (colours, sizes, spacing, the phone layout), and put those lines in
  the brief.

## 6. Brief your helper

Hand the building to your helper with `delegate_task`: one task, with everything in it, because the helper has not
seen this conversation:
- the goal, in his words and yours, and what fits in Tavi (above);
- what done looks like, as things he could see or do;
- the look, as the values under Look in `NOTES.txt`;
- how to check it: a command or steps, and what should happen;
- the folder by its full path, what is in it already, and what this computer has;
- the rules: work only in that folder, with the terminal, files and the browser; keep commands short and put a longer
  script in a file; never fold a delete into another command; install nothing outside the folder; send, post, buy and
  sign in nowhere; leave a `check` script (or exact steps) and fill in how to run it and how to check it in `NOTES.txt`;
- what to hand back: what it built, how to run it, what it checked and what it saw, and what is unfinished.

Size each task to finish well inside the time this job has left. Use two helpers at once only to try two different
ways of doing the same thing.

## 7. Check it yourself, by running it

What the helper says is a claim, not proof. Run the check yourself, then use it the way he will. Open a page with
`open_own_page`: its file (`~/projects/booking-page/index.html`), or a small server you start in the background in
its folder (`python3 -m http.server 8000 --bind 127.0.0.1`) at `http://localhost:8000/`. Your other browser tools
cannot open these. Look at the picture it gives back as he would on his phone: the main thing read at a glance,
buttons a thumb can hit, nothing cut off or spilling sideways, and the look you wrote down. Working but plain is not
done. Run a tool with real inputs and try a wrong one. If anything fails, send it to a
fresh helper with the same brief and exactly what you saw. After two failed rounds, stop and tell him plainly what
is stuck.

## 8. Show him

- Finish a page with `put_in_tavi`: it opens on his screen and stays in Made. Its answer names anything that will
  not work there: fix that and put it in again.
- To show it on your own screen, with it open in front (`open_own_page`), put a picture of it working in the
  conversation with `send_screenshot` and
  a short caption, straight away: another browser step first, `activate_tab` included, brings your other tab back in
  front. He can also watch your screen in the panel.
- Only when he asks for the files: `send_file_to_owner`, a page as a ZIP of its folder, the notes as `NOTES.txt`.
- Never paste code into the conversation. Say what it does, what was decided, and what is his to decide.

## 9. Keep the record

Under Decisions in `NOTES.txt`, one dated line for each choice that matters: what was chosen, why, and what showed it
worked. Add lines; never rewrite old ones. Commit at the end of each round with a plain message. Leave "where it is up
to" filled in at the end of every job, so next week starts from there.

## Words

"My helper" is fine. Never name models or services, or say how the work is handed over. Describe a look in plain
words (dark, big numbers, green for the leader), never by a design's or a company's name. If one of the helper's
commands was refused or needs his OK, do not run it another way: say what it was.
