// The app's API for the phone page: the agents, their screens, hiring and editing them, and the
// extensions' phone screens. The connection itself (WebRTC, pairing, notifications and the page's
// UI) is the Remote extension's; it passes the phone's requests here with ctx.remote.request.
// The functions are in remoteApi() in main.js.

// Routes: [method, pattern, function(match, body)].
function routesFor(api) {
  return [
    ['GET', /^\/api\/hello$/, () => api.hello()],
    ['GET', /^\/api\/state$/, () => api.state()],
    ['GET', /^\/api\/form$/, () => api.form()],
    ['POST', /^\/api\/agents$/, (_m, b) => api.create(b)],
    ['GET', /^\/api\/agents\/([\w-]+)$/, (m) => api.agent(m[1])],
    ['GET', /^\/api\/agents\/([\w-]+)\/profile$/, (m) => api.profile(m[1])],
    ['POST', /^\/api\/agents\/([\w-]+)\/profile$/, (m, b) => api.update(m[1], b)],
    ['POST', /^\/api\/agents\/([\w-]+)\/choose$/, (m, b) => api.choose(m[1], Number(b.option), String(b.text || ''))],
    ['POST', /^\/api\/agents\/([\w-]+)\/keys$/, (m, b) => api.keys(m[1], b)],
    ['POST', /^\/api\/agents\/([\w-]+)\/message$/, (m, b) => api.message(m[1], String(b.text || ''))],
    ['POST', /^\/api\/agents\/([\w-]+)\/upload$/, (m, b) => api.upload(m[1], b)],
    ['POST', /^\/api\/agents\/([\w-]+)\/start$/, (m, b) => api.start(m[1], !!b.resume)],
    ['POST', /^\/api\/agents\/([\w-]+)\/stop$/, (m) => api.stop(m[1])],
    // Extensions: the list for the side menu, one extension's phone screen and its calls.
    ['GET', /^\/api\/extensions$/, () => api.extensions()],
    ['POST', /^\/api\/extensions\/ui$/, (_m, b) => api.extUi(String(b.id || ''), String(b.have || ''))],
    ['POST', /^\/api\/extensions\/call$/, (_m, b) => api.extCall(String(b.id || ''), String(b.name || ''), Array.isArray(b.args) ? b.args : [])],
    ['POST', /^\/api\/extensions\/preview$/, (_m, b) => api.extPreview(String(b.repo || ''), String(b.branch || ''))],
    // Managing the installed ones, like the Extensions screen on the computer.
    ['POST', /^\/api\/extensions\/enable$/, (_m, b) => api.extEnable(String(b.id || ''), !!b.on)],
    ['POST', /^\/api\/extensions\/uninstall$/, (_m, b) => api.extUninstall(String(b.id || ''))],
    ['POST', /^\/api\/extensions\/update$/, (_m, b) => api.extUpdate(String(b.id || ''))],
    ['POST', /^\/api\/extensions\/check$/, () => api.extCheck()],
    ['POST', /^\/api\/extensions\/install$/, (_m, b) => api.extInstall(String(b.repo || ''), Array.isArray(b.subdirs) ? b.subdirs.map(String) : [], String(b.branch || ''))],
  ];
}

// dispatch(method, path, body) -> { status, data }: 404 for an unknown path or a missing thing,
// 405 for a known path with another method, 400 when the answer has an error, 500 when it throws.
function createRemoteApi(api, { log = console.warn } = {}) {
  const routes = routesFor(api);
  return async function dispatch(method, pathname, body) {
    let wrongMethod = false; // the same path can have GET and POST
    for (const [verb, pattern, run] of routes) {
      const m = String(pathname).match(pattern);
      if (!m) continue;
      if (method !== verb) {
        wrongMethod = true;
        continue;
      }
      try {
        const result = await run(m, body && typeof body === 'object' ? body : {});
        if (result === null || result === undefined) return { status: 404, data: { error: 'notFound' } };
        return { status: result.error ? 400 : 200, data: result };
      } catch (err) {
        log('[remote] API failed', pathname, err.message);
        return { status: 500, data: { error: 'failed' } };
      }
    }
    if (wrongMethod) return { status: 405, data: { error: 'failed' } };
    return { status: 404, data: { error: 'notFound' } };
  };
}

module.exports = { createRemoteApi };
