# fender-studio-mcp

An [MCP](https://modelcontextprotocol.io) server for **Fender Studio Pro 8** (the DAW formerly called PreSonus Studio One). It lets Claude and other MCP clients read your songs, control the running app, and listen to what it plays: capture the output, measure loudness, peaks, bands and stereo image, change something, and measure again.

> **Fork notice.** This is a fork of [NeanderthalMan/studio-one-mcp](https://github.com/NeanderthalMan/studio-one-mcp) by Adam Morgan (MIT), which did the hard work: the `.song` parser, the in-app bridge device and nearly all of the tools. This fork adds:
>
> - **Studio Pro 8 support**, tested on Studio Pro 8.1.2 (macOS): finds the Fender profile instead of an old PreSonus one, recognises the `Studio Pro` process, uses the renamed `Session/Remove Track` command, and tells same-named tracks apart (an instrument track's note channel and its audio channel).
> - **No IAC Driver needed** on macOS: the server publishes its own CoreMIDI port, `studio-one-mcp`, and every server process shares it. Studio Pro reconnects to it by name.
> - **Audio capture and analysis** (`audio_capture`, `audio_analyze`): records Studio Pro's output through a Core Audio process tap (no BlackHole, no loopback driver, nothing to route) and reports integrated/short-term loudness, LRA, true peak, clipping, crest factor, band energy, low-end mono, width and correlation, with an optional reference comparison and a PNG.
> - Settle delays after edits, because Studio Pro 8 applies some command edits just after the device script returns.
> - **Windows support**: the control-surface bridge runs on Studio Pro 8's own surface timer, so it needs **no virtual-MIDI loopback** (no loopMIDI/IAC) on Windows; profile, path and media-URL handling are fixed for Windows too. `doctor` reports the capture method it can use.
> - **Audio on Windows**: `audio_capture` records via WASAPI loopback, and `audio_analyze_track` bounces a track and analyses it — the driver-independent path that works even with an exclusive ASIO output. `audio_capabilities` tells the agent which method to use.
> - **New live tools**: `live_show` (Show page / setlist) and `live_panner` (surround/stereo panner).

| Layer | How | Needs Studio Pro running? |
|---|---|---|
| **`song_*` tools** | Parse `.song` files, which are zip archives of XML: tempo map, meter, markers, arranger sections, tracks, takes, clips, mixer, plug-in inserts and media. | No. Reflects the last save or autosave. |
| **`live_*` tools** | A small control-surface device, installed into Studio Pro, that answers requests through a local **file mailbox**. It uses the app's own JavaScript device SDK. | Yes |
| **`audio_*` tools** | Record the app's output (macOS process tap or Windows WASAPI loopback) or bounce a track, then analyse the WAV in Python. | Yes |

Status: works day-to-day on **Studio Pro 8.1.2 (macOS)** and **Studio Pro 8.2 (Windows)**. The upstream project was developed on Studio One 5.5.2. On Studio Pro 8 the bridge is driven by the app's surface timer, so no virtual MIDI is required; the audio tools work on macOS (process tap) and Windows (WASAPI loopback, or a bounce — see the ASIO note under the audio tools).

**New to MCP, or want to know how this works inside?** [How MCP works, and how to build one](docs/Fender-Studio-MCP-Lesson.pdf) (PDF, 22 pages; [HTML source](docs/fender-studio-mcp-lesson.html)) is a lesson that explains the protocol, builds a small server, then takes this one apart: the mailbox bridge, the MIDI doorbell, the edit tasks and the audio tap.

Much of the text below still says "Studio One": read it as Studio Pro 8. Internal names (the `studio-one-mcp` device in External Devices, the MIDI port, the data folder, `STUDIO_ONE_*` variables) are kept as they were, so the fork stays a drop-in replacement for the original install.

An independent project, not affiliated with or endorsed by Fender or PreSonus. Studio Pro and Studio One are their trademarks.

## Tools

| Tool | What it does |
|---|---|
| `song_list` | Songs on disk, newest first. This includes songs that exist only as autosaves. |
| `song_read` | One song, as a `summary` (one line per track) or `full` (every take and clip, instrument notes, each plug-in's saved settings, automation envelopes). Both include the song notes and channel notes when there are any. Positions are given as bar/beat and as seconds. |
| `song_history` | A song's autosaves, for comparing versions. |
| `song_diff` | What changed between two saves: tempo, meter, markers, sections, tracks (added, removed, renamed, takes, events, notes), mixer (levels, mute/solo, automation mode, output, plug-ins and their settings) and automation. By default it compares the song with its newest autosave, older to newer. |
| `live_status` | Whether the bridge is reachable. If not, it says why. |
| `live_song` | The open song as it is right now, unsaved changes included: title, file path, transport (playing, recording, loop, position, tempo, loop range, precount, preroll), track count, selected tracks. |
| `live_tracks` | Tracks with media type, colour, mixer channel, number of takes, selection, and events (name, start, end, length in seconds, muted). |
| `live_select_track` | Select a track by name, so that selection-based commands act on it. |
| `live_transport` | Press a transport button: play, stop, record, return to zero, rewind or forward a bar, go to the loop start or end, toggle loop, click, precount or preroll. |
| `live_set_transport` | Set the tempo, the playhead position (in seconds, or bars like `"9.1.1.0"`), and loop, precount or preroll on or off. |
| `live_markers` | Markers with number, position (seconds and bars) and name (live, from the marker track). Reading them briefly moves the playhead and puts it back, so it refuses while playing. Studio One only has recall commands for markers 1 to 20. |
| `live_add_marker` / `live_delete_marker` / `live_rename_marker` | Add a marker at a position (seconds or bars), optionally named; delete one by number or position; rename one by number or name. The playhead is left where it was. |
| `live_select_events` | Select every event on some tracks or on all of them, or clear the selection. Selection-based commands then act on those events, e.g. `Event/Mute Events`, `Edit/Split at Cursor`, `Event/Quantize`, `Track/Activate Next Layer` (switch takes), `Edit/Undo`. |
| `live_set_loop` | Set the loop range in seconds or bars (e.g. `"9.1.1.0"` to `"17.1.1.0"`), and turn looping on or off. |
| `live_takes` | A track's takes: list them (with names from the last save), switch to the next or previous take or to take N, add an empty take or duplicate the active one, unpack them to separate tracks, or recall a retrospective recording. |
| `live_track_state` | Arm, monitor, mute, solo, hide or duplicate a track by name, or show all tracks. Duplicate copies the track with its events (`Track/Duplicate (complete)`; plain `Track/Duplicate` makes an empty track on Studio Pro 8) and reports the new track's name. |
| `live_edit_events` | Clip edits on one track: mute or unmute, quantize, transpose, split or trim at a time, merge, delete. It refuses a track with no events, and a split or trim where no event spans the time: with nothing selected, Studio Pro applies these commands to every track. |
| `live_events` | One event on a track, by number (in time order) or name: list them (with gain and fades for audio), **edit** it (move to a position, move to another track, keeping its position, set or add gain in dB, fade in and out) as one undo step, **duplicate** it N times, or **copy** it to a position on any track (through the clipboard). |
| `live_add_track` | Add an audio (mono or stereo), instrument, folder or automation track. |
| `live_meters` | Peak dB for every channel. With `duration_ms`, it samples during playback and reports the highest peak and any clipping. |
| `live_save`, `live_undo`, `live_redo` | Save (optionally as a new version), and undo or redo edits, with a step count. Check the result rather than counting undo steps: see [Undo](#undo). |
| `live_plugins` / `live_add_plugin` | The installed plug-ins by name (PreSonus, VST and AU): effects, or instruments with `kind: "instrument"`. Add an effect to a channel's inserts by name; one undo removes it. |
| `live_add_send` | Add an effect send: Studio One makes a new FX channel with the plug-in and a send to it (a reverb or delay send). Sending to an existing bus is not reachable from scripts, and this is not reliably undone. |
| `live_add_instrument_track` | Add an instrument track with a new instance of an instrument by name (Mai Tai, Presence…). One undo removes both. |
| `live_inserts` / `live_bypass_insert` | Plug-ins on each channel (slot, name, bypassed), and bypass one slot or the whole rack. |
| `live_sends` / `live_set_send` | Each channel's sends (destination name, level 0..1 and in dB, mute), and set a level or mute. |
| `live_plugin_params` / `live_set_plugin_param` | A plug-in's parameters (value, display text like `"2.0:1"`, range, normalised value), and set one by display text, normalised value or raw value. **PreSonus plug-ins** list their parameters: the names (e.g. `lowcut.lcfreq`) come from their presets and Studio One's remote-control map. **Third-party VST3 plug-ins** work too, but Studio One cannot list their parameters, so pass the names yourself: `vstp<ParamID>`, where ParamID is the plug-in's own VST3 parameter ID in decimal (e.g. `vstp55`), in `params` to read and `param` to set. [#1](https://github.com/b4blue/fender-studio-mcp/issues/1) describes how to find the IDs. **AU plug-ins** cannot be read or set: no working name is known. The titles shown in the UI never work. (VST3 and AU checked on Studio Pro 8.2.2, macOS.) |
| `live_mix_snapshot` | Save the whole mix under a name (every channel's volume, pan, mute, solo, monitoring and send levels, per song), restore it later, or list them. Restore sets only what differs. Record-arm and automation mode are not included. |
| `live_plugin_snapshot` | Save a plug-in's current settings under a name, and restore them onto the same kind of plug-in on any channel. A stand-in for presets: Studio One's preset commands act on the focused editor window and store through dialogs. |
| `live_record_setup` | Read and set the metronome (click, precount and its length in bars, preroll), and set record modes (replace, loop takes or mix, takes to layers, input quantize, note erase). Studio One does not expose record modes for reading, so those are reported as set, not confirmed. Auto Punch: off, in, out or both, with a punch range (Studio One punches between the loop locators; looping is not switched on). |
| `live_set_automation` | Set a channel's automation mode: off, read, touch, latch or write. `live_channels` shows each channel's mode. |
| `live_write_automation` | Write volume (in dB) or pan automation along points, straight lines between them. Volume points can go up to the fader's top (+10 dB on Studio Pro 8); the line between two points is straight in fader gain, not in dB. Scripts cannot add envelope points, so it plays the range once in Write mode with the fader following the curve, then leaves the channel in Read. Audible, and only with `confirm: true`. |
| `live_arranger` | Arranger sections: list them (live), go to one by number or name (a jump at the sync point while playing, a playhead move while stopped), step next or previous while playing, set the sync mode, create sections from markers, and **add, rename, resize, move or remove** a section (each one undo; the events under a section are not moved). With its content on every track: **copy** a section in at a position (what follows moves later), **delete** it and close the gap, or **move** it (`content: true`). The loop range is kept. |
| `live_macros` / `live_run_macro` | The macros (built-in and your own) by title, and run one by title, or only check whether it is enabled. |
| `live_time_signature` | The time signature at any positions; insert one at a bar, or remove one. Each is one undo. |
| `live_tempo` | The tempo at any positions, set the tempo of the segment containing a position, or insert a tempo change. Studio One must be stopped; the playhead is put back. Removing an inserted change takes undo, so check with `at` afterwards. |
| `live_notes` | Notes in an instrument track's parts: pitch (number and name, middle C = C3), velocity 0 to 127, start, end and length in seconds, start in beats. Read-only. |
| `live_edit_notes` | Edit an instrument track's notes: transpose, set or change velocity, move, change length, quantize (to a grid like `1/16`, `1/8T` or `1/8.`, with a strength), delete (with a filter), add notes. Filters by pitch and beat range. Runs through a small edit-task extension installed with the device, so no dialog opens, and Studio One's own quantize setting is left alone. |
| `live_track_edit` | By track name: rename, recolour (`"#rrggbb"`), remove, **move** it before or after another track, **route** its output to a bus or output, move it into a **folder** (creating the folder if asked), or **rename its events** (numbered in time order if asked). Rename and colour are not on the undo stack; route is set back with the "before" value it returns; remove, move, folder and event renames undo. Move, route, folder and event renames run through the **MCP Track Edit** task in the extension. |
| `live_bounce` | Bounce all events on a track, in place or to a new track (the originals are muted), without dialogs. Returns the rendered `.wav` path (in the song's Bounces folder) to pass to `audio_analyze`. One undo reverts the edit; the file stays on disk. Mixdown and stem export open dialogs, so they are not offered. |
| `live_show` | Drive the Show page (live performance): setlist items (select 1-10, next/previous, add/remove/enable/disable/duplicate/loop), patches and players, playback mode, and Perform. Only when a Show is open. |
| `live_panner` | Read or set a channel's panner. `get` returns the panner type and its parameters — a stereo channel has a `Simple` panner with `pan`; a surround or Dolby Atmos song exposes more (angle, elevation, size…). Set one by raw value, display text (`"L25"`) or normalised value. |
| `live_record` | Record, which writes a take into the song. Only runs with `confirm: true`. It can arm a track first, start from a position, set precount, and stop after N seconds. |
| `live_channels` | Live mixer: volume, pan, mute, solo, record-arm, input monitoring, automation mode, and routing (input and output by name) for each channel. To change a track's output, use `live_track_edit` with `route`. |
| `live_set_channel` | Set volume, pan, mute, solo, record-arm or input monitoring on a channel. Volume is a **linear gain** (1.0 = 0 dB, 0.5 ≈ −6 dB, 3.162 = +10 dB); the result includes the level as Studio Pro shows it in dB. |
| `live_add_bus` | Create a bus for some tracks (their outputs are routed into it) or a VCA that controls them. One undo removes it and puts the routing back. |
| `live_command` | Run any of the roughly 1,000 Studio One commands, e.g. `Transport/Start`, `Edit/Undo`, `File/Save` or `View/Console`. `check_only` reports whether one is enabled without running it. |
| `live_list_commands` | Discover command names, optionally with whether each is enabled right now. |
| `live_changes` | What changed in the song since the previous call: tracks added, removed, renamed or reordered, events on each track, mixer changes (levels, mute and solo, arm, monitor, automation mode, output, plug-ins), tempo, loop, markers and sections. It compares snapshots, so it sees what you did by hand as well, as net changes. |
| `live_eval` | Run JavaScript inside Studio One to explore its object model. Opt-in only. |
| `audio_capture` | Record what Studio Pro plays to a WAV (32-bit float): a macOS process tap (macOS 14.4+), or WASAPI loopback on Windows. If the transport is stopped it plays the requested range, with click and precount off, then puts the playhead back. Never records into the song. On Windows an exclusive ASIO output bypasses loopback (the result warns and recommends a bounce); use `audio_analyze_track` or an exported mixdown instead. |
| `audio_analyze` | Analyse a capture: integrated and short-term loudness, LRA, true peak and clipped samples, crest factor, energy per band, low-end mono, width and correlation, per-section stats, and an optional comparison with a reference file or an earlier capture. Writes a PNG overview. |
| `audio_capabilities` | Which capture method works on this machine — the backend, any WASAPI loopback endpoints, and whether to prefer `audio_capture` or a bounce. Call it first so the agent can choose. |
| `audio_analyze_track` | Bounce one track to a WAV (offline render, with its inserts), run `audio_analyze`, then undo the bounce so the song is unchanged. Driver-independent — the reliable way to measure audio on Windows. One track's audio, not the full mix. |

## Install

You need Node.js 20 or newer and Studio Pro 8 (Studio One 5–7 should work as upstream). For the audio tools you also need Xcode command-line tools (`swiftc`) and Python 3.10+.

```sh
git clone https://github.com/b4blue/fender-studio-mcp.git
cd fender-studio-mcp
npm install
npm run build:audio      # optional: builds the s1tap recorder and the Python analyser venv
npm run setup
```

`setup` walks you through each step and asks before changing anything:

1. It finds your Studio Pro (or Studio One) user profile.
2. It installs the **MCP Bridge** device into it, and a small extension (`Extensions/studio-one-mcp.edittasks`) that lets the bridge edit notes.
3. It checks for a virtual MIDI port, the bridge's doorbell. On **Studio Pro 8 this is optional** — the bridge runs on the app's surface timer — so it is only needed on older Studio One (5/6), which has no script timer:
   - **macOS:** nothing to do. If the IAC Driver is online it is used; otherwise the server publishes its own port named `studio-one-mcp` while it runs.
   - **Windows:** nothing to install for Studio Pro 8. For older Studio One, install [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html) and add a port named `studio-one-mcp`.
4. It registers this checkout with Claude Code (all projects, as `studio-one`) and, if you want, Claude Desktop. It backs up the Desktop config before editing it. For any other client, it prints the JSON to paste.
5. It shows the one step you do in the app: **Preferences… (⌘,)** on a Mac, **Options** on Windows → **External Devices → Add… → studio-one-mcp → MCP Bridge**. On Studio Pro 8 **Receive From** can be left None (the surface timer drives the bridge); on older Studio One set it to `studio-one-mcp` (or your IAC bus). Set **Send To** to None. Restart Studio Pro first if it was running — it loads device scripts only at startup. On older Studio One the MIDI port only exists while the MCP server runs, so start your MCP client before (or restart it after) opening Studio Pro, and the app reconnects to it by name.
6. It waits for Studio Pro to answer.

Use `--yes` to accept the defaults, `--dry-run` to see what it would do, and `--profile <dir>` to pick a profile.

If something doesn't work, run:

```sh
npm run doctor
```

It checks every link in the chain and tells you how to fix the first broken one: Node, profile, Songs folder, device installed and current, edit-task extension installed and current, MIDI port, app running, bridge loaded, bridge answering, the edit task loaded, and MCP client registration.

To remove the device and the extension: `node src/cli.js uninstall`, then remove **MCP Bridge** under External Devices.

To update: `git pull`, `npm install`, then `npm run setup` again, and restart Studio Pro: it loads the device and the extension only at startup.

**Without the live bridge:** the `song_*` tools need nothing but the MCP registration. They read your `.song` files directly.

### Tips from use on Studio Pro 8

- `live_set_channel` volume is a **linear gain** (1.0 = 0 dB, 3.162 = +10 dB, 0.5 ≈ −6 dB).
- Don't add a plug-in and undo it within a second or so, and don't read inserts while an undo is removing plug-ins: Studio Pro 8 can crash in that window.
- Studio Pro 8 has no script command to remove an instrument from the rack; do that by hand.
- For short A/B captures, compare the ungated `loudnessDeltaLu` rather than integrated LUFS (gating can hide the change). Expect about ±0.2 dB true peak and ±3 % width between identical captures.
- Long `audio_capture` runs can exceed an MCP client's default 60 s request timeout.
- With **Loop follows selection** on, Studio Pro moves the loop range whenever events are selected. The tools that select events for their own use (`live_edit_events`, `live_events` copy and duplicate) put the range back; `live_select_events` leaves it, since selecting is what you asked for.
- On Studio Pro 8 the arrangement editor refuses `Edit/Copy` and `Edit/Paste` sent to it directly, so `live_events` copy falls back to the command table and checks that the paste landed.

### Configuration

| Env var | Default |
|---|---|
| `STUDIO_ONE_SONGS` | `~/Documents/Studio One/Songs` (platform-separated list: `:` on macOS/Linux, `;` on Windows) |
| `STUDIO_ONE_PROFILE` | newest `…/PreSonus` or `…/Fender/Studio Pro *` user folder |
| `STUDIO_ONE_MCP_MIDI_PORT` | first MIDI output whose name contains `IAC`; otherwise the server's own port (only used as the doorbell fallback; not needed on Studio Pro 8) |
| `STUDIO_ONE_MCP_VIRTUAL_PORT` | `studio-one-mcp` (name of the port the server publishes on macOS) |
| `STUDIO_ONE_MCP_CAPTURE_RATE` | `48000` (sample rate for Windows WASAPI loopback capture) |
| `STUDIO_ONE_MCP_HOME` | `~/Library/Application Support/studio-one-mcp` (the mailbox lives here) |

## How the live bridge works

Studio One runs control-surface scripts in an embedded SpiderMonkey engine. Scripts can read and write files but cannot open sockets, so the bridge is a folder. On **Studio Pro 8** the device's surface file declares a `<Timer>`, so the component polls the mailbox on its own — no MIDI required. Older Studio One (5/6) has no script timer, so there the bridge is event-driven, the fallback the diagram below shows: after writing a request the server presses MIDI note 119 on a virtual MIDI bus (the macOS IAC Driver), which the surface file maps — as a trigger control — to a component parameter, and the component answers on each change.

```mermaid
flowchart LR
  client["MCP client<br/>(Claude)"] <-->|stdio| server["studio-one-mcp<br/>server (Node)"]
  server -->|"1 write request.json"| mailbox[("mailbox folder<br/>request.json<br/>response.json<br/>status.json")]
  server -->|"2 press note 119"| iac["virtual MIDI bus<br/>(IAC Driver)"]
  subgraph s1 ["Studio One"]
    device["MCP Bridge device<br/>(control-surface script)"]
    doc["song, mixer, transport,<br/>commands"]
    task["MCP Edit task<br/>(extension)"]
  end
  iac -->|"3 note wakes the script"| device
  mailbox -->|"4 read request"| device
  device <-->|"5 run the op"| doc
  device -.->|"note edits only"| task
  device -->|"6 write response.json"| mailbox
  mailbox -->|"7 read response"| server
```

```
status.json    device → client   session id and heartbeat; refreshed whenever the bridge runs
request.json   client → device   {id, op, args}, written atomically (tmp + rename)
response.json  device → client   {id, ok, result | error}
```

One request, step by step:

```mermaid
sequenceDiagram
  autonumber
  participant C as MCP client
  participant S as studio-one-mcp server
  participant M as mailbox folder
  participant B as IAC Driver (MIDI)
  participant D as MCP Bridge device in Studio One
  C->>S: tool call, e.g. live_set_channel
  S->>M: read status.json (is the bridge loaded?)
  S->>M: write request.json {id, op, args} (tmp file, then rename)
  loop every 150 ms until answered (5 s timeout)
    S->>B: note 119 (the doorbell)
    B->>D: trigger toggles the bridgeTick parameter
  end
  D->>M: refresh status.json (heartbeat)
  D->>M: read request.json
  Note over D: a new id? run the op in Studio One. An id already answered is skipped, so repeat presses are harmless.
  D->>M: write response.json {id, ok, result | error}
  loop every 20 ms
    S->>M: read response.json
  end
  Note over S: the response id matches the request id
  S->>C: result, or the error as a tool error
```

The client re-sends the press every 150 ms until a response arrives. The component answers each request id once, and the client sends one request at a time (the mailbox has a single slot).

For note edits (`live_edit_notes`) there is one more hop inside Studio One, described under [Editing notes](#editing-notes): the device writes the operations to `edit-request.json`, runs the **MCP Edit** command, and reads `edit-result.json` before it writes its response.

Two rules for anything that runs inside Studio One, both learned on 5.5.2:

- Never `throw`. An exception raised while Studio One is calling into a script becomes a modal **Scripting Error** dialog, even when the code catches it. While that dialog is open, some edits (mute, solo) silently do not apply. The device scripts return errors as values, and a test enforces it.
- Never call a member of a host object without first checking that it exists. A TypeError on a host object raises the same dialog.
- The same goes for code sent through `live_eval`. A `throw` there popped the dialog in testing, the first time in a session, even though the bridge catches it and reports the error.

### Editing notes

A control-surface script can read notes but not change them. Studio One's own Musical Functions (Transpose, Velocity, Quantize…) are *edit tasks*: scripts that Studio One hands the selected notes and a set of editing functions. studio-one-mcp installs one of its own, **MCP Edit**, as a user extension: a folder in the profile's `Extensions` with a ZIP `.package` inside (a loose `Scripts` folder is not scanned). It shows up as the command `Musical Functions/MCP Edit`. For `live_edit_notes`, the bridge writes the operations to `mailbox/edit-request.json`, selects the track's parts, runs that command, and reads `mailbox/edit-result.json`. The task asks for no dialog, so none opens, and it applies only a fixed set of operations, never code from the mailbox. Beats in a request are song beats, as `live_notes` reports them. On Studio Pro 8 the task reads note times in song beats but places notes relative to the part, by an offset that differs from part to part, so it reads back the first note it moves in each part to measure that offset (each part's `read`/`write` offsets are in the result) and stops with an error if a note does not land where asked. The task does not run on a part with no notes. The result lists up to `max_notes` notes (default 100) plus the full count.

The extension carries a second task, **MCP Track Edit** (`Track/MCP Track Edit`), for what a control-surface script cannot change on tracks: routing a channel's output (through the same `connectChannel` that Studio One's "Add Bus for Selected Channels" uses), moving tracks into folders, and renaming events. It works the same way, through `track-edit-request.json` and `track-edit-result.json`, and needs no selection. Its song-structure operations are in `McpTrackOps.js`: track order, instrument tracks, plug-ins and FX sends, single events, arranger sections, markers and time signatures. Everything one run of the task changes is one undo step. Studio One reads the package each time the task runs, so a reinstall takes effect without a restart (the bridge device itself still needs one).

What these found out about Studio One 5.5.2, in short:

- The Marker Track and Arranger Track are the first two tracks the song's own track iterator gives, and their events are the markers and sections, with names. Event times are numbers in each event's own time format (seconds, samples or quarter-note beats), converted through a `MediaTime`.
- A track leaves a folder for the top level right *after* that folder, and a top-level track does not move at all, so reordering goes through a temporary folder made at the target place.
- `DeviceEditFunctions.insertDevice` (what Studio One's own Insert FX task uses) puts plug-ins on the undo stack; the insert folder's own `insertDeviceClass` does not. Into a channel's Sends it makes an FX channel with a send. A send to an existing bus has no scripted route.
- Commands that open a dialog take its values as arguments (`findCommand(...).arguments` lists them, e.g. `Bar, Numerator, Denominator` for Insert Time Signature). Given as **numbers** they run without the dialog; given as strings the dialog opens and blocks the bridge until someone closes it.
- Edit/Paste goes to the editor's focus track, not the selected one; the task focuses the target first.
- There is no scripted way to add automation envelope points, so `live_write_automation` records them the way a person would, in Write mode.
- With an arranger section selected, Edit/Copy takes the section *and* everything under it, and Edit/Paste inserts that at the playhead; Edit/Delete and Cut take only the section. Edit/Delete Time in Loop removes a range from every track, section and marker.

### Watching for changes

`live_changes` takes a snapshot of the song on every call (tracks and their events, the mixer, plug-ins, tempo, loop, markers and sections), keeps it in the studio-one-mcp data folder per song, and reports the difference from the previous one. The first call for a song only takes a look. Changes are net (a fader moved and moved back is no change) and do not say who made them.

Studio One 5.5.2 can also notify scripts of changes (`Host.Signals.advise`), and a live feed built on that was tried and dropped: it crashed Studio One three times. Reading a parameter's text while a song was closing crashed it at once; unsubscribing from an object that was already gone crashed it about a minute later; and unsubscribing while Studio One quit crashed it at quit. A close does send the DocumentManager's `activeDocumentChanged` before tearing the song down, but there is no such notice before quitting, so there is no safe moment to let go. Comparing snapshots touches none of that.

### Undo

Changing a mixer parameter and setting it back (volume, monitor, a plug-in parameter, automation mode) is recorded as one undo step that changes nothing, and it is recorded late, on top of edits made after it. So an Undo right after such a change can remove that invisible step instead of the edit you just made. Check the song after undoing, and undo again until your edit is gone. The live tests do exactly that, and they stop and redo if an undo changes the song's track or channel count unexpectedly.

## Testing

```sh
npm test            # unit and end-to-end tests; no Studio One needed
npm run test:live   # against a running Studio One with the bridge installed
```

The unit tests run the real device scripts and the edit task under `node:vm` against a fake Studio One host (`test/helpers/s1host.js`). The live tests change only what they restore, and check the song afterwards (tracks, channels and the track selection are compared at the end of the run). They never record, save or bounce.

- Set and set back: one channel's mute, solo, volume, monitor and automation mode; a plug-in parameter (directly and through a snapshot); a send level; the metronome's click and precount length; the tempo, playhead and loop; takes (next/previous and go-to).
- Edits that are then undone: a split, an added track, an added and duplicated take, a bus, and note edits (a transpose, a velocity and a quantize) through the edit task; a track moved, a plug-in added, an instrument track added, an event moved with gain and a fade, an event copied, a section added and renamed, a named marker added and renamed. Undo runs until the edit is gone (see [Undo](#undo)).
- A time signature inserted at bar 9 and removed again.
- Not in the live suite: `live_add_send` (not reliably undone) and `live_write_automation` (it plays the song). Both were checked by hand on a scratch song, the automation by saving and reading the envelope back.
- A marker is added at 3.25 s and deleted; a track's events are muted and unmuted; a track is muted and muted again (track mute is not on the undo stack); a scratch track is added, renamed, recoloured and removed.
- Some tests need something in the song and skip without it: a PreSonus plug-in on a channel, a send, a track with takes, an instrument track with notes, and two saved arranger sections.

File/Save is only checked, never run. Record modes and bouncing are not in the live suite: record modes cannot be read back to restore them, and every bounce leaves a file in the song folder.

Security: anything that can write to the mailbox folder, which means anything running as your user, can drive Studio One through it. With `--allow-eval`, it can also run arbitrary script inside Studio One. Keep the folder local, and leave eval off unless you are exploring.

## Format notes (`.song`)

These were verified on songs saved by Studio One 5.5.2:

- Events and markers with `timeFormat="2"` are in **quarter-note beats**. An audio event's `length` equals the clip's `frameCount / sampleRate × bpm / 60`.
- `TempoMapSegment@tempo` is **seconds per quarter note**, so 0.5 means 120 bpm.
- The transport's position and loop points are in **seconds**.
- Mixer `gain` is linear amplitude, and `pan` runs from 0 to 1 with 0.5 as centre.
- A track's takes are `Layers`, and `MediaTrack@activeLayer` picks the one that plays.
- Tracks link to mixer channels through `UID x:id="channelID"`, which matches the channel's `uniqueID`.
- Insert slots are the unnamed `<Attributes name="FXnn">` children of `Inserts`. Siblings with an `x:id` (`Presets`, `Combinator`) are rack state.

## Prior art

- [tiwadara/StudioOneMcp](https://github.com/tiwadara/StudioOneMcp) drives Studio One through MIDI, Mackie Control and UI automation. It is write-only.
- [Alari81/studio-control](https://github.com/Alari81/studio-control) proved the file-mailbox device pattern on Studio Pro 8. It uses a different, noncommercial license, and no code from it is included here.
- [CSources/Studio-Pro-Scripting-API-Reference](https://github.com/CSources/Studio-Pro-Scripting-API-Reference) is a community reference for the scripting API.

Studio Pro and Studio One are trademarks of Fender / PreSonus Audio Electronics. This project is not affiliated with either.

## License

MIT. Original work © 2026 Adam Morgan; Studio Pro 8 fork © 2026 Boris Miljkovic. See [LICENSE](LICENSE).
