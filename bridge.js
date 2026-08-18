// ISOLATED world. Content scripts in the MAIN world cannot use chrome.* APIs,
// so this thin bridge relays extension messages into the page via postMessage.

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'NGFI_TOGGLE') {
    window.postMessage({ source: 'ngfi-cmd', type: 'TOGGLE' }, '*');
    sendResponse({ ok: true });
  }
  return false;
});
