(() => {
  const token = document.querySelector('meta[name="csrf-token"]')?.content;
  if (!token) return;
  const send = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const request = input instanceof Request ? input : null;
    const method = (init.method || request?.method || 'GET').toUpperCase();
    const url = new URL(request?.url || input, document.baseURI);
    if (url.origin !== location.origin || ['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      return send(input, init);
    }
    const headers = new Headers(init.headers || request?.headers);
    headers.set('x-csrf-token', token);
    return send(input, { ...init, headers });
  };
})();
