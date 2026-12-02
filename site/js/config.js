/* ==========================================================================
   KILLJOY site config. This is the ONLY file you need to edit to run the site.
   Change a value, save, redeploy (drag the folder to Netlify again).
   Full setup steps are in README.md.
   ========================================================================== */

window.CONFIG = {

  /* ---------- 1. MONEY ---------------------------------------------------- */

  // Your Stripe Payment Link for the $25 refundable deposit.
  // Looks like: "https://buy.stripe.com/abc123XYZ"
  // The site adds ?client_reference_id=KJ-017 (the chosen unit number) so you
  // can see which number was bought in the Stripe dashboard.
  stripeDepositLink: "",

  // false = deposit buttons send people to the waitlist form instead of Stripe.
  // Flip to true when deposits open to EVERYONE (Thu 10 Dec 2026, 7pm UK).
  // For the waitlist only window (from Tue 8 Dec) leave this false and email the
  // waitlist the Stripe link directly, with their wanted number on the end, like this:
  //   https://buy.stripe.com/abc123?client_reference_id=KJ-017
  depositsOpen: false,

  // Shown next to deposit buttons while depositsOpen is false.
  depositsOpenNote: "Deposits open to the waitlist on Tue 8 Dec 2026 and to everyone on Thu 10 Dec 2026, both at 7pm UK.",

  depositAmount: 25,          // USD
  currencySymbol: "$",

  /* ---------- 2. FORMS (waitlist, ebook, lesson) -------------------------- */

  // Where every form POSTs. Works with Formspree, Getform or a Google Apps
  // Script web app. Example: "https://formspree.io/f/abcdwxyz"
  // Leave empty and the site runs in dev mode: it shows a notice and logs the
  // payload to the browser console instead of sending anything.
  formEndpoint: "",

  // "json"     = Formspree, Getform (recommended)
  // "formdata" = classic form post body, for endpoints that do not read JSON
  formFormat: "json",

  // Set true ONLY for a Google Apps Script web app. Apps Script cannot answer
  // the browser's CORS check, so the site sends blind and assumes success.
  formNoCors: false,

  /* ---------- 3. THE DROP ------------------------------------------------- */

  // Public drop: Wednesday 16 December 2026, 19:00 UK time.
  // Written as wall clock time in the given time zone. The site converts it
  // to the visitor's clock correctly, daylight saving included.
  drop: { year: 2026, month: 12, day: 16, hour: 19, minute: 0, timeZone: "Europe/London" },
  dropLabel: "WED 16 DEC 2026 · 7PM UK",

  // Balance due date text for deposit holders (early access).
  balanceDueLabel: "Tue 15 Dec 2026, 7pm UK",

  /* ---------- 4. BATCH 001 ------------------------------------------------ */

  batchName: "ONE MORE TRADE",
  batchSize: 50,

  // The numbers that are REALLY taken. Add each one as its deposit lands.
  // Example: [7, 13, 21, 42, 50]
  // Never pad this list. Fake scarcity is illegal in the UK and EU and it
  // would wreck the one thing this brand sells, which is trust.
  claimedNumbers: [],

  // Estimated shipping window, for example "January to February 2027".
  // Leave empty and the page says the window is announced before deposits open.
  shipWindow: "about mid February 2027",

  /* ---------- 5. PRICE LADDER --------------------------------------------- */

  // Which tier is on sale now: "founder", "early" or "retail".
  activeTier: "founder",

  tiers: [
    {
      id: "founder",
      name: "FOUNDER EDITION",
      batch: "Batch 001 \"ONE MORE TRADE\"",
      price: 119,
      units: "50 units. No. 001 to 050.",
      includes: [
        "The lock, for life",
        "Lifetime everything: auto detection and the full paid plan, for life",
        "Free partner alerts",
        "Numbered plate and a base signed by the founder",
        "Your name on the Founders Wall",
        "One knob swap set and the sticker sheet"
      ]
    },
    {
      id: "early",
      name: "EARLY BIRD",
      batch: "Batch 002 \"IT'LL COME BACK\"",
      price: 129,
      units: "150 units. Opens when 001 is gone.",
      includes: [
        "The lock, for life",
        "Free partner alerts",
        "12 months of auto detection included",
        "Sticker sheet"
      ]
    },
    {
      id: "retail",
      name: "RETAIL",
      batch: "From Batch 003",
      price: 149,
      units: "Open run.",
      includes: [
        "The lock, for life",
        "Free partner alerts",
        "12 months of auto detection included"
      ]
    }
  ],

  // The optional plan (never needed for the lock). Shown under the price cards and in the FAQ.
  plan: { monthly: 12, yearly: 99 },

  /* ---------- 6. COMPATIBILITY (be honest, list only what is tested) ------- */

  // Shown in the FAQ. Edit the status text as testing moves on. Add dates.
  compatibility: [
    { name: "Any platform, via the dial",  status: "At launch. One click of the dial per trade" },
    { name: "MT5 auto detection",          status: "At launch" },
    { name: "Windows PC lock",             status: "At launch" },
    { name: "Other platform auto detection", status: "Coming after launch" },
    { name: "Phone lock",                  status: "Ships later than PC" }
  ],

  /* ---------- 7. FOUNDER STRIP -------------------------------------------- */

  // Real numbers only. Leave lossAmount empty and the page uses the version
  // of the story with no figures in it.
  founder: {
    firstName: "",            // e.g. "Sam"
    lossAmount: "",           // e.g. "$4,200"
    lossMinutes: ""           // e.g. "11"
  },

  instagram: "wealthybruvs",  // no @
  contactEmail: "",           // e.g. "hello@getkilljoy.com". Empty hides the link.

  /* ---------- 7b. HERO INTRO ART ----------------------------------------- */

  // The opening animation shows two strips of ink art (eyes above, grin below)
  // that part to reveal the device. The default is the built in SVG drawing.
  // To use your own COMMISSIONED original art, put one image in the site folder
  // (portrait or square, face centred, eyes in the top half, mouth in the bottom
  // half) and set its path here, for example "img/hero-art.jpg".
  // Only use art you own the rights to.
  heroArt: "",

  /* ---------- 8. LESSONS -------------------------------------------------- */

  // The minimum price per lesson, shown on the booking form.
  lessonMinimum: "$150",

  /* ---------- 9. EBOOK ---------------------------------------------------- */

  ebookTitle: "Strategy & Risk Management Guide"
};
