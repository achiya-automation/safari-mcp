/**
 * safari_extract_tables lost the first row of a table without header cells, and gave the header row twice where there was
 * one: in `headers` and as the first of the `rows`, counted with them. The rows of a table inside a cell stood among the
 * rows of the table around it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageLab } from "./page-lab.mjs";

// The page runs the script as the extension sends it and as AppleScript does, in one line.
async function tablesOf(html, args = {}) {
  const [one, two] = await Promise.all([false, true].map((asOneLine) =>
    pageLab(`<body>${html}</body>`, ["extractTables"], { asOneLine }).tools.extractTables(args)));
  assert.equal(one, two);
  return JSON.parse(one).map(({ index, ...table }, i) => { assert.equal(index, i); return table; });
}
const row = (...cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`;
const heads = (...cells) => `<tr>${cells.map((cell) => `<th>${cell}</th>`).join("")}</tr>`;

test("a table without a header row keeps its first row", async () => {
  assert.deepEqual(await tablesOf(`<table>${row("Tea", "4")}${row("Milk", "7")}</table>`),
    [{ headers: [], rows: [["Tea", "4"], ["Milk", "7"]], rowCount: 2 }]);
});

test("the header row is in `headers`, and nowhere else", async () => {
  const data = [["Dana", "31"], ["Uri", "40"]];
  const body = data.map((cells) => row(...cells)).join("");
  const want = [{ headers: ["Name", "Age"], rows: data, rowCount: 2 }];
  assert.deepEqual(await tablesOf(`<table><thead>${heads("Name", "Age")}</thead><tbody>${body}</tbody></table>`), want);
  assert.deepEqual(await tablesOf(`<table><thead>${row("Name", "Age")}</thead><tbody>${body}</tbody></table>`), want);
  assert.deepEqual(await tablesOf(`<table>${heads("Name", "Age")}${body}</table>`), want);
  // Under a head, a row of header cells is a row like any other.
  assert.deepEqual(await tablesOf(`<table><thead>${heads("Name", "Age")}</thead>${heads("Total", "2")}${row("Dana", "31")}</table>`),
    [{ headers: ["Name", "Age"], rows: [["Total", "2"], ["Dana", "31"]], rowCount: 2 }]);
});

test("a header cell that names its row stays in it", async () => {
  const hours = '<tr><th scope="row">Mon</th><td>9-17</td></tr><tr><th scope="row">Tue</th><td>9-12</td></tr>';
  assert.deepEqual(await tablesOf(`<table>${hours}</table>`),
    [{ headers: [], rows: [["Mon", "9-17"], ["Tue", "9-12"]], rowCount: 2 }]);
  assert.deepEqual(await tablesOf(`<table>${heads("Day", "Open")}${hours}</table>`),
    [{ headers: ["Day", "Open"], rows: [["Mon", "9-17"], ["Tue", "9-12"]], rowCount: 2 }]);
});

test("a table inside a cell is a table of its own", async () => {
  const inner = `<table>${heads("Part")}${row("Leg")}</table>`;
  const [outer, nested, ...more] = await tablesOf(`<table><thead>${heads("Item", "Parts")}</thead><tbody>${row("Desk", inner)}${row("Lamp", "-")}</tbody></table>`);
  assert.deepEqual([outer.headers, outer.rowCount, outer.rows.map((cells) => [cells.length, cells[0]])], [["Item", "Parts"], 2, [[2, "Desk"], [2, "Lamp"]]]);
  assert.deepEqual(nested, { headers: ["Part"], rows: [["Leg"]], rowCount: 1 });
  assert.equal(more.length, 0);
});

test("a cell reads as it is seen: two lines of it are not one word, and no style sheet is in it", async () => {
  const cells = ["616A120<br>616A124", "<p>9-12</p><p>14-17</p>", "<style>.sum { color: red }</style>Sum", '<span style="display: none">0007</span>7', "  two\n      words "];
  assert.deepEqual(await tablesOf(`<table>${heads("Size<br>(GB)", ...cells.slice(1))}${row(...cells)}</table>`),
    [{ headers: ["Size (GB)", "9-12 14-17", "Sum", "7", "two words"], rows: [["616A120 616A124", "9-12 14-17", "Sum", "7", "two words"]], rowCount: 1 }]);
  // A column or a row that a narrow window leaves out is still in the table.
  assert.deepEqual(await tablesOf('<table><tr><td>Dana</td><td style="display: none">31</td></tr><tr style="display: none"><td>Uri</td><td>40</td></tr></table>'),
    [{ headers: [], rows: [["Dana", "31"], ["Uri", "40"]], rowCount: 2 }]);
});

test("the count is of all data rows, also where fewer are returned", async () => {
  const body = Array.from({ length: 130 }, (_, i) => row(i + 1, "x".repeat(300))).join("");
  const [table] = await tablesOf(`<table><thead>${heads("No.", "Text")}</thead><tbody>${body}</tbody></table>`);
  assert.deepEqual([table.rowCount, table.rows.length, table.rows[0][0], table.rows[99][0], table.rows[0][1].length], [130, 100, "1", "100", 200]);
});

test("a footer written before the body comes after it", async () => {
  assert.deepEqual(await tablesOf(`<table><thead>${heads("Item", "Price")}</thead><tfoot>${row("Sum", "11")}</tfoot><tbody>${row("Tea", "4")}${row("Milk", "7")}</tbody></table>`),
    [{ headers: ["Item", "Price"], rows: [["Tea", "4"], ["Milk", "7"], ["Sum", "11"]], rowCount: 3 }]);
});

test("a selector may name the table, a part of it or the box around it", async () => {
  const html = `<div class="box"><table class="box" id="a">${heads("Name")}${row("Dana")}</table><textarea></textarea></div><p>-</p><table id="b"><tbody>${row("1")}${row("2")}</tbody></table>`;
  const a = { headers: ["Name"], rows: [["Dana"]], rowCount: 1 };
  const b = { headers: [], rows: [["1"], ["2"]], rowCount: 2 };
  assert.deepEqual(await tablesOf(html), [a, b]);
  assert.deepEqual(await tablesOf(html, { selector: ".box" }), [a]);
  assert.deepEqual(await tablesOf(html, { selector: "#b tbody" }), [b]);
  assert.deepEqual(await tablesOf(html, { limit: 1 }), [a]);
  for (const selector of ["p", "textarea", "#none"]) assert.deepEqual(await tablesOf(html, { selector }), []);
  assert.deepEqual(await tablesOf("<table></table>"), [{ headers: [], rows: [], rowCount: 0 }]);
});
