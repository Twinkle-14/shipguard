(() => {
  const $ = (sel) => document.querySelector(sel);
  const state = { token: "", timer: null };
  try { state.token = sessionStorage.getItem("sg_token") || ""; } catch { /* storage blocked */ }

  // Build DOM safely (text only, never innerHTML)
  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const fmt = (t) => (t ? new Date(t).toLocaleString() : "-");
  const STATUS = {
    pending_approval: "Waiting for approval",
    canary: "Canary",
    live: "Live",
    rolled_back: "Rolled back",
    rejected: "Rejected",
  };

  let toastTimer;
  function toast(msg, isError) {
    const el = $("#toast");
    el.textContent = msg;
    el.className = "toast show" + (isError ? " err" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = "toast"; }, 4000);
  }

  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: { authorization: "Bearer " + state.token, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      logout();
      throw new Error("Wrong or expired admin token");
    }
    if (!res.ok) throw new Error(data.error || "Request failed (" + res.status + ")");
    return data;
  }

  function showApp(on) {
    $("#login").hidden = on;
    $("#app").hidden = !on;
    $("#logout").hidden = !on;
  }

  function logout() {
    state.token = "";
    try { sessionStorage.removeItem("sg_token"); } catch { /* ignore */ }
    clearInterval(state.timer);
    showApp(false);
  }

  // ---- Renderers ----
  function renderDora(d) {
    const box = $("#dora");
    const pct = (n) => (n === null ? "-" : Math.round(n * 100) + "%");
    const mins = (n) => (n === null ? "-" : n < 120 ? n + " min" : Math.round((n / 60) * 10) / 10 + " h");
    const cards = [
      ["Deployment frequency", d.deployment_frequency_per_day + " / day", d.successful + " live in " + d.window_days + " days"],
      ["Lead time", mins(d.lead_time_minutes), "commit to live"],
      ["Change failure rate", pct(d.change_failure_rate), d.rolled_back + " rolled back"],
      ["Time to recovery", mins(d.mean_time_to_recovery_minutes), "bad release exposure"],
    ];
    box.replaceChildren(
      ...cards.map(([label, value, hint]) =>
        h("div", { class: "card" }, h("div", { class: "label" }, label), h("div", { class: "value" }, value), h("div", { class: "hint" }, hint))
      )
    );
  }

  async function act(label, fn) {
    try {
      await fn();
      toast(label + " done");
    } catch (e) {
      toast(e.message, true);
    }
    refresh();
  }

  function deploymentCard(d) {
    const post = (action, body) => api("POST", "/api/deployments/" + d.id + "/" + action, body);
    const actions = [];
    if (d.status === "pending_approval") {
      actions.push(
        h("button", { class: "good", onclick: () => confirm("Approve and start the canary at 10%?") && act("Approve", () => post("approve")) }, "Approve"),
        h("button", { class: "bad", onclick: () => { const r = prompt("Reason for rejecting (optional)"); if (r !== null) act("Reject", () => post("reject", { reason: r })); } }, "Reject")
      );
    }
    if (d.status === "canary") {
      actions.push(
        h("button", { class: "plain", onclick: () => confirm("Send more traffic to this release?") && act("Advance", () => post("advance")) }, "Advance traffic"),
        h("button", { class: "bad", onclick: () => { const r = prompt("Reason for rolling back"); if (r !== null) act("Rollback", () => post("rollback", { reason: r })); } }, "Roll back")
      );
    }
    if (d.status === "live") {
      actions.push(
        h("button", { class: "bad", onclick: () => { const r = prompt("Reason for rolling back"); if (r !== null) act("Rollback", () => post("rollback", { reason: r })); } }, "Roll back")
      );
    }

    const rate = d.requests ? Math.round((d.errors / d.requests) * 1000) / 10 + "%" : "no traffic yet";
    const widthClass = "w" + ([0, 10, 50, 100].includes(d.canary_weight) ? d.canary_weight : 0);

    return h(
      "div", { class: "item" },
      h("div", { class: "head" },
        h("div", { class: "title" }, "#" + d.id + "  " + d.service + "  " + d.version),
        h("span", { class: "badge " + d.status }, STATUS[d.status] || d.status)
      ),
      h("div", { class: "meta" },
        "Commit " + (d.commit_sha ? d.commit_sha.slice(0, 7) : "-") + " by " + (d.actor || "-") + " · created " + fmt(d.created_at)
      ),
      d.status === "canary" ? h("div", { class: "meta" }, d.canary_weight + "% of traffic · errors " + d.errors + "/" + d.requests + " (" + rate + ")") : null,
      d.status === "canary" ? h("div", { class: "bar" }, h("span", { class: widthClass })) : null,
      d.approved_by ? h("div", { class: "meta" }, "Approved by " + d.approved_by + " at " + fmt(d.approved_at)) : null,
      d.rollback_reason ? h("div", { class: "meta" }, "Reason: " + d.rollback_reason) : null,
      d.run_url && /^https?:\/\//.test(d.run_url) ? h("div", { class: "meta" }, h("a", { href: d.run_url, target: "_blank", rel: "noopener noreferrer" }, "View pipeline run")) : null,
      actions.length ? h("div", { class: "actions" }, actions) : null
    );
  }

  function renderList(target, items, build, emptyText) {
    $(target).replaceChildren(...(items.length ? items.map(build) : [h("div", { class: "empty" }, emptyText)]));
  }

  async function refresh() {
    if (!state.token) return;
    try {
      const service = $("#svc-filter").value;
      const status = $("#status-filter").value;
      const days = $("#days").value;
      const q = (obj) => new URLSearchParams(Object.entries(obj).filter(([, v]) => v)).toString();

      const [services, deployments, dora, audit] = await Promise.all([
        api("GET", "/api/services"),
        api("GET", "/api/deployments?" + q({ service, status })),
        api("GET", "/api/metrics/dora?" + q({ service, days })),
        api("GET", "/api/audit?limit=30"),
      ]);

      const filter = $("#svc-filter");
      const keep = filter.value;
      filter.replaceChildren(h("option", { value: "" }, "All services"), ...services.map((s) => h("option", { value: s.name }, s.name)));
      filter.value = services.some((s) => s.name === keep) ? keep : "";

      renderDora(dora);
      renderList("#deployments", deployments, deploymentCard, "No releases yet.");
      renderList("#services", services, (s) =>
        h("div", { class: "item" },
          h("div", { class: "title" }, s.name),
          h("div", { class: "meta" }, "Stable: " + s.stable_url),
          h("div", { class: "meta" }, "Canary: " + s.canary_url)
        ), "No services yet. Add one below.");
      renderList("#audit", audit, (a) =>
        h("div", { class: "item" },
          h("div", { class: "title" }, a.action + (a.deployment_id ? " (#" + a.deployment_id + ")" : "")),
          h("div", { class: "meta" }, fmt(a.at) + " · " + (a.actor || "-") + (a.detail ? " · " + a.detail : ""))
        ), "Nothing has happened yet.");
    } catch (e) {
      if (state.token) toast(e.message, true);
    }
  }

  // ---- Events ----
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    state.token = $("#token").value.trim();
    $("#login-error").textContent = "";
    try {
      await api("GET", "/api/services");
      try { sessionStorage.setItem("sg_token", state.token); } catch { /* ignore */ }
      $("#token").value = "";
      showApp(true);
      refresh();
      state.timer = setInterval(refresh, 10000);
    } catch (err) {
      $("#login-error").textContent = err.message;
    }
  });

  $("#logout").addEventListener("click", logout);
  ["#svc-filter", "#status-filter", "#days"].forEach((s) => $(s).addEventListener("change", refresh));

  $("#service-form").addEventListener("submit", (e) => {
    e.preventDefault();
    act("Save service", async () => {
      await api("POST", "/api/services", {
        name: $("#s-name").value.trim(),
        stable_url: $("#s-stable").value.trim(),
        canary_url: $("#s-canary").value.trim(),
      });
      e.target.reset();
    });
  });

  if (state.token) {
    api("GET", "/api/services").then(() => {
      showApp(true);
      refresh();
      state.timer = setInterval(refresh, 10000);
    }).catch(() => showApp(false));
  }
})();
