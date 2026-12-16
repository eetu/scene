# scene

**▶ [Live demo](https://eetu.github.io/scene/)**

Two players for the demoscene, both running in the browser. **tracker** plays module
music, and **party** runs the productions of a demoparty. You host them yourself, on
top of your own collection.

The live demo is tracker without a server. Drop in a module, a `.zip` or a folder, and
it plays right there. Your library and playlists stay in the browser, and nothing is
uploaded.

## tracker

![tracker playing an 8-channel module: the FastTracker 2-style pattern view, master scope and VU meters](docs/tracker.png)

tracker plays MOD, XM, S3M, IT and older module formats, as well as C64 SID tunes. The
interface is modelled on FastTracker 2, with the pattern scrolling as the music plays.
You can browse the collection by group, artist or format, build playlists, and play a
module's own samples on a jam keyboard.

| Tunnel visualiser | Sample browser and jam keyboard |
| --- | --- |
| ![The tunnel visualiser](docs/tracker-viz.jpg) | ![The sample browser](docs/tracker-samples.png) |

One of the visualisers is a hi-fi deck that plays the module as a cassette, drawn
entirely on canvas:

![The hi-fi deck: a cassette with the tune on its inlay card, a VFD spectrum and moving-coil VU meters](docs/hifi.png)

## party

![party's landing page, with one card for each archived demoparty](docs/party.png)

party lets you browse a demoparty by competition, play its music, look at the graphics
and run the demos themselves. PC demos run in js-dos, and C64 and Amiga demos run in
EmulatorJS.

![Nooon's Stars: Wonders of the World, from Assembly '95, running in js-dos](docs/party-demo.png)

[Adding a party](apps/party/parties/README.md) is a step-by-step guide, from
downloading the files to packaging them.

## Develop

You need Rust, the Node version in `.node-version`,
[just](https://github.com/casey/just) and [bacon](https://github.com/Canop/bacon). Yarn
is included in the repository.

```sh
just install        # JavaScript dependencies
just dev tracker    # backend and frontend together, or: just dev party
just build          # everything
just lint           # frontends and Rust
just format         # formatting check
just test           # Rust tests
```

Before the first run, copy `.env.example` to `.env` in the app's `backend/` folder and
set the path to your collection. The example file explains every setting.

[CLAUDE.md](CLAUDE.md) describes how the code is organised.

## Deploy

CI publishes `ghcr.io/eetu/scene-tracker`, `scene-party` and `scene-transcoder` for
amd64 and arm64. party uses the transcoder to convert old images and video into formats
that browsers can show.

The apps leave sign-in to a proxy in front of them, such as oauth2-proxy with forward
auth, so don't expose one directly.

## Licensing

The code in this repository has no licence declared. The emulators, the audio engine
and the fonts it includes have their own licences, listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). No Amiga Kickstart ROM is included,
so the emulator uses the free AROS ROM unless you add one.
