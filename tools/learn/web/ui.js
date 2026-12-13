// 畫面小工具（通用）。課程的互動模擬器（course/widgets.mjs）會收到這些函式。

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "html") node.innerHTML = v;
    else if (v !== false && v != null) node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}

export const button = (text, onclick, primary = false) => el("button", { type: "button", class: primary ? "primary" : "", onclick }, text);

export const number = (value) => el("input", { type: "number", min: 0, value });

/** 回傳 [整個標籤, checkbox 本身]。 */
export function check(text, checked = false) {
  const input = el("input", { type: "checkbox", checked });
  return [el("label", {}, input, ` ${text}`), input];
}

/** 一步一步走的流程圖。steps: [[標題, 說明]] */
export function stepper(box, steps) {
  let i = 0;
  const items = steps.map(([t]) => el("li", {}, t));
  const detail = el("div", { class: "out" });
  const draw = () => {
    items.forEach((li, n) => { li.className = n < i ? "past" : n === i ? "now" : ""; });
    detail.textContent = `第 ${i + 1} / ${steps.length} 步：${steps[i][1]}`;
  };
  box.append(el("ul", { class: "steps" }, ...items), detail, el("div", { class: "row" },
    button("上一步", () => { i = Math.max(0, i - 1); draw(); }),
    button("下一步", () => { i = Math.min(steps.length - 1, i + 1); draw(); }, true),
    button("重來", () => { i = 0; draw(); })));
  draw();
}
