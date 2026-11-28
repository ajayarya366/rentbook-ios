# RentBook iOS — Building, Room, Tenant & Rent Manager (₹)

A calm, fast, **iOS-first** property & rent management app combining clean register simplicity with permanent **IndexedDB + Google Drive / Google Sheets** cloud backup for **3 users**.

---

## 1. Where & How All Data Is Stored (and Recovered If Phone Is Lost)

1. **Instant Offline Storage on iPhone (`IndexedDB`)**:
   - Every building, room, tenant, photo, Aadhaar image, booking, meter reading, monthly bill, and payment is saved immediately in your iPhone's permanent IndexedDB database (`rentbook_ios_v1`).
   - Works instantaneously even with zero internet connection.
2. **Your Own Google Drive & Google Sheets (`RentBook Data / RentBook Database`)**:
   - When you tap the top-right account pill and **Sign in with Google**, the app automatically creates a folder **`RentBook Data`** in your Google Drive containing:
     - **`RentBook Database`** (a real Google Sheet with 8 clean tabs: `Buildings`, `Rooms`, `Tenants`, `Bookings`, `MeterReadings`, `Bills`, `Payments`, `Settings`).
     - **`rentbook-backup.json`** (a complete snapshot JSON backup).
   - Tenant photos & Aadhaar card images are automatically compressed and safely stored inside the Sheet (chunked well under Google Sheets' 50,000-char cell limit) so **all 3 users** and any recovered phone get every photo back automatically.
3. **If App Is Deleted or iPhone Is Lost**:
   - Open your GitHub Pages link on the new iPhone -> **Add to Home Screen** -> tap **Sign in with Google** -> tap **Restore from Sheet** (or it auto-discovers `RentBook Database` in your Google Drive) -> **100% of your buildings, rooms, tenants, photos, bills & receipts come back**.

---

## 2. How to Host Free on GitHub & Install on 3 iPhones Without App Store

> **Why Safari "Add to Home Screen" instead of downloading an `.ipa` file?**
> Unlike Android `.apk` files, Apple blocks iPhones from installing standalone `.ipa` downloads without either a paid \$99/year Apple Developer account or re-signing every 7 days via a PC/AltStore. Hosting free on **GitHub Pages** and tapping **Add to Home Screen** in iPhone Safari installs RentBook as a full-screen iPhone Home Screen app that **never expires**, works offline, and updates automatically.

### Step A — Live on GitHub Pages
- Repository: `https://github.com/ajayarya366/rentbook-ios`
- Live iPhone App URL: **`https://ajayarya366.github.io/rentbook-ios/`**

### Step B — Enable Free Personal Gmail Backup (₹0, No Google Workspace Needed)
> RentBook uses **only your normal personal `@gmail.com`** Drive & Sheets — **never** buy Google Workspace or any paid server/hosting.

1. Open [Google Auth / Developer Console](https://console.cloud.google.com/) signed in with your normal **personal `@gmail.com`** → **Create Project**.
2. Go to **APIs & Services → Library** and enable:
   - **Google Sheets API**
   - **Google Drive API**
3. Under **OAuth consent screen / Audience**, select **External** (NEVER "Internal" — Internal is only for paid Google Workspace) → add your **personal `@gmail.com`** (and up to 2 partners' `@gmail.com`s) under **Test users**.
4. Under **Clients / Credentials → Create Credentials → OAuth client ID → Web application**:
   - **Authorized JavaScript origins**: `https://ajayarya366.github.io`
   - **Authorized redirect URIs**: `https://ajayarya366.github.io/rentbook-ios/`
5. Copy the public **Client ID** (not a secret/password) and either:
   - Paste it into `js/config.js` (`googleClientId`) on GitHub so all phones get 1-tap Gmail Sign-In automatically, **or**
   - Paste it once inside the app (**Top-right Account pill → Gmail Backup**).

### Step C — Install on All 3 iPhones
1. **iPhone 1 (Owner)**: Open **`https://ajayarya366.github.io/rentbook-ios/`** in **Safari** → tap **Share → Add to Home Screen → Add**. Open the app from Home Screen → tap top-right pill → **Sign in with Google**.
2. **Invite iPhones 2 & 3**:
   - **Option 1 (Separate Gmail for each person)**: In the app (**Top-right pill → Google Sync → Share with User 2 & User 3**), enter their Gmail addresses and tap **Share**, then tap **Copy 1-Tap Team Join Link** and send via WhatsApp. They open the link in Safari → **Add to Home Screen** → **Sign in with Google**.
   - **Option 2 (Shared Landlord Gmail)**: All 3 iPhones sign in with the same Gmail and pick **User 1 / User 2 / User 3** under **3 Users**.
