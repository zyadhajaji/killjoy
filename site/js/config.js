/* ==========================================================================
   KILLJOY site settings. This is the only file you need to edit.
   ========================================================================== */
window.CONFIG = {

  /* ---------- FORMS ------------------------------------------------------- */

  // Where the "email me the free app" form posts. Formspree, Getform or a
  // Google Apps Script web app. Example: "https://formspree.io/f/abcdwxyz"
  // Leave empty and the site runs in dev mode: it shows a notice and logs the
  // payload to the browser console instead of sending anything.
  formEndpoint: "",

  // "json"     = Formspree, Getform (recommended)
  // "formdata" = classic form post body, for endpoints that do not read JSON
  formFormat: "json",

  // Set true ONLY for a Google Apps Script web app. Apps Script cannot answer
  // the browser's CORS check, so the site sends blind and assumes success.
  formNoCors: false,

  /* ---------- CONTACT ----------------------------------------------------- */

  contactEmail: "",           // e.g. "hello@example.com". Empty hides the footer link.

  /* ---------- HERO INTRO ART ---------------------------------------------- */

  // The opening animation shows two strips of ink art (eyes above, grin below)
  // that part to reveal the page. The default is the built in SVG drawing.
  // To use your own original art, put one image in the site folder (portrait
  // or square, face centred, eyes in the top half, mouth in the bottom half)
  // and set its path here, for example "img/hero-art.jpg".
  // Only use art you own the rights to.
  heroArt: ""
};
