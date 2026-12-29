# Interactive session apps

Start the app on a dedicated loopback port on the session's execution device. Use the app's compiled web UI with local assets. Verify the entry page and its data feed on that device. Then run

```sh
node "$AIOS_SHARE_APP" http://127.0.0.1:5173/ 60
```

The command prints JSON with an `href` and an `expiresAt` in UTC. Put the exact href in a Markdown link in Story and give the operator the expiry. The link opens in the operator's SuperCalm browser. Check a real interaction and the live data. Keep the app and publisher running until the requested end time. The default and maximum duration are two hours. Ctrl-C stops the publisher.

An existing session without the environment variable can discover the installed `cli` and `module` paths with

```sh
curl -fsS "$AIOS_URL/api/session/$AIOS_SESSION_ID/live-preview"
```

## Protecting the app

The standard command shares **all GET routes on that dedicated port**, including any debug endpoints. Only use an app whose responses are intended for the operator. Keep credentials out of the URL, HTML, JavaScript and public assets. If the server needs a private header or serves more than one project, use the session module and restrict the paths. For example, a dashboard might use

```js
const { shareLiveApp } = await import(process.env.AIOS_LIVE_PREVIEW);
const view = await shareLiveApp({
  url: 'http://127.0.0.1:5173/dashboard',
  minutes: 30,
  headers: { Authorization: 'Bearer ' + process.env.DASHBOARD_TOKEN },
  allow: u => ['/dashboard', '/api/status', '/events'].includes(u.pathname) || u.pathname.startsWith('/assets/'),
});
console.log(view.href, new Date(view.expiresAt).toISOString());
await view.closed;
```

Use a synchronous allow function that checks the query as well when a query selects a project. Close early with `await view.close()`. Each publisher uses a private socket in its own session. The controller verifies the operator when the viewer connects, then issues a resource path restricted to that viewer and session. Closing the viewer revokes that path. Remote devices use the existing authenticated execution connection. No separate inbound port, DNS change or public Tailscale route is needed.

## Browser behavior

The operator can click, type, search, zoom, navigate, and receive server-sent events in the actual web app. Relative links and common root-relative HTML, CSS, module, fetch and EventSource URLs work under the session path. Use relative URLs for dynamically generated markup. Self-host the app's assets. The sandbox isolates the app from SuperCalm cookies, storage, navigation and APIs. Redirects, browser storage, external resources, writes, file uploads and WebSockets are unavailable. Use a built app without hot reload. If the project needs a view-only image stream, `shareLivePreview({page})` still provides that separate option.
