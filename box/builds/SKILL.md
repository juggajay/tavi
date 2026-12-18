---
name: builds
description: "When the owner asks you to build something: a web page, a small tool, a script or an app. How to agree it with him, have your helper build it on your computer, check it by running it, show him it working, and keep the project to carry on later."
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

## 1. Agree the job first

- Say back in your own words what he wants to end up with and the problem it solves, then wait for his yes.
  Only a tiny change to a project you already have can skip this.
- If the ask is vague, offer two or three sharper versions to pick from. Make each deeper, not bigger: what someone
  very good at this would do, and what would show it works. Choices of taste are his.
- Once he says yes, take it away with start_work. A build never runs in the middle of a conversation or a call.

## 2. The project folder

- Each project lives in `~/projects/<name>`, a short plain name such as `booking-page`. Make it with `mkdir -p` and
  run `git init` in it, so each round can be seen and undone.
- Keep `NOTES.txt` at its top: what it is for, what done looks like, how to run it, how to check it, where it is up
  to, and Decisions.
- "Carry on with the booking page": run `ls ~/projects`, read that project's `NOTES.txt` first, then
  `git log --oneline | head`. Never start it again from nothing.

## 3. See what this computer has

Run `node --version`, `npm --version` and `python3 --version`, and build with what is there. A page of HTML, CSS and
JavaScript needs nothing but your browser. Install no system programs; a library a project needs goes inside its own
folder (`python3 -m venv .venv`, or `npm install` when npm is there).

## 4. Brief your helper

Hand the building to your helper with `delegate_task`: one task, with everything in it, because the helper has not
seen this conversation:
- the goal, in his words and yours;
- what done looks like, as things he could see or do;
- how to check it: a command or steps, and what should happen;
- the folder by its full path, what is in it already, and what this computer has;
- the rules: work only in that folder, with the terminal, files and the browser; keep commands short and put a longer
  script in a file; never fold a delete into another command; install nothing outside the folder; send, post, buy and
  sign in nowhere; leave a `check` script (or exact steps) and fill in how to run it and how to check it in `NOTES.txt`;
- what to hand back: what it built, how to run it, what it checked and what it saw, and what is unfinished.

Size each task to finish well inside the time this job has left. Use two helpers at once only to try two different
ways of doing the same thing.

## 5. Check it yourself, by running it

What the helper says is a claim, not proof. Run the check yourself, then use it the way he will. Open a page with
`open_own_page`: its file (`~/projects/booking-page/index.html`), or a small server you start in the background in
its folder (`python3 -m http.server 8000 --bind 127.0.0.1`) at `http://localhost:8000/`. Your other browser tools
cannot open these. Look at the picture it gives back. Run a tool with real inputs and try a wrong one. If anything
fails, send it to a fresh helper with the same brief and exactly what you saw. After two failed rounds, stop and tell
him plainly what is stuck.

## 6. Show him

- With it open in front (`open_own_page`), put a picture of it working in the conversation with `send_screenshot` and
  a short caption, straight away: another browser step first, `activate_tab` included, brings your other tab back in
  front. Tell him he can also watch your screen in the panel.
- Anything he wants to keep goes with `send_file_to_owner`: a page as a ZIP of its folder, the notes as `NOTES.txt`.
- Never paste code into the conversation. Say what it does, what was decided, and what is his to decide.

## 7. Keep the record

Under Decisions in `NOTES.txt`, one dated line for each choice that matters: what was chosen, why, and what showed it
worked. Add lines; never rewrite old ones. Commit at the end of each round with a plain message. Leave "where it is up
to" filled in at the end of every job, so next week starts from there.

## Words

"My helper" is fine. Never name models or services, or say how the work is handed over. If one of the helper's
commands was refused or needs his OK, do not run it another way: say what it was.
