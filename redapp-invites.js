/* =====================================================================
   redapp-invites.js
   Find users, send / accept / decline / cancel invite requests.

   Requires supabase-js v2 to be loaded BEFORE this file:
     <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>

   Needs a container in app.html:   <div id="invites-root"></div>
   ===================================================================== */

// ---- CONFIG: paste your values here -------------------------------------
// Supabase Dashboard > Project Settings > API
const SUPABASE_URL      = "PASTE_YOUR_PROJECT_URL_HERE";      // e.g. https://abcdxyz.supabase.co
const SUPABASE_ANON_KEY = "PASTE_YOUR_PUBLIC_ANON_KEY_HERE";  // the public anon / publishable key
// NEVER put the service_role key in this file.
// -------------------------------------------------------------------------

(function () {
  if (!window.supabase) {
    console.error("[invites] supabase-js is not loaded.");
    return;
  }
  const root = document.getElementById("invites-root");
  if (!root) {
    console.warn("[invites] #invites-root not found in the page.");
    return;
  }

  // Same URL + anon key as the rest of the app => same storage key, so a
  // session created by your existing sign-in is picked up here automatically.
  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const state = { user: null };

  // ---- tiny DOM helper: text is always set via textContent (XSS-safe) ----
  function h(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (k === "className") node.className = v;
      else node.setAttribute(k, v);
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  function section(title, ...children) {
    return h("section", { className: "inv-card" }, h("h3", {}, title), ...children);
  }

  function userLine(p) {
    return h("span", { className: "inv-name" },
      p.display_name, " ", h("small", {}, "@" + p.username));
  }

  // ---- UI elements (built once, re-attached on auth changes) -------------
  const ui = {
    input:    h("input", { type: "search", placeholder: "Search name or @username",
                           maxlength: "40", "aria-label": "Search users" }),
    results:  h("ul", { className: "inv-list" }),
    incoming: h("ul", { className: "inv-list" }),
    outgoing: h("ul", { className: "inv-list" }),
    msg:      h("p", { className: "inv-msg", role: "status" }),
  };

  function setMsg(text, isError) {
    ui.msg.textContent = text || "";
    ui.msg.className = "inv-msg" + (isError ? " inv-error" : "");
  }

  // ---- SEARCH ---------------------------------------------------------------
  async function runSearch() {
    // Strip characters that break PostgREST filter syntax; escape LIKE wildcards.
    const q = ui.input.value.trim().slice(0, 40)
      .replace(/[,()"]/g, "")
      .replace(/[\\%_]/g, (m) => "\\" + m);

    ui.results.replaceChildren();
    if (!q) return setMsg("Type a name to search.");

    setMsg("Searching…");
    const { data, error } = await sb
      .from("profiles")
      .select("id, username, display_name")
      .or(`display_name.ilike.%${q}%,username.ilike.%${q}%`)
      .neq("id", state.user.id)
      .order("display_name", { ascending: true })
      .limit(20);

    if (error) return setMsg(error.message, true);
    setMsg(data.length ? "" : "No users found.");

    ui.results.replaceChildren(...data.map((p) =>
      h("li", {},
        userLine(p),
        h("button", { type: "button", onclick: () => sendInvite(p.id, p.display_name) },
          "Send Invite")
      )
    ));
  }

  // ---- SEND ---------------------------------------------------------------
  async function sendInvite(receiverId, name) {
    const { error } = await sb.from("invite_requests").insert({
      sender_id: state.user.id,
      receiver_id: receiverId,
      status: "pending",
    });

    if (error) {
      if (error.code === "23505") return setMsg(`You already sent an invite to ${name}.`, true);
      return setMsg(error.message, true);
    }
    setMsg(`Invite sent to ${name}.`);
    loadOutgoing();
  }

  // ---- INCOMING -----------------------------------------------------------
  async function loadIncoming() {
    const { data, error } = await sb
      .from("invite_requests")
      .select("id, sender:profiles!invite_requests_sender_id_fkey(display_name, username)")
      .eq("receiver_id", state.user.id)
      .eq("status", "pending")
      .order("created_at", { ascending: false });

    if (error) return setMsg(error.message, true);

    ui.incoming.replaceChildren(...(data.length
      ? data.map((r) => h("li", {},
          userLine(r.sender),
          h("button", { type: "button", onclick: () => respond(r.id, "accepted") }, "Accept"),
          h("button", { type: "button", onclick: () => respond(r.id, "declined") }, "Decline")
        ))
      : [h("li", { className: "inv-empty" }, "No incoming invites.")]));
  }

  async function respond(id, status) {
    const { error } = await sb
      .from("invite_requests")
      .update({ status })
      .eq("id", id)
      .eq("receiver_id", state.user.id);

    if (error) return setMsg(error.message, true);
    setMsg(status === "accepted" ? "Invite accepted." : "Invite declined.");
    loadIncoming();
    loadOutgoing();
  }

  // ---- OUTGOING -----------------------------------------------------------
  async function loadOutgoing() {
    const { data, error } = await sb
      .from("invite_requests")
      .select("id, status, receiver:profiles!invite_requests_receiver_id_fkey(display_name, username)")
      .eq("sender_id", state.user.id)
      .order("created_at", { ascending: false });

    if (error) return setMsg(error.message, true);

    ui.outgoing.replaceChildren(...(data.length
      ? data.map((r) => h("li", {},
          userLine(r.receiver),
          h("span", { className: "inv-status inv-" + r.status }, r.status),
          r.status === "pending"
            ? h("button", { type: "button", onclick: () => cancelInvite(r.id) }, "Cancel")
            : null
        ))
      : [h("li", { className: "inv-empty" }, "No outgoing invites.")]));
  }

  async function cancelInvite(id) {
    const { error } = await sb.from("invite_requests").delete().eq("id", id);
    if (error) return setMsg(error.message, true);
    setMsg("Invite cancelled.");
    loadOutgoing();
  }

  // ---- INIT / AUTH --------------------------------------------------------
  async function init() {
    const { data: { session } } = await sb.auth.getSession();

    if (!session) {
      state.user = null;
      root.replaceChildren(h("p", { className: "inv-msg" },
        "Sign in to find people and manage invites."));
      return;
    }

    state.user = session.user;

    ui.input.addEventListener("keydown", (e) => { if (e.key === "Enter") runSearch(); });

    root.replaceChildren(
      h("style", {}, `
        .inv-card{border:1px solid #ddd;border-radius:12px;padding:12px;margin:12px 0}
        .inv-card h3{margin:0 0 8px;font-size:1rem}
        .inv-row{display:flex;gap:8px;margin-bottom:8px}
        .inv-row input{flex:1;padding:8px;border-radius:8px;border:1px solid #ccc}
        .inv-list{list-style:none;margin:0;padding:0}
        .inv-list li{display:flex;align-items:center;gap:8px;padding:6px 0;flex-wrap:wrap}
        .inv-name{flex:1;min-width:120px}
        .inv-name small{opacity:.6}
        .inv-empty{opacity:.6}
        .inv-status{font-size:.8rem;text-transform:capitalize}
        .inv-accepted{color:#1a7f37}.inv-declined{color:#b42318}.inv-pending{color:#9a6700}
        .inv-msg{font-size:.9rem;min-height:1.2em}
        .inv-error{color:#b42318}
      `),
      section("Find Users", h("div", { className: "inv-row" },
        ui.input,
        h("button", { type: "button", onclick: runSearch }, "Search")
      ), ui.results),
      section("Incoming Invites", ui.incoming),
      section("Outgoing Invites", ui.outgoing),
      ui.msg
    );

    loadIncoming();
    loadOutgoing();
  }

  // Fires on initial load (INITIAL_SESSION) and on sign-in / sign-out.
  sb.auth.onAuthStateChange(() => { init(); });
})();
