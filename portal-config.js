// ---- Merchant portal (Supabase) --------------------------------------
// Paste the same Project URL and anon/publishable key used in the portal's config.js.
// When these are filled in, orders go straight to the merchant portal.
var PORTAL = {
  url: "https://sinupgvowbpgtczwhxor.supabase.co",
  key: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNpbnVwZ3Zvd2JwZ3RjendoeG9yIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU5NTkyODIsImV4cCI6MjExMTUzNTI4Mn0.iLeXvZ8bh-f_2ahyhOFIZpCUOg8HAqcLBZWQPbL119k",
};
function portalHeaders(extra) {
  var h = { apikey: PORTAL.key };
  if (/^eyJ/.test(PORTAL.key)) h.Authorization = "Bearer " + PORTAL.key;
  for (var k in extra) h[k] = extra[k];
  return h;
}
