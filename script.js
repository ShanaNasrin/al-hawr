// ---- Settings ---------------------------------------------------------
// To receive orders automatically by email without a server, make a free form at
// formspree.io (or web3forms.com), then paste its URL here, e.g.
// 'https://formspree.io/f/abcdwxyz'. Leave empty to let customers send by
// email, call or copy instead.
var ORDER_ENDPOINT = "";

// ---- Merchant portal (Supabase): address and key live in portal-config.js
var PORTAL_CLOSED = false;
// The chosen pickup button (As soon as possible / In 30 minutes / In 1 hour).
function pickupTime() {
  var r = document.querySelector('input[name="wh"]:checked');
  return r ? r.value : "As soon as possible";
}
// A long random secret for the tracking link (order numbers count up, so the
// number alone must never be enough to read an order).
function newToken() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  var b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  var h = [].map.call(b, function (x) {
    return (x + 256).toString(16).slice(1);
  }).join("");
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
}
// Sends the order. Resolves to { token, total } (token null when the database
// has no tracking yet). Rejects with err.userMsg when the restaurant refuses it,
// e.g. a dish just sold out or the store is paused.
//
// First choice is place_order (supabase/portal-upgrade.sql in the merchant
// portal): Supabase prices every dish from the menu itself, so the browser can't
// change prices. Until that function exists, the order goes straight into the
// orders table as before.
function portalOrder(token) {
  var g = function (id) {
    return document.getElementById(id).value.trim();
  };
  var keys = Object.keys(cart);
  var clientTotal = Math.round(totals()[1] * 100) / 100;
  return fetch(PORTAL.url + "/rest/v1/rpc/place_order", {
    method: "POST",
    headers: portalHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      p_name: g("nm"),
      p_phone: g("ph"),
      p_pickup: pickupTime(),
      p_note: g("nt"),
      p_items: keys.map(function (k) {
        var x = item(k);
        return x.dbId ? { id: x.dbId, q: cart[k] } : { n: x[0], q: cart[k] };
      }),
    }),
  }).then(function (r) {
    if (r.ok)
      return r.json().then(function (a) {
        var o = Array.isArray(a) ? a[0] : a;
        if (!o) throw new Error("fail");
        return { token: o.track_token || null, total: +o.total };
      });
    return r.json().then(
      function (j) {
        // place_order isn't installed yet: use the direct insert.
        if (r.status === 404 || (j && j.code === "PGRST202"))
          return insertOrder(token, keys, clientTotal);
        var err = new Error("refused");
        if (j && j.code === "P0001" && j.message) err.userMsg = j.message;
        throw err;
      },
      function () {
        throw new Error("fail");
      }
    );
  });
}
// The original way: write the order row directly, with a tracking secret made
// here. Retries without it if the database has no tracking column.
function insertOrder(token, keys, total) {
  var g = function (id) {
    return document.getElementById(id).value.trim();
  };
  var body = {
    customer_name: g("nm"),
    phone: g("ph"),
    pickup: pickupTime(),
    note: g("nt"),
    items: keys.map(function (k) {
      var x = item(k);
      return { n: x[0], q: cart[k], p: x[1] };
    }),
    total: total,
    track_token: token,
  };
  function send(b) {
    return fetch(PORTAL.url + "/rest/v1/orders", {
      method: "POST",
      headers: portalHeaders({
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      }),
      body: JSON.stringify(b),
    });
  }
  return send(body).then(function (r) {
    if (r.ok) return { token: token, total: total };
    return r.text().then(function (t) {
      if (r.status === 400 && /track_token/.test(t)) {
        delete body.track_token;
        return send(body).then(function (r2) {
          if (!r2.ok) throw new Error("fail");
          return { token: null, total: total };
        });
      }
      throw new Error("fail");
    });
  });
}
// One order's status, read with its tracking secret (see supabase/order-tracking.sql).
function trackOrder(token) {
  return fetch(PORTAL.url + "/rest/v1/rpc/track_order", {
    method: "POST",
    headers: portalHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ p_token: token }),
  })
    .then(function (r) {
      if (!r.ok) throw new Error("no tracking");
      return r.json();
    })
    .then(function (a) {
      if (!a || !a[0]) throw new Error("not found");
      return a[0];
    });
}
function trackUrl(token) {
  return new URL("track.html?t=" + encodeURIComponent(token), location.href).href;
}
// Keeps the website in step with the portal: store paused, sold-out dishes, prices.
function loadPortalStatus() {
  if (!PORTAL.url) return;
  var base = PORTAL.url + "/rest/v1/";
  Promise.all([
    fetch(base + "restaurants?select=is_open&limit=1", {
      headers: portalHeaders(),
    }).then(function (r) {
      return r.json();
    }),
    fetch(base + "menu_items?select=id,category,name,price,available", {
      headers: portalHeaders(),
    }).then(function (r) {
      return r.json();
    }),
  ])
    .then(function (a) {
      PORTAL_CLOSED = !!(a[0][0] && a[0][0].is_open === false);
      var rows = {};
      a[1].forEach(function (r) {
        rows[(r.category + "|" + r.name).toLowerCase()] = r;
      });
      M.forEach(function (c) {
        c[1].forEach(function (x) {
          var r = rows[(c[0] + "|" + x[0]).toLowerCase()];
          if (!r) return;
          x.sold = !r.available;
          x.dbId = r.id;
          if (+r.price > 0) x[1] = +r.price;
        });
      });
      Object.keys(cart).forEach(function (k) {
        if (item(k).sold) delete cart[k];
      });
      try {
        localStorage.setItem("hawrCart", JSON.stringify(cart));
      } catch (e) {}
      show();
      refresh();
    })
    .catch(function () {});
}

