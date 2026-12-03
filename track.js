// Order tracking page. Reads ONE order through its secret tracking link
// (track.html?t=...), using the track_order function in supabase/order-tracking.sql.
(function () {
  var $ = function (id) {
    return document.getElementById(id);
  };
  var TZ = "America/Los_Angeles";
  var token = new URLSearchParams(location.search).get("t");
  var timer = null;

  function rpc(name, args) {
    return fetch(PORTAL.url + "/rest/v1/rpc/" + name, {
      method: "POST",
      headers: portalHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(args),
    }).then(function (r) {
      if (!r.ok) throw new Error("rpc " + r.status);
      return r.json();
    });
  }
  function esc(t) {
    return String(t).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
  function money(n) {
    return "$" + (Math.round(n * 100) / 100).toFixed(2).replace(".00", "");
  }
  function time(iso) {
    return new Date(iso).toLocaleTimeString("en-US", {
      timeZone: TZ,
      hour: "numeric",
      minute: "2-digit",
    });
  }
  function show(id) {
    ["find", "order", "msg"].forEach(function (x) {
      $(x).hidden = x !== id;
    });
  }
  function message(text) {
    $("msg").textContent = text;
    show("msg");
  }

  var CHECK =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

  // Five steps, matching the merchant portal: new → prep → ready → done.
  function steps(o) {
    var st = o.status,
      rank = { new: 1, prep: 2, ready: 3, done: 4 }[st] || 1;
    var list = [
      ["Order sent", "Sent at " + time(o.created_at)],
      [
        "Accepted by the restaurant",
        rank > 1 ? "The kitchen has your order" : "Waiting for the restaurant to accept",
      ],
      [
        "Being prepared",
        o.ready_at && rank === 2
          ? "Ready around " + time(o.ready_at)
          : rank > 2
          ? "Cooked fresh"
          : "Starts once accepted",
      ],
      ["Ready for pickup", rank >= 3 ? "Come to 3500 S River Pkwy" : "We’ll mark it here when it’s ready"],
      ["Picked up", rank === 4 ? "Enjoy your meal" : ""],
    ];
    // which step is happening now: new → 1 (accepting), prep → 2, ready → 3, done → all done
    var now = { 1: 1, 2: 2, 3: 3, 4: 99 }[rank];
    return list
      .map(function (s, i) {
        var cls = i < now || rank === 4 ? "done" : i === now ? "now" : "";
        if (i === 0) cls = "done";
        return (
          '<li class="' +
          cls +
          '"><span class="dot">' +
          (cls === "done" ? CHECK : i + 1) +
          "</span><span><b>" +
          s[0] +
          "</b>" +
          (s[1] ? "<small>" + s[1] + "</small>" : "") +
          "</span></li>"
        );
      })
      .join("");
  }

  var HEAD = {
    new: ["Order received", "Waiting for the restaurant to accept it. This usually takes a few minutes."],
    prep: ["Accepted and being prepared", ""],
    ready: ["Ready for pickup!", "Your order is waiting for you at the counter. Pay when you collect it."],
    done: ["Picked up", "Thank you for ordering from Al-Hawr."],
    declined: [
      "The restaurant couldn’t accept this order",
      "Sorry about that. Please call us at (971) 254-9785 and we’ll help.",
    ],
  };

  function render(o) {
    var st = HEAD[o.status] ? o.status : "new";
    $("oid").textContent = "#" + o.id;
    $("opick").textContent = "Pickup: " + (o.pickup || "As soon as possible");
    $("ostate").textContent = HEAD[st][0];
    $("ostate").className = "tstate" + (st === "declined" ? " bad" : "");
    $("osub").textContent =
      st === "prep" && o.ready_at ? "It should be ready around " + time(o.ready_at) + "." : HEAD[st][1];
    $("osteps").hidden = st === "declined";
    $("osteps").innerHTML = st === "declined" ? "" : steps(o);
    var items = Array.isArray(o.items) ? o.items : [];
    $("odishes").innerHTML =
      items
        .map(function (i) {
          return (
            "<div><span>" + (+i.q || 1) + " × " + esc(i.n) + "</span><span>" + money((+i.q || 1) * (+i.p || 0)) + "</span></div>"
          );
        })
        .join("") +
      '<div class="sum"><span>Total, pay at pickup</span><span>' +
      money(+o.total || 0) +
      "</span></div>";
    $("oupd").textContent =
      st === "done" || st === "declined"
        ? ""
        : "Updates by itself. Last checked " +
          new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" }) +
          ".";
    document.title = HEAD[st][0] + " · Order #" + o.id + " · Al-Hawr";
    show("order");
    // Remember it for the home page banner.
    try {
      var last = JSON.parse(localStorage.getItem("hawrLastOrder") || "null");
      if (last && last.t === token) {
        last.id = o.id;
        if (st === "done" || st === "declined") localStorage.removeItem("hawrLastOrder");
        else localStorage.setItem("hawrLastOrder", JSON.stringify(last));
      }
    } catch (x) {}
    clearTimeout(timer);
    if (st !== "done" && st !== "declined") timer = setTimeout(load, 15000);
  }

  function load() {
    rpc("track_order", { p_token: token })
      .then(function (a) {
        if (!a || !a[0]) {
          message("We couldn’t find this order. Check the link, or call us at (971) 254-9785.");
          return;
        }
        render(a[0]);
      })
      .catch(function () {
        // Keep showing the last status if a check fails; try again shortly.
        if ($("order").hidden)
          message("Order tracking isn’t available right now. Please call us at (971) 254-9785.");
        clearTimeout(timer);
        timer = setTimeout(load, 30000);
      });
  }
  // Check straight away when the customer comes back to the tab.
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && token && !$("order").hidden) load();
  });

  $("find").addEventListener("submit", function (e) {
    e.preventDefault();
    var id = $("fid").value.replace(/\D/g, ""),
      ph = $("fph").value,
      err = $("ferr"),
      b = e.target.querySelector("button");
    if (!id || ph.replace(/\D/g, "").length < 7) {
      err.textContent = "Enter your tracking ID and full phone number.";
      return;
    }
    err.textContent = "";
    b.disabled = true;
    rpc("find_order", { p_id: +id, p_phone: ph })
      .then(function (t) {
        if (!t) throw new Error("none");
        location.href = "track.html?t=" + encodeURIComponent(t);
      })
      .catch(function () {
        err.textContent =
          "We couldn’t find an order with that tracking ID and phone number. Check them, or call us.";
        b.disabled = false;
      });
  });

  // Arriving straight from checkout: say thanks and offer the link to keep.
  if (new URLSearchParams(location.search).get("new") === "1") {
    var clean = "track.html?t=" + encodeURIComponent(token);
    history.replaceState(null, "", clean);
    $("sent").hidden = false;
    $("copyLink").onclick = function () {
      var b = this,
        url = location.href;
      (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(
        function () {
          b.textContent = "Link copied";
        },
        function () {
          window.prompt("Copy your tracking link:", url);
        }
      );
    };
  }
  if (token && /^[0-9a-f-]{36}$/i.test(token)) load();
  else show("find");
})();
