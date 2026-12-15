# Receipts: install on your iPhone

A private iPhone app that photographs expense receipts and gets them into the **Itemize** sheet of
*Powers Real Estate Expenses - 2026.xlsx*. Receipts and photos are stored **only on your phone**.
It is set up the same way as your Fuel Refund app.

---

## Step 1: Put the app on GitHub (one time, about 10 minutes, on your PC)

You already have a GitHub account from the fuel app.

1. Go to **github.com** and sign in. Click **+** (top right) → **New repository**.
   - Repository name: `receipts`
   - Choose **Public** (only the app's program is public, never your receipts).
   - Click **Create repository**.
2. Click the link **"uploading an existing file"**.
3. Open File Explorer to `Documents\Receipts-App`. Select **everything inside it**
   (the `icons` and `ocr` folders and all the files), drag it onto the GitHub page,
   wait until every file is listed, then click **Commit changes**.
4. Click **Settings** → **Pages**. Under "Branch," pick **main** and **/(root)**, click **Save**.
5. After 1 to 2 minutes your address will be **`https://powerstj2.github.io/receipts/`**

## Step 2: Install it on the iPhone

1. On the iPhone, open **Safari** and go to `https://powerstj2.github.io/receipts/` (use Wi-Fi the first time).
2. Tap **Share** → **Add to Home Screen** → **Add**.
3. Always open it from the **Receipts** icon (not from the Safari tab).

## Every receipt

1. Tap **Snap a receipt**. The phone reads the **date, vendor and total** (shaded blue). Check them.
2. **Type** and **Company** are filled in from how you used that vendor before
   (from your spreadsheet at first, then from your own picks). Change them if needed.
3. Add a **Comment** if you like (e.g. "Hole Saw").
4. One receipt for several properties? Tap **Split across another company or type** and enter the
   amount for each extra part. The first part gets whatever is left.
5. Returns: tick **Return or refund** and it goes in as a negative amount.
6. **Paid with** fills **Payment Type** (column I). It remembers your last choice (starts as Amex).
   **Payment Confirmed** (column H) is left blank for you to mark.
7. Tap **Save receipt**.

## Online and emailed receipts

- **Screenshot:** screenshot the order page (side button + volume up), then **Photos** in the app.
- **PDF:** save the PDF to the Files app (in Mail: tap the attachment → Share → **Save to Files**;
  on a website: **Download** or Share → **Save to Files**). Then tap **📄 PDF** in the app and pick it.
  A digital PDF's own text is used, so date, store and total come out exactly; scanned PDFs are read like photos.
  The first page(s) are saved as the receipt picture.

## Getting them into Excel

1. Open the **To Excel** tab. It lists everything not yet in the spreadsheet, row by row.
2. Tap **Send to Excel** → **Save to Files** → **OneDrive** → **Receipts Inbox** → **Save**.
3. The PC helper adds the rows to **Itemize** within about a minute, when the PC is on and the spreadsheet is closed.

If you picked the wrong place to save, use **Undo** on the To Excel tab and send again.

### Copy and paste instead

1. In **To Excel**, open **Copy and paste instead** and tap **Copy rows for Excel**.
2. In Excel, click **column A in the first empty row** at the bottom of **Itemize** and **paste**.
3. Back in the app, tap **Done, they're in the spreadsheet**.

**Receipt photos:** in **To Excel → Other options → Save these photos**, or **Save photo** on a single
receipt, to put them in Files or OneDrive (named like `2026-12-09 Lowes 94.11.jpg`).

## Settings

- **Your lists:** the Type, Company and Paid-with choices. Add or fix names here.
  Keep the spelling the same as in Excel.
- **Backup:** make a backup file now and then (Files / iCloud / OneDrive). Deleting the app icon
  or losing the phone loses the receipts that aren't backed up.
- **Clean up:** deletes receipts that went to the spreadsheet over a year ago.

## Changing the app later

Upload the changed files to the same GitHub repository. In `app.js` raise `APP_VERSION`
and in `sw.js` change `receipts-v1` to `receipts-v2` (and so on). Then in the app tap
**Settings → Check for updates**.