// Photo shown beside every dish in a category. To use a real photo for one dish,
// add its web address as a 5th value, e.g. ["Hummus",16,"...","gv","photos/hummus.jpg"]
var CAT_IMG = [
  "https://spoton-prod-websites-user-assets.s3.amazonaws.com/static/uploads/8obrt07TDOF86jIkxrsM_50304707_608949469556515_7507929813563211776_n.jpg",
  "https://spoton-prod-websites-user-assets.s3.amazonaws.com/static/uploads/Vu5pNVFRWeoVCbC07Yoh_50695603_605661546551974_2823971688956297216_n.jpg",
  "https://spoton-prod-websites-user-assets.s3.amazonaws.com/static/uploads/GdfmFu1RucDucVFgKw3N_50314387_608946202890175_4731176891979923456_n.jpg",
  "https://spoton-prod-websites-user-assets.s3.amazonaws.com/static/uploads/8KhoU4h3RnWsNPmsxal6_50003260_605662356551893_5074279757420429312_n.jpg",
  "https://spoton-prod-websites-user-assets.s3.amazonaws.com/static/uploads/Zdx3VjUiTNoQPZn9xaAQ_50773163_608950022889793_1597339680737591296_n.jpg",
  "https://spoton-prod-websites-user-assets.s3.amazonaws.com/static/uploads/dxm6fiOoRPWajj7wuPAQ_50683968_608950679556394_4686732849573789696_n.jpg",
];

