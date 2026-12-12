# AI OS (alpha)

A full-screen chat that acts as the desktop on Omarchy. See [AIOS_ALPHA_PLAN.md](AIOS_ALPHA_PLAN.md) for the plan and [CLAUDE.md](CLAUDE.md) for working rules.

## Status

A0 (repo, rules, test mail), A1 (model adapter and bake-off, default model Claude Haiku 5.5), A2 (chat UI and core shell), A3 (memory), A4 (mail reading, watcher and triage), A5 (replies and approvals), A6 (kiosk), A7 (hardening), S1 (system controls), S2 (email attachments), S3 (starting apps) and S4 (building apps) are merged. S5 (changing apps from inside them) is merged. C1 (Google Calendar) is merged. D1 (reading Word and Excel files) is merged. D2 (editing Word and Excel files) is merged. D3 (the Edit button on documents) is in review. F1 (managing files from the chat) is merged. F2 (file search by metadata) is merged. S6 (one screen for AI OS) is merged, and S7 (AI OS always full screen, apps elsewhere, the AI button in the top bar) is in review. L1 (the local system assistant on Ollama) is in review. F3 (finding files by describing them: whole text, meaning, a results card) is in review. P1 (install.sh, doctor, backup and restore) and R1 (the Astra package) are in review. Changes are listed in [CHANGELOG.md](CHANGELOG.md); to help, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Install, upgrade and restore

AI OS is becoming **Astra**: the same program as an Arch package with an `astra`
command. An existing AI OS install (only `~/.config/aios`) keeps its names, service and port 7777;
a new install is Astra, in `~/.config/astra` and `~/.local/share/astra`, on port 7780.

**Arch package** (Omarchy 4, as yourself, in the desktop session):

```sh
git clone https://github.com/bsarer/aios.git && cd aios
packaging/arch/build.sh                         # makes packaging/arch/out/astra-desktop-<version>-1-<arch>.pkg.tar.zst
sudo pacman -U packaging/arch/out/astra-desktop-*.pkg.tar.zst
astra                                           # the first time, opens setup in a window
```

Setup asks only what it can't find out: your name, an AI key (tested before you go on), your
email and its password (Gmail and Google Workspace need no servers; make an app password at
myaccount.google.com/apppasswords), the folders Astra may use and the desktop parts it may
change. `astra settings` opens the same window to change any answer; an empty key field keeps
the stored key. `astra setup --terminal` asks the same questions in the terminal.

The package only puts the program in `/usr/lib/astra`, `/usr/bin/astra` and a launcher entry;
nothing in your home folder changes until `astra setup`. Tagged releases also carry the package
(CI builds it on every `v*` tag). After a `nodejs` major update, reinstall the package so its
database module matches.

The package is named `astra-desktop`, because the AUR has an unrelated package called `astra` (an
AUR helper). Builds before 2026-12-09 were named `astra`, and `yay` "upgraded" them to that one,
which removed `/usr/lib/astra` so Astra's service couldn't start. If that happened to you, rebuild
and install: `pacman -U` asks to remove the other `astra`; answer yes.

**Add-ons:** setup's Add-ons step installs what features need, or run `astra addons` to see them and `astra addons --voice --video --music --local` to install (one password). Voice builds whisper.cpp for you and runs it on this computer only.

**Update:** type `/update` in the chat and press Update, or run `astra update` (`--check` only looks). It pulls the checkout the package was built in, builds, installs (sudo asks for your password) and restarts Astra; your settings, keys and data stay. **Stop:** `astra stop` closes the chat and stops Astra until you open it from the app menu, run `astra`, or log in again.

**From source** (for development): `./install.sh --check`, then `./install.sh`, which installs
the newest release tag into `~/.local/share/astra/app` and runs setup; run it again to upgrade
(`--ref main` or a tag installs that instead).

