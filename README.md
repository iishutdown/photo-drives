<img src="assets/logo.svg" width="96" alt="">

# Photo Drives

A desktop app (Linux and Windows) that shows the photos on your external drives the way [Immich](https://immich.app) does, with no server to keep running.

[![Photo Drives in 30 seconds](docs/preview.webp)](docs/promo.mp4)

**[Watch the full video](docs/promo.mp4)** (84 seconds, with sound) · **[Download](https://github.com/iishutdown/photo-drives/releases)**

| | |
|---|---|
| ![Every photo by day, in the dark look](docs/photos.jpg) | ![The same page in the light look](docs/photos-light.jpg) |
| ![Years](docs/years.jpg) | ![An album](docs/album.jpg) |
| ![One profile for each person](docs/profiles.jpg) | ![Connecting a phone with a QR code](docs/phone.jpg) |

![Adding a folder with Add Photos](docs/add-photos.jpg)

The video and pictures use made-up names and free sample photos.

## What it does

- The home screen shows only the drives you added with "Add drive". A drive you already added comes back by itself when you plug it in; any other drive stays out until you add it. The ✕ on a card takes it off the screen without touching the drive.
- "Add drive" adds a drive plugged into this computer, or a drive on your home network: a USB drive plugged into your router (such as a Freebox) or any Windows/SMB share. The app finds the devices that share files, or you can type an address like `\\192.168.1.254\USB`. The drive then behaves like a plugged-in one.
- Each drive holds its own Immich library. Pick a drive, then pick a profile (Netflix-style). Names and pictures are editable, and each profile can have an optional PIN.
- Clicking a profile opens its photos in the app's own gallery, with no password to type: a timeline by day, month or year, favorites, videos, albums, people, search, archive and trash. Immich keeps doing the work behind it. Map, sharing, utilities, the locked folder and photo editing are Immich's own pages, shown inside the app. "Classic Immich" in the sidebar opens Immich's full interface.
- Photos and videos can be dropped on the window, or added with "Add Photos". They are copied, and the originals stay where they are unless you ask for them to be removed.
- Global settings (jobs, machine learning, video transcoding, thumbnails) apply to every drive and can be changed with no drive connected.
- "Connect your phone" shows a QR code that signs your phone into Immich over your Wi-Fi, so it can upload. It also shows a login for the Immich mobile app.
- "Add Photos" asks one question at a time: where the photos are (this computer, storage on your network, or storage on the internet), which folders or single photos and videos, and then shows what it found before anything is added. A folder is searched to the bottom, and what is already in the library is skipped. Network storage is anything that shares files the Windows way (a NAS, a router, another computer). Internet storage is Nextcloud or any WebDAV server, SFTP, or S3.
- "Keep adding new photos from this folder" adds what lands there later by itself, while the app is open. "Remove them from there afterwards" also empties the folder. A drive with such a folder opens by itself when the app starts. The list under "Added automatically" shows each folder; a "phone uploads" folder chosen in an earlier version is there too, and works as before.
- Uses the NVIDIA GPU for AI (CUDA) and video encoding (NVENC) when available.

Behind the scenes, each drive gets its own Immich stack in Docker (currently Immich v4.0.0). The photos stay on the drive. The database lives on the computer (Linux: `~/.local/share/photo-drives/`; Windows: inside the app's own WSL distribution).

**Using a drive on several computers.** When a drive is closed or ejected, or the app quits, the app saves the database on the drive (`immich-data/photo-drives/library.sql.gz`), with the PINs. The next computer that opens the drive starts from that copy. If the drive was not closed properly elsewhere, or both computers have changes, the app asks before it opens. Every computer needs version 1.1 or newer.

**Add Photos.** `src/main/sources.ts` makes this computer and other storage look the same, `adding.ts` copies the files and `adder.ts` keeps track of jobs and automatic folders. Other storage is read by [rclone](https://rclone.org) in a small container (`storage.ts`), downloaded the first time it is needed. It only answers this computer, and the sign-ins you save are kept with the app's other passwords. An original is only removed if you ask for it, after its copy in the library was read back from the drive and has the same SHA-1. Folders that belong to an Immich library are always left out. Automatic folders are saved on this computer, not on the drive.

**The phone list.** While a drive is open and when it closes, the app writes `photo-drives/phone-list.tsv` next to the saved library (`src/main/phone-list.ts`): a text file with the photos, albums, people and places of each profile. The iPhone app reads it to show the library straight from the drive, with the computer off. It has no passwords, sign-ins or e-mail addresses, and nothing of the locked folder. If it can't be written, the drive opens and closes all the same.

**Phone uploads (the older way).** The import (`src/importer/run.ts`) runs in a container next to the drive's Immich. A file is only taken when it stopped changing and is not cut off. It is deleted from the folder only after its copy in the library was read back from the drive and has the same SHA-1. A file that is unfinished, in Immich's trash, or whose library copy is damaged stays in the folder. The folder is looked at when the drive opens and every 10 minutes after that. The choice is saved on the drive, so it counts on every computer.

**Windows.** The app installs a small private WSL distribution called `PhotoDrives` with Docker in it, on first start. Docker Desktop is not needed. `src/main/engine.ts` explains how it works.

Network drives are mounted by Docker itself (a CIFS volume), so no administrator password is needed. Their login is kept with the app's other passwords, and Docker also stores it in the volume's settings on this computer. Removing a network drive from the app deletes nothing on it. Listing the shares uses `gio` on Linux and `smbclient`, inside the app's own Linux, on Windows; if that fails, type the share's name.

## Look

The look follows [apple-design-skill](https://github.com/dickwu/apple-design-skill) and Apple's Human Interface Guidelines. The colours, sizes and controls are in `src/renderer/style.css`, the symbols and the drive drawing in `icons.js`. `immich.css` gives Immich's own pages the same look when they are shown; Immich itself is not changed. Light and dark follow the computer, and above Immich they follow Immich's own setting.

## The gallery

`src/renderer/gallery/` is plain JavaScript in the app's own window. `library.js` talks to Immich and holds the timeline, `layout.js` computes where photos go, `grid.js` draws only what is near the screen (it was tried with 27,000 photos), `viewer.js` shows one photo, `actions.js` is everything that can be done with photos, `gallery.js` has the sidebar and the pages.

Immich's sign-in stays in the main process (`src/main/gallery.ts`). The window asks for data over IPC, and pictures load straight from Immich with the sign-in added on the way. Immich's own pages are shown in a separate view, with `immich.css` for the look and `immich-inside.css` to hide Immich's menus. Both are written for Immich v4.0.0 and need a look after an upgrade.

## Requirements

- Linux (tested on Ubuntu 26.04) or Windows 11
- Linux only: Docker with Compose v2. Your user must be able to run `docker` without sudo.
- Optional: an NVIDIA GPU, for GPU acceleration (on Linux, with the NVIDIA Container Toolkit)
- Node.js 20 or newer, to build

## Build and run

```bash
npm install
npm run build      # compile TypeScript
npm start          # run in development
npm test           # unit tests
npm run dist       # package a Linux AppImage (in release/)
npm run dist:win   # package a Windows installer (in release/)
```

To publish a version: set it in `package.json`, write `docs/releases/v<version>.md`, then run the "Release" workflow on GitHub (Actions, Release, Run workflow). It builds both installers and publishes them with those notes.

Passwords for the Immich accounts are generated by the app and stored encrypted: in the system keyring when one is available, otherwise in an AES-encrypted file in the app's data folder.

## Icon

The icon is the app's own drawing, `assets/logo.svg`. The PNG files beside it are made from it, and the start screen uses the same drawing (`ICON_LOGO` in `src/renderer/app.js`).

## Immich

Photo Drives is built on [Immich](https://immich.app) but is not made by, or connected to, the Immich project. Immich's name and logo belong to its owners, and appear only in Immich's own pages.

## License

[AGPL-3.0](LICENSE), the same license as Immich.
