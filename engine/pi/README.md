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
cp -R web kept-engine start.sh "$base/"
cp kept-pi.service "$HOME/.config/systemd/user/kept-standalone.service"
systemctl --user daemon-reload
systemctl --user start kept-standalone
```

To stop automatic startup, run `systemctl --user disable --now kept-standalone`.
