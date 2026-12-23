// PDFs for the tests: words at places on a page, in a font that is only named and has a table of the letters it stands for.
// Words in Hebrew are drawn from left to right like all others, the last letter first, as every program writes them: a number
// among them keeps its order, and a bracket is drawn the other way round.

const hex = (n) => n.toString(16).padStart(4, "0");
const inHex = (text) => [...text].map((c) => hex(c.codePointAt(0))).join("");
const drawn = (text) => (/[\u0590-\u05ff]/.test(text)
  ? [...text].reverse().join("").replace(/[()]/g, (one) => (one === "(" ? ")" : "(")).replace(/[\w%][\w%.,]*[\w%]/g, (all) => [...all].reverse().join(""))
  : text);

/** `pages`: for each page the words on it, `[x, y, text]` with y from the bottom. A letter is 6 wide and 12 high. */
export function makePdf(pages, { title } = {}) {
  const letters = [...new Set(pages.flat().flatMap(([, , text]) => [...text]))];
  const table = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Letters def /CMapType 2 def
1 begincodespacerange <0000> <ffff> endcodespacerange
${letters.map((c) => `1 beginbfchar <${inHex(c)}> <${inHex(c)}> endbfchar`).join("\n")}
endcmap end end`;
  const stream = (body) => `<</Length ${body.length}>>stream\n${body}\nendstream`;
  const FIRST = 7; // the pages come after the six objects that every file has
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Kids[${pages.map((_, i) => `${FIRST + 2 * i} 0 R`).join(" ")}]/Count ${pages.length}>>`,
    "<</Type/Font/Subtype/Type0/BaseFont/Letters/Encoding/Identity-H/DescendantFonts[4 0 R]/ToUnicode 6 0 R>>",
    "<</Type/Font/Subtype/CIDFontType2/BaseFont/Letters/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/DW 500/FontDescriptor 5 0 R>>",
    "<</Type/FontDescriptor/FontName/Letters/Flags 4/FontBBox[0 -200 500 800]/ItalicAngle 0/Ascent 800/Descent -200/CapHeight 700/StemV 80>>",
    stream(table),
    ...pages.flatMap((words, i) => [
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 900 800]/Contents ${FIRST + 1 + 2 * i} 0 R/Resources<</Font<</F 3 0 R>>>>>>`,
      stream(words.map(([x, y, text]) => `BT /F 12 Tf ${x} ${y} Td <${inHex(drawn(text))}> Tj ET`).join("\n")),
    ]),
    ...(title ? [`<</Title(${title})>>`] : []),
  ];
  let file = "%PDF-1.4\n";
  const at = objects.map((body, i) => { const begin = file.length; file += `${i + 1} 0 obj\n${body}\nendobj\n`; return begin; });
  const info = title ? `/Info ${FIRST + 2 * pages.length} 0 R` : "";
  file += `xref\n0 ${at.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}` +
    `trailer\n<</Size ${at.length + 1}/Root 1 0 R${info}>>\nstartxref\n${file.length}\n%%EOF\n`;
  return Buffer.from(file, "latin1");
}
