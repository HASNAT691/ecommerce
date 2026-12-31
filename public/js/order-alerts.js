(() => {
  const counter = document.getElementById('pendingAlertCount');
  const side = document.getElementById('sidebarPendingCount');
  const banner = document.getElementById('orderAlertMessage');
  const text = document.getElementById('orderAlertText');
  const link = document.getElementById('orderAlertLink');
  let latest = null, pending = null, loading = false;
  async function refresh() {
    if (loading || document.hidden) return;
    loading = true;
    try {
      const res = await fetch('/admin/api/order-alerts', {headers:{Accept:'application/json'}});
      if (res.status === 401) { counter.textContent = 'Sign in'; return; }
      if (!res.ok) throw Error('Could not refresh orders');
      const data = await res.json();
      if (!Number.isSafeInteger(data.pending)) throw Error('Invalid count');
      counter.textContent = data.pending + ' pending';
      side.textContent = data.pending;
      side.hidden = !data.pending;
      const newOrder = pending !== null && (data.pending > pending || (data.latest?.id && latest !== data.latest.id));
      const needsReview = data.pending && (newOrder || pending === null || !banner.hidden);
      banner.hidden = !needsReview;
      if (needsReview) {
        text.textContent = newOrder ? 'New order activity · ' + data.pending + ' awaiting review.' : data.pending + ' order(s) awaiting review.';
        link.href = data.latest?.id ? '/admin/orders/' + encodeURIComponent(data.latest.id) : '/admin/orders?status=Pending';
      }
      latest = data.latest?.id || null;
      pending = data.pending;
    } catch {
      counter.textContent = 'Refresh orders';
    } finally { loading = false; }
  }
  refresh();
  setInterval(refresh, 15000);
  document.addEventListener('visibilitychange', refresh);
})();