// ---- Photos: read from images.js (window.IMAGES), fall back to the web photos above ----
var IMG = window.IMAGES || {};
function slug(n) {
  return n
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
function esc(t) {
  return String(t)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}
// Returns [first choice, fallback]. A dish photo wins, then the category photo.
function dishPhoto(ci, x) {
  var own = x[4] || (IMG.dishes && IMG.dishes[slug(x[0])]);
  var cat = (IMG.categories && IMG.categories[ci]) || CAT_IMG[ci];
  return own ? [own, cat] : [cat, cat === CAT_IMG[ci] ? "" : CAT_IMG[ci]];
}
// If a photo fails, try its fallback once, then remove it.
function imgFail(i) {
  var f = i.getAttribute("data-fb");
  if (f) {
    i.removeAttribute("data-fb");
    i.src = f;
  } else i.remove();
}
(function () {
  // Photo strip under the headline (big plate in the middle) and the three
  // tilted photos in the reviews band, both drawn from images.js.
  var gal = (IMG.gallery || []).map(function (p) {
    return p.src;
  });
  function ph(src, eager) {
    return (
      '<div class="ph"><img src="' +
      esc(src) +
      '" alt=""' +
      (eager ? ' fetchpriority="high"' : ' loading="lazy"') +
      "></div>"
    );
  }
  var st = document.getElementById("strip");
  if (st) {
    var s = gal.slice(0, 5);
    if (IMG.hero) s.splice(2, 0, IMG.hero);
    st.innerHTML = s
      .slice(0, 6)
      .map(function (src, i) {
        return ph(src, i === 2);
      })
      .join("");
  }
  var fan = document.getElementById("fan");
  if (fan && gal.length)
    fan.innerHTML = [gal[5] || gal[0], gal[1] || gal[0], gal[3] || gal[0]]
      .map(function (src) {
        return ph(src);
      })
      .join("");
  var gg = document.getElementById("galGrid");
  if (gg && IMG.gallery)
    gg.innerHTML = IMG.gallery
      .map(function (p) {
        return (
          '<figure><img src="' +
          esc(p.src) +
          '" alt="' +
          esc(p.alt || "") +
          '" loading="lazy"></figure>'
        );
      })
      .join("");
})();

// Hide any photo that fails to load, and the gallery if all of its photos fail.
function hideImg(i) {
  var f = i.parentNode,
    g = f.parentNode;
  f.remove();
  if (g.classList.contains("gal") && !g.children.length) {
    var sec = g.closest("section");
    if (sec) {
      var nl = document.querySelector('#links a[href="#' + sec.id + '"]');
      if (nl) nl.remove();
      sec.remove();
    }
  }
}
[].forEach.call(document.querySelectorAll("img:not(.keep)"), function (i) {
  if (i.complete && !i.naturalWidth) hideImg(i);
  else
    i.addEventListener("error", function () {
      hideImg(i);
    });
});

// name, price, description, flags (g = gluten free, v = vegetarian/vegan)
var M = [
  [
    "Starters",
    [
      [
        "Hummus",
        16,
        "Chickpeas, tahini and lemon with olive oil and warm pita.",
        "gv",
      ],
      [
        "Baba Ghannouj",
        17,
        "Baked eggplant, tahini and lemon, with pomegranate seeds.",
        "gv",
      ],
      ["Avocado Hummus", 17, "Our hummus blended with fresh avocado.", "v"],
      ["Beet Hummus", 17, "Our hummus blended with fresh beet.", "v"],
      ["Mixed Hummus", 28, "", ""],
      [
        "Warak Enab",
        13,
        "Grape leaves filled with rice, parsley, mint and tomato.",
        "gv",
      ],
      [
        "Labneh Mtawami",
        14,
        "Homemade yogurt with garlic and dried mint.",
        "g",
      ],
      ["Basturna", 18, "Air-dried spiced beef with tomatoes and pickles.", ""],
      [
        "Sbenigh Bzeit",
        18,
        "Sautéed spinach, lemon, pomegranate and caramelized onions.",
        "v",
      ],
      [
        "Sampler Platter",
        30,
        "Hummus, baba ghannouj, 4 grape leaves, beet salad and tabbouli.",
        "gv",
      ],
    ],
  ],
  [
    "Hot Starters",
    [
      [
        "Batata Harra",
        16,
        "Fried potatoes with garlic, cilantro and cayenne.",
        "gv",
      ],
      ["Cheese Rolls", 14, "Crispy dough filled with cheese. 4 pieces.", "v"],
      [
        "Kibbeh",
        16,
        "Fried beef and bulgur shell, stuffed with spiced beef and nuts. 4 pieces.",
        "",
      ],
      [
        "Samboosik",
        16,
        "Fried dough filled with ground beef and pine nuts. 4 pieces.",
        "",
      ],
      [
        "Spinach Pies",
        16,
        "Fried dough with spinach, onion and pomegranate. 4 pieces.",
        "v",
      ],
      [
        "Mixed Dough",
        16,
        "Kibbeh, samboosik, spinach and cheese rolls. 4 pieces.",
        "",
      ],
      [
        "Provençal Chicken Wings",
        17,
        "Fried wings with garlic, cilantro and lemon.",
        "g",
      ],
      [
        "Provençal Shrimp",
        18,
        "Sautéed shrimp with garlic, cilantro and lemon.",
        "g",
      ],
      ["Creamy Chicken Pepper", 18, "Chicken in cream, pepper and lemon.", "g"],
      [
        "Hummus Cocktail",
        19,
        "Creamy hummus with sautéed filet mignon and pine nuts.",
        "g",
      ],
      [
        "Lamb Cocktail",
        18,
        "Creamy hummus with sautéed lamb and pine nuts.",
        "g",
      ],
      [
        "Sojok Cocktail",
        18,
        "Creamy hummus with sautéed sojok and pine nuts.",
        "g",
      ],
      [
        "Ras Asfoor",
        19,
        "Filet mignon, mushroom, red wine and pine nuts.",
        "g",
      ],
      ["Sojok", 18, "Ground lamb and beef with spices and tomato.", "g"],
      ["Sawda", 18, "Chicken liver with garlic and pomegranate molasses.", "g"],
      [
        "Lentil and Vegetable Soup",
        0,
        "Ask your server for today’s price.",
        "g",
      ],
    ],
  ],
  [
    "Salads",
    [
      [
        "Al Hawr Salad",
        22,
        "Greens, tomato, peppers, arugula, sumac, pomegranate molasses, with crunchy onion bread.",
        "v",
      ],
      [
        "Grilled Halloumi",
        21,
        "Grilled halloumi with tomato, cucumber, arugula and black sesame.",
        "",
      ],
      [
        "Fattoush",
        17,
        "Parsley, tomato, mint, radish, cucumber and lettuce with crispy pita.",
        "v",
      ],
      [
        "Tabbouli",
        18,
        "Chopped parsley, tomato, mint, onion, lemon and olive oil.",
        "v",
      ],
      [
        "Arugula Salad",
        16,
        "Arugula, tomato and onion with pomegranate molasses.",
        "gv",
      ],
      ["Beet Salad", 18, "Steamed beet and arugula with house dressing.", "v"],
    ],
  ],
  [
    "Main Dishes",
    [
      [
        "Chicken Shawarma",
        26,
        "Sautéed chicken strips with pickles, garlic paste and saffron rice.",
        "g",
      ],
      [
        "Beef Shawarma",
        28,
        "Sautéed beef strips with salad, tahini and basmati rice.",
        "",
      ],
      [
        "Falafel Plate",
        24,
        "Chickpea and fava fritters with tarator, pickled turnip and vegetables.",
        "gv",
      ],
      [
        "Shish Tawook",
        28,
        "Grilled chicken skewers with vegetables, tomato sauce and rice.",
        "g",
      ],
      [
        "Grilled Lamb Kafta",
        31,
        "Ground lamb with onion and parsley, grilled. Served with rice.",
        "g",
      ],
      [
        "Kafta Arayiss",
        28,
        "Spiced ground lamb grilled in pita with pickles and mayonnaise.",
        "",
      ],
      [
        "Filet Mignon Lahmi",
        36,
        "Grilled filet mignon skewers with vegetables and saffron rice.",
        "g",
      ],
      [
        "Grilled Salmon Kabab",
        36,
        "Two Atlantic salmon skewers, arugula salad, tahini and rice.",
        "g",
      ],
      ["Lamb Chops", 44, "Four grilled chops with vegetables and rice.", ""],
      [
        "Mixed Grilled Meat",
        38,
        "Lahmi, tawook and kafta skewers with vegetables and rice.",
        "g",
      ],
      [
        "Lamb Shank",
        38,
        "Braised lamb shank with fresh vegetables and basmati rice.",
        "g",
      ],
      [
        "Grilled Half Chicken",
        28,
        "With garlic paste, pickles and french fries.",
        "g",
      ],
      [
        "Grilled Whole Chicken",
        35,
        "With garlic paste, pickles and french fries.",
        "g",
      ],
    ],
  ],
  [
    "Sides",
    [
      ["Basmati Rice", 8, "", ""],
      ["Garlic Paste", 4, "Garlic, lemon, oil.", ""],
      ["Green Lebanese Olives", 8, "", ""],
      ["Mixed Pickles", 6, "", ""],
      ["Tomato and Cucumber", 6, "", ""],
      ["Yogurt", 5, "", ""],
      ["Tahini Sauce", 3, "", ""],
      ["Tomato Sauce", 3, "", ""],
      ["Falafel, 1 ball", 4, "", ""],
    ],
  ],
  [
    "Desserts",
    [
      ["Baklava", 8, "2 pieces.", ""],
      ["Knafeh", 13, "", ""],
      ["Rice Pudding", 8, "", ""],
      ["Pistachio Baklava Ice Cream", 14, "", ""],
      ["Cotton Candy with Ice Cream", 14, "", ""],
    ],
  ],
];
var tabs = document.getElementById("tabs"),
  items = document.getElementById("items");
var cart = {};
try {
  cart = JSON.parse(localStorage.getItem("hawrCart") || "{}");
} catch (e) {}
function item(k) {
  var a = k.split("-");
  return M[a[0]][1][a[1]];
}
function money(n) {
  return "$" + (Math.round(n * 100) / 100).toFixed(2).replace(".00", "");
}
// Add button, or the green − n + stepper once the dish is in the order.
function ctl(k, x) {
  if (!x[1]) return "";
  if (x.sold) return '<span class="tag sold">Sold out</span>';
  var q = cart[k] || 0;
  return q
    ? '<span class="st"><button type="button" data-k="' +
        k +
        '" data-d="-1" aria-label="Remove one ' +
        esc(x[0]) +
        '">−</button><b aria-live="polite">' +
        q +
        '</b><button type="button" data-k="' +
        k +
        '" data-d="1" aria-label="Add one more ' +
        esc(x[0]) +
        '">+</button></span>'
    : '<button type="button" class="add" data-k="' +
        k +
        '" data-d="1" aria-label="Add ' +
        esc(x[0]) +
        ' to order">Add</button>';
}
function card(k, x, ci) {
  var ph = dishPhoto(ci, x);
  var tags =
    (x[3].indexOf("g") > -1 ? '<span class="tag">GF</span>' : "") +
    (x[3].indexOf("v") > -1 ? '<span class="tag">VEG</span>' : "");
  return (
    '<div class="row"><div class="th"><img src="' +
    esc(ph[0]) +
    '"' +
    (ph[1] ? ' data-fb="' + esc(ph[1]) + '"' : "") +
    ' alt="" loading="lazy" onerror="imgFail(this)"></div><div class="info"><div class="nm">' +
    x[0] +
    "</div>" +
    (x[2] ? '<div class="ds">' + x[2] + "</div>" : "") +
    (tags ? '<div class="tags">' + tags + "</div>" : "") +
    '</div><div class="side"><span class="pr">' +
    (x[1] ? money(x[1]) : "Ask") +
    "</span>" +
    ctl(k, x) +
    "</div></div>"
  );
}
var query = "";
// The whole menu is one page: a heading per section, the chips jump to it.
function show() {
  var q = query.toLowerCase(),
    out = [],
    found = 0;
  M.forEach(function (c, ci) {
    var rows = [];
    c[1].forEach(function (x, j) {
      if (q && (x[0] + " " + x[2]).toLowerCase().indexOf(q) < 0) return;
      rows.push(card(ci + "-" + j, x, ci));
    });
    found += rows.length;
    if (rows.length)
      out.push(
        '<div class="msec" id="sec-' +
          ci +
          '"><h3>' +
          c[0] +
          '</h3><div class="mgrid">' +
          rows.join("") +
          "</div></div>"
      );
  });
  items.innerHTML = found
    ? out.join("")
    : '<p class="empty">No dishes found. Try another word.</p>';
  if (window.watchSections) watchSections();
}
function totals() {
  var n = 0,
    t = 0;
  Object.keys(cart).forEach(function (k) {
    n += cart[k];
    t += cart[k] * item(k)[1];
  });
  return [n, t];
}
function change(k, d) {
  var q = (cart[k] || 0) + d;
  if (q <= 0) delete cart[k];
  else cart[k] = Math.min(q, 50);
  try {
    localStorage.setItem("hawrCart", JSON.stringify(cart));
  } catch (e) {}
  show();
  refresh();
}
function refresh() {
  var t = totals(),
    bar = document.getElementById("bar");
  bar.classList.toggle("on", !!t[0]);
  if (t[0]) {
    bar.innerHTML =
      "<span>" +
      t[0] +
      (t[0] > 1 ? " items" : " item") +
      " · " +
      money(t[1]) +
      "</span><span>View order ›</span>";
    bar.setAttribute("href", "#cart");
  } else {
    bar.textContent = "Order for pickup";
    bar.setAttribute("href", "#menu");
  }
  var L = document.getElementById("lines");
  var keys = Object.keys(cart);
  L.innerHTML = keys.length
    ? keys
        .map(function (k) {
          var x = item(k);
          return (
            '<div class="line"><span class="n">' +
            x[0] +
            "<small>" +
            money(x[1]) +
            " each</small></span>" +
            ctl(k, x) +
            "</div>"
          );
        })
        .join("")
    : '<p class="mute">Your order is empty. Close this and press Add on the menu.</p>';
  document.getElementById("total").textContent = money(t[1]);
  document.getElementById("f").style.display = keys.length ? "" : "none";
  renderPicks();
}
document.addEventListener("click", function (e) {
  var b = e.target.closest("[data-k]");
  if (b) change(b.dataset.k, +b.dataset.d);
});
var cartEl = document.getElementById("cart");
function closeCart() {
  cartEl.hidden = true;
  document.body.style.overflow = "";
}
function openCart() {
  document.getElementById("cartBody").hidden = false;
  document.getElementById("done").hidden = true;
  cartEl.hidden = false;
  document.body.style.overflow = "hidden";
  refresh();
}
document.getElementById("bar").addEventListener("click", function (e) {
  if (totals()[0]) {
    e.preventDefault();
    openCart();
  }
});
document.getElementById("close").onclick = closeCart;
cartEl.addEventListener("click", function (e) {
  if (e.target === cartEl) closeCart();
});
document.getElementById("back").onclick = openCart;
function orderText() {
  var t = totals(),
    v = function (id) {
      return document.getElementById(id).value.trim();
    };
  var lines = Object.keys(cart).map(function (k) {
    var x = item(k);
    return cart[k] + " x " + x[0] + " - " + money(cart[k] * x[1]);
  });
  return (
    "NEW PICKUP ORDER\n\n" +
    lines.join("\n") +
    "\n\nTotal: " +
    money(t[1]) +
    "\nName: " +
    v("nm") +
    "\nPhone: " +
    v("ph") +
    "\nWhen: " +
    pickupTime() +
    "\nNotes: " +
    (v("nt") || "none")
  );
}
document.getElementById("f").addEventListener("submit", function (e) {
  e.preventDefault();
  if (!totals()[0]) return;
  if (PORTAL_CLOSED) {
    alert("Online ordering is paused right now. Please call (971) 254-9785.");
    return;
  }
  var txt = orderText();
  document.getElementById("mail").href =
    "mailto:alhawrportland@gmail.com?subject=" +
    encodeURIComponent(
      "Pickup order from " + document.getElementById("nm").value.trim()
    ) +
    "&body=" +
    encodeURIComponent(txt);
  document.getElementById("copy").onclick = function () {
    var b = this;
    (navigator.clipboard
      ? navigator.clipboard.writeText(txt)
      : Promise.reject()
    ).then(
      function () {
        b.textContent = "Copied!";
      },
      function () {
        window.prompt("Copy your order:", txt);
      }
    );
  };
  var msg = document.getElementById("sentMsg"),
    fb = document.getElementById("fallback"),
    back = document.getElementById("back"),
    btn = e.target.querySelector("button[type=submit]"),
    v = function (id) {
      return document.getElementById(id).value.trim();
    };
  var total = money(totals()[1]);
  function showDone() {
    btn.disabled = false;
    btn.textContent = "Send my order";
    document.getElementById("cartBody").hidden = true;
    document.getElementById("done").hidden = false;
  }
  function manual(note) {
    document.getElementById("trackBox").hidden = true;
    msg.textContent =
      note + "Press the first button to send your order to the restaurant.";
    fb.hidden = false;
    back.textContent = "Back to my order";
    back.onclick = openCart;
    showDone();
  }
  // No order service set up: customer sends the order by email, call or copy.
  if (!PORTAL.url && !ORDER_ENDPOINT) {
    manual("Almost done. ");
    return;
  }
  btn.disabled = true;
  btn.textContent = "Sending…";
  var token = newToken(),
    ferr = document.getElementById("ferr");
  ferr.textContent = "";
  document.getElementById("trackBox").hidden = true;
  (PORTAL.url
    ? portalOrder(token)
    : fetch(ORDER_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          name: v("nm"),
          phone: v("ph"),
          pickup: pickupTime(),
          notes: v("nt"),
          total: total,
          order: txt,
        }),
      })
  )
    .then(function (r) {
      if (r && "token" in r) return r; // portal order
      if (!r.ok) throw new Error("fail"); // ORDER_ENDPOINT form service
      return { token: null };
    })
    .then(function (res) {
      // The restaurant's own total (place_order prices from the menu).
      if (res.total > 0) total = money(res.total);
      // Tracking must never turn a sent order into a "failed" one.
      if (res.token)
        try {
          showTracking(res.token, total);
        } catch (x) {}
      msg.textContent =
        "Thank you! We got your order. Total " +
        total +
        ". We will call you to confirm.";
      fb.hidden = true;
      back.textContent = "Close";
      back.onclick = closeCart;
      cart = {};
      try {
        localStorage.removeItem("hawrCart");
      } catch (x) {}
      show();
      refresh();
      showDone();
    })
    .catch(function (err) {
      if (err && err.userMsg) {
        // Refused on purpose (sold out, paused...): say why and let them fix it.
        ferr.textContent = err.userMsg + ". Change your order, or call (971) 254-9785.";
        btn.disabled = false;
        btn.textContent = "Send my order";
        loadPortalStatus();
        return;
      }
      manual("We could not send your order online. ");
    });
});
// After sending: the order number as tracking ID, plus the tracking link.
// The link is shown at once; the number fills in when the portal answers.
function showTracking(token, total) {
  var url = trackUrl(token),
    box = document.getElementById("trackBox");
  document.getElementById("trackLink").href = url;
  document.getElementById("trackUrl").textContent = url;
  document.getElementById("trackId").textContent = "…";
  box.hidden = false;
  var saved = { t: token, at: Date.now(), total: total };
  function keep() {
    try {
      localStorage.setItem("hawrLastOrder", JSON.stringify(saved));
    } catch (x) {}
    showLastOrder();
  }
  keep();
  document.getElementById("trackCopy").onclick = function () {
    var b = this;
    (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(
      function () {
        b.textContent = "Link copied";
      },
      function () {
        window.prompt("Copy your tracking link:", url);
      }
    );
  };
  trackOrder(token)
    .then(function (o) {
      document.getElementById("trackId").textContent = "#" + o.id;
      saved.id = o.id;
      keep();
      // Take the customer straight to their live tracking page.
      location.href = url + "&new=1";
    })
    .catch(function () {
      document.getElementById("trackId").textContent = "in your link";
    });
}
// A banner on the home page while the customer's last order is under 12 hours old.
function showLastOrder() {
  var el = document.getElementById("lastOrder"),
    o = null;
  if (!el) return;
  try {
    o = JSON.parse(localStorage.getItem("hawrLastOrder") || "null");
  } catch (x) {}
  if (!o || !o.t || Date.now() - o.at > 12 * 3600000) {
    el.hidden = true;
    return;
  }
  el.href = trackUrl(o.t);
  el.querySelector("b").textContent = o.id ? "Order #" + o.id : "Your order";
  el.hidden = false;
}
showLastOrder();
// Section chips: they stay under the header, jump to a section, and light up
// for the section being read.
function setChip(i) {
  [].forEach.call(tabs.children, function (t, n) {
    var on = n === i;
    t.classList.toggle("on", on);
    if (on) {
      t.setAttribute("aria-current", "true");
      var l = t.offsetLeft - (tabs.clientWidth - t.offsetWidth) / 2;
      if (tabs.scrollWidth > tabs.clientWidth)
        tabs.scrollTo({ left: l, behavior: "smooth" });
    } else t.removeAttribute("aria-current");
  });
}
M.forEach(function (c, i) {
  var b = document.createElement("button");
  b.type = "button";
  b.className = "chip";
  b.textContent = c[0];
  b.onclick = function () {
    if (query) {
      query = "";
      document.getElementById("menusearch").value = "";
      show();
    }
    var s = document.getElementById("sec-" + i);
    if (s) s.scrollIntoView({ behavior: "smooth", block: "start" });
    setChip(i);
  };
  tabs.appendChild(b);
});
var secObs =
  "IntersectionObserver" in window
    ? new IntersectionObserver(
        function (es) {
          es.forEach(function (en) {
            if (en.isIntersecting) setChip(+en.target.id.split("-")[1]);
          });
        },
        { rootMargin: "-30% 0px -60% 0px" }
      )
    : null;
window.watchSections = function () {
  if (!secObs) return;
  secObs.disconnect();
  [].forEach.call(items.querySelectorAll(".msec"), function (s) {
    secObs.observe(s);
  });
};
setChip(0);
show();
refresh();
loadPortalStatus();
setInterval(loadPortalStatus, 60000);

// hours: [day, label, [open,close] ranges in minutes]
var H = [
  [0, "Sunday", "1pm – 9:30pm", [[780, 1290]]],
  [1, "Monday", "Closed", []],
  [
    2,
    "Tuesday",
    "11am – 2pm, 4pm – 10pm",
    [
      [660, 840],
      [960, 1320],
    ],
  ],
  [
    3,
    "Wednesday",
    "11am – 2pm, 4pm – 10pm",
    [
      [660, 840],
      [960, 1320],
    ],
  ],
  [
    4,
    "Thursday",
    "11am – 2pm, 4pm – 10pm",
    [
      [660, 840],
      [960, 1320],
    ],
  ],
  [
    5,
    "Friday",
    "11am – 2pm, 4pm – 10pm",
    [
      [660, 840],
      [960, 1320],
    ],
  ],
  [6, "Saturday", "4pm – 10pm", [[960, 1320]]],
];
try {
  var p = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      weekday: "short",
      hour: "numeric",
      minute: "numeric",
      hour12: false,
    }).formatToParts(new Date()),
    g = {};
  p.forEach(function (x) {
    g[x.type] = x.value;
  });
  var d = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(g.weekday),
    m = (+g.hour % 24) * 60 + +g.minute;
  var open = H[d][3].some(function (r) {
    return m >= r[0] && m < r[1];
  });
  var s = document.getElementById("status");
  if (open) s.className = "status open";
  else s.className = "status";
  document.getElementById("statusText").textContent = open
    ? "Open now"
    : "Closed right now";
  document.getElementById("hours").innerHTML = H.slice(1)
    .concat([H[0]])
    .map(function (h) {
      return (
        "<tr" +
        (h[0] === d ? ' class="today"' : "") +
        "><td>" +
        h[1] +
        "</td><td>" +
        h[2] +
        "</td></tr>"
      );
    })
    .join("");
} catch (e) {
  document.getElementById("hours").innerHTML = H.slice(1)
    .concat([H[0]])
    .map(function (h) {
      return "<tr><td>" + h[1] + "</td><td>" + h[2] + "</td></tr>";
    })
    .join("");
  document.getElementById("status").style.display = "none";
}