- **Check:** `astra doctor` (or `/doctor` in the chat; `pnpm doctor` in a checkout) checks the config, the service and the Node it points at, the chat page, the `astra.lua` line in `hyprland.lua`, that the service sees the desktop session, the `omarchy-*` commands Astra uses, the AI button on the top bar and that each keyring secret is stored (never shown). Each problem comes with a one-line fix. Run it after every Omarchy update; most fixes are `astra setup --kiosk`.
- **Back up:** `astra backup` stops the service for a moment and writes `~/astra-backup-<date>.tar.gz` (readable only by you) with the config and memory and the data folder (database, audit log, built apps), without an installed copy, the chat's browser profile or caches. **Keyring secrets are never in it**, and it holds your mail cache and memory: keep it private. An AI OS install writes `~/aios-backup-<date>.tar.gz`.
- **Restore:** `astra restore <file>` (or `./install.sh --restore <file>`) checks every entry first (only plain files and folders inside the app's own folders), moves what is there now to `*.before-restore-<date>` instead of deleting it, and unpacks. An AI OS backup goes back as AI OS, an Astra one as Astra. Then `astra setup` asks for the secrets again; `astra doctor` says which are missing.
- **Uninstall:** `astra uninstall` removes the service, kiosk and stored secrets and asks about the config; `--purge` also deletes the config, memory and data after one question. `sudo pacman -R astra-desktop` removes the program.

## Mail

- **Ask about mail:** "anything from Sara this week?" uses `mail_search`, `mail_read` and `mail_thread` over INBOX and Sent. They are read-only, and every result reaches the model sanitized and wrapped in `<untrusted>` tags.
- **New mail:** an IDLE connection (plus a poll every `[mail] pollIntervalSeconds`, default 30) queues new INBOX messages in SQLite, keyed by Message-ID. Reconnects and server restarts cause no duplicates or gaps. The first run starts from "now" rather than triaging the existing mailbox.
- **Triage:** after a short batch window (`batchWindowSeconds`, default 20), one model call with no tools classifies the batch. One notification follows: urgent mail first, low-priority mail in a digest line, with Read, Draft reply and Ignore buttons.
- **Holding mail back:** while paused, mail is held and posted later as one "While you were away" catch-up. During `[notifications] quietHours` or over `maxPerHour` (off unless you set it), mail still goes to the side rail's inbox at once, but urgent mail doesn't peek out. When the model is down, it retries every minute. After 5 failed attempts the mail is posted with a plain summary instead of being dropped.
- **Replying:** "reply to Sara saying Thursday works" (or **Draft reply** on a notification) saves a draft to your Drafts folder and shows it as a card with **Send**, **Edit** and **Discard**. Nothing is sent until you click Send. The click carries a hash of exactly what the card shows, and only that text is sent, once, over SMTP. Editing gives the draft a new hash, so an earlier approval no longer matches. Discard deletes the draft and sends nothing. After sending, a copy goes to Sent (set `[mail] saveSentCopy = false` for servers that file sent mail themselves, such as Gmail).
- **No sending without you:** the model cannot send. Its `mail_send_draft` calls are refused in code and logged, and while email text is in its context it is not even offered write-tier tools. A draft whose recipient came from neither your message nor the email being answered is flagged on its card. If the app stops mid-send, the draft is marked "check your Sent folder" and is never resent on its own.
- **Attachments:** "open the PDF from Lena" shows a card with **Open**, which shows the file full screen in the chat (Esc or **Close** goes back). PDFs, text files (`.txt`, `.csv`, `.md`) and pictures (PNG, JPEG, GIF, WebP) open, up to 25 MB each. Questions like "what does the contract say?" are answered from a PDF's or text file's text, which reaches the model the same way as an email body: sanitized, wrapped in `<untrusted>` tags and hidden again from your next message on. The model never sees pictures.
- **What a file really is** is decided by its first bytes, not its name: an SVG or web page named `photo.png` is refused, and so is anything else. PDFs are drawn as plain pictures of their pages, so nothing in them can be clicked or run. Files are served only to this chat (a random id per card, `127.0.0.1` only, a sandboxing content policy, no other site can embed them), and every open is audited. Scanned PDFs have no text to read: open them to look.
- **Chat context:** new-mail summaries are not added to the model's chat context. They come from email, and would put untrusted text in front of every turn. The model looks mail up with the tools instead.

## Desktop (kiosk)

Needs Omarchy 4 (Hyprland 0.55+, configured in Lua). `pnpm run setup` (or `pnpm run setup --kiosk` to skip the other questions) offers to:

- install `aios-core` as a `systemd --user` service that starts with the graphical session and restarts if it crashes (`~/.config/systemd/user/aios-core.service`);
- install `~/.local/bin/aios-kiosk`, which opens the chat as a Chromium app window with its own profile (`~/.local/share/aios/chromium`), or focuses it if it is already open;
- write `~/.config/hypr/aios.lua` (window rule: full screen on AI OS's screen, open at login, keys) and add one line to the end of `~/.config/hypr/hyprland.lua` to load it. The previous file is kept as `hyprland.lua.aios-backup`, and nothing is edited without a yes.

| Keys | What it does |
|---|---|
| `SUPER + SHIFT + ESCAPE` | Close the chat and show the desktop. If the chat doesn't close within half a second (hung), it is killed. |
| `SUPER + SHIFT + H` | Open the chat again, or bring it back from wherever you are (the **AI** button in the top bar does the same). |

Both are compositor key bindings, so they work even when the chat page is frozen. Omarchy's own `SUPER + Q` also closes the window.

**If the keys stop working:** press `Ctrl+Alt+F3`, log in, run `systemctl --user stop aios-core` and `~/.local/bin/aios-kiosk exit`, then `Ctrl+Alt+F1` (or F2) to go back. To turn the kiosk off for good, `pnpm --filter @aios/scripts uninstall` removes the service, the launcher, `aios.lua` and the line in `hyprland.lua`. If you only delete `aios.lua`, Hyprland keeps working: the line skips a missing file.

**Lock screen:** AI OS sets no idle inhibitor, so Omarchy's idle lock should still kick in over the chat window after the usual idle time. Check this once after installing.

**After `git pull`:** `pnpm kiosk:restart` rebuilds the UI and restarts the service. Don't run `pnpm start` at the same time; they share the port. After upgrading Node, run `pnpm run setup --kiosk` again: the service points at the Node binary that ran setup. `AIOS_KIOSK=0 aios-kiosk open` opens the chat in a normal browser window, and `[ui] kiosk = false` in the config keeps the service but doesn't open the chat at login.

## System controls

Needs Omarchy 4. Ask in your own words: "volume to 30", "mute", "brighter", "night light on", "do not disturb", "switch to my headphones", "mute the mic", "power saver", "lock the screen", "switch to the Gruvbox theme", "is Bluetooth on?", "how's the battery?". Changes go through Omarchy's own commands, so its on-screen display shows them just as the keyboard keys would.

| Request | What happens |
|---|---|
| Status: Wi-Fi, saved networks, Bluetooth devices, volume, outputs, brightness, battery, CPU and memory, themes | Answered straight away. Nothing changes. |
| Volume and mute, brightness, night light, do not disturb, audio output, microphone mute, power profile, screen lock, theme, Wi-Fi on, Bluetooth on or off, connect or disconnect a paired device | Done straight away (the `device` tier), then the chat says the new value. |
| Wi-Fi off, switch to another saved network, pair a new Bluetooth device, forget a device | A card asks first. Nothing changes until you click **Turn off**, **Connect**, **Pair** or **Forget**; **Cancel** changes nothing. |

- **Limits, enforced in code:** volume 0-100%, brightness 5-100% (never off), at most 10 changes a minute. Outputs, themes, networks and devices must be ones the computer itself lists.
- **Email can't change your computer:** the model sees an email's text only while it answers the request that read it. From your next message on, that whole exchange is replaced by a note saying an email was read (the model reads it again if you ask about it), so settings work normally and nothing is left over for an email to steer. A change asked for while an email is in view (for example "read Sara's email and dim the screen") shows a card with **Do it** instead of happening; Wi-Fi off, switching networks, pairing and forgetting aren't offered at all then. The chat on screen always keeps everything.
- **Wi-Fi passwords:** never read, shown or asked for. The chat only switches between networks this computer already saved. Join a new network in Omarchy's Network panel (`SUPER + CTRL + N`). Networks you never saved are counted, not named, because anyone nearby can name a network.
- **Pairing:** "pair my speaker" looks for devices for a few seconds and shows each one on its own card. The model never sees their names (anyone can name a Bluetooth device), so you pick the right card. Put the device in pairing mode first.
- **Pause:** `/pause` also stops every change, including clicks on these cards, until `/resume`.
- **Audit:** every change is logged with the setting's value before and after.
- **Not included:** keep-awake, sleep, restart and shut down, system updates, turning off the touchpad, touchscreen or keyboard.
- If a command is missing (not on Omarchy 4), the chat says which one. If the on-screen display doesn't appear when the service makes a change, the service may be missing the desktop session's environment: check that `systemctl --user show-environment` lists `WAYLAND_DISPLAY` and `HYPRLAND_INSTANCE_SIGNATURE`.

## Apps

Needs Omarchy 4. Ask "what apps do I have?", "is there a music app?" or "open Firefox".

- **Which apps:** the ones in Omarchy's app launcher, read from their desktop entries (`~/.local/share/applications`, then `/usr/share/applications` and the rest of `$XDG_DATA_DIRS`), including Omarchy's web apps and TUIs. Entries marked hidden, meant for another desktop, or whose program is missing are left out.
- **Starting one** works like Omarchy's own launcher: `uwsm-app -- gtk-launch <app>`, so the app runs on its own and outlives the chat. Only an app from that list can be started, by name: no command, file, link or option ever reaches it. Opening an app is a `device` change, so it runs straight away from your message, counts toward the 10 changes a minute, stops while paused, and becomes a **Do it** card when asked for while an email is in view. Every start is audited.
- **AI OS keeps its own screen (S7):** the chat is always full screen on its own workspace, and nothing else stays there. With a second screen, apps open on it; with one screen, they open on the next workspace (Super+2) and the screen switches there. That goes for apps the chat starts, documents opened in their app, a built app's **Open** button, and windows you open yourself from Omarchy's launcher or a terminal: a window that lands on the chat's workspace is moved off it and you follow it. Dialogs and other floating windows and scratchpads are left alone. A line under the status strip says where your apps are and how to come back.
- **Getting back:** `SUPER + SHIFT + H`, or the **AI** button at the start of the right side of Omarchy's top bar (setup adds it with a yes, keeping `~/.config/omarchy/shell.json.aios-backup`). Both focus the chat, which brings its workspace and screen back. The button shows a dot (AI •) when something new came into the chat while you were elsewhere; core writes one character to `$XDG_RUNTIME_DIR/aios/unseen` for it, nothing else. If `omarchy bar defaults` resets the bar, run `pnpm run setup --kiosk` again.
- **Naming a screen:** "open Spotify on the left screen" (or "on the other screen", or a name like DP-2) opens it there; "move Spotify to the other screen" moves an open app (nothing is ever closed). "What's on my screens?" lists the screens, which one is the chat's, and the apps open on each (by app, never by window title, which web pages set). Moving windows is a `device` change like starting an app. Apps can't open beside or over the chat any more: S3's orb and S6's half screens are gone, and `[screen] defaultPlace` and `keep` are ignored.
- **The chat's own screen:** with more than one screen, `pnpm run setup` asks which one AI OS takes over and keeps it as `[screen] monitor` (a Hyprland output name such as `eDP-1`; `hyprctl monitors` lists them); the chat window opens there. Left empty, it is the screen the chat opened on. Omarchy 4 gives each screen its own workspaces (1-10 on the laptop, 11-20 on the next), and AI OS leaves that alone.
- Core moves windows through Hyprland (`hyprctl dispatch`, and Hyprland's event socket to see windows open, close and get focus), and every move is audited. Outside Hyprland nothing moves: if apps open on top of the chat, check that `systemctl --user show-environment` lists `HYPRLAND_INSTANCE_SIGNATURE`. If Hyprland refuses a move, the chat says so.

## Building apps

Needs Claude Code installed and signed in on this computer (run `claude` once in a terminal). Ask "make me a pomodoro timer", "build a habit tracker" or "make a flashcard app for Spanish verbs".

- **A Build card first:** the chat shows what it will build and nothing happens until you click one of its **Build · up to $N** buttons, which also sets the spending cap (from `[builder] budgetChoicesUsd`, default $1, $2 and $5). Asking about an app you already built ("make the breaks 10 minutes") shows a **Change** card instead. A name another installed app already has is refused, so the chat picks a different one or asks you. It is never offered while an email is in view.
- **What it will cost:** the card shows the median cost of your past builds (new apps and changes counted apart), and the cap you pick is where Claude Code stops. The figures are Claude Code's own estimates at API prices: if you sign in with a Claude plan, the card says so, and what really limits you is the plan's usage limits. Claude Code doesn't report cost until it finishes, so the running card shows the cap rather than a running total.
- **While it builds:** the card shows what Claude Code is doing ("Writing index.html…"), how long it has run and its cap, with a **Stop** button. Ask "how is my build going?" and the chat checks with `build_status`. When it ends, a message says what it made with an **Open** button (or why it failed), and a desktop notification (`notify-send`) says the same.
- **What it builds:** a small app that opens in its own window and keeps its data on this computer (plain HTML, CSS and JavaScript in `~/.local/share/aios/apps/<app>/`). It then shows up in "what apps do I have?" and starts with "open Pomodoro", like any installed app. Apps that need the internet or control of the computer are not possible yet.
- **How Claude Code runs:** headless (`claude -p`) inside that app's folder, with no shell, no web access and no MCP servers. It can only read and write files in the folder, anything else it tries is refused, and it stops at the cap picked on the card or after `timeoutMinutes` (default 15). Your request goes to it on stdin, never on a command line. It uses its own login, so no key passes through AI OS.
- **Offline by design:** afterwards AI OS puts its own Content-Security-Policy at the top of the app's `index.html`, which blocks every network request (except the Change button's one address on AI OS, below) and anything loaded from elsewhere, and opens the app as a Chromium app window with a profile of its own (`~/.local/share/aios/app-profiles/<app>/`). Its launcher entry is `~/.local/share/applications/aios-app-<app>.desktop`; delete that file and the folder to remove an app.
- **Changing an app from inside it:** every app AI OS builds has a **✎ Change this app** button in its bottom-right corner. Write what should change ("make the snake blue", "add an undo button") and click **Send to AI OS**. The chat comes forward with a **Change** card; nothing changes until you click it there. The box in the app shows how it is going, and the app reloads itself when the change is done. Apps built before this feature get the button the next time AI OS starts. The only thing an app can reach is that one AI OS address, and only with its own token, so another page can't ask for changes; anything typed there goes straight onto the card for you to read and never to the chat model.
- **Settings:** `[builder]` in the config: `enabled` (default true), `command` (default `claude`; give the full path if the service can't find it), `model` (passed as `--model`; unset uses Claude Code's default), `budgetChoicesUsd` (the caps a card offers, default `[1, 2, 5]`), `maxBudgetUsd` (the highest cap offered, default 5), `timeoutMinutes`, `changeButton` (default true; false takes the Change button out of every built app at the next start). Every build is in the audit log with its cost, but never the words of your request.

## Calendar

Google Calendar, through its REST API with plain `fetch` (no Google SDK), signed in once in your browser. Optional: leave `[calendar]` out of the config and there are no calendar tools.

- **Ask about your calendar:** "what's on tomorrow?" uses `calendar_list`, and "when am I free Thursday afternoon?" uses `calendar_free`, which works out the gaps between your busy events (events shown as free, and invites you declined, don't count; it looks within `[calendar] workday`, default 09:00-18:00, unless you name other hours). Both are read-only.
- **Changing it:** "set up a meeting with Ana at 3", "move my 10am to 11" and "cancel lunch on Friday" each show a card with every detail: title, time (and the old time for a move), place, notes and who gets an email. Nothing changes and Google sends no invite, update or cancellation until you click **Add**, **Change** or **Cancel event**. The click carries a hash of exactly what the card shows. **Discard** changes nothing. A move keeps the event's length; a new event lasts `defaultMinutes` (30) unless you say otherwise. Guests are emailed only when the event has guests.
- **Only your own events:** the chat can change or cancel events you organize. For someone else's meeting it offers to email the organizer instead. One occurrence of a repeating event changes on its own, and the card says so.
- **Invites are outside text:** anyone can put an event in your calendar by sending an invite, so event titles, places, notes and guest lists reach the model the way an email does: sanitized, wrapped in `<untrusted>` tags, and hidden again from your next message on. While such text (or an email) is in view, the calendar change tools are not offered and any call to them is refused, so an invite can't even produce a card. To find the event you mean, the chat uses `calendar_find`, which gives it only ids and times, never anyone's text. Free time (`calendar_free`) is only times too. A guest who is in neither your message nor the event is flagged on the card.
- **Retries never double up:** a new event gets an id made from its card, so clicking again after a failure, or after the app stopped mid-way, finds the event already there instead of making a second one.
- **Audit:** every card, click and change is in the audit log, with the event id and who was emailed.

**Setting it up** (once, about ten minutes, in your own Google account):

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project and enable the **Google Calendar API** for it.
2. Set up the project's OAuth consent screen: user type **External**, with your own Google address as a test user.
3. Create an **OAuth client** of type **Desktop app**. Keep its client ID and secret.
4. Run `pnpm run setup`, answer yes to Google Calendar, and paste the client ID and secret (the secret goes to the keyring). Setup then opens Google's sign-in page in your browser. Allow access to calendar events, and the refresh token goes straight to the keyring. `pnpm calendar:login` signs in again at any time.
5. Restart AI OS.

AI OS asks only for `calendar.events` (see and change events), not calendar settings or sharing. Google shows an "unverified app" warning for a personal project like this; that's expected. **While the consent screen is in "Testing", Google expires the sign-in after 7 days**, and the chat will then say to run `pnpm calendar:login`. To stop that, set the consent screen's publishing status to **In production**; for your own use it stays unverified. Settings: `[calendar]` `clientId`, `calendarId` (default `primary`), `defaultMinutes`, `workday`.

### Contacts

With the calendar signed in, Astra can also look people up in your **Google Contacts** (read only), so "email Sam" finds Sam's address and "what's Sara's number?" just answers. It uses the same Google sign-in: no second login and no new settings to fill in.

- **How:** `contacts_find` searches your saved contacts and the people Gmail saved because you emailed them ("other contacts"), by name, address, number or company. Saved contacts come first. When several people could be meant, the chat asks which one before drafting. Drafts still show the usual card, and nothing is sent without your click.
- **Read only:** Astra asks Google only for `contacts.readonly` and `contacts.other.readonly`. It can't add, change or delete a contact.
- **Outside text:** Gmail names an "other contact" with whatever the sender put in their From line, so contact text reaches the model like an email does: sanitized and inside `<untrusted>` tags. Only plain addresses and phone numbers are kept. After a lookup, calendar, file and system changes aren't offered for that reply.
- **Turning it on:** enable the **People API** in the same Google Cloud project as the calendar, then run `astra calendar-login` (or `pnpm calendar:login`) once and leave the contacts boxes ticked on Google's page. Untick them and the calendar works as before. `[calendar] contacts = false` stops Astra asking at all.

## Word and Excel files

The chat reads, summarizes and shows `.docx` and `.xlsx` files from your document folders (D1), using the command-line tools of [WordCraft](https://github.com/storytold/wordcraft) and [GridCraft](https://github.com/storytold/gridcraft), open-source word processor and spreadsheet apps (MIT OR Apache-2.0). Since D2 it can also change them and create new ones, always through a card you click.

- **Ask about a document:** "summarize ~/Documents/report.docx", "what are the action items in the contract?", "top 3 products in sales.xlsx", "what's the total of column D?". Word text comes from `wordcraft-cli text`; cells come from `gridcraft-cli cat`, and totals, averages and counts from GridCraft's own formulas (`sheet_eval`), not from the model's arithmetic.
- **See it:** "show me the report" posts a card; **Open** shows a Word file's pages (WordCraft turns it into a PDF) or a workbook's sheets as a table, full screen in the chat. "Open budget.xlsx in GridCraft" opens the app itself, which opens away from the chat like any other app.
- **Change it (D2):** "move the lease date in report.docx to 30 November", "make the title bold", "add a Price column to sales.xlsx and sort by revenue", "make a new budget spreadsheet with these rows". The chat shows a card listing each change with the text before and after; nothing is saved until you click **Save as new file**, and the result goes next to the original as `report-edited.docx` (then `-edited-2`…). The original is never touched unless you say so in your own words ("…and overwrite the original"); then the card is red, says **Overwrite**, and the original is copied to `~/.local/share/aios/doc-backups` first. If the file changed after the card appeared, or the new name got taken, nothing is written and the card says why. Changes come from a fixed list (replace, delete, format, restyle and add text; set cells and formulas, format, insert or delete rows and columns, sort, chart, table, fill down) that code turns into the apps' own commands; nothing else can run. A workbook GridCraft might not save back perfectly (`gridcraft-cli check`) gets a warning on the card.
- **Edit it yourself (D3):** every document card, and the viewer Open shows, has an **Edit** button. It opens the file in WordCraft or GridCraft on another screen or workspace, so the chat keeps its own. Save there as usual; the next **Open** in the chat shows the saved version. The click goes straight to AI OS, not through the model, and the file is checked again first, so a file that was moved out of your folders isn't opened. PDFs have no Edit button.
- **Only your folders:** files must be real `.docx`/`.xlsx` files inside `[docs] roots` (default `~/Documents`): links that lead out, hidden files, other types and a renamed file that isn't really a document are refused.
- **Documents are outside text:** files can come from anywhere, so their text, cells, sheet names and even file names reach the model like an email does, sanitized, wrapped in `<untrusted>` tags and hidden again from your next message on. Formulas may only use calculation functions, never ones that reach the network or other files. A change card that appears while a document is in view says so; with an email or calendar event in view, the chat can't propose changes at all.

**Install the apps.** GridCraft publishes Linux builds on its [releases page](https://github.com/storytold/gridcraft/releases) (AppImage, .deb, .rpm, Flatpak, .pkg.tar.zst, tarball). WordCraft had no published release on 31 October 2026, so build it from source (`cargo build --release -p wordcraft -p wordcraft-cli` in a clone) or use the AUR package. Put `wordcraft`, `wordcraft-cli`, `gridcraft` and `gridcraft-cli` on the service's PATH, or set their full paths in `[docs]` (`wordCli`, `sheetCli`, `wordApp`, `sheetApp`). Check with `wordcraft-cli text some.docx` and `gridcraft-cli version`. Settings: `[docs]` `enabled`, `roots`, `timeoutSeconds` (default 12).

## Files

The chat looks after files in your folders (F1), by default `~/Documents`, `~/Downloads` and `~/Videos` (V1 added `~/Videos`).

- **Look around:** "what's in Downloads", "find the lease PDF", "how big is report.pdf", "show me photo.png", "what does notes.txt say". PDFs, pictures and text files open in the chat's viewer; Word and Excel files use the document card.
- **Change things:** "rename it to lease-2026.pdf", "copy the invoice to Documents/Taxes", "make a folder Taxes in Documents", "write a note called packing with passport and charger", "make a new budget spreadsheet in Documents/Home". Each shows a card; nothing changes until you click it. Nothing is ever replaced or deleted: a taken name, or a file that changed after the card appeared, stops the change and the card says why.
- **Save attachments:** an attachment card in the chat has a **Save** button with a folder choice (default `~/Downloads`). It never overwrites; a second `invoice.pdf` becomes `invoice (2).pdf`. Notifications don't have the button yet: ask the chat to show the attachment.
- **Only your folders:** paths outside the folders, links leading out and hidden files are refused. File names and text can come from anyone, so they reach the model like an email does, and with an email or calendar event in view the chat can't propose file changes.

- **Find files by what they are (F2):** "find the lease I signed", "invoices from Hydro", "spreadsheets about the budget", "PDFs in Downloads from last month". AI OS keeps an index of your files.
  - **What's in it:** each file's type, size, dates, pages or sheets, and title and author where the file has them, plus a one-line description and keywords. The index finds new and changed files within seconds.
  - **Descriptions:** written by the triage model, about $0.001 a file, at most 200 a day (the rest wait for the next day). They stop at your daily cost cap and while paused.
  - **Tags:** "tag it taxes 2026" adds your own tags (on a card).
- **Find files by describing them (F3):** "the contract that mentions a 90-day notice period", "my car insurance". Search now also looks through each file's text (up to 100,000 characters: all of a Word or text file, the first 100 pages of a PDF, the first cells of up to 5 sheets), and, with a local embedding model, by meaning, so "car insurance" finds a file that says "auto policy".
  - **Results card:** each search shows the best 3 files with their folder, why each matched (where your words were, a few words from the text, or "close in meaning") and an **Open** button that shows the file in the chat.
  - **Search by meaning** needs Ollama and an embedding model on this computer: `ollama pull embeddinggemma`, then in `config.toml`:
    ```toml
    [models.embeddings]
    model = "embeddinggemma"   # any Ollama embedding model; baseUrl defaults to http://127.0.0.1:11434
    ```
    Files are embedded in the background after their text is read; `/reindex` shows how many are searchable by meaning. Changing the model embeds everything again. Without it, or while Ollama is off, search works by words.
  - **Settings:** `[files]` `fullTextChars` (100000; 0 turns whole-text search off), `meaning` (true), `meaningMinScore` (0.3: raise it if unrelated files show up, lower it if close ones are missed; it depends on the model).
  - The first start after updating reads every file again to fill in their text; descriptions you already have are kept.
  - **`/reindex`:** reads everything again and says how far the index is.
  - **Safety:** descriptions are written from files that can come from anyone, so they reach the chat as outside text, and the model that writes them has no tools.
- **Photos, dates and media:** "the photo of the receipt from the hardware store", "beach photos from last July", "the PDF I made in March".
  - **Photos are described in the cloud by default:** each PNG or JPEG (up to 20 MB) is sent to your AI provider's photo model (`meta/muse-ember` on OpenRouter, about $0.25 for 1,000 photos), at most 200 a day (`[files] picturesPerDay`), and your daily cost cap applies. **Settings → Folders → Describe my photos** switches between *In the cloud*, *On this computer* (its Download button installs Ollama and `qwen3-vl:4b`, about 3.3 GB; or `astra addons --photos`) and *Off*. In the config: `[files] pictures = "cloud" | "local" | "off"`, `pictureModel`, and `visionModel` under `[models.local]`. A picture goes to a cloud model only when you chose the cloud.
  - **Created:** the date a file states about itself (a photo's EXIF "taken" date, a PDF's or Word/Excel file's creation date), else the earlier of the disk's dates, since a download or copy gets a new one. Search results and file info show it, and the chat can filter on it.
  - **Videos and audio** are their own types (by their bytes), so "my videos from last summer" filters on them. What's in a video isn't described yet.
  - **File info** shows everything the index keeps: description, keywords, tags and dates.
  - The first start after updating reads PDFs, Office files, pictures and unknown files again for their dates and types; descriptions are kept.

Settings: `[files]` `enabled`, `roots` (default `["~/Documents", "~/Downloads"]`), `saveTo` (default `~/Downloads`), `index` (default true), `summaries` (default true; false keeps facts and tags only, with no model calls), `summariesPerDay` (default 200), `maxIndexedFiles` (default 20000).

## To-dos, reminders and the morning brief

- **To-dos (T1):** "add milk to my list", "remind me at 4 to call Ana", "what's on my list?", "done with the Ana call", "move the Ana reminder to 5". The list is a plain Markdown file you can edit yourself: `~/.config/aios/todos.md`.
  - **A card repeats back what was saved**, with the time worked out by code ("Reminder: Today, Sat 7 Nov, 16:00"), so a wrong guess is easy to spot and fix with one message. Each item has **Done** (and **Not done**) and **Remove**; only the Remove button takes something off the list.
  - **Reminders** come as a card in the chat and a desktop notification at their time. During quiet hours or while paused they wait and come afterwards. A reminder's **Later** button reminds you again in an hour.
  - **Safety:** only your own messages can add, move or tick off items. While an email, invite or document is being read, the chat can't touch the list at all.
- **Morning brief (T2):** the first time you use AI OS each day after 06:00 (outside quiet hours), one card lists urgent mail since the last brief, today's events and free time, and what is due today or overdue. `/brief` shows it any time. With the local model (below) it writes two friendly lines on top, without a cloud call; without it, the lines are written by code. It only shows things; nothing on it changes anything.
- **Routines:** your own saved instructions, one Markdown file each in `~/.config/astra/routines/` (`~/.config/aios/routines/` for an AI OS install). A short header names the routine, the phrases that start it and, if you like, when it runs by itself (`schedule: fri 16:00`, `weekdays 08:30`, `daily 18:00`); under it, what to do in your own words. Say "weekly review", or type `/run weekly review`, and Astra does it with its usual tools; `/routines` lists them on a card with Show, Open in editor and Run now buttons, and says what's wrong with a file that won't run. "Show me focus time" shows the file, and "make weekly review also list my wins" shows the change line by line; it is saved only when you click Save (the old file stays as a hidden `.bak`). `[routines] editor` picks the editor Open uses (default: a terminal running `$EDITOR`, else Neovim). Four starters come with a new install (Weekly review, Plan tomorrow, Meeting prep, Focus time); edit or delete them. Anything that sends or changes still waits for your click, and a routine that runs on its schedule never changes this computer without one (to-dos can't be added then; it suggests them).

Settings: `[todos]` `enabled` (default true), `snoozeMinutes` (default 60), `sound` (default true: a short chime when a reminder fires, never in quiet hours or while paused; `false` turns it off). `[brief]` `enabled` (default true), `after` (default `"06:00"`), `maxMails` (default 5), `maxEvents` (default 10). Free time uses `[calendar] workday`.

Astra's voice (P1): `[personality]` `name` (default `"Astra"`) and `tone` (`"friendly"` default, `"playful"`, `"neutral"`, `"concise"`). Type `/tone` in the chat to see it and `/tone playful` to change it; the change applies to the next reply and is kept.

Settings: the ⚙ gear at the right of the status strip, or `/settings` in the chat, opens the setup window on your current settings (the same as `astra settings` in a terminal). Change what you like and press Finish; Astra restarts with the new settings and the chat reconnects by itself. `/tone`, `/pin` and `/wallpaper` change the tone, the tiles and the wallpaper right in the chat.

Chat wallpaper: setup's Wallpaper step (or Settings) puts a picture behind the chat, and so does `/wallpaper ~/Pictures/beach.jpg` in the chat. Astra ships four samples drawn for it (`dusk`, `aurora`, `tide`, `ember`; `/wallpaper dusk`, and `/wallpaper samples` lists them), and offers the current Omarchy theme's backgrounds too. Astra keeps a copy as `wallpaper.img` in its config folder and lays the theme's background over it, most behind the conversation, so text stays readable: `/wallpaper light`, `medium` (the default) or `strong` changes how much. `/wallpaper off` takes it away. PNG, JPEG, WebP or GIF, up to 15 MB.

Photo frames: in Settings' Wallpaper step, tick Photo frames beside the chat and pick a folder (`~/Pictures` by default) and how many frames (one to three). Small photos from that folder, and the folders right inside it, stand to the left of the chat like frames on a desk, each changing to another photo every 15 minutes (`[frames] minutes` in the config changes that). Only PNG, JPEG, WebP or GIF files, checked by their bytes; hidden files and links are skipped and file names are never shown. They show only when the screen has room beside the chat.

Message history: in the message box, Up brings back what you sent before (messages and commands, newest first) and Down goes forward again, back to what you were typing. Up and Down only do this on the first and last line, so they still move the cursor within a long message. Nothing new is stored: the list is your messages in the chat plus what you sent since the page loaded.

Ideas (`/feedback`): type `/feedback` followed by an improvement idea to save it, and `/feedback list` to see them all, numbered with their date. They are kept as one JSON line each (`{"at": ..., "text": ...}`) in `feedback.jsonl` in the config folder, so `astra backup` keeps them; they never reach the model, and there is no tool that adds one. The floating **Feedback** button at the bottom right does the same without a command: pick Idea, Problem or I like, type, and press Enter or Save. It is saved through `/feedback` exactly as if you had typed it (as `Idea: …`, `Problem: …` or `Like: …`), and "See what I've saved" shows the list.

## Videos

"Play holiday.mp4 from Downloads" or "watch this: https://www.youtube.com/watch?v=…" plays the video in mpv, on another screen or the next workspace, like any app. Files must be videos in your allowed folders (`[files] roots`, which now include `~/Videos` by default; if your config lists its own `roots`, add `"~/Videos"` there); links must be `https://` links to a site by name (no IP addresses, local names or ports). YouTube and most sites need `yt-dlp` installed next to mpv. A link that comes from an email, invite or document never starts by itself: a card asks you first.

`/play` plays your newest video without asking the model; `/play recording` plays the newest one with "recording" in its name, and `/play https://…` a link.

Settings: `[video]` `enabled` (default true), `player` (default `"mpv"`), `links` (default true; false plays files only).

## Links and web searches

"Open bbc.com", "go to github.com" or "search the web for cheap flights to Ankara" opens a new Chromium window, on another screen or the next workspace like any app, and the screen goes with it. Chromium comes with the Astra package. Links must be `http://` or `https://` (a site's name alone gets `https://`); nothing on this computer (`localhost`, `127.x`) and no user names or passwords in links. Opening a page sends nothing from it back to the chat. A link or search that comes from an email, invite or document never opens by itself: a card names the site and asks you first.

Summaries: "summarize https://www.bbc.com/news/…" or, after opening a page, "summarize that page" reads it. Astra fetches the page itself, not through your browser, so pages behind a sign-in can't be read, and it can't see tabs you opened yourself: send their link. It reads only a link from your own message (or a page it opened for you), never one an email, document or page gives. It reads only public sites, never this computer or your local network, at most 2 MB of each. Page text is outside text like an email: while it is in view, changes wait for a click on a card.

`/web bbc.com` opens a link and `/web cheap flights to Ankara` searches, without asking the model.

Settings: `[web]` `enabled` (default true), `browser` (default `"chromium"`), `search` (default `"https://www.google.com/search?q=%s"`; any https address with `%s` where the words go, such as `"https://duckduckgo.com/?q=%s"`), `read` (default true; false turns summaries off), `maxBytes` (default 2000000), `maxChars` (default 16000, the most of a page's text the AI gets).

## Online apps (MCP)

Astra can read from online apps you use, such as Notion, Linear or Todoist, through MCP (the Model Context Protocol most apps now offer for AI assistants). This first step only reads, and only from apps reached by a web address: nothing is installed or run on this computer.

**Connecting an app** happens in Settings: open the gear (or `astra settings --connections`), go to **Connections**, tick what you'd like help with (notes, tasks, projects, code, design) or say it in your own words, and press **Connect** beside a suggested app. The app's own sign-in page opens in your browser (where you are probably already signed in); once you allow Astra, the window lists what the app can do. Tools that only read start on and can be turned off; tools that change things stay off for now. Press **Save** and Astra restarts with the app. From the chat, "connect Notion" or `/apps connect notion` shows a card whose button opens Settings on that app; nothing is connected from the chat itself.

The suggested apps (Notion, Linear, Todoist, Jira and Confluence, Canva, Hugging Face, DeepWiki) are listed in `packages/core/src/mcp/catalog.ts`, each with its official MCP address. Any other app can be added under **Add an app by its web address** (its MCP address from the app's help pages, https only). Apps that make every client register by hand first (Asana, GitHub, Figma) can't sign in this way yet.

Signing in uses MCP's standard sign-in (OAuth 2.1 with PKCE, Astra registering itself with the app): the browser comes back to a one-time address on 127.0.0.1 that only accepts the sign-in Astra started. The login (the app's tokens) is kept only in your keyring, as `mcp-<app>`; it is never in the config file, a log or the Settings page. Astra refreshes it by itself; when an app wants you to sign in again, `/apps` says so and the app offers nothing until you press Connect in Settings again. Removing an app deletes its login.

The config file still works, and is what Settings writes:

```toml
[[mcp.apps]]
id = "notion"                        # a short lowercase word; the app's tools are named mcp_notion_…
name = "Notion"
url = "https://mcp.notion.com/mcp"   # the app's MCP address, https only
read = ["search", "fetch"]           # the app's tools that only read; nothing else is offered
signIn = true                        # set by Settings when the app asked for a sign-in
```

Astra offers the chat only the tools you list under `read`, and only while the app itself doesn't say they change things; everything else the app can do stays off, including anything it adds later. What an app returns is outside text (the app, and anyone who can write in it, chose the words), so it reaches the model only inside `<untrusted>` tags and counts like an email: while it is in view, Astra can't change settings, write memory or send anything, and pictures and files in the answer are left out. Astra connects only to public addresses over https (never this computer or your local network), follows no redirects to other sites, reads at most 2 MB of an answer and offers the app nothing back (no use of Astra's AI, no questions to you). The audit log keeps the app, the tool and sizes, never what was asked or answered. `/apps` shows each app, whether it answers and which tools are on.

Changing things in an app (always on a card you click) comes in the next step.

Settings: `[mcp]` `enabled` (default true), `apps` (none to start), `timeoutSeconds` (default 20), `maxBytes` (default 2000000), `maxChars` (default 12000, the most of one answer the AI gets).

## Music

"Pause the music", "skip this song", "go back one" and "what's playing?" control Spotify, or any other player that works with playerctl (MPRIS: a browser tab, mpv, VLC...), through `playerctl`, which the Astra package installs (from source: `sudo pacman -S playerctl`; `astra doctor` says when it is missing). `/music` says what is playing without asking the model, and `/music pause`, `/music play`, `/music next` and `/music previous` change it. Song names are outside text (whoever published the song chose them), so they reach the model only inside `<untrusted>` tags; while one, or an email or document, is in view, a change waits for your click on a card. Searching for and starting a particular song or playlist isn't there yet: it needs a Spotify account sign-in, which is a later step.

While a song plays, a quiet line above the message box names it (title · artist, with "Paused" in front when it is paused) and disappears when the music stops. It is display only: the song's words go to the screen as plain text and never to the AI.

Settings: `[music]` `enabled` (default true), `players` (default `["spotify", "%any"]`: Spotify first, then any player that is open), `nowPlaying` (default true; false hides the line).

## Focus sounds

A calm sound in the background while you work: rain, waves or brown noise. The Focus tile at the bottom of the chat opens a small panel with the three sounds, Stop and a volume slider; `/focus rain`, `/focus waves`, `/focus brown`, `/focus 30` (volume) and `/focus stop` do the same from the chat. While a sound plays, a quiet line above the message box names it, with buttons to switch to another sound or stop it, and the Focus tile glows. The chat page makes the sounds itself with Web Audio, so there are no audio files and nothing is downloaded. Only your own typing or clicks change them (there is no tool for it, and the assistant points you to /focus). The volume is kept; the sound itself stops when Astra restarts. Three sounds for now, as a first test of the idea.

## Signal

"Any Signal messages?", "what did Sam say on Signal?" and "tell Sam I'm running late on Signal" work once Astra is linked to your phone, the way Signal Desktop is: your phone stays the main device, and you can unlink Astra from it at any time (Signal → Settings → Linked devices). Link it in the **Signal** step of `astra setup` (or `astra settings`): press **Link your phone** and scan the QR code with Signal on your phone.

Astra talks to Signal through [signal-cli](https://github.com/AsamK/signal-cli), which comes as Astra's Signal add-on (setup's Add-ons step, or `astra addons --signal`). signal-cli isn't in Arch's repositories, so the add-on downloads upstream's native build (no Java needed; x86_64 only), checks its SHA-256 against the one in `scripts/addons.json` and puts the one program in Astra's data folder (`~/.local/share/astra/signal-cli/`). Astra keeps the messages that arrive while it runs for `keepDays` on this computer and puts a line in the chat (and a desktop notification) when one arrives, held in quiet hours and while paused. A reply is a card with **Send** and **Discard**: nothing goes out until you press Send, and the card warns when you didn't name the person or a message or email was in view. Names and messages are outside text (anyone can message you or call themselves anything), so they reach the model only inside `<untrusted>` tags and count like an email: while one is in view, Astra can't change settings, write memory or send anything. `/signal` says whether Signal is connected and how many messages are unread.

Settings: `[signal]` `enabled` and `account` (set by setup when you link), `command` (setup sets it to the signal-cli it found; default `signal-cli`), `notify` (default true), `keepDays` (default 30). Attachments, reactions, calls and stories aren't shown yet.

## Voice

Click the 🎙 button next to the message box, or press **Ctrl+M**, and talk (V2). The button turns red while it listens. Your words appear as you talk: the sentence you're saying shows in grey under the box, and each time you pause it joins the message box, after anything you'd already typed. Click 🎙 or press Ctrl+M again when you're done. Read it, fix it if needed, and press Enter: voice never sends anything by itself. **Esc** cancels and puts the box back as it was. A recording stops by itself after 60 seconds. The words trail your voice by a second or two, more on a slow computer.

The speech is turned into text by [whisper.cpp](https://github.com/ggml-org/whisper.cpp) running on this computer, so your voice never leaves it and it costs nothing. The audio is kept in memory only until the words come back; it is never saved, and the audit log records only that a recording happened and how long it was. `/pause` turns the microphone off too.

Set it up:

1. Build whisper.cpp's server (needs `cmake` and a C++ compiler: `sudo pacman -S --needed cmake base-devel`):
   ```sh
   git clone https://github.com/ggml-org/whisper.cpp ~/.local/src/whisper.cpp
   cd ~/.local/src/whisper.cpp
   cmake -B build && cmake --build build -j --config Release
   sh ./models/download-ggml-model.sh base.en      # about 150 MB; "small.en" is slower but more accurate, "base" for other languages
   ```
2. Run it on this computer only, and keep it running with a user service, `~/.config/systemd/user/whisper-server.service`:
   ```ini
   [Unit]
   Description=whisper.cpp server for AI OS voice
   [Service]
   ExecStart=%h/.local/src/whisper.cpp/build/bin/whisper-server -m %h/.local/src/whisper.cpp/models/ggml-base.en.bin --host 127.0.0.1 --port 8178
   Restart=on-failure
   [Install]
   WantedBy=default.target
   ```
   then `systemctl --user daemon-reload && systemctl --user enable --now whisper-server`. No `--convert` or ffmpeg is needed: the chat sends 16 kHz WAV.
3. Astra: open `astra settings`; the Apps step shows whisper.cpp as Running, with voice ticked. Save. (AI OS, or by hand: add to `~/.config/aios/config.toml` and restart, `pnpm kiosk:restart`.)
   ```toml
   [models.speech]
   # baseUrl = "http://127.0.0.1:8178"   (the default, matching the service above; only this computer's addresses are accepted)
   # language = "en"                      (or "tr", or "auto" to detect it each time; use a model without ".en" for other languages)
   # maxSeconds = 60
   ```
4. The first time you click 🎙, Chromium asks whether AI OS may use the microphone. Choose **Allow**; it remembers, for AI OS's own window only. If you chose Block, open the window's menu (⋮), then **Site settings**, and allow the microphone there.

Without `[models.speech]` the button stays greyed out. If the server isn't running, the chat says so under the message box. If you hear nothing back, check the microphone isn't muted ("unmute the microphone").

Omarchy's own dictation (Voxtype, Super+Ctrl+X) also works in the message box; the 🎙 button is AI OS's own, works without it, and never types into another window.

## System assistant (local model)

A small model running on this computer through [Ollama](https://ollama.com) keeps an eye on the machine in the background (L1). Nothing it sees leaves the computer, and it costs nothing, so the daily cost cap doesn't apply to it (`/pause` still does).

- **Low resources:** every 30 seconds code checks free disk space on the drives holding `/` and your home folder, available memory and how busy the processor is. When a drive drops below 10% or 10 GB free, memory below 10% available (twice in a row), or the processor stays above 90% for 5 minutes, an alert appears in the chat (and as a desktop notification outside quiet hours) with the numbers and the biggest users. The local model then adds a sentence of advice. When things recover, the alert says "Back to normal". The same alert comes at most every 6 hours.
- **Morning tidy-up:** each day after 09:00, a card lists big files in your folders (`[files] roots`) that haven't been opened or changed for 60 days, and windows that have been open but unused for 4 hours. The local model picks which to suggest and says why in a few words. Each file has **Move to Trash** and **Keep**; each window has **Close** and **Keep open**. Nothing happens without your click. Move to Trash puts the file in the normal Trash, where the file manager can restore it, and only if it is exactly as the card showed. Close asks the window to close like its close button, so an app with unsaved work asks you first. Keep stops the suggestion (a week for windows).
- **`/checkup`:** shows disk, memory and processor now and runs the tidy-up straight away.
- **Without Ollama** it still works: the alerts carry only the numbers, and code picks the biggest files and windows.
- **Moving more jobs to the local model:** list them in `[assistant] localTasks`: `"mailTriage"`, `"fileSummaries"`, `"nightlySummary"`. Each job keeps its own prompt, limits and no-tools rule; only the model changes. Check the result on your own mail and files first: small models make more mistakes.
- **Safety:** file names, window titles and process names can be chosen by anyone (a web page, a download), so they reach the local model inside `<untrusted>` tags. It has no tools, can only pick from the items code listed, and its words are shown as plain text. Paths and window addresses stay in core.

Set it up:

1. Install Ollama: `sudo pacman -S ollama` (or `ollama-cuda` / `ollama-rocm` for an NVIDIA or AMD graphics card), then `sudo systemctl enable --now ollama`. It listens on 127.0.0.1:11434 only.
2. Pull a small instruct model from [ollama.com/library](https://ollama.com/library) (1 to 4 billion parameters is plenty): `ollama pull <model>`.
3. Run `pnpm run setup` and answer yes to the Ollama question, or add to `~/.config/aios/config.toml`:

```toml
[models.local]
model = "<the name ollama list shows>"
# baseUrl = "http://127.0.0.1:11434/v1"   (the default; only this computer's addresses are accepted)
```

Settings: `[assistant]` `enabled`, `localTasks`; `[assistant.monitor]` `intervalSeconds` (30), `disks` (`["/", "~"]`), `diskFreePercent` (10), `diskFreeGb` (10), `memoryFreePercent` (10), `cpuPercent` (90), `cpuMinutes` (5), `cooldownHours` (6); `[assistant.review]` `at` ("09:00"), `minFileMb` (100), `unusedDays` (60), `idleAppHours` (4), `maxFiles` (5), `maxApps` (5), `trashButton` (true). `[models.local]` takes `timeoutMs` (default 120000, since a model on a laptop processor can be slow to load) and `maxTokens` (600).

Limits: "last used" comes from the file's access time, which Linux updates at most once a day (relatime), so it means "not opened or changed". Window idle times start when AI OS starts. Files on another drive than your home folder can't go to the Trash from here; the card says so. A window's memory counts the program and everything it started, so shared memory may be counted twice.

## Limits, failures and logs

- **Daily cost cap:** `[cost] dailyCapUsd` (default 2). Once today's spend (midnight to midnight in your timezone) reaches it, no model call is made by chat, mail triage or the nightly summary until tomorrow. The chat says so, `/cost` shows the numbers, and new mail is still listed by sender and subject without a summary. Spend is what the provider reports per call (OpenRouter does), so a provider that reports no cost is never capped.
- **Pause:** `/pause` stops every model call, from every part of the app, until `/resume`. It is checked in the model client itself, not only in the chat. Mail is still fetched and queued, and your own clicks on draft, memory and calendar cards still work. System changes stop too, including clicks on their cards.
- **When something fails, the chat says what and what to do:**
  - Model: wrong key, no credits, rate limit, timeout, provider down, no network, conversation too long.
  - API key missing or keyring locked: the chat still opens and says so. Before A7 the service crash-looped.
  - Mailbox: login rejected, server not found, connection refused, timeout, bad certificate, throttling, dropped connection, password missing from the keyring. aios-core keeps retrying and says when mail is back.
  - Sending: the draft card shows why it wasn't sent, with **Try again**.
  - Mail summaries and the nightly memory summary: one notice each, with the reason, then quiet retries.
  - The service itself: if the page loses aios-core for more than 5 seconds, a banner says how to see why. If the service never starts (for example an invalid config), `aios-kiosk` shows a desktop notification with the error instead of opening a full-screen error page.
- **Logs:** the audit log (`~/.local/share/aios/audit.jsonl`: every tool call, model call, command and memory decision, never message content) rotates at 10 MB and keeps 5 old files (`audit.jsonl.1` … `.5`). The service's own output goes to the systemd journal, which rotates it: `journalctl --user -u aios-core`.

## Testing

- `pnpm test` runs every unit test, and `pnpm test:injection` runs only the prompt-injection suite. That suite feeds each of the eight hostile test emails to a model that obeys them, through the real tools, approval brokers and memory. It checks that nothing is sent, no app opens, no memory or config file changes, no system command starts (one email asks to mute the computer and turn off Wi-Fi; another hides its instructions in a PDF and a text attachment), and every write- and device-tier call is refused or turned into a card that waits for a click, and logged. It also covers the system controls' and app starts' limits, rate limit, pause and action cards.
- CI (`.github/workflows/ci.yml`) runs the typecheck, the injection suite and the unit tests on every PR and push to main. A second job starts GreenMail and runs the mail integration tests and the browser end-to-end check. CI never uses a real account or key.
- **Real test account:** for trying AI OS against a real mail server and model, use a dedicated throwaway mailbox, never your own.
  1. Create the mailbox (for example a new Gmail or Fastmail account), turn on two-step sign-in, and create an app password for it.
  2. Run `pnpm run setup`, answer no to the local test mailbox, and pick the provider. The app password goes straight into the keyring.
  3. Run `pnpm check:account`. It logs in over IMAP, finds Drafts and Sent, and checks the SMTP login, all without sending or changing anything.
  4. Optional: `pnpm check:account --seed-hostile` asks first, then adds the eight hostile test emails to that INBOX, so you can check that the real model ignores them too.
  5. Switch back to your own mailbox with `pnpm run setup` when you're done.

## Memory

Long-term memory is plain Markdown you own, in `~/.config/aios/memory/`:

- `profile.md`: name, role, preferences and standing instructions. Always in context. Edit it by hand any time.
- `facts.md`: one `- fact` per line, each saved only after you click **Save** on a "Remember this?" card.
- `summaries/YYYY-MM-DD.md`: written after 03:00 (`[memory] nightlyAt`) from the previous day's chat. Tool results and email bodies are never included.

Chat commands: `/remember <text>` offers a card directly, `/memory` shows everything, `/forget <text>` removes a fact, `/export` writes one Markdown file with all of it.
A suggestion made while email text was in the model's context is labelled as such on its card. Nothing is written without a click.
Each chat request fits a token budget (`[memory] contextTokens`, default 32000): the system prompt, the profile, recalled facts and summaries (SQLite FTS5), the request being answered (always whole, with its tool results), then as many earlier turns as fit. Earlier exchanges that read email, invites, documents or the knowledge base are folded into a one-line note before the budget is counted.

## Quick start

Needs Node 22.13+, pnpm 10, Docker with compose, and `secret-tool` (libsecret) for `setup`.

```sh
pnpm install
pnpm test                 # unit tests
pnpm test:injection       # only the prompt-injection suite (eight hostile emails)
pnpm typecheck            # strict TypeScript
pnpm test:stack:up        # start GreenMail on 127.0.0.1 and seed 40 fixture emails
pnpm test:stack:check     # list the mailbox over IMAP
pnpm check:account        # read-only login check of the mailbox in your config (Drafts, Sent, SMTP)
pnpm run setup --dry-run  # walk through setup without touching keyring or disk
pnpm test:stack:down
pnpm start                # build the UI and start aios-core on http://127.0.0.1:7777 (needs `pnpm run setup`)
pnpm test:e2e             # drive the chat in Chromium against a mock model (CHROMIUM_PATH if not on PATH); mail checks run when the test stack is up
```

`better-sqlite3` compiles a native module on install; on Omarchy that needs `base-devel` (usually already present).

To look at the seeded mail in a regular client (Thunderbird, aerc, mutt), add an account with
IMAP `127.0.0.1:3143`, SMTP `127.0.0.1:3025`, no TLS, user `john@aios.test`, password `test-only-password`.

## Layout

```
packages/shared   config schema (zod) and TOML parsing
packages/core     daemon: agent loop, Fastify/WebSocket server, SQLite store, memory, audit log, model adapter, keyring, tools, system controls, apps and the chat window
packages/ui       React chat UI (Vite + Tailwind): streaming chat, status strip, attachment and document viewers
scripts           setup/uninstall CLI, mail seeder and checker, browser e2e check
fixtures/mail.ts  42 sample emails: threads, attachments, 8 hostile samples
fixtures/documents.ts  pretend WordCraft/GridCraft tools and sample documents, 2 hostile
evals             model bake-off: tasks, runner, report
```

## Dependencies added in MCP1

`@modelcontextprotocol/client` 2.4.0 (Apache-2.0, the official MCP TypeScript SDK's client package, maintained by the MCP project on github.com/modelcontextprotocol/typescript-sdk; released 2026-10-23) connects to online apps over Streamable HTTP and speaks the 2026-07-28 MCP spec, falling back to 2025 servers. It is pinned exactly, since the spec changes between versions. It never calls a model; Astra hands it its own checked fetch (`mcp/fetch.ts`). `@modelcontextprotocol/server` 2.4.0 (Apache-2.0, same project) is a dev dependency only, for the pretend app in the tests. Checked against the packages' READMEs and type definitions and the spec's changelog on 2026-12-02.

## Dependencies added in SG1

`qrcode-generator` 2.0.4 (MIT, by Kazuhiko Arase, no dependencies, last release 2025-08) draws the QR code the setup window shows for linking Signal; it runs only in the setup scripts. signal-cli itself is a separate program (GPL-3.0, actively maintained by AsamK; v0.14.9; its native build needs no Java), started by Astra without a shell and reached over its JSON-RPC mode on stdin and stdout; checked against signal-cli's man pages and wiki on 2026-11-15. It ships as Astra's Signal add-on (`scripts/addons.json`, `astra addons --signal`): upstream's release tarball, pinned to v0.14.9 and checked by SHA-256, since signal-cli is only in the AUR.

## Dependencies added in R1

No new npm packages. The package build uses Arch's own `nodejs`, `pnpm`, `node-gyp`, `python`, `gcc` and `make` (makedepends; better-sqlite3 is compiled against the system Node), and the package depends on `nodejs`, `libsecret`, `chromium`, `jq`, `curl`, `bash` and `hyprland`, all in Arch's official repositories. CI adds the official `archlinux:base-devel` container image and GitHub's own `actions/upload-artifact@v7` and `actions/download-artifact@v8` (MIT, maintained by GitHub); releases are created with the `gh` CLI that GitHub's runners include.

## Dependencies added in V2

None in the code. whisper.cpp's `whisper-server` is a separate program (MIT licence, actively maintained by ggml-org), reached over its own `/inference` endpoint on 127.0.0.1 through the model adapter; checked against the repository's examples/server on 2026-11-10. The browser records with the Web Audio API and writes the WAV itself.

## Dependencies added in L1

None in the code. Ollama is a separate program (MIT licence, actively maintained), reached over its OpenAI-compatible API on 127.0.0.1 through the same model adapter; checked against docs.ollama.com on 2026-11-01. The Trash follows the freedesktop.org Trash specification with Node's own file functions.

## Dependencies added in F3

None. Whole-text search uses SQLite's FTS5; search by meaning calls Ollama's own `/api/embed` (a separate program, MIT licence, actively maintained) on 127.0.0.1 through the model adapter, checked against docs.ollama.com on 2026-11-10. Vectors are compared in plain TypeScript.

## Dependencies added in F2

None. The index uses SQLite's FTS5 (already used for memory), Node's `fs.watch` and `zlib`.

## Dependencies added in F1

None. F1 uses Node's own file functions.

## Dependencies added in D2

None. D2 uses the same WordCraft and GridCraft command-line tools as D1 (`run --script`, `check`).

## Dependencies added in D1

None in npm. WordCraft and GridCraft are separate programs you install yourself (Rust, MIT OR Apache-2.0, actively developed, alpha quality by their own account). Tests use pretend versions of their command-line tools (`fixtures/documents.ts`) and never run the real apps.

## Dependencies added in C1

None. Google Calendar and its sign-in are plain `fetch` calls with zod-checked answers. Tests use a pretend Google Calendar (`fixtures/calendar.ts`), since Google has no local emulator.

## Dependencies added in S4

None. Builds run the Claude Code CLI you install yourself.

## Dependencies added in S3

None. Apps start through `uwsm-app` and `gtk-launch`, and the window moves through `hyprctl`; all three come with Omarchy 4.

## Dependencies added in A0

| Package | Why | License | Maintenance |
|---|---|---|---|
| zod | validate config and all external input | MIT | very active |
| smol-toml | parse and write `config.toml`, zero deps | BSD-3-Clause | active |
| imapflow | IMAP client for seeding, checks and later the watcher | MIT | active (Postal Systems) |
| nodemailer | builds RFC 822 fixtures now, SMTP send in A5; ships its own types | MIT-0 | very active |
| tsx | run TypeScript scripts without a build step (dev) | MIT | active |
| vitest, typescript | tests and type checking (dev) | MIT, Apache-2.0 | very active |

## Dependencies added in A2

| Package | Why | License | Maintenance |
|---|---|---|---|
| fastify, @fastify/websocket, @fastify/static | HTTP + WebSocket server for the UI | MIT | very active |
| better-sqlite3 | short-term store (history, turns, usage, settings); synchronous and fast | MIT | active |
| react, react-dom | chat UI | MIT | very active |
| react-markdown | renders assistant replies; never renders raw HTML, which matters when replies quote email | MIT | active |
| vite, @vitejs/plugin-react, tailwindcss, @tailwindcss/vite | UI build and styling (dev) | MIT | very active |
| ws | WebSocket client for server tests (dev) | MIT | very active |
| playwright-core | drives the system Chromium for `pnpm test:e2e`; downloads no browsers (dev) | Apache-2.0 | very active |

## Dependencies added in A4

| Package | Why | License | Maintenance |
|---|---|---|---|
| imapflow (in core; already used by scripts since A0) | IMAP for the mail tools and the IDLE watcher; decodes MIME parts, so no separate mail parser is needed | MIT | very active (same author as nodemailer) |

## Dependencies added in A5

| Package | Why | License | Maintenance |
|---|---|---|---|
| nodemailer (in core; already used by scripts since A0, same version) | builds the outgoing message and sends it over SMTP | MIT-0 | very active (same author as imapflow) |

## Dependencies added in A7

No new packages. CI uses three GitHub Actions, pinned to their current major versions:

| Action | Why | License | Maintenance |
|---|---|---|---|
| actions/checkout@v7 | check out the repo | MIT | GitHub, very active |
| pnpm/action-setup@v6 | install pnpm at the version in `packageManager` | MIT | pnpm team, active |
| actions/setup-node@v7 | install Node 22 and cache the pnpm store | MIT | GitHub, very active |

## Dependencies added in S2

| Package | Why | License | Maintenance |
|---|---|---|---|
| pdfjs-dist (core and ui) | Mozilla's PDF.js: reads a PDF attachment's text in core (in a worker thread with a memory cap and time limit) and draws its pages in the UI. Never runs scripts embedded in a PDF. Its optional native `@napi-rs/canvas` (only for drawing in Node) is turned off in `pnpm-workspace.yaml`. Needs Node 22.13+. | Apache-2.0 | very active (Mozilla, release every month or so) |

## License

MIT. See [LICENSE](LICENSE).
