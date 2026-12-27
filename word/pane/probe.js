"use strict";
const channel = window.chrome.webview;
const read = document.getElementById("read");
const replace = document.getElementById("replace");
const output = document.querySelector("output");
let sequence = 0, pending, target;

function send(action) {
  if (pending) return;
  pending = { id: "formulaweave.word." + (++sequence), version: 1, action };
  if (action === "selection") pending.refresh = true;
  else {
    const { documentId, windowId, token } = target;
    const omml = '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x+2</m:t></m:r></m:oMath>';
    Object.assign(pending, { documentId, windowId, token, omml });
  }
  read.disabled = replace.disabled = true;
  channel.postMessage(pending);
}

read.onclick = () => send("selection");
replace.onclick = () => send("replace");
channel.addEventListener("message", ({ data }) => {
  if (data === "focus") {
    read.focus();
    channel.postMessage(document.hasFocus() && document.activeElement === read ? "focused" : "focus-failed");
    return;
  }
  if (data === "read") return read.click();
  if (data === "replace") {
    if (replace.disabled) channel.postMessage("rejected");
    else replace.click();
    return;
  }
  if (!pending || data.id !== pending.id || data.version !== 1 || data.action !== pending.action) return;
  const write = pending.action === "replace";
  const valid = data.ok && data.kind === "equation" && data.documentId && data.windowId && data.token &&
    (!write || data.documentId === target.documentId && data.windowId === target.windowId && data.previousToken === target.token);
  pending = null;
  target = valid ? data : null;
  read.disabled = false;
  replace.disabled = !valid || write;
  output.textContent = valid ? new DOMParser().parseFromString(data.omml, "text/xml").documentElement.textContent
    : "Команда отклонена. Проверьте выделение и прочитайте его снова.";
  channel.postMessage(valid ? (write ? "replaced" : "read") : "rejected");
});
channel.postMessage("ready");