// ---- Navigation bar ----
var burger = document.getElementById("burger"),
  links = document.getElementById("links");
function setNav(open) {
  links.classList.toggle("open", open);
  burger.setAttribute("aria-expanded", open);
  burger.setAttribute("aria-label", open ? "Close menu" : "Open menu");
}
burger.onclick = function () {
  setNav(!links.classList.contains("open"));
};
links.addEventListener("click", function (e) {
  if (e.target.tagName === "A") setNav(false);
});
document.addEventListener("keydown", function (e) {
  if (e.key === "Escape") {
    setNav(false);
    if (!cartEl.hidden) closeCart();
  }
});
// Highlight the link for the section being read
if ("IntersectionObserver" in window) {
  var ob = new IntersectionObserver(
    function (es) {
      es.forEach(function (en) {
        if (en.isIntersecting)
          [].forEach.call(links.children, function (a) {
            a.classList.toggle(
              "active",
              a.getAttribute("href") === "#" + en.target.id
            );
          });
      });
    },
    { rootMargin: "-35% 0px -55% 0px" }
  );
  [
    "home",
    "about",
    "menu",
    "gallery",
    "reviews",
    "reservations",
    "contact",
  ].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) ob.observe(el);
  });
}

// Menu search
document.getElementById("menusearch").addEventListener("input", function () {
  query = this.value.trim();
  show();
});
// Table requests: saved straight to the restaurant (request_reservation in
// supabase/reservations.sql). Every request is pending until the restaurant
// confirms it.
(function () {
  var f = document.getElementById("bk"),
    dateIn = document.getElementById("bdate"),
    timeIn = document.getElementById("btime"),
    guests = document.getElementById("bguests"),
    err = document.getElementById("bkErr"),
    done = document.getElementById("bkDone");
  var $v = function (id) {
    return document.getElementById(id).value.trim();
  };

  // Today and the time now, in Portland.
  function portlandNow() {
    var p = {};
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .formatToParts(new Date())
      .forEach(function (x) {
        p[x.type] = x.value;
      });
    return { date: p.year + "-" + p.month + "-" + p.day, mins: (+p.hour % 24) * 60 + +p.minute };
  }
  function addDays(iso, n) {
    var d = new Date(iso + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  // Bookable times: every 30 minutes, last seating 30 minutes before closing.
  // Same hours as reservation_slot_ok() in the SQL.
  var SLOTS = {
    0: [[780, 1260]], // Sunday 1:00–9:00 pm
    1: [], // Monday closed
    2: [[660, 810], [960, 1290]],
    3: [[660, 810], [960, 1290]],
    4: [[660, 810], [960, 1290]],
    5: [[660, 810], [960, 1290]],
    6: [[960, 1290]], // Saturday 4:00–9:30 pm
  };
  function label(m) {
    var h = Math.floor(m / 60),
      mm = m % 60;
    return ((h % 12) || 12) + ":" + String(mm).padStart(2, "0") + (h < 12 ? " am" : " pm");
  }
  function fillTimes() {
    var keep = timeIn.value,
      now = portlandNow(),
      day = dateIn.value ? new Date(dateIn.value + "T12:00:00Z").getUTCDay() : null,
      opts = [];
    if (day !== null)
      SLOTS[day].forEach(function (r) {
        for (var m = r[0]; m <= r[1]; m += 30) {
          if (dateIn.value === now.date && m < now.mins + 60) continue;
          var v = String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
          opts.push('<option value="' + v + '"' + (v === keep ? " selected" : "") + ">" + label(m) + "</option>");
        }
      });
    timeIn.innerHTML = opts.length
      ? (keep ? "" : '<option value="">Choose a time</option>') + opts.join("")
      : '<option value="">' +
        (day === null ? "Choose a date first" : day === 1 ? "Closed on Mondays" : "No times left today") +
        "</option>";
    if (!keep && opts.length) {
      // Suggest 7 pm when it's available.
      var seven = timeIn.querySelector('option[value="19:00"]');
      if (seven) seven.selected = true;
    }
  }
  var today = portlandNow().date;
  dateIn.min = today;
  dateIn.max = addDays(today, 90);
  for (var n = 1; n <= 20; n++)
    guests.insertAdjacentHTML(
      "beforeend",
      '<option value="' + n + '"' + (n === 2 ? " selected" : "") + ">" + n + (n === 1 ? " guest" : " guests") + "</option>"
    );
  dateIn.addEventListener("change", fillTimes);
  fillTimes();

  function niceDate(iso) {
    return new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", {
      timeZone: "UTC",
      weekday: "long",
      month: "long",
      day: "numeric",
    });
  }
  function showDone(id) {
    var t = timeIn.options[timeIn.selectedIndex];
    document.getElementById("bkRef").textContent = id ? "Request number R-" + id : "";
    document.getElementById("bkSum").innerHTML =
      "<div><dt>Date</dt><dd>" + niceDate(dateIn.value) + "</dd></div>" +
      "<div><dt>Time</dt><dd>" + (t ? t.text : $v("btime")) + "</dd></div>" +
      "<div><dt>Guests</dt><dd>" + guests.value + "</dd></div>" +
      "<div><dt>Name</dt><dd>" + esc($v("bname")) + "</dd></div>";
    f.hidden = true;
    done.hidden = false;
    done.focus();
  }
  document.getElementById("bkAgain").onclick = function () {
    done.hidden = true;
    f.hidden = false;
    document.getElementById("bnote").value = "";
    fillTimes();
  };
  // Until reservations.sql has been run: open an email like before.
  function byEmail() {
    var body =
      "TABLE REQUEST\n\nName: " + $v("bname") +
      "\nPhone: " + $v("bphone") +
      "\nEmail: " + $v("bemail") +
      "\nDate: " + $v("bdate") +
      "\nTime: " + $v("btime") +
      "\nGuests: " + guests.value +
      "\nNotes: " + ($v("bnote") || "none");
    window.location.href =
      "mailto:alhawrportland@gmail.com?subject=" +
      encodeURIComponent("Table request - " + $v("bname") + " - " + $v("bdate")) +
      "&body=" + encodeURIComponent(body);
  }

  f.addEventListener("submit", function (e) {
    e.preventDefault();
    err.textContent = "";
    var phoneDigits = $v("bphone").replace(/\D/g, "");
    var problem = !$v("bname")
      ? "Enter your name"
      : phoneDigits.length < 7
      ? "Enter a phone number we can call"
      : !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test($v("bemail"))
      ? "Enter a valid email address"
      : !dateIn.value
      ? "Choose a date"
      : !timeIn.value
      ? "Choose a time"
      : "";
    if (problem) {
      err.textContent = problem + ".";
      return;
    }
    var btn = f.querySelector("button[type=submit]");
    btn.disabled = true;
    btn.textContent = "Sending…";
    function reset() {
      btn.disabled = false;
      btn.textContent = "Send table request";
    }
    fetch(PORTAL.url + "/rest/v1/rpc/request_reservation", {
      method: "POST",
      headers: portalHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        p_name: $v("bname"),
        p_phone: $v("bphone"),
        p_email: $v("bemail"),
        p_date: dateIn.value,
        p_time: timeIn.value,
        p_party: +guests.value,
        p_note: $v("bnote"),
      }),
    })
      .then(function (r) {
        return r.json().then(
          function (j) {
            return { r: r, j: j };
          },
          function () {
            return { r: r, j: null };
          }
        );
      })
      .then(function (x) {
        reset();
        if (x.r.ok) {
          var row = Array.isArray(x.j) ? x.j[0] : x.j;
          showDone(row && row.reservation_id);
          return;
        }
        if (x.r.status === 404 || (x.j && x.j.code === "PGRST202")) return byEmail();
        err.textContent =
          x.j && x.j.code === "P0001" && x.j.message
            ? x.j.message + "."
            : "We couldn’t send your request. Please try again, or call (971) 254-9785.";
      })
      .catch(function () {
        reset();
        err.textContent = "We couldn’t send your request. Check your connection, or call (971) 254-9785.";
      });
  });
})();

