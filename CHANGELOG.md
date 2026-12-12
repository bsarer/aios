# Changelog

Releases are git tags (`v0.1.0`). `./install.sh` installs the newest one; `./install.sh --ref <tag>` a given one.

## v0.2.0 (unreleased): Astra

AI OS becomes **Astra**, an app others can install (R1). Your AI OS keeps working as it is: an
install with only `~/.config/aios` keeps its folders, service, keyring and port 7777.

- **MIT license** (`LICENSE`): Astra is open source; the package installs the license in `/usr/share/licenses/astra`.
- **Arch package** (`packaging/arch`): installs the program in `/usr/lib/astra` with an `astra` command and a launcher entry; nothing in your home folder changes until `astra setup`.
- **Package name `astra-desktop`** (2026-12-09): the AUR has an unrelated `astra`, and `yay -Syu` replaced Astra's package (then named `astra`) with it, removing `/usr/lib/astra`. The new name isn't in Arch or the AUR (CI checks), the package conflicts with the AUR's `astra`, and `astra update` removes a package still named `astra` before installing.
- **`astra` command:** `astra` opens the chat; `setup`, `doctor`, `backup`, `restore FILE`, `calendar-login`, `uninstall [--purge]`, `version`.
- **Own names:** `~/.config/astra`, `~/.local/share/astra`, `astra.service`, keyring service `astra`, and port 7780, so Astra and AI OS can live on one computer (on different accounts).
- `install.sh` installs from source into `~/.local/share/astra/app`; restores put a backup back under the names it was made with.
- **Chat wallpaper:** a picture behind the chat, from setup's new Wallpaper step (and Settings) or `/wallpaper <picture>` in the chat; `/wallpaper light|medium|strong` changes how much it is dimmed so text stays readable, `/wallpaper off` takes it away. Four sample wallpapers come with Astra (`/wallpaper dusk`, `/wallpaper samples`), and the current Omarchy theme's backgrounds show up as samples too.
- **Photo frames:** turn on Photo frames in Settings (Wallpaper step) and pick a folder (`~/Pictures` to start); one to three small photos from it stand left of the chat like frames on a desk, each changing to another photo every 15 minutes (`[frames] minutes`) with a slow fade. Wide screens only; they step aside while the inbox is open.
- **Voice and tone:** `[personality]` (the assistant's name and tone) and `/tone` to change it from the chat; the knowledge base reads a large Gmail inbox (K3).
- **Setup in a window** (R2): `astra` the first time, `astra setup` and `astra settings` open setup in a window. It asks only what it can't find out, tests the AI key and the mail sign-in before you go on (with what to do when they fail), and fills in Gmail's and Google Workspace's servers. `astra setup --terminal` keeps the terminal questions. **Exit** (Exit without saving, in settings) closes the window and changes nothing; if you changed an answer it asks once first.
- **Add-ons** (A1): setup's new Add-ons step, or `astra addons`, installs what Astra's features need with one password: videos (mpv, yt-dlp), music controls (playerctl), the private local AI (Ollama with qwen3:4b and embeddinggemma, which also turns on finding files by meaning) and voice (whisper.cpp built for you, with its model and a service). The package now also depends on the desktop programs the chat calls (notifications, network, Bluetooth, sound, app launching).
- **Updates** (U1): `astra update` pulls the checkout the package was built from, builds, installs (asks for your password) and restarts Astra; settings stay. In the chat, `/update` shows what's new with an Update button that opens a terminal for it. `astra update --check` only looks.
- **Less clutter from info lines:** confirmations such as "Settings opened…", "Stopped.", "Paused", "Playing…" or "Saved idea #3" now show for a few seconds in one line above the message box (it stays while the pointer is on it, and × closes it) instead of piling up in the chat; the same one again only restarts its timer. Answers you asked for (`/cost`, `/help`, `/memory`…) stay in the chat as one quiet line, warnings and errors keep their card, and the same notice twice in a row shows once.
- **Quieter updates and replies:** after an update, the Update card that started it becomes the one line saying which version runs now (no second message), and `/update` with nothing new is one quiet line, not a card. Save to knowledge base shows only under longer replies, when the pointer is on them.
- **Connect apps in Settings** (MCP3): Settings' new Connections step suggests apps from what you use (Notion, Linear, Todoist, Jira and Confluence, Canva, Hugging Face, DeepWiki), and Connect signs you in on the app's own page; no config file or terminal needed. You choose which reading tools are on. Logins stay in the keyring. In the chat, "connect Notion" or `/apps connect notion` shows a card that opens Settings on it.
- **Online apps through MCP** (MCP1, first step): list an app's MCP web address and its read-only tools under `[mcp]`, and "what's left on my house move page in Notion?" works. Reading only; what an app returns counts like an email. `/apps` shows which apps answer. Settings, sign-in and changes on a card come next.
- **Music** (MU1): "pause the music", "skip this song" and "what's playing?" control Spotify (or any player playerctl knows); `/music`, `/music pause`, `/music next` do it without the model. Song names count as outside text.
- **Signal** (SG1): link Astra to your phone from setup's Signal step (scan a QR code), then "any Signal messages?" and "tell Sam I'm running late on Signal" work. Replies wait on a card for your Send click; messages count as outside text. signal-cli comes as the package's Signal add-on.
- **Links and web searches** (T8): "open bbc.com" or "search the web for …" opens a new Chromium window away from the chat, and the screen follows it; `/web` does it without the model. Links from an email or document wait for a click on a card. "Summarize this link" reads a public page you give (or one Astra opened), as untrusted text.
- **Google Contacts** (C3): with the calendar signed in, "email Sam" finds Sam's address and "what's Sara's number?" answers, read only, through the same Google sign-in. Enable the People API in your Google Cloud project and run `astra calendar-login` once.
- **Calmer mail alerts:** new mail no longer lands as a card in the chat. It waits in a small rail on the right edge (a count on the envelope, also in the status strip); only urgent mail peeks out beside it for a few seconds. The envelope opens an inbox panel with Read, Draft reply and Ignore, and the moon button holds peeks for an hour. Mail held while you were away leaves one line in the chat that opens the inbox. Quiet hours no longer hold mail back; they only stop urgent mail peeking out. The hourly limit (`maxPerHour`, was 6) is now off unless you set it.
- **Focus sounds** (test of the idea): rain, waves or brown noise in the background, from the new Focus tile at the bottom (sounds, Stop, volume) or `/focus rain|waves|brown|stop|0-100`. Made in the chat page with Web Audio: no audio files, nothing downloaded. While one plays, a quiet line above the message box shows it, with switch and Stop buttons.
- **Routines:** Markdown files in the config folder's `routines/` that a phrase ("weekly review"), `/run` or a schedule (`fri 16:00`) starts. They use Astra's usual tools, and everything that sends or changes still waits for your click; a scheduled run doesn't change the computer without one. `/routines` lists them on a card with Show, Open in editor and Run now; ask to see a routine and it is shown, ask to change or add one and the change is shown line by line until you click Save. Four starters come with a new install. `[routines] enabled = false` turns them off.
- **Find photos and files by date:** photos are described so "the photo of the receipt" finds them: in the cloud by default (OpenRouter's `meta/muse-ember`, about $0.25 for 1,000 photos, up to 200 a day), or on this computer with a small model from Settings' Download button (Photos add-on), or off; Settings → Folders says which and that cloud photos are sent to your provider. Each file's "created" date now comes from the file itself where it says (a photo's taken date, a PDF's or Office file's creation date), and the chat can search by it ("photos from last July"). Videos and audio are their own types, and file info shows everything the index knows.
- **File search finds the file you named:** files named or titled with your words come first, even when the search has one word they lack; short words like "do" no longer match every file in Downloads. When several files are named like that, the card shows all of them (up to 5) and marks copies of the same file. Follow-ups such as "yes", "the second one" or "show me the other two" now mean the files you were just shown (`file_results`), instead of a new search.
- **`astra stop`** closes the chat and stops Astra; opening it from the app menu starts it again.
- **Voice in setup:** setup finds whisper.cpp where the README builds it (`~/.local/src/whisper.cpp`) and turns the microphone on when its server answers on 127.0.0.1:8178.
- **Setup keeps your settings:** running `astra setup` again keeps the sections it doesn't ask about (`[files]` folders, `[screen]`, `[personality]`, `[knowledge]`, speech and embeddings models). Before, a re-run dropped them.

## v0.1.0 (alpha, 2026-11)

The first release that can be installed with `install.sh`. AI OS is a chat that runs as a full
screen kiosk on Omarchy 4 (Hyprland 0.55+) and works with your mail, calendar, files and apps.
Anything that sends, changes or deletes waits for your click on a card; every tool call is in the
audit log; text from mail, invites and documents is treated as untrusted.

- **Chat and memory** (A2, A3): streaming chat, slash commands, Markdown memory with suggested facts you approve.
- **Mail** (A4, A5, S2, M1): IMAP read tools, a watcher and a triage worker with no tools, reply drafts sent only from a hash-checked Send card, attachments read as untrusted text, and files from your folders attached to drafts.
- **Desktop** (A6, S1, S7): systemd service and Hyprland kiosk; system controls through Omarchy's commands; the chat keeps one full screen on its own workspace, apps open on another screen or the next workspace, and an AI button on Omarchy's top bar (or Super+Shift+H) brings it back.
- **Apps** (S3, S4, S5): start installed apps, build small web apps with Claude Code, and ask for changes from inside them.
- **Calendar** (C1): Google Calendar read and change cards.
- **Word and Excel** (D1, D2): read documents and sheets; edits write a new file unless you ask to overwrite.
- **Files** (F1, F2): browse, search, copy, move and rename inside the folders you choose; never replace or delete.
- **System assistant** (L1): an optional local model (Ollama) that suggests tidy-ups you confirm.
- **Hardening** (A7): spend cap, pause, quiet hours, rate limits and redacted logs.
- **Packaging** (P1): `install.sh` (install, upgrade, `--check`, `--restore`), `pnpm doctor` and `/doctor`, `pnpm backup`.

Known limits: alpha quality, one user per computer, English only, Omarchy 4 only. Keyring secrets
are never in a backup; after a restore on a new computer, `pnpm run setup` asks for them again.
