# Lalia demo video: 3-minute script

Target: **2:50**, recorded in one take with screen capture (OBS, or Windows + G), uploaded to YouTube as **Unlisted**.
Before recording: run `docker compose up --build`, open http://localhost:3000 in **Chrome**, press **Reset** in the header,
set the header language to **Tanglish**, close other tabs, and zoom the browser to 110% so text is readable.
Every step works by tapping the numbered demo buttons, so a quiet room is not required; speak live only where marked 🎙.

| Time | Screen | What you say |
|---|---|---|
| 0:00–0:15 | Pitch deck cover, then the Lalia header | "At Vel Mart, a family supermarket in Tamil Nadu, customers order by voice and the owner orders stock by phone, and spoken orders cause mistakes. Lalia turns every conversation into a checked, written record." |
| 0:15–0:50 | **Customer Chat** (`/customer`), Lakshmi Paati selected. 🎙 Hold the orange whisper button and say *"Rendu kilo thakkali, oru litre paal, anju muttai venum"* (or tap demo **a · Basic order**) | "Lakshmi Paati is 72 and doesn't type English. She just speaks. Lalia maps thakkali to tomato, paal to milk, and reads the order back in Tamil with the total, ₹175. Nothing is billed until she says yes." Then say or tap *"Seri"*: the order is confirmed and the bill PDF is ready. |
| 0:50–1:05 | Tap **c · Out of stock** (Aavin milk) | "Aavin milk is out of stock, so Lalia offers Arokya milk at ₹64, or to tell her when it's back." |
| 1:05–1:20 | Type *"Oru iPhone venum"* in the chat | "And if someone asks for something a grocery shop doesn't sell, Lalia says so politely instead of guessing." |
| 1:20–2:10 | **Vendor Desk** (`/`). Tap demo lines **1 → 2 → 3 → 10** | "Now the shop calls a vendor. 'Murugan Traders, 50 kilo vengayam, 25 kilo urulai, rate enna?' The vendor answers with rates and delivery, and Lalia fills a draft purchase order and reads it back: Onion 50 kg × ₹28… Total ₹2,200. A correction, 'Vengayam 40 kilo dhaan', changes only that line and logs old and new. 'Seri, confirm' locks version 1, makes the PO PDF and sends the vendor a Tamil voice note." Click **PO PDF** to show it. |
| 2:10–2:30 | Tap demo line **14** (delivery check), then **Post GRN** | "On delivery, staff say '38 kilo dhaan vandhuchu, oru moota azhugi'. Lalia finds the shortage and the damaged sack, raises a credit note, and updates stock and what we owe the vendor." |
| 2:30–2:42 | **Orders** (`/orders`) → **Stock** tab → **Import file** → `data/inventory_sample.csv` | "Prices and stock come straight from the shop's billing software, like a Tally export. Matching items update, big price jumps wait for the owner to accept, and nothing is ever deleted. Credit and vendor payables live in the Credit Book too." |
| 2:42–2:50 | Terminal showing `docker compose up`, then the deck's last slide | "It all runs with one Docker command and no API keys. Lalia: your voice, your local store. Nandri!" |

## Tips
- Keep the browser at one size; don't scroll fast. Pause half a second after each tap so the read-back appears.
- Lalia speaks replies aloud: record system audio, or mute Lalia (🔊 in the header) and narrate over it.
- If a live 🎙 take mishears, cut to the demo button for that step; it shows the same flow.
- Upload as **Unlisted** (or Public), title "Lalia: voice-first ordering for local shops (demo)", and paste the link into the deck's last slide and the submission form.