// "Not sure? Start here": four quick picks that add straight to the order
function renderPicks() {
  var el = document.getElementById("pickgrid");
  if (!el) return;
  el.innerHTML = ["3-0", "0-0", "3-4", "5-0"]
    .map(function (k) {
      var x = item(k);
      return (
        '<div class="pick"><div class="ph"><img src="' +
        esc(CAT_IMG[+k.split("-")[0]]) +
        '" alt="" loading="lazy" onerror="this.remove()"></div><b>' +
        x[0] +
        '</b><div class="pr-row"><span class="pr">' +
        money(x[1]) +
        "</span>" +
        ctl(k, x) +
        "</div></div>"
      );
    })
    .join("");
}
renderPicks();

// Reviews: previous / next buttons in the mustard band
(function () {
  var qs = document.querySelectorAll("#qtrack .q"),
    at = 0;
  function go(d) {
    qs[at].classList.remove("on");
    at = (at + d + qs.length) % qs.length;
    qs[at].classList.add("on");
  }
  document.getElementById("qprev").onclick = function () {
    go(-1);
  };
  document.getElementById("qnext").onclick = function () {
    go(1);
  };
})();

// Scroll: header shadow, sections rise into view, phone order bar steps aside
// on the menu while the order is still empty.
(function () {
  var rm =
    window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  var hd = document.querySelector("header"),
    bar = document.getElementById("bar"),
    menu = document.getElementById("menu"),
    tk = false;
  function on() {
    var y = window.scrollY;
    hd.classList.toggle("solid", y > 40);
    var r = menu.getBoundingClientRect();
    bar.classList.toggle(
      "away",
      r.top < window.innerHeight * 0.6 && r.bottom > window.innerHeight * 0.4
    );
    tk = false;
  }
  window.addEventListener(
    "scroll",
    function () {
      if (!tk) {
        tk = true;
        requestAnimationFrame(on);
      }
    },
    { passive: true }
  );
  on();
  if (rm || !("IntersectionObserver" in window)) return;
  var io = new IntersectionObserver(
    function (es) {
      es.forEach(function (e) {
        if (e.isIntersecting) {
          e.target.classList.add("in");
          io.unobserve(e.target);
        }
      });
    },
    { rootMargin: "0px 0px -8% 0px" }
  );
  [].forEach.call(
    document.querySelectorAll(
      "section .h2,.lede,.how,.pick,.quote,.fan,.gal figure,.card,.faq,.cgrid>div,.note"
    ),
    function (el, i) {
      el.classList.add("rv");
      el.style.transitionDelay = (i % 4) * 70 + "ms";
      io.observe(el);
    }
  );
})();
