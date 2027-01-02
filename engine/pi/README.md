# Kept for Raspberry Pi

Use arm64 for 64-bit Raspberry Pi OS or armv6 for 32-bit Raspberry Pi OS
(including Pi 1 and original Zero). Use Bookworm or newer with ALSA and
SQLite 3 runtime libraries. Extract the entire archive and open its folder.
The Pi plays music through its default audio device. This is the standalone
player and web interface. Desktop library repair tools are separate.

## Try it

Run `./start.sh "$HOME/Music"` as a regular user with access to the audio
device. Open http://127.0.0.1:4546 and sign in as admin with the printed
password. Press Ctrl+C to stop. To connect from another computer, run
`ssh -N -L 4546:127.0.0.1:4546 user@your-pi` there and open the same URL.
Keep the server on loopback.

## Install for your account

Stop the trial first. Run `./install.sh "$HOME/Music"` without sudo.
The user service starts at login with its own catalog. Read the password
after the equals sign in `~/.local/share/kept-standalone/login`.
Check it with `systemctl --user status kept-standalone`. To start at boot
without a login, enable lingering for your account if appropriate.

To update, stop playback, then run these commands from the new archive.

```sh
systemctl --user stop kept-standalone
base="$HOME/.local/share/kept-standalone"
mv "$base/web" "$base/web-$(date +%s)"
cp -R web kept-engine start.sh update-runner.py version "$base/"
cp kept-pi.service "$HOME/.config/systemd/user/kept-standalone.service"
systemctl --user daemon-reload
systemctl --user start kept-standalone
```

To stop automatic startup, run `systemctl --user disable --now kept-standalone`.

## Pair By sound with your Mac

Both apps must support pairing. Keep the engine on loopback behind the Pi's
existing HTTPS proxy. No Mac listener, SSH account, port forwarding or new
network service is needed. The proxy must serve the Kept web app and pass
the Authorization header, POST bodies up to 16 MiB and long requests to
the engine. Allow at least 12 seconds for question polling and enough idle
time for the first file hash pass.

Point `KEPT_HTTPS_CERT` at the proxy's **public PEM certificate** in the Pi
service environment. The appliance layout defaults to `private/cert.pem`
next to the data directory. Keep the private key with the proxy. The Mac
pins the exact leaf certificate. If the certificate changes, verify the new
certificate and pair again.

1. Open the Pi's trusted HTTPS address, sign in and choose **Settings → Library → Pair a Mac → Create code**.
2. On the Mac, open **Settings → Library → By sound on Raspberry Pi**. Enter the same HTTPS address and paste the private code within five minutes. Confirm the destination.
3. Leave Kept open. The Mac checks for changes every minute while connected. The Pi waits for scans and playback to stop before applying an update. Use **Dig → By sound** on the Pi.

Kept shares file hashes, sizes and saved prompts with the paired Pi. The Pi
verifies local files by SHA-256, reuses unchanged bindings and requests features
for matches. Files may have different names or folders. Tag edits change the
file bytes. Identical copies share one analysis. A partial update leaves the last
working index in place. The player does not restart.

New search phrases go to the paired Mac while it is online. The Pi ranks results
locally. Saved sounds, timelines and **More like this section** stay available
offline. Music, library paths, server passwords and OS credentials do not travel
through the pairing protocol. Treat the features and hashes as private.

Choose **Disconnect Mac** on the Pi to revoke the link. If you disconnect on
the Mac while the Pi is offline, also disconnect on the Pi when it returns.
Disconnecting leaves the local sound index in place.

If the Pi opens in a browser but Kept reports EHOSTUNREACH, check **System
Settings → Privacy & Security → Local Network** on the Mac. Enable Kept.
If it is missing, use the plus button where available and select the exact
app you are running. A replacement build may need permission again.

The Pi checks how much memory the matching sections need before asking
for analysis. The search matrix limit is 80 MiB on 32-bit boards and
512 MiB on 64-bit boards. If the matches exceed the limit, Kept keeps the
previous index and checks again when the catalog or Mac index changes.

For large catalogs the Pi can return its distinct file sizes to narrow
the match list. A single recording or the filtered list must fit a 15 MiB
message. Settings reports skipped oversized recordings or a list that is
still too large. If storage is unavailable, reconnect it and rescan.
The Pi remembers the last phrase and its vector in memory for filtering
until another phrase replaces it, the service restarts or you disconnect.

## Optional paired software updates

Install 0.12.0 manually on both devices first. Use the user service above with
Python 3.11 or newer, a working GitHub connection and the pinned HTTPS proxy
described above. Keep the existing data folder and login file. Add
`KEPT_PAIRED_UPDATES=1` to the service environment alongside `KEPT_HTTPS_CERT`
and restart the service. This authorizes the paired Mac to request installation
of newer official stable releases. Leave the setting unset for sound sync alone.

In Settings → About on the Mac choose Check & download. The Pi downloads the
correct archive directly from the Kept GitHub release and verifies its SHA-256
digest against GitHub metadata. No SSH, new port or Mac-supplied executable is
involved. Stop Pi playback and wait for any scan to finish before choosing
Update Pi and confirming. The player restarts without rebooting the board.

The supervisor keeps the original installation and selects the new software
under the data folder only after startup succeeds. A failed launch restores the
previous slot. Removing the opt-in setting returns to the original installation.
Before manually replacing a supervised installation, stop the service and move
the data folder's `software` subdirectory aside so an old active slot cannot
override the new installation. Leave all other catalog, pairing and audio files
in place.
