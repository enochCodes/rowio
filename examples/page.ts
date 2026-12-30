/** The demo sign-in and search page. Plain HTML, no framework. */
export const PAGE = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rowio demo</title>
<style>
  body { font: 16px system-ui, sans-serif; max-width: 640px; margin: 2rem auto; padding: 0 1rem; color: #222; }
  input, button { font: inherit; padding: .4rem .6rem; margin: .2rem 0; }
  li { margin: .4rem 0; }
  small, code { color: #555; }
  #status { margin: 1rem 0; font-weight: 600; }
</style>
<h1>Rowio demo shop</h1>
<p>Sign in as a demo account. The server sets a session cookie, so the browser sends it on each request.</p>
<form id="login">
  <input name="name" placeholder="account" autocomplete="username" required>
  <input name="password" type="password" placeholder="password" autocomplete="current-password" required>
  <button>Sign in</button>
</form>
<p><small>Demo accounts: <code>sara</code> / <code>sara-demo-pass</code> (customer),
<code>omar</code> / <code>omar-demo-pass</code> (support), <code>sara-agent</code> / <code>sara-agent-demo-pass</code>,
<code>omar-readonly-agent</code> / <code>omar-reader-demo-pass</code>.</small></p>
<div id="status"></div>
<form id="search">
  <input name="query" value="broken" required>
  <button>Search orders</button>
</form>
<ul id="results"></ul>
<button id="logout" type="button">Sign out</button>
<script>
const status = document.querySelector("#status");
const results = document.querySelector("#results");
const json = (r) => r.json().then((body) => ({ status: r.status, body }));

document.querySelector("#login").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const { status: code, body } = await json(await fetch("/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: form.get("name"), password: form.get("password") }),
  }));
  status.textContent = code === 200 ? "Signed in as " + body.name : "Sign-in failed: " + body.message;
});

document.querySelector("#search").addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = new FormData(event.target).get("query");
  const { status: code, body } = await json(await fetch("/api/orders/search", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query }),
  }));
  results.replaceChildren();
  if (code !== 200) { status.textContent = "Search failed (" + code + "): " + (body.message ?? body.error); return; }
  for (const order of body.result) {
    const li = document.createElement("li");
    li.textContent = order.id + " | " + order.customerId + " | " + order.item + " | " + order.status + " | " + (order.note ?? "");
    results.append(li);
  }
  if (!body.result.length) results.textContent = "No orders you can see match that.";
});

document.querySelector("#logout").addEventListener("click", async () => {
  await fetch("/logout", { method: "POST" });
  status.textContent = "Signed out";
  results.replaceChildren();
});
</script>
`;
