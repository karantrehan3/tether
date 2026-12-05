// Escape-first Markdown renderer: everything is HTML-escaped before any tag is added.

const esc = (s) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const KEYWORDS =
  "const|let|var|function|return|if|else|for|while|import|from|export|class|new|async|await|def|try|catch|except|throw|raise|null|undefined|None|true|false|True|False|in|of|elif|public|private|static|void|int|string|select|insert|update|delete|where|join|SELECT|INSERT|UPDATE|DELETE|FROM|WHERE|JOIN";
const TOKEN_RE = new RegExp(
  "(\\/\\/[^\\n]*|(?<![&\\w])#[^\\n]*)|(&quot;.*?&quot;|&#39;.*?&#39;|\x60[^\x60]*\x60)|\\b(" +
    KEYWORDS +
    ")\\b|\\b(\\d+(?:\\.\\d+)?)\\b",
  "g"
);
const span = (cls, t) => '<span class="' + cls + '">' + t + "</span>";
const highlight = (code) =>
  esc(code).replace(TOKEN_RE, (m, c, s, k, n) =>
    c ? span("tok-c", c) : s ? span("tok-s", s) : k ? span("tok-k", k) : span("tok-n", n)
  );

const inline = (t) =>
  t
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w*])\*(?!\s)(.+?)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?!\s)(.+?)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~(.+?)~~/g, "<del>$1</del>");

const SLOT = "\x00";
const renderMarkdown = (src) => {
  const slots = [];
  const hold = (html) => SLOT + (slots.push(html) - 1) + SLOT;
  const link = (href, text) =>
    '<a href="' + href + '" target="_blank" rel="noopener noreferrer">' + text + "</a>";

  let s = src
    .replace(/\r\n/g, "\n")
    .replace(
      /\x60\x60\x60([\w+#.-]*)[^\n]*\n?([\s\S]*?)(?:\x60\x60\x60|$)/g,
      (_, lang, code) =>
        "\n" +
        hold(
          '<div class="code"><div class="code-head"><span>' +
            esc(lang || "code") +
            '</span><button type="button" class="copy">copy</button></div><pre><code>' +
            highlight(code.replace(/\n$/, "")) +
            "</code></pre></div>"
        ) +
        "\n"
    );
  s = esc(s);
  s = s.replace(/\x60([^\x60\n]+)\x60/g, (_, c) => hold("<code>" + c + "</code>"));
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => hold(link(u, t)));
  s = s.replace(/https?:\/\/[^\s<\x00]+[^\s<.,;:!?)\]'\x00]/g, (u) => hold(link(u, u)));

  const out = [];
  let para = [],
    list = null,
    quote = [];
  const flushPara = () => {
    if (para.length) out.push("<p>" + para.map(inline).join("<br>") + "</p>");
    para = [];
  };
  const flushList = () => {
    if (list)
      out.push(
        "<" +
          list.tag +
          ">" +
          list.items.map((i) => "<li>" + inline(i) + "</li>").join("") +
          "</" +
          list.tag +
          ">"
      );
    list = null;
  };
  const flushQuote = () => {
    if (quote.length) out.push("<blockquote>" + quote.map(inline).join("<br>") + "</blockquote>");
    quote = [];
  };
  const flushAll = () => {
    flushPara();
    flushList();
    flushQuote();
  };
  const addItem = (tag, text) => {
    flushPara();
    flushQuote();
    if (!list || list.tag !== tag) {
      flushList();
      list = { tag, items: [] };
    }
    list.items.push(text);
  };
  const isBlockSlot = (l) =>
    /^\x00\d+\x00$/.test(l) && slots[+l.slice(1, -1)].startsWith('<div class="code"');

  for (const line of s.split("\n")) {
    let m;
    if (isBlockSlot(line.trim())) {
      flushAll();
      out.push(line.trim());
    } else if (!line.trim()) flushAll();
    else if ((m = line.match(/^(#{1,3})\s+(.*)/))) {
      flushAll();
      out.push("<h" + m[1].length + ">" + inline(m[2]) + "</h" + m[1].length + ">");
    } else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      flushAll();
      out.push("<hr>");
    } else if ((m = line.match(/^&gt;\s?(.*)/))) {
      flushPara();
      flushList();
      quote.push(m[1]);
    } else if ((m = line.match(/^\s*[-*+]\s+(.*)/))) addItem("ul", m[1]);
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) addItem("ol", m[1]);
    else {
      flushList();
      flushQuote();
      para.push(line);
    }
  }
  flushAll();

  let html = out.join("");
  while (html.includes(SLOT)) html = html.replace(/\x00(\d+)\x00/g, (_, i) => slots[+i]);
  return html;
};
