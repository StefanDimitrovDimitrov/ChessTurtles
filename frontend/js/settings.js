import { applyProfileColor } from "./profile-colors.js";
import { logout } from "./nav.js";
import { STYLES, previewSound, setSoundEnabled, setSoundStyle, setSoundVolume, soundSettings } from "./sounds.js?v=3";

const $ = (id) => document.getElementById(id);

function setStatus(id, text, ok = true) {
  const el = $(id);
  el.textContent = text;
  el.classList.toggle("error", !ok);
  el.classList.toggle("ok", ok && Boolean(text));
}

async function loadAccount() {
  const response = await fetch("/auth/me");
  if (!response.ok) return;           // nav.js sends you to the login page on 401
  const me = await response.json();
  applyProfileColor(me.player_username);
  $("s-username").textContent = me.username;
  $("s-player").textContent = me.player_username ?? "–";
  if (me.is_admin) {
    $("admin-card").hidden = false;
    refreshQueueSize();
  }
}

async function refreshQueueSize() {
  try {
    const data = await (await fetch("/status")).json();
    $("queue-size").textContent = data.queue_size;
  } catch {
    $("queue-size").textContent = "?";
  }
}

async function changePassword(event) {
  event.preventDefault();
  const current = $("pw-current").value;
  const next = $("pw-new").value;
  if (next !== $("pw-repeat").value) {
    setStatus("pw-status", "The new passwords do not match.", false);
    return;
  }
  setStatus("pw-status", "Saving…");
  try {
    const response = await fetch("/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ current_password: current, new_password: next }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.detail ?? `HTTP ${response.status}`);
    $("password-form").reset();
    setStatus("pw-status", "✓ Password changed");
  } catch (err) {
    setStatus("pw-status", err.message, false);
  }
}

async function requeue() {
  const button = $("requeue-btn");
  button.disabled = true;
  setStatus("requeue-status", "Re-queuing…");
  try {
    const response = await fetch("/api/admin/requeue", { method: "POST" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.detail ?? `HTTP ${response.status}`);
    setStatus("requeue-status", `✓ ${body.requeued} game(s) re-queued`);
    $("queue-size").textContent = body.queue_size;
  } catch (err) {
    setStatus("requeue-status", `Re-queue failed: ${err.message}`, false);
  } finally {
    button.disabled = false;
  }
}

$("password-form").addEventListener("submit", changePassword);
$("requeue-btn").addEventListener("click", requeue);
$("logout-btn").addEventListener("click", logout);
setInterval(() => { if (!$("admin-card").hidden) refreshQueueSize(); }, 10000);
loadAccount();

// ---------- board sounds ----------
function setupSounds() {
  const current = soundSettings();
  $("snd-enabled").checked = current.enabled;
  $("snd-style").innerHTML = Object.entries(STYLES)
    .map(([key, s]) => `<option value="${key}" ${key === current.style ? "selected" : ""}>${s.label}</option>`).join("");
  $("snd-volume").value = current.volume;
  $("snd-volume-text").textContent = `${current.volume}%`;

  $("snd-enabled").addEventListener("change", () => setSoundEnabled($("snd-enabled").checked));
  $("snd-style").addEventListener("change", () => {
    setSoundStyle($("snd-style").value);
    previewSound("move");
  });
  $("snd-volume").addEventListener("input", () => {
    setSoundVolume($("snd-volume").value);
    $("snd-volume-text").textContent = `${$("snd-volume").value}%`;
  });
  $("snd-volume").addEventListener("change", () => previewSound("move"));
  document.querySelectorAll("[data-snd]").forEach((b) => b.addEventListener("click", () => previewSound(b.dataset.snd)));
}
setupSounds();
