// Service worker: turns toolbar clicks / keyboard shortcut into a message for the
// ISOLATED-world bridge, which forwards it to the MAIN-world inspector.

function toggle(tabId) {
  if (tabId == null) return;
  chrome.tabs.sendMessage(tabId, { type: 'NGFI_TOGGLE' }).catch(() => {
    // No content script on this page (chrome://, web store, ...). Ignore.
  });
}

chrome.action.onClicked.addListener((tab) => toggle(tab.id));

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'toggle-inspector') toggle(tab?.id);
});
