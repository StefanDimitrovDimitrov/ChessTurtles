// Hover tips shown BELOW the element: any element with a data-tip="..." attribute.
// (A body-level box, so table scroll areas can't clip it.)
let box = null;

function show(el) {
  if (!box) {
    box = document.createElement("div");
    box.className = "hover-tip";
    document.body.appendChild(box);
  }
  box.textContent = el.dataset.tip;
  box.hidden = false;
  const r = el.getBoundingClientRect();
  const width = box.offsetWidth;
  const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
  box.style.left = `${left + window.scrollX}px`;
  box.style.top = `${r.bottom + 6 + window.scrollY}px`;
}

function hide() {
  if (box) box.hidden = true;
}

export function enableTips() {
  document.addEventListener("mouseover", (event) => {
    const el = event.target.closest("[data-tip]");
    if (el && el.dataset.tip) show(el);
    else hide();
  });
  document.addEventListener("scroll", hide, true);
}
