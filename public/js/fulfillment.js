(() => {
  const form = document.getElementById('fulfillmentForm');
  const cancel = document.getElementById('cancelOrder');
  const feedback = document.getElementById('fulfillmentFeedback');
  let busy = false;
  async function update(source, payload) {
    if (busy) return;
    busy = true;
    feedback.hidden = true;
    const buttons = document.querySelectorAll('#fulfillmentForm button, #cancelOrder');
    buttons.forEach(button => button.disabled = true);
    try {
      const response = await fetch(source.dataset.endpoint, {method:'POST',
        headers:{'Content-Type':'application/json',Accept:'application/json'}, body: JSON.stringify({...payload, expectedStatus:source.dataset.status})});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Unable to update this order.');
      location.reload();
    } catch (error) {
      feedback.textContent = error.message;
      feedback.hidden = false;
      busy = false;
      buttons.forEach(button => button.disabled = false);
    }
  }
  form?.addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(form);
    const status = event.submitter?.value || form.querySelector('button').value;
    update(form, {status, paymentVerified:data.has('paymentVerified'), paymentCollected:data.has('paymentCollected'),
      courier:data.get('courier'), trackingNumber:data.get('trackingNumber')});
  });
  cancel?.addEventListener('click', () => {
    if (window.confirm('Cancel this order and restore the items to stock?')) update(cancel, {status:'Cancelled'});
  });
})();
