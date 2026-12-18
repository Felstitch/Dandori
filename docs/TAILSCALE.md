# Using Dandori from your phone (Tailscale setup)

This guide connects your phone to the Dandori running on your PC, so you can watch and steer your agents from anywhere: at work, on mobile data, away from home. It takes about 10 minutes, once.

## How it works

- **Tailscale** creates a private, encrypted network between *your own* devices. Dandori is published on that network only. It is **never on the open internet**, and nothing is opened on your router.
- **Pairing** is a second lock. Even on your own Tailscale network, a device can only use Dandori after you pair it from the PC with a one-time code. You can revoke a device at any moment.
- Your PC does the work. The phone is a remote control, so the PC must be on with Dandori running (minimised to the tray is fine).

You need: the Dandori desktop app on a Windows PC, a phone (iPhone or Android), and a free Tailscale account (sign in with Google, Microsoft, GitHub or Apple).

---

## Step 1: Tailscale on the PC

1. Download and install Tailscale from <https://tailscale.com/download> (Windows). Or, in a terminal: `winget install --id Tailscale.Tailscale`.
2. Open Tailscale from the Start menu or the tray icon and **sign in**. A browser window opens; pick an account. Remember which one: the phone must use the same.
3. The tray icon shows **Connected**. Your PC now has a name on your network, like `my-pc`.

## Step 2: Tailscale on the phone

1. Install **Tailscale** from the App Store or Google Play.
2. Open it and **sign in with the same account** as the PC.
3. Allow the VPN configuration when asked (this is how Tailscale reaches your private network; it does not route your normal browsing through anyone).
4. Make sure the switch shows **Connected**. Your PC should appear in the phone's device list.

## Step 3: Turn on phone access in Dandori

1. On the PC, open Dandori → **Settings** (gear at the bottom of the sidebar) → **Phone & remote access**.
2. Switch on **Allow access from my phone**.
3. **The first time only**, Tailscale asks you to allow publishing on your network. Dandori shows a note with a link, *"Tailscale needs HTTPS turned on for your network first"*. Click it, sign in if asked, and approve **Serve** (and **HTTPS certificates** if offered). Then press **Try again** in Dandori, or switch the option off and on.
4. Dandori now shows your address, for example `https://my-pc.tailXXXX.ts.net/`, and a **Pair a phone** button.

> The very first visit to that address can take up to a minute while Tailscale obtains a security certificate for it. After that it is instant.

## Step 4: Pair the phone

1. In the same Settings section, click **Pair a phone**. A QR code and an 8-character code appear. They work **once** and expire after **10 minutes**.
2. On the phone (with Tailscale connected), scan the QR code with the camera and open the link. A page titled **Pair with Dandori** opens with the code filled in.
3. Tap **Pair this device**. Dandori opens on the phone, and the PC's settings page confirms *"Paired: iPhone · Safari"* (or similar).

No camera handy? Open `https://<your address>/pair` on the phone and type the code shown on the PC.

## Step 5: Make it feel like an app

- **iPhone (Safari):** tap Share → **Add to Home Screen**.
- **Android (Chrome):** tap ⋮ → **Install app** (or **Add to Home screen**).

The Dandori icon now opens it full screen, like an app.

---

## Everyday use

- Tailscale must be **connected on the phone**. You can leave it on all the time; it uses very little battery.
- The PC must be **on, with Dandori running**. Turning on **Keep running in the tray when closed** and **Launch when Windows starts** (Settings → Desktop app) makes this automatic.
- On the phone you can do almost everything: watch agents, read and answer their conversations, approve permission requests, use the Assistant, manage the board and leads. The IDE **terminal is refused from phones on purpose** (a phone that is lost or stolen should not be able to run commands on your PC); the rest of the workspace works.
- Changes you make anywhere show up everywhere within a few seconds. The phone always runs the PC's current version, so updating the PC updates the phone.

## Managing devices

- **Settings → Phone & remote access → Paired devices** lists every paired device with when it was last used.
- **Revoke** signs a device out immediately. Do this if you lose a phone, then pair it again when you have it back.
- Pairing and remote-access settings can only be changed **on the PC**, never from a phone.
- To turn phone access off entirely, switch off **Allow access from my phone**. Dandori stops publishing on your Tailscale network.

## Troubleshooting

| What you see | What to do |
|---|---|
| Dandori says *"Tailscale is not running on this PC yet"* or *"isn't signed in"* | Open the Tailscale app on the PC and sign in. Then press **Check again**. |
| *"Tailscale needs HTTPS turned on for your network first"* | Click the link in the note, approve Serve / HTTPS for your network, then press **Try again**. This is needed once per network. |
| *"Tailscale isn't publishing Dandori yet"* | Press **Try again**. If it persists, switch **Allow access from my phone** off and on. |
| The link doesn't open on the phone, or loads forever | Tailscale on the phone is disconnected, or signed in to a different account than the PC. Open the Tailscale app on the phone and check that it is Connected and that your PC is listed. |
| The first visit is very slow | Normal once: Tailscale is getting the certificate. Wait a minute and reload. |
| *"This pairing code has expired"* or *"Too many wrong codes"* | Click **Pair a phone** on the PC again for a fresh code. |
| The phone shows the pairing page again after working before | The device was revoked, or the phone cleared its website data. Pair it again. |
| *"Remote access is turned off"* | Switch on **Allow access from my phone** on the PC. |
| The PC is off or asleep | The phone can't reach it. Use **Launch when Windows starts** and set Windows not to sleep while plugged in if you want it always reachable. |
| Tailscale on the PC was signed out or reinstalled | Sign back in, then switch **Allow access from my phone** off and on so Dandori republishes. |

## Privacy and security, in short

- Traffic between phone and PC is encrypted end to end by Tailscale (WireGuard). Tailscale's servers coordinate connections but cannot read your Dandori traffic.
- Dandori is reachable only from devices signed in to your Tailscale account, **and** each of those must be paired.
- Requests through Tailscale that are not from a paired device are refused; requests that try to come from other websites are refused.
- Device keys are stored on the PC as one-way hashes; the phone keeps its key in a secure, HTTP-only cookie.
- Tailscale is free for personal use. Dandori does not need any other account or service for this.
