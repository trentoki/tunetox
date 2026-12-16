// Submit secrets directly to the same-origin server. Never store them in browser
// storage, URLs, analytics or logs. The response contains no credential values.
(() => {
  const form = document.getElementById('add-song'), status = document.getElementById('status'), button = document.getElementById('submit');
  form.onsubmit = async event => {
    event.preventDefault(); button.disabled = true; status.textContent = 'Checking your existing app with SoundCloud…';
    try {
      const response = await fetch('/api/configure', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: document.getElementById('client-id').value.trim(), clientSecret: document.getElementById('client-secret').value.trim() }) });
      const value = await response.json();
      if (!response.ok) throw Error(value.error || 'Could not connect your app.');
      document.getElementById('client-secret').value = ''; location.assign('/auth/soundcloud');
    } catch (error) { status.textContent = error.message; button.disabled = false; }
  };
})();
