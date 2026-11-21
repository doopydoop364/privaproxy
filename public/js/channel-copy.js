"use strict";
(() => {
  const boot = window.PrivaAccountBootstrap;
  if (!boot?.enabled || boot.channel !== "next" || !boot.channelCopy || ["copied", "fresh", "kept"].includes(boot.channelCopy.state)) return;
  document.addEventListener("DOMContentLoaded", () => {
    const gate = document.getElementById("nextCopyGate");
    const status = document.getElementById("nextCopyStatus");
    if (!gate) return;
    gate.hidden = false;
    const existing = boot.channelCopy.state === "existing";
    if (existing) {
      document.getElementById("nextCopyExisting").hidden = false;
      document.getElementById("copyStableData").hidden = true;
      document.getElementById("startNextFresh").textContent = "Keep existing Next data";
    }
    async function choose(choice, button) {
      const buttons = gate.querySelectorAll("button");
      buttons.forEach(item => { item.disabled = true; });
      status.textContent = choice === "copy" ? "Copying your stable account data…" : "Starting with an empty browser profile…";
      try {
        const response = await fetch(window.PrivaPath("/api/account/channel-copy"), {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": boot.csrf, "X-Account-Id": boot.user.id },
        body: JSON.stringify({ choice: existing && choice === "fresh" ? "keep" : choice }),
        });
        const data = await response.json().catch(() => null);
        if (!response.ok || !["copied", "fresh", "kept"].includes(data?.state)) throw new Error(data?.message || "Could not set up Next. Try again.");
        location.reload();
      } catch (error) {
        status.textContent = error.message;
        buttons.forEach(item => { item.disabled = false; });
        button.focus();
      }
    }
    document.getElementById("copyStableData")?.addEventListener("click", event => choose("copy", event.currentTarget));
    document.getElementById("startNextFresh")?.addEventListener("click", event => choose("fresh", event.currentTarget));
  });
})();
