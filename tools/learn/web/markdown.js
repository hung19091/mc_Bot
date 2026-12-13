// 教材用得到的 Markdown 子集：### 標題、段落、清單、表格、引言、程式碼、**粗體**、`行內碼`、連結。
// 另外 [[src/main.js]] 這種寫法會變成「在 VS Code 打開」的連結。
export const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function vscodeLink(root, file, line, label = file) {
  return `<a href="vscode://file/${encodeURI(`${root}/${file}`)}${line ? `:${line}` : ""}" title="在 VS Code 打開">${escapeHtml(label)}</a>`;
}

function inline(text, root) {
  const keep = [];
  const hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
  let s = text
    .replace(/`([^`]+)`/g, (_, c) => hold(`<code>${escapeHtml(c)}</code>`))
    .replace(/\[\[([^\]]+)\]\]/g, (_, f) => hold(vscodeLink(root, f)))
    .replace(/\[([^\]]+)\]\((https?:[^)]+|#[^)]+)\)/g, (_, t, u) => hold(`<a href="${escapeHtml(u)}">${escapeHtml(t)}</a>`));
  s = escapeHtml(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[i]);
}

export function markdown(src, root) {
  const lines = src.split("\n");
  const out = [];
  let i = 0;
  const take = (re) => {
    const got = [];
    while (i < lines.length && re.test(lines[i])) got.push(lines[i++]);
    return got;
  };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) i++;
    else if (/^```/.test(line)) {
      i++;
      const body = take(/^(?!```)/);
      i++;
      out.push(`<pre class="plain">${escapeHtml(body.join("\n"))}</pre>`);
    } else if (line.startsWith("### ")) {
      out.push(`<h3>${inline(line.slice(4), root)}</h3>`);
      i++;
    } else if (line.startsWith("|")) {
      const rows = take(/^\|/).filter((r) => !/^\|[\s:|-]+\|$/.test(r))
        .map((r) => r.replace(/\\\|/g, "\u0001").slice(1, -1).split("|").map((c) => c.replace(/\u0001/g, "|").trim()));
      const tr = (cells, tag) => `<tr>${cells.map((c) => `<${tag}>${inline(c, root)}</${tag}>`).join("")}</tr>`;
      out.push(`<table>${tr(rows[0], "th")}${rows.slice(1).map((r) => tr(r, "td")).join("")}</table>`);
    } else if (line.startsWith("> ")) {
      out.push(`<blockquote>${take(/^> /).map((l) => inline(l.slice(2), root)).join("<br>")}</blockquote>`);
    } else if (/^(- |\d+\. )/.test(line)) {
      const tag = line.startsWith("- ") ? "ul" : "ol";
      const re = tag === "ul" ? /^- / : /^\d+\. /;
      out.push(`<${tag}>${take(re).map((l) => `<li>${inline(l.replace(re, ""), root)}</li>`).join("")}</${tag}>`);
    } else {
      out.push(`<p>${take(/^(?!$|```|### |\||> |- |\d+\. )/).map((l) => inline(l, root)).join("<br>")}</p>`);
    }
  }
  return out.join("");
}

// 很簡單的上色：註解、字串、關鍵字、數字（逐行處理，看得清楚即可）。
const KEYWORDS = "func|var|const|signal|class_name|extends|static|return|if|elif|else|for|while|match|in|not|and|or|await|true|false|null|self|export|import|from|async|function|let|new|throw|try|catch|of|break|continue|pass";
export function highlight(line, lang) {
  const comment = ["gd", "py", "cmd", "ps1", "sh", "yml", "yaml", "toml", "example", "gitignore"].includes(lang) ? "#"
    : lang === "json" ? null : lang === "sql" ? "--" : "//";
  const parts = ['"(?:\\\\.|[^"\\\\])*"', "'(?:\\\\.|[^'\\\\])*'", "`(?:\\\\.|[^`\\\\])*`"];
  if (comment) parts.unshift(`${comment}.*$`);
  const re = new RegExp(`(${parts.join("|")})|\\b(${KEYWORDS})\\b|(@\\w+)|\\b(\\d+(?:\\.\\d+)?)\\b`, "g");
  let out = "";
  let last = 0;
  for (const m of line.matchAll(re)) {
    const cls = m[1] ? (comment && m[1].startsWith(comment) ? "t-c" : "t-s") : m[4] ? "t-n" : "t-k";
    out += escapeHtml(line.slice(last, m.index)) + `<span class="${cls}">${escapeHtml(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + escapeHtml(line.slice(last));
}
