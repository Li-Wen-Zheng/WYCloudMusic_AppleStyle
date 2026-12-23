async function apiJson(url, opts = {}) {
  const resp = await fetch(url, { headers: { "Content-Type": "application/json" }, ...opts });
  return resp.json();
}
